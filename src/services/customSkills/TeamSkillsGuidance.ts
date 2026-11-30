/**
 * Team Skills Guidance
 *
 * The "Team Skills" section added to each migration agent file, telling the agent which
 * team skills to read first. Precedence: protected sections the migration tools check →
 * team global standards → other team rules → built-in guidance.
 *
 * Pure code (no VS Code API) so it can be unit-tested.
 *
 * @module services/customSkills/TeamSkillsGuidance
 */

import * as crypto from 'crypto';
import type { AppliedTeamSkill, ResolvedSkill, SkillStage } from './types';

export type MigrationAgent = 'analyser' | 'planner' | 'converter';

const AGENT_STAGES: Readonly<Record<MigrationAgent, readonly SkillStage[]>> = {
    analyser: ['analyse'],
    planner: ['plan'],
    converter: ['create', 'execute'],
};

const SECTION_MARKER = /<!-- team-skills:([0-9a-f]+) -->/;
const PRECEDENCE =
    'the protected sections the migration tools check (listed in the skill) → team global standards → other team rules → built-in guidance';

function cell(text: string, max = 200): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    const short = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
    return short.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

function relevant(applied: readonly AppliedTeamSkill[], stages: readonly SkillStage[]) {
    return {
        global: applied.filter((skill) => skill.role === 'global'),
        added: applied.filter(
            (skill) => skill.role === 'add' && skill.stages.some((stage) => stages.includes(stage))
        ),
        builtIn: applied.filter((skill) => skill.role === 'override' || skill.role === 'replace'),
    };
}

function builtInNote(skill: AppliedTeamSkill): string {
    return skill.role === 'replace'
        ? `\`${skill.name}\` (replaced by team rules)`
        : `\`${skill.name}\` (team rules first)`;
}

/** "Team Skills" section for an agent file; empty when no team skill applies to the agent. */
export function renderAgentTeamSection(
    agent: MigrationAgent,
    applied: readonly AppliedTeamSkill[]
): string {
    const { global, added, builtIn } = relevant(applied, AGENT_STAGES[agent]);
    if (global.length + added.length + builtIn.length === 0) {
        return '';
    }
    const lines = [
        '## Team Skills (read first)',
        '',
        `Your team's skills take precedence over the built-in skills. When rules conflict, apply them in this order: ${PRECEDENCE}.`,
        '',
    ];
    if (global.length + added.length > 0) {
        lines.push('| Skill | When to read |', '| --- | --- |');
        for (const skill of global) {
            lines.push(
                `| \`${skill.name}\` | Global standard: read before any other skill; its rules win over every other skill. ${cell(skill.description)} |`
            );
        }
        for (const skill of added) {
            lines.push(`| \`${skill.name}\` | ${cell(skill.description)} |`);
        }
        lines.push('');
    }
    if (builtIn.length > 0) {
        lines.push(
            `These built-in skills include your team's rules: ${builtIn.map(builtInNote).join(', ')}.`,
            ''
        );
    }
    const body = lines.join('\n');
    const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
    return `<!-- team-skills:${hash} -->\n${body}`;
}

/** Hash of the Team Skills section in an agent file, if it has one. */
export function teamSectionMarker(content: string): string | undefined {
    return SECTION_MARKER.exec(content)?.[1];
}

/** Insert the Team Skills section before the agent's "Required Skills" section. */
export function insertAgentTeamSection(agentContent: string, section: string): string {
    if (!section) {
        return agentContent;
    }
    const match = /^## Required Skills\b/m.exec(agentContent);
    if (!match) {
        return `${agentContent.replace(/\s+$/, '')}\n\n${section}`;
    }
    return `${agentContent.slice(0, match.index)}${section}\n${agentContent.slice(match.index)}`;
}

export interface RoleCounts {
    readonly override: number;
    readonly replace: number;
    readonly add: number;
    readonly global: number;
    readonly ignored: number;
    readonly skipped: number;
    readonly invalid: number;
}

export function countRoles(resolved: readonly ResolvedSkill[]): RoleCounts {
    const active = resolved.filter((item) => item.status === 'active');
    return {
        override: active.filter((item) => item.role === 'override').length,
        replace: active.filter((item) => item.role === 'replace').length,
        add: active.filter((item) => item.role === 'add').length,
        global: active.filter((item) => item.role === 'global').length,
        ignored: resolved.filter((item) => item.status === 'ignored').length,
        skipped: resolved.filter((item) => item.status === 'skipped').length,
        invalid: resolved.filter((item) => item.status === 'invalid').length,
    };
}

/** "2 override built-in skills, 3 added, 1 global; 1 skipped" */
export function describeCounts(counts: RoleCounts): string {
    const plural = (count: number, one: string, many: string) =>
        `${count} ${count === 1 ? one : many}`;
    const parts = [
        counts.override > 0 &&
            plural(counts.override, 'overrides a built-in skill', 'override built-in skills'),
        counts.replace > 0 &&
            plural(counts.replace, 'replaces a built-in skill', 'replace built-in skills'),
        counts.add > 0 && `${counts.add} added`,
        counts.global > 0 && `${counts.global} global`,
    ].filter((part): part is string => !!part);
    const problems = counts.skipped + counts.invalid;
    const summary = parts.length > 0 ? parts.join(', ') : 'no team skills are active';
    return problems > 0 ? `${summary}; ${problems} skipped` : summary;
}
