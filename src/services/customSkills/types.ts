/**
 * Custom Skills — shared types
 *
 * A team selects a folder of its own Agent Skills. Each skill is copied into the
 * workspace's `.github/skills` folder (where Copilot discovers project skills) and
 * used ahead of the built-in migration skills according to its role.
 *
 * @module services/customSkills/types
 */

/** How a team skill is used. */
export type CustomSkillRole = 'override' | 'replace' | 'add' | 'global' | 'ignore';

export const CUSTOM_SKILL_ROLES: readonly CustomSkillRole[] = [
    'override',
    'replace',
    'add',
    'global',
    'ignore',
];

/** Migration steps a team skill can be required for. */
export type SkillStage = 'analyse' | 'plan' | 'create' | 'execute';

export const SKILL_STAGES: readonly SkillStage[] = ['analyse', 'plan', 'create', 'execute'];

export const SKILL_STAGE_LABELS: Readonly<Record<SkillStage, string>> = {
    analyse: 'Analyse',
    plan: 'Plan',
    create: 'Create',
    execute: 'Execute',
};

/** Fields read from a team skill's `SKILL.md` header. */
export interface SkillHeader {
    readonly name?: string;
    readonly description?: string;
    /** `migration-role` */
    readonly role?: string;
    /** `migration-target`: built-in skill to override or replace */
    readonly target?: string;
    /** `migration-stages` */
    readonly stages?: readonly string[];
    /** `migration-platforms` */
    readonly platforms?: readonly string[];
}

/** A skill folder found in the custom skills folder. */
export interface ScannedSkill {
    /** Folder name inside the custom skills folder */
    readonly folderName: string;
    /** Absolute path of the skill folder */
    readonly dir: string;
    /** Absolute path of its `SKILL.md` */
    readonly skillFile: string;
    readonly header: SkillHeader;
    /** Raw `SKILL.md` content */
    readonly content: string;
    /** `SKILL.md` content after the YAML header */
    readonly body: string;
    /** Other files of the skill, relative to its folder (forward slashes) */
    readonly extraFiles: readonly string[];
    /** Extra files Copilot could run (scripts and executables) */
    readonly scripts: readonly string[];
    /** Size of `SKILL.md` in bytes */
    readonly skillFileBytes: number;
    /** Size of all files in bytes */
    readonly totalBytes: number;
    /** Reasons the skill cannot be used; empty when valid */
    readonly problems: readonly string[];
}

/** Per-skill entry of the optional `migration-skills.json` team file. */
export interface TeamFileEntry {
    readonly role?: string;
    readonly target?: string;
    readonly stages?: readonly string[];
    readonly platforms?: readonly string[];
}

/** Parsed `migration-skills.json`. */
export interface TeamFile {
    /** Platforms all skills apply to unless an entry says otherwise */
    readonly platforms?: readonly string[];
    readonly skills: Readonly<Record<string, TeamFileEntry>>;
    readonly problems: readonly string[];
}

/** Result of scanning the selected custom skills folder. */
export interface ScanResult {
    /** Selected folder (absolute) */
    readonly folder: string;
    readonly exists: boolean;
    /** Folders that were searched for skill folders */
    readonly roots: readonly string[];
    readonly skills: readonly ScannedSkill[];
    readonly teamFile?: TeamFile;
    /** Folder-level problems (not found, no skills, unreadable team file) */
    readonly problems: readonly string[];
}

/** A role chosen by the user with Change Role… (setting `customSkills.roles`). */
export interface RoleSetting {
    readonly role?: string;
    readonly target?: string;
    readonly stages?: readonly string[];
}

/** Where a skill's role came from. */
export type RoleSource = 'settings' | 'team-file' | 'skill-header' | 'name-match' | 'default';

/** Why a valid skill is not written to the workspace. */
export type SkillStatus = 'active' | 'ignored' | 'skipped' | 'invalid';

/** A team skill with its resolved role. */
export interface ResolvedSkill {
    readonly skill: ScannedSkill;
    /** Skill name (header `name`, or folder name when the header is unusable) */
    readonly name: string;
    readonly role: CustomSkillRole;
    /** Built-in skill overridden or replaced */
    readonly target?: string;
    /** Steps an added skill is required for (all steps for global skills) */
    readonly stages: readonly SkillStage[];
    readonly source: RoleSource;
    readonly status: SkillStatus;
    /** Why the skill is skipped or invalid */
    readonly reason?: string;
    /** Informational remarks (renamed folder, large skill, fallbacks) */
    readonly notes: readonly string[];
}

/** A built-in skill as provisioned by the extension. */
export interface BuiltInSkill {
    readonly name: string;
    /** Full `SKILL.md` content, including its header and version tag */
    readonly content: string;
}

/** Team skill entry stored in the sync record and used for agent and prompt guidance. */
export interface AppliedTeamSkill {
    /** Folder name in `.github/skills` */
    readonly name: string;
    readonly role: Exclude<CustomSkillRole, 'ignore'>;
    /** Team skill name (differs from `name` for overrides of another built-in) */
    readonly teamSkill: string;
    readonly stages: readonly SkillStage[];
    readonly description: string;
}
