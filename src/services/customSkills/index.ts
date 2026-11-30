/**
 * Custom Skills — team skills used in place of the built-in migration skills.
 *
 * @module services/customSkills
 */

export * from './types';
export {
    isSameOrInsideReal,
    isValidSkillName,
    parseSkillMarkdown,
    parseTeamFile,
    scanCustomSkillsFolder,
} from './CustomSkillScanner';
export {
    describeUse,
    formatStages,
    resolveCustomSkills,
    roleSourceLabel,
    suggestStages,
} from './CustomSkillRoles';
export type { ResolveOptions } from './CustomSkillRoles';
export {
    composeOverride,
    composeReplace,
    extractProtectedSections,
    PROTECTED_SECTIONS,
} from './SkillComposer';
export { readSyncRecord, syncSkillsFolder, SYNC_RECORD_FILE } from './SkillSync';
export type { SkillSyncResult } from './SkillSync';
export {
    countRoles,
    describeCounts,
    insertAgentTeamSection,
    renderAgentTeamSection,
    teamSectionMarker,
} from './TeamSkillsGuidance';
export type { MigrationAgent } from './TeamSkillsGuidance';
