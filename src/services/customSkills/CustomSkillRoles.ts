/**
 * Custom Skill Roles
 *
 * Decides how each team skill is used. Roles come from, in order: the user's choice
 * (setting `customSkills.roles`, set with Change Role…), the team file
 * `migration-skills.json`, the skill's own header (`migration-role`,
 * `migration-target`, `migration-stages`), then defaults: Override when the skill is
 * named after a built-in skill, otherwise Add with steps suggested from its description.
 *
 * Pure code (no VS Code API) so it can be unit-tested.
 *
 * @module services/customSkills/CustomSkillRoles
 */

import { skillName } from './CustomSkillScanner';
import {
    CUSTOM_SKILL_ROLES,
    SKILL_STAGES,
    SKILL_STAGE_LABELS,
    type CustomSkillRole,
    type ResolvedSkill,
    type RoleSetting,
    type RoleSource,
    type ScanResult,
    type ScannedSkill,
    type SkillStage,
} from './types';

export interface ResolveOptions {
    /** Names of the built-in skills the extension provisions */
    readonly builtInNames: ReadonlySet<string>;
    /** Roles chosen with Change Role…, by skill name */
    readonly settings?: Readonly<Record<string, RoleSetting>>;
    /** Current source platform: biztalk, mulesoft or tibco */
    readonly platform: string;
    /** Skills with scripts are only copied into trusted workspaces */
    readonly trusted: boolean;
    /** Whether the user approved copying a skill's scripts */
    readonly scriptsApproved: (skill: ScannedSkill) => boolean;
}

/** Skills larger than this get a note, because Copilot reads all of them. */
export const LARGE_SKILL_BYTES = 64 * 1024;

const SOURCE_LABELS: Readonly<Record<RoleSource, string>> = {
    settings: 'your choice (Change Role…)',
    'team-file': 'migration-skills.json',
    'skill-header': 'the skill header',
    'name-match': 'the skill name, which matches a built-in skill',
    default: 'the default for new skills',
};

export function roleSourceLabel(source: RoleSource): string {
    return SOURCE_LABELS[source];
}

const STAGE_HINTS: Readonly<Record<SkillStage, RegExp>> = {
    analyse:
        /\b(analy[sz]\w*|assess\w*|discover\w*|source design|logical groups?|flow groups?|inventory|decompil\w*)\b/i,
    plan: /\b(plan\w*|architect\w*|design\w*|decisions?|target platform|hosting)\b/i,
    create: /\b(task plans?|conversion tasks?|task lists?|tasks?)\b/i,
    execute:
        /\b(generat\w*|implement\w*|code|coding|workflow\.json|workflows?|connections?|maps?|mappings?|schemas?|functions?|tests?|testing|deploy\w*|bicep|scaffold\w*|convert\w*|naming)\b/i,
};

/** Steps a skill likely applies to, from its description; all steps when nothing matches. */
export function suggestStages(description: string | undefined): SkillStage[] {
    const text = description ?? '';
    const matched = SKILL_STAGES.filter((stage) => STAGE_HINTS[stage].test(text));
    return matched.length > 0 ? matched : [...SKILL_STAGES];
}

export function parseRole(value: string | undefined): CustomSkillRole | undefined {
    const role = value?.trim().toLowerCase();
    if (role === 'global-standard' || role === 'standard') {
        return 'global';
    }
    return CUSTOM_SKILL_ROLES.find((candidate) => candidate === role);
}

const STAGE_ALIASES: Readonly<Record<string, SkillStage>> = {
    analyse: 'analyse',
    analyze: 'analyse',
    analysis: 'analyse',
    discovery: 'analyse',
    plan: 'plan',
    planning: 'plan',
    create: 'create',
    conversion: 'create',
    tasks: 'create',
    execute: 'execute',
    execution: 'execute',
    convert: 'execute',
};

export function parseStages(values: readonly string[] | undefined): {
    stages: SkillStage[];
    unknown: string[];
} {
    const stages: SkillStage[] = [];
    const unknown: string[] = [];
    for (const value of values ?? []) {
        const key = value.trim().toLowerCase();
        if (key === 'all' || key === '*') {
            return { stages: [...SKILL_STAGES], unknown };
        }
        const stage = STAGE_ALIASES[key];
        if (stage) {
            if (!stages.includes(stage)) {
                stages.push(stage);
            }
        } else if (key) {
            unknown.push(value.trim());
        }
    }
    return { stages: SKILL_STAGES.filter((stage) => stages.includes(stage)), unknown };
}

export function formatStages(stages: readonly SkillStage[]): string {
    return stages.length === SKILL_STAGES.length
        ? 'all steps'
        : stages.map((stage) => SKILL_STAGE_LABELS[stage]).join(', ');
}

function kilobytes(bytes: number): string {
    return `${Math.round(bytes / 1024)} KB`;
}

interface Layer {
    readonly source: RoleSource;
    readonly role?: string;
    readonly target?: string;
    readonly stages?: readonly string[];
}

