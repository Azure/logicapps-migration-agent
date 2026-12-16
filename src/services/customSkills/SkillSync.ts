/**
 * Skill Sync
 *
 * Writes the workspace's `.github/skills` folder: the built-in skills, with team
 * skills applied by role. Files are only written when their content changes.
 * `.github/skills/.custom-skills.json` records the files written for team skills so
 * that removed team skills are cleaned up and built-in skills restored.
 *
 * Built-in skills no team skill touches keep the previous rule: they are rewritten
 * only when missing or written by another extension version.
 *
 * Pure Node code (no VS Code API) so it can be unit-tested.
 *
 * @module services/customSkills/SkillSync
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isSameOrInside, SKILL_FILE } from './CustomSkillScanner';
import { composeOverride, composeReplace } from './SkillComposer';
import type { AppliedTeamSkill, BuiltInSkill, ResolvedSkill } from './types';

export const SYNC_RECORD_FILE = '.custom-skills.json';
const BACKUP_SUFFIX = '.bak';

export interface SyncRecord {
    readonly version: 1;
    readonly fingerprint: string;
    readonly skills: readonly AppliedTeamSkill[];
    /** Files written for team skills (relative to `.github/skills`, forward slashes) → SHA-256 */
    readonly files: Readonly<Record<string, string>>;
}

export interface SkillSyncInput {
    readonly skillsDir: string;
    readonly builtIns: readonly BuiltInSkill[];
    readonly team: readonly ResolvedSkill[];
    /** The custom skills folder is configured but unavailable: keep what was synced last time */
    readonly keepPrevious?: boolean;
    /** Version tag of the current built-in skills, for example `<!-- skills v10.28.0 -->` */
    readonly versionTag: string;
    /** Where a team skill comes from, without absolute paths (written into composed files) */
    readonly sourceLabel: (team: ResolvedSkill) => string;
}

export interface SkillSyncResult {
    readonly applied: readonly AppliedTeamSkill[];
    /** Team skills that could not be written, with the reason */
    readonly blocked: readonly { readonly name: string; readonly reason: string }[];
    readonly written: readonly string[];
    readonly removed: readonly string[];
    /** Hand-edited files saved as `.bak` before being replaced or removed */
    readonly backedUp: readonly string[];
    readonly fingerprint: string;
    /** Whether the team skills in the workspace differ from the previous sync */
    readonly teamChanged: boolean;
}

function sha256(data: string | Buffer): string {
    return crypto.createHash('sha256').update(data).digest('hex');
}

/** Markdown is compared without line-ending differences (Git may convert them). */
function contentHash(rel: string, data: Buffer): string {
    return rel.toLowerCase().endsWith('.md')
        ? sha256(data.toString('utf-8').replace(/\r\n/g, '\n'))
        : sha256(data);
}

function fingerprintOf(skills: readonly AppliedTeamSkill[], files: Record<string, string>): string {
    return sha256(JSON.stringify({ skills, files })).slice(0, 16);
}

const EMPTY_FINGERPRINT = fingerprintOf([], {});

function readIfExists(file: string): Buffer | undefined {
    try {
        return fs.readFileSync(file);
    } catch {
        return undefined;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readSyncRecord(skillsDir: string): SyncRecord | undefined {
    const data = readIfExists(path.join(skillsDir, SYNC_RECORD_FILE));
    if (!data) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(data.toString('utf-8'));
        if (
            !isRecord(parsed) ||
            parsed.version !== 1 ||
            !Array.isArray(parsed.skills) ||
            !isRecord(parsed.files)
        ) {
            return undefined;
        }
        const files: Record<string, string> = {};
        for (const [rel, hash] of Object.entries(parsed.files)) {
            if (typeof hash === 'string') {
                files[rel] = hash;
            }
        }
        const skills = parsed.skills.filter(
            (skill): skill is AppliedTeamSkill =>
                isRecord(skill) &&
                typeof skill.name === 'string' &&
                typeof skill.role === 'string' &&
                typeof skill.teamSkill === 'string' &&
                Array.isArray(skill.stages)
        );
        return {
            version: 1,
            fingerprint: typeof parsed.fingerprint === 'string' ? parsed.fingerprint : '',
            skills: skills.map((skill) => ({
                ...skill,
                description: typeof skill.description === 'string' ? skill.description : '',
            })),
            files,
        };
    } catch {
        return undefined;
    }
}

function pruneEmptyFolders(dir: string, root: string): void {
    let current = dir;
    while (isSameOrInside(current, root) && path.resolve(current) !== path.resolve(root)) {
        try {
            if (fs.readdirSync(current).length > 0) {
                return;
            }
            fs.rmdirSync(current);
        } catch {
            return;
        }
        current = path.dirname(current);
    }
}

/** Folder holds nothing but `.bak` backups (left after the extension removed a team skill). */
function onlyBackups(dir: string): boolean {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return true;
    }
    return entries.every((entry) =>
        entry.isDirectory()
            ? onlyBackups(path.join(dir, entry.name))
            : entry.isFile() && entry.name.endsWith(BACKUP_SUFFIX)
    );
}

