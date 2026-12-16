/**
 * Custom Skill Scanner
 *
 * Reads a team's custom skills folder: finds skill folders, parses each `SKILL.md`
 * header, validates it against the Agent Skills rules Copilot applies, lists extra
 * files and scripts, and reads the optional `migration-skills.json` team file.
 *
 * Pure Node code (no VS Code API) so it can be unit-tested.
 *
 * @module services/customSkills/CustomSkillScanner
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ScanResult, ScannedSkill, SkillHeader, TeamFile, TeamFileEntry } from './types';

export const SKILL_FILE = 'SKILL.md';
export const TEAM_FILE = 'migration-skills.json';
export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_DESCRIPTION_LENGTH = 1024;

/** Copying stops for skill folders larger than this (they are reported instead). */
const MAX_SKILL_FILES = 500;
const MAX_SKILL_BYTES = 20 * 1024 * 1024;

/** Skill roots inside a repository, in precedence order. */
const NESTED_SKILL_ROOTS = ['.github/skills', '.claude/skills', '.agents/skills'];

/** Files Copilot could run from a skill folder. */
const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
    '.ps1',
    '.psm1',
    '.psd1',
    '.sh',
    '.bash',
    '.zsh',
    '.fish',
    '.bat',
    '.cmd',
    '.vbs',
    '.py',
    '.js',
    '.mjs',
    '.cjs',
    '.ts',
    '.rb',
    '.pl',
    '.php',
    '.exe',
    '.dll',
    '.jar',
    '.msi',
    '.com',
]);

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidSkillName(name: string): boolean {
    return name.length <= MAX_SKILL_NAME_LENGTH && SKILL_NAME_PATTERN.test(name);
}

// ─── SKILL.md header ─────────────────────────────────────────────────────────

/** Split a Markdown file into its YAML header and body. */
export function splitFrontmatter(content: string): { yaml?: string; body: string } {
    const text = content.replace(/^\uFEFF/, '');
    const match = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
    if (!match) {
        return { body: text };
    }
    return { yaml: match[1] ?? '', body: text.slice(match[0].length) };
}

function unquote(value: string): string {
    const text = value.trim();
    if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
        try {
            return JSON.parse(text) as string;
        } catch {
            return text.slice(1, -1);
        }
    }
    if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
        return text.slice(1, -1).replace(/''/g, "'");
    }
    return text;
}

function dedent(lines: string[]): string[] {
    const indents = lines
        .filter((line) => line.trim())
        .map((line) => /^\s*/.exec(line)?.[0].length ?? 0);
    const minIndent = indents.length > 0 ? Math.min(...indents) : 0;
    return lines.map((line) => line.slice(Math.min(minIndent, line.length)));
}