function resolveOne(scan: ScanResult, skill: ScannedSkill, options: ResolveOptions): ResolvedSkill {
    const name = skillName(skill);
    if (skill.problems.length > 0) {
        return {
            skill,
            name,
            role: 'ignore',
            stages: [],
            source: 'default',
            status: 'invalid',
            reason: skill.problems[0],
            notes: skill.problems.slice(1),
        };
    }

    const notes: string[] = [];
    const teamEntry = scan.teamFile?.skills[name];
    const layers: Layer[] = [
        { source: 'settings', ...options.settings?.[name] },
        { source: 'team-file', ...teamEntry },
        {
            source: 'skill-header',
            role: skill.header.role,
            target: skill.header.target,
            stages: skill.header.stages,
        },
    ];

    let role: CustomSkillRole | undefined;
    let source: RoleSource = 'default';
    for (const layer of layers) {
        if (!layer.role) {
            continue;
        }
        const parsed = parseRole(layer.role);
        if (parsed) {
            role = parsed;
            source = layer.source;
            break;
        }
        notes.push(`Unknown role "${layer.role}" in ${roleSourceLabel(layer.source)} was ignored.`);
    }
    const targetLayer = layers.find((layer) => layer.target?.trim());
    let target = targetLayer?.target?.trim();
    const stagesLayer = layers.find((layer) => (layer.stages?.length ?? 0) > 0);

    if (!role) {
        if (options.builtInNames.has(name)) {
            role = 'override';
            source = 'name-match';
        } else if (target && options.builtInNames.has(target)) {
            role = 'override';
            source = targetLayer?.source ?? 'default';
        } else {
            role = 'add';
            source = 'default';
        }
    }

    if (role === 'override' || role === 'replace') {
        const builtIn = target ?? (options.builtInNames.has(name) ? name : undefined);
        if (builtIn && options.builtInNames.has(builtIn)) {
            target = builtIn;
        } else {
            notes.push(
                builtIn
                    ? `"${builtIn}" is not a built-in skill, so this skill is added instead.`
                    : `No built-in skill is named "${name}", so this skill is added instead. Set a target to ${role} a built-in skill.`
            );
            role = 'add';
            target = undefined;
        }
    } else {
        target = undefined;
    }

    let stages: SkillStage[] = [];
    if (role === 'add') {
        const parsed = parseStages(stagesLayer?.stages);
        if (parsed.unknown.length > 0) {
            notes.push(`Unknown steps ignored: ${parsed.unknown.join(', ')}.`);
        }
        stages = parsed.stages.length > 0 ? parsed.stages : suggestStages(skill.header.description);
    } else if (role === 'global') {
        stages = [...SKILL_STAGES];
    }

    const base = { skill, name, role, target, stages, source };
    if (role === 'ignore') {
        return { ...base, status: 'ignored', notes };
    }
    if ((role === 'add' || role === 'global') && options.builtInNames.has(name)) {
        return {
            ...base,
            status: 'skipped',
            reason: `Its name matches the built-in skill "${name}". Use Override or Replace, or rename the skill.`,
            notes,
        };
    }

    const platforms = teamEntry?.platforms ?? skill.header.platforms ?? scan.teamFile?.platforms;
    if (
        platforms &&
        !platforms.some((platform) => platform.trim().toLowerCase() === options.platform)
    ) {
        return {
            ...base,
            status: 'skipped',
            reason: `Only for ${platforms.join(', ')}; this migration is ${options.platform}.`,
            notes,
        };
    }

    if (skill.scripts.length > 0) {
        const count = `${skill.scripts.length} script${skill.scripts.length === 1 ? '' : 's'}`;
        if (!options.trusted) {
            return {
                ...base,
                status: 'skipped',
                reason: `Contains ${count}; skills with scripts are only copied into trusted workspaces.`,
                notes,
            };
        }
        if (!options.scriptsApproved(skill)) {
            return {
                ...base,
                status: 'skipped',
                reason: `Contains ${count} you haven't approved. Use Re-sync to review them.`,
                notes,
            };
        }
    }

    if ((role === 'add' || role === 'global') && skill.folderName !== name) {
        notes.push(`Copied as "${name}" (its folder is "${skill.folderName}").`);
    }
    if (skill.skillFileBytes > LARGE_SKILL_BYTES) {
        notes.push(`Large skill (${kilobytes(skill.skillFileBytes)}): Copilot reads all of it.`);
    }
    return { ...base, status: 'active', notes };
}

/** Resolve the role of every scanned skill. Results are sorted by name. */
export function resolveCustomSkills(scan: ScanResult, options: ResolveOptions): ResolvedSkill[] {
    const resolved = scan.skills
        .map((skill) => resolveOne(scan, skill, options))
        .sort((a, b) => a.name.localeCompare(b.name) || a.skill.dir.localeCompare(b.skill.dir));

    // Only one team skill can override or replace a built-in skill
    const claimed = new Map<string, ResolvedSkill>();
    return resolved.map((item) => {
        if (item.status !== 'active' || !item.target) {
            return item;
        }
        const first = claimed.get(item.target);
        if (!first) {
            claimed.set(item.target, item);
            return item;
        }
        return {
            ...item,
            status: 'skipped',
            reason: `"${first.name}" already ${first.role === 'replace' ? 'replaces' : 'overrides'} the built-in skill "${item.target}".`,
        };
    });
}

/** Short description of how a skill is used, for the Custom Skills view. */
export function describeUse(item: ResolvedSkill): string {
    if (item.status === 'invalid') {
        return 'invalid';
    }
    if (item.status === 'skipped') {
        return 'skipped';
    }
    switch (item.role) {
        case 'override':
            return item.target === item.name ? 'overrides built-in' : `overrides ${item.target}`;
        case 'replace':
            return item.target === item.name ? 'replaces built-in' : `replaces ${item.target}`;
        case 'add':
            return `added · ${formatStages(item.stages)}`;
        case 'global':
            return 'global · all steps';
        default:
            return 'ignored';
    }
}