/**
 * Write the built-in skills with the active team skills applied, remove team files
 * that are no longer used, and update the sync record.
 *
 * Team files are never written or removed through symbolic links or junctions, and
 * folders the extension did not create are never taken over.
 */
export function syncSkillsFolder(input: SkillSyncInput): SkillSyncResult {
    const { skillsDir, builtIns, versionTag } = input;
    fs.mkdirSync(skillsDir, { recursive: true });
    const previous = readSyncRecord(skillsDir);
    const recorded = previous?.files ?? {};
    const written: string[] = [];
    const removed: string[] = [];
    const backedUp: string[] = [];

    const absolute = (rel: string): string => {
        const file = path.join(skillsDir, ...rel.split('/'));
        if (!isSameOrInside(file, skillsDir)) {
            throw new Error(`Refusing to write outside the skills folder: ${rel}`);
        }
        return file;
    };

    /** Whether any existing part of `rel` below the skills folder is a symbolic link or junction. */
    const throughLink = (rel: string): boolean => {
        let current = skillsDir;
        for (const part of rel.split('/')) {
            current = path.join(current, part);
            try {
                if (fs.lstatSync(current).isSymbolicLink()) {
                    return true;
                }
            } catch {
                return false;
            }
        }
        return false;
    };

    /** An existing file is ours and unedited when it matches what was recorded or a provisioned built-in. */
    const isUnedited = (rel: string, existing: Buffer, plain?: string): boolean => {
        const recordedHash = recorded[rel];
        if (recordedHash) {
            return contentHash(rel, existing) === recordedHash;
        }
        if (plain === undefined) {
            return false;
        }
        const text = existing.toString('utf-8').replace(/\r\n/g, '\n');
        if (text === plain.replace(/\r\n/g, '\n')) {
            return true;
        }
        const tag = /<!-- skills v[^>]*-->/.exec(text)?.[0];
        return tag !== undefined && tag !== versionTag;
    };

    /** Write a team-related file; existing files the extension did not write are backed up first. */
    const writeIfChanged = (rel: string, data: Buffer, plain?: string): void => {
        const file = absolute(rel);
        if (throughLink(rel)) {
            return;
        }
        const existing = readIfExists(file);
        if (existing && contentHash(rel, existing) === contentHash(rel, data)) {
            return;
        }
        if (existing && !isUnedited(rel, existing, plain)) {
            fs.writeFileSync(file + BACKUP_SUFFIX, existing);
            backedUp.push(rel);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
        written.push(rel);
    };

    /** Previous rule for built-in skills: write only when missing or from another version. */
    const writeBuiltIn = (skill: BuiltInSkill) => {
        const file = absolute(`${skill.name}/${SKILL_FILE}`);
        const existing = readIfExists(file);
        if (existing && existing.toString('utf-8').includes(versionTag)) {
            return;
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, skill.content, 'utf-8');
        written.push(`${skill.name}/${SKILL_FILE}`);
    };

    const previouslyComposed = new Set(
        (previous?.skills ?? [])
            .filter((skill) => skill.role === 'override' || skill.role === 'replace')
            .map((skill) => skill.name)
    );

    if (input.keepPrevious && previous) {
        for (const skill of builtIns) {
            if (!previouslyComposed.has(skill.name)) {
                writeBuiltIn(skill);
            }
        }
        return {
            applied: previous.skills,
            blocked: [],
            written,
            removed,
            backedUp,
            fingerprint: previous.fingerprint,
            teamChanged: false,
        };
    }

    const active = input.team.filter((item) => item.status === 'active');
    const overrides = new Map<string, ResolvedSkill>();
    for (const item of active) {
        if (item.target && (item.role === 'override' || item.role === 'replace')) {
            overrides.set(item.target, item);
        }
    }
    const desired = new Map<string, string>();
    const applied: AppliedTeamSkill[] = [];
    const blocked: { name: string; reason: string }[] = [];
    const linkReason = (folder: string) =>
        `.github/skills/${folder} is a link; the extension doesn't write through links.`;

    /** The team skill's files; undefined when one of them would be written through a link. */
    const teamFiles = (team: ResolvedSkill, folder: string, skillFile: Buffer) => {
        const files = [{ rel: `${folder}/${SKILL_FILE}`, data: skillFile }];
        for (const extra of team.skill.extraFiles) {
            const data = readIfExists(path.join(team.skill.dir, ...extra.split('/')));
            if (data) {
                files.push({ rel: `${folder}/${extra}`, data });
            }
        }
        return files.some((file) => throughLink(file.rel)) ? undefined : files;
    };

    for (const builtIn of builtIns) {
        const team = overrides.get(builtIn.name);
        if (team) {
            const source = input.sourceLabel(team);
            const composed =
                team.role === 'replace'
                    ? composeReplace(builtIn, team, source)
                    : composeOverride(builtIn, team, source);
            const files = teamFiles(team, builtIn.name, Buffer.from(composed, 'utf-8'));
            if (files) {
                for (const file of files) {
                    writeIfChanged(file.rel, file.data, builtIn.content);
                    desired.set(file.rel, contentHash(file.rel, file.data));
                }
                applied.push({
                    name: builtIn.name,
                    role: team.role as 'override' | 'replace',
                    teamSkill: team.name,
                    stages: [],
                    description: team.skill.header.description ?? '',
                });
                continue;
            }
            blocked.push({ name: team.name, reason: linkReason(builtIn.name) });
        }
        const rel = `${builtIn.name}/${SKILL_FILE}`;
        if (previouslyComposed.has(builtIn.name) && !throughLink(rel)) {
            // Team skill removed: restore the built-in skill
            writeIfChanged(rel, Buffer.from(builtIn.content, 'utf-8'), builtIn.content);
        } else {
            writeBuiltIn(builtIn);
        }
    }

    const builtInNames = new Set(builtIns.map((skill) => skill.name));
    const managedFolders = new Set([
        ...(previous?.skills ?? []).map((skill) => skill.name),
        ...Object.keys(recorded).map((rel) => rel.split('/')[0]),
    ]);
    for (const team of active) {
        if (team.role !== 'add' && team.role !== 'global') {
            continue;
        }
        const folder = team.name;
        if (throughLink(folder)) {
            blocked.push({ name: team.name, reason: linkReason(folder) });
            continue;
        }
        if (
            !managedFolders.has(folder) &&
            !builtInNames.has(folder) &&
            fs.existsSync(absolute(folder)) &&
            !onlyBackups(absolute(folder))
        ) {
            blocked.push({
                name: team.name,
                reason: `.github/skills already has a "${folder}" skill the extension didn't create. Remove or rename it, then re-sync.`,
            });
            continue;
        }
        const skillFile =
            readIfExists(team.skill.skillFile) ?? Buffer.from(team.skill.content, 'utf-8');
        const files = teamFiles(team, folder, skillFile);
        if (!files) {
            blocked.push({ name: team.name, reason: linkReason(folder) });
            continue;
        }
        for (const file of files) {
            writeIfChanged(file.rel, file.data);
            desired.set(file.rel, contentHash(file.rel, file.data));
        }
        applied.push({
            name: folder,
            role: team.role,
            teamSkill: team.name,
            stages: team.stages,
            description: team.skill.header.description ?? '',
        });
    }

    // Remove files of team skills that are no longer used (never through links)
    for (const rel of Object.keys(recorded)) {
        const folder = rel.split('/')[0];
        if (
            desired.has(rel) ||
            (builtInNames.has(folder) && rel === `${folder}/${SKILL_FILE}`) ||
            throughLink(rel)
        ) {
            continue;
        }
        const file = absolute(rel);
        const existing = readIfExists(file);
        if (!existing) {
            continue;
        }
        if (contentHash(rel, existing) === recorded[rel]) {
            fs.unlinkSync(file);
        } else {
            fs.renameSync(file, file + BACKUP_SUFFIX);
            backedUp.push(rel);
        }
        removed.push(rel);
        pruneEmptyFolders(path.dirname(file), skillsDir);
    }

    applied.sort((a, b) => a.name.localeCompare(b.name));
    const files = Object.fromEntries([...desired.entries()].sort(([a], [b]) => a.localeCompare(b)));
    const fingerprint = applied.length > 0 ? fingerprintOf(applied, files) : EMPTY_FINGERPRINT;
    const recordFile = path.join(skillsDir, SYNC_RECORD_FILE);
    if (applied.length > 0) {
        const record: SyncRecord = { version: 1, fingerprint, skills: applied, files };
        const text = `${JSON.stringify(record, null, 2)}\n`;
        if (readIfExists(recordFile)?.toString('utf-8') !== text) {
            fs.writeFileSync(recordFile, text, 'utf-8');
        }
    } else if (fs.existsSync(recordFile)) {
        fs.unlinkSync(recordFile);
    }

    return {
        applied,
        blocked,
        written,
        removed,
        backedUp,
        fingerprint,
        teamChanged: fingerprint !== (previous?.fingerprint || EMPTY_FINGERPRINT),
    };
}