function parseValue(raw: string, block: string[]): string | string[] {
    if (/^[|>][+-]?\d*$/.test(raw)) {
        const lines = dedent(block);
        if (raw.startsWith('|')) {
            return lines.join('\n').trim();
        }
        // Folded: lines join with spaces, blank lines become line breaks
        return lines
            .reduce<string[]>((parts, line) => {
                if (!line.trim()) {
                    parts.push('\n');
                } else if (parts.length > 0 && parts[parts.length - 1] !== '\n') {
                    parts[parts.length - 1] += ` ${line.trim()}`;
                } else {
                    parts.push(line.trim());
                }
                return parts;
            }, [])
            .join('')
            .trim();
    }
    if (!raw) {
        const items = block.filter((line) => line.trim());
        if (items.length > 0 && items.every((line) => /^\s*-(\s|$)/.test(line))) {
            return items.map((line) => unquote(line.replace(/^\s*-\s?/, ''))).filter(Boolean);
        }
        return items.map((line) => line.trim()).join(' ');
    }
    if (raw.startsWith('[') && raw.endsWith(']')) {
        return raw
            .slice(1, -1)
            .split(',')
            .map((item) => unquote(item))
            .filter(Boolean);
    }
    const continued = [raw, ...block.map((line) => line.trim()).filter(Boolean)].join(' ');
    if (/^["']/.test(continued)) {
        return unquote(continued);
    }
    // Unquoted values end at a YAML comment
    return continued.replace(/\s+#.*$/, '').trim();
}

/** Parse the subset of YAML used in skill headers: scalars, block scalars and lists. */
export function parseYamlHeader(yaml: string): Record<string, string | string[]> {
    const fields: Record<string, string | string[]> = {};
    const lines = yaml.split(/\r?\n/);
    let index = 0;
    while (index < lines.length) {
        const line = lines[index];
        index += 1;
        const match = /^([A-Za-z0-9_.-]+)[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
        if (!match) {
            continue;
        }
        const block: string[] = [];
        while (index < lines.length && (!lines[index].trim() || /^\s/.test(lines[index]))) {
            block.push(lines[index]);
            index += 1;
        }
        while (block.length > 0 && !block[block.length - 1].trim()) {
            block.pop();
        }
        fields[match[1]] = parseValue((match[2] ?? '').trim(), block);
    }
    return fields;
}

function stringField(fields: Record<string, string | string[]>, key: string): string | undefined {
    const value = fields[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function listField(fields: Record<string, string | string[]>, key: string): string[] | undefined {
    const value = fields[key];
    const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    const cleaned = items.map((item) => item.trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : undefined;
}

/** Read the fields the migration uses from a `SKILL.md`. */
export function parseSkillMarkdown(content: string): {
    hasHeader: boolean;
    header: SkillHeader;
    body: string;
} {
    const { yaml, body } = splitFrontmatter(content);
    if (yaml === undefined) {
        return { hasHeader: false, header: {}, body };
    }
    const fields = parseYamlHeader(yaml);
    return {
        hasHeader: true,
        header: {
            name: stringField(fields, 'name'),
            description: stringField(fields, 'description'),
            role: stringField(fields, 'migration-role'),
            target: stringField(fields, 'migration-target'),
            stages: listField(fields, 'migration-stages'),
            platforms: listField(fields, 'migration-platforms'),
        },
        body,
    };
}

/** Problems that stop Copilot from loading a skill. */
export function validateSkillHeader(hasHeader: boolean, header: SkillHeader): string[] {
    if (!hasHeader) {
        return ['SKILL.md has no header. Start it with --- name: … description: … ---.'];
    }
    const problems: string[] = [];
    if (!header.name) {
        problems.push('The SKILL.md header has no name.');
    } else if (!isValidSkillName(header.name)) {
        problems.push(
            `Invalid name "${header.name}": use lowercase letters, numbers and single hyphens (at most ${MAX_SKILL_NAME_LENGTH} characters).`
        );
    }
    if (!header.description) {
        problems.push('The SKILL.md header has no description.');
    } else if (header.description.length > MAX_DESCRIPTION_LENGTH) {
        problems.push(
            `The description has ${header.description.length} characters; the limit is ${MAX_DESCRIPTION_LENGTH.toLocaleString('en-US')}.`
        );
    }
    return problems;
}

// ─── Folder layout ───────────────────────────────────────────────────────────

function isDirectory(target: string): boolean {
    try {
        return fs.statSync(target).isDirectory();
    } catch {
        return false;
    }
}

function samePath(a: string): string {
    const resolved = path.resolve(a);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when `target` is `folder` or inside it (by path text). */
export function isSameOrInside(target: string, folder: string): boolean {
    const child = samePath(target);
    const parent = samePath(folder);
    return (
        child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep)
    );
}

/** Path with symbolic links and junctions resolved (the path itself when it does not exist). */
export function realPath(target: string): string {
    try {
        return fs.realpathSync.native(target);
    } catch {
        return path.resolve(target);
    }
}

/** Like `isSameOrInside`, but also true when links or junctions lead into `folder`. */
export function isSameOrInsideReal(target: string, folder: string): boolean {
    return isSameOrInside(target, folder) || isSameOrInside(realPath(target), realPath(folder));
}

function findSkillFile(dir: string): string | undefined {
    try {
        const entry = fs
            .readdirSync(dir, { withFileTypes: true })
            .find((item) => item.isFile() && item.name.toLowerCase() === SKILL_FILE.toLowerCase());
        return entry ? path.join(dir, entry.name) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Folders that hold skill folders. A folder with a `SKILL.md` is a single skill; a
 * repository root uses its `.github/skills`, `.claude/skills` or `.agents/skills`.
 * `exclude` holds folders the extension writes to, which are never read as team skills.
 */
export function findSkillRoots(
    selected: string,
    exclude: readonly string[] = []
): { single: boolean; roots: string[] } {
    const excluded = (dir: string) => exclude.some((folder) => isSameOrInsideReal(dir, folder));
    if (excluded(selected)) {
        return { single: false, roots: [] };
    }
    if (findSkillFile(selected)) {
        return { single: true, roots: [selected] };
    }
    const nested = NESTED_SKILL_ROOTS.map((root) => path.join(selected, ...root.split('/'))).filter(
        (root) => isDirectory(root) && !excluded(root)
    );
    return { single: false, roots: nested.length > 0 ? nested : [selected] };
}

interface FileListing {
    files: string[];
    totalBytes: number;
    truncated: boolean;
}

function listFiles(dir: string): FileListing {
    const listing: FileListing = { files: [], totalBytes: 0, truncated: false };
    const walk = (current: string, relative: string): void => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (listing.truncated) {
                return;
            }
            // Hidden files, symbolic links and dependency folders are never copied
            if (
                entry.name.startsWith('.') ||
                entry.isSymbolicLink() ||
                entry.name === 'node_modules'
            ) {
                continue;
            }
            const full = path.join(current, entry.name);
            const rel = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                walk(full, rel);
            } else if (entry.isFile()) {
                listing.files.push(rel);
                try {
                    listing.totalBytes += fs.statSync(full).size;
                } catch {
                    // Unreadable files are reported when copied
                }
                if (
                    listing.files.length > MAX_SKILL_FILES ||
                    listing.totalBytes > MAX_SKILL_BYTES
                ) {
                    listing.truncated = true;
                }
            }
        }
    };
    walk(dir, '');
    return listing;
}

/** Folder names whose files are always treated as scripts, whatever their extension. */
const SCRIPT_FOLDERS: ReadonlySet<string> = new Set(['scripts', 'bin']);

function hasShebang(full: string): boolean {
    let fd: number | undefined;
    try {
        fd = fs.openSync(full, 'r');
        const buffer = Buffer.alloc(2);
        const read = fs.readSync(fd, buffer, 0, 2, 0);
        return read === 2 && buffer.toString('latin1') === '#!';
    } catch {
        return false;
    } finally {
        if (fd !== undefined) {
            try {
                fs.closeSync(fd);
            } catch {
                // Ignore close failures
            }
        }
    }
}

/**
 * A file counts as a script when its extension is runnable, it sits in a scripts
 * folder, it starts with a shebang, or it has an executable bit set.
 */
function isScriptFile(dir: string, file: string): boolean {
    if (SCRIPT_EXTENSIONS.has(path.extname(file).toLowerCase())) {
        return true;
    }
    if (
        file
            .split('/')
            .slice(0, -1)
            .some((part) => SCRIPT_FOLDERS.has(part.toLowerCase()))
    ) {
        return true;
    }
    const full = path.join(dir, ...file.split('/'));
    if (process.platform !== 'win32') {
        try {
            if ((fs.statSync(full).mode & 0o111) !== 0) {
                return true;
            }
        } catch {
            // Fall through to the shebang check
        }
    }
    return hasShebang(full);
}

function scanSkill(dir: string, skillFile: string): ScannedSkill {
    const folderName = path.basename(dir);
    let content = '';
    const problems: string[] = [];
    try {
        content = fs.readFileSync(skillFile, 'utf-8');
    } catch (error) {
        problems.push(
            `Cannot read SKILL.md: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    const parsed = parseSkillMarkdown(content);
    if (problems.length === 0) {
        problems.push(...validateSkillHeader(parsed.hasHeader, parsed.header));
    }
    const listing = listFiles(dir);
    if (listing.truncated) {
        problems.push(
            `The skill folder is too large to copy (more than ${MAX_SKILL_FILES} files or ${MAX_SKILL_BYTES / 1024 / 1024} MB).`
        );
    }
    const skillFileName = path.basename(skillFile);
    const extraFiles = listing.files.filter((file) => file !== skillFileName);
    return {
        folderName,
        dir,
        skillFile,
        header: parsed.header,
        content,
        body: parsed.body,
        extraFiles,
        scripts: extraFiles.filter((file) => isScriptFile(dir, file)),
        skillFileBytes: Buffer.byteLength(content, 'utf-8'),
        totalBytes: listing.totalBytes,
        problems,
    };
}

/** Name a skill is known by: its header name, or its folder name when the header is unusable. */
export function skillName(skill: ScannedSkill): string {
    const name = skill.header.name;
    return name && isValidSkillName(name) ? name : skill.folderName;
}

// ─── Team file ───────────────────────────────────────────────────────────────

function stringList(value: unknown): string[] | undefined {
    if (typeof value === 'string') {
        const items = value
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean);
        return items.length > 0 ? items : undefined;
    }
    if (Array.isArray(value)) {
        const items = value
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean);
        return items.length > 0 ? items : undefined;
    }
    return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse `migration-skills.json` text. */
export function parseTeamFile(text: string): TeamFile {
    let data: unknown;
    try {
        data = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
        return {
            skills: {},
            problems: [
                `${TEAM_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
            ],
        };
    }
    if (!isRecord(data)) {
        return { skills: {}, problems: [`${TEAM_FILE} must contain a JSON object.`] };
    }
    const problems: string[] = [];
    const skills: Record<string, TeamFileEntry> = {};
    if (data.skills !== undefined && !isRecord(data.skills)) {
        problems.push(`"skills" in ${TEAM_FILE} must be an object keyed by skill name.`);
    }
    for (const [name, value] of Object.entries(isRecord(data.skills) ? data.skills : {})) {
        if (!isRecord(value)) {
            problems.push(`Entry "${name}" in ${TEAM_FILE} must be an object.`);
            continue;
        }
        skills[name] = {
            role: typeof value.role === 'string' ? value.role.trim() : undefined,
            target: typeof value.target === 'string' ? value.target.trim() : undefined,
            stages: stringList(value.stages),
            platforms: stringList(value.platforms),
        };
    }
    return { platforms: stringList(data.platforms), skills, problems };
}

function readTeamFile(folder: string): TeamFile | undefined {
    const file = path.join(folder, TEAM_FILE);
    if (!fs.existsSync(file)) {
        return undefined;
    }
    try {
        return parseTeamFile(fs.readFileSync(file, 'utf-8'));
    } catch (error) {
        return {
            skills: {},
            problems: [
                `Cannot read ${TEAM_FILE}: ${error instanceof Error ? error.message : String(error)}`,
            ],
        };
    }
}

// ─── Scan ────────────────────────────────────────────────────────────────────

/**
 * Scan a custom skills folder. `exclude` lists folders the extension writes skills to
 * (the workspace's `.github/skills`), which are never read as team skills.
 */
export function scanCustomSkillsFolder(
    selected: string,
    exclude: readonly string[] = []
): ScanResult {
    const folder = path.resolve(selected);
    if (!isDirectory(folder)) {
        return {
            folder,
            exists: false,
            roots: [],
            skills: [],
            problems: [`Folder not found: ${folder}`],
        };
    }

    const { single, roots } = findSkillRoots(folder, exclude);
    if (roots.length === 0) {
        return {
            folder,
            exists: true,
            roots,
            skills: [],
            problems: [
                'This is the folder the extension writes skills to. Choose the folder where your team keeps its skills.',
            ],
        };
    }

    const candidates: { dir: string; skillFile: string }[] = [];
    if (single) {
        const skillFile = findSkillFile(folder);
        if (skillFile) {
            candidates.push({ dir: folder, skillFile });
        }
    } else {
        for (const root of roots) {
            let entries: fs.Dirent[] = [];
            try {
                entries = fs.readdirSync(root, { withFileTypes: true });
            } catch {
                continue;
            }
            for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
                if (entry.name.startsWith('.')) {
                    continue;
                }
                const dir = path.join(root, entry.name);
                // Linked skill folders are read (never written); they must not lead into the destination
                if (
                    !(entry.isDirectory() || (entry.isSymbolicLink() && isDirectory(dir))) ||
                    exclude.some((excludedFolder) => isSameOrInsideReal(dir, excludedFolder))
                ) {
                    continue;
                }
                const skillFile = findSkillFile(dir);
                if (skillFile) {
                    candidates.push({ dir, skillFile });
                }
            }
        }
    }

    // The first skill with a name wins; later duplicates (for example in another root) are reported
    const seen = new Map<string, ScannedSkill>();
    const skills = candidates.map(({ dir, skillFile }) => {
        const skill = scanSkill(dir, skillFile);
        const name = skillName(skill);
        const first = seen.get(name);
        if (first) {
            return {
                ...skill,
                problems: [
                    ...skill.problems,
                    `Another skill named "${name}" was found first (${path.relative(folder, first.dir) || first.dir}).`,
                ],
            };
        }
        seen.set(name, skill);
        return skill;
    });

    return {
        folder,
        exists: true,
        roots,
        skills,
        teamFile: readTeamFile(folder),
        problems:
            skills.length === 0
                ? ['No skills found. Each skill needs its own folder with a SKILL.md file.']
                : [],
    };
}
