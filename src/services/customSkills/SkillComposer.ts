/**
 * Skill Composer
 *
 * Builds the `SKILL.md` written for a built-in skill that a team overrides or replaces.
 *
 * - Override: the team's rules first, marked as winning, then the built-in skill as fallback.
 * - Replace: the team's rules only, plus the built-in skill's protected sections.
 *
 * Protected sections hold rules the migration tools check (store order, required
 * fields, task IDs, output paths) or that other skills cite by section number, so
 * they are kept even when a team replaces the skill.
 *
 * Pure code (no VS Code API) so it can be unit-tested.
 *
 * @module services/customSkills/SkillComposer
 */

import type { BuiltInSkill, ResolvedSkill } from './types';

/** Headings of the protected sections in each built-in skill (all platform variants). */
export const PROTECTED_SECTIONS: Readonly<Record<string, readonly RegExp[]>> = {
    'detect-logical-groups': [/^\d+\.\s+Required Output Fields\b/, /^\d+\.\s+Procedure\b/],
    'analyse-source-design': [
        /^[\d.]+\s+Pre-Store Validation Gates\b/,
        /^\d+\.\s+Required Store Tool Sequence\b/,
    ],
    'logic-apps-planning-rules': [
        /^[\d.]+\s+Local-Function Result Contracts\b/,
        /^\d+\.\s+Required Planning Store Sequence\b/,
    ],
    'planning-decision-guidance': [/^\d+\.\s+Record once and hand off\b/],
    'conversion-task-plan-rules': [
        /^\d+\.\s+Mandatory Task Order\b/,
        /^\d+\.\s+Task ID Rules\b/,
        /^\d+\.\s+Required Task Fields\b/,
        /^\d+\.\s+Output Path Conventions\b/,
    ],
    'dotnet-local-functions-logic-apps': [/^\d+\.\s+Supported Parameter & Return Types\b/],
    'dependency-and-decompilation-analysis': [/^2\.\s/],
    'workflow-json-generation-rules': [/^\d+\.\s+Pre-Finalize Validation Checklist\b/],
    'connections-json-generation-rules': [/^[\d.]+\s+Dynamic Connections\b/],
};

/** Marks files composed from a team skill. */
export const TEAM_SKILL_MARKER = '<!-- team-skill:';

export interface ProtectedSection {
    /** Heading text, for example "5. Required Store Tool Sequence" */
    readonly title: string;
    /** Section Markdown, from its heading to the next heading of the same or higher level */
    readonly text: string;
}

/** Protected sections of a built-in skill, in document order. */
export function extractProtectedSections(skill: string, markdown: string): ProtectedSection[] {
    const patterns = PROTECTED_SECTIONS[skill] ?? [];
    if (patterns.length === 0) {
        return [];
    }
    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    const headings: { index: number; level: number; title: string }[] = [];
    let inFence = false;
    lines.forEach((line, index) => {
        if (/^\s*(```|~~~)/.test(line)) {
            inFence = !inFence;
        }
        const match = inFence ? null : /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(line);
        if (match) {
            headings.push({ index, level: match[1].length, title: match[2] });
        }
    });

    const sections: ProtectedSection[] = [];
    let covered = -1;
    for (const heading of headings) {
        if (heading.index <= covered || !patterns.some((pattern) => pattern.test(heading.title))) {
            continue;
        }
        const next = headings.find(
            (candidate) => candidate.index > heading.index && candidate.level <= heading.level
        );
        let end = (next ? next.index : lines.length) - 1;
        // Drop trailing blank lines and the separator before the next section
        while (end > heading.index && /^\s*(?:-{3,}|\*{3,})?\s*$/.test(lines[end])) {
            end -= 1;
        }
        sections.push({
            title: heading.title,
            text: lines.slice(heading.index, end + 1).join('\n'),
        });
        covered = end;
    }
    return sections;
}

/** Split a provisioned built-in skill into its YAML header, version tag and body. */
export function splitBuiltInSkill(content: string): {
    header: string;
    versionTag?: string;
    body: string;
} {
    const text = content.replace(/\r\n/g, '\n');
    const headerMatch = /^\uFEFF?(---[ \t]*\n(?:[\s\S]*?\n)?---)[ \t]*(?:\n|$)/.exec(text);
    const header = headerMatch ? headerMatch[1] : '';
    let rest = headerMatch ? text.slice(headerMatch[0].length) : text;
    const tagMatch = /^[ \t]*(<!-- skills v[^>]*-->)[ \t]*(?:\n|$)/.exec(rest);
    const versionTag = tagMatch ? tagMatch[1] : undefined;
    if (tagMatch) {
        rest = rest.slice(tagMatch[0].length);
    }
    return { header, versionTag, body: rest.replace(/^(?:[ \t]*\n)+/, '') };
}

function quoteYaml(value: string): string {
    return JSON.stringify(value.replace(/\s+/g, ' ').trim());
}

function managedComment(role: 'override' | 'replace', team: ResolvedSkill, source: string): string {
    return `${TEAM_SKILL_MARKER} ${role} from "${team.name}" (${source}). Managed by the Logic Apps Migration Agent extension: change the team skill, not this file. -->`;
}

function teamBody(team: ResolvedSkill): string {
    return team.skill.body
        .replace(/\r\n/g, '\n')
        .replace(/^(?:[ \t]*\n)+/, '')
        .replace(/\s+$/, '');
}

/**
 * Team rules first, then the built-in skill. `source` names the team skill's folder
 * (relative to the custom skills folder's parent) without exposing local paths.
 */
export function composeOverride(
    builtIn: BuiltInSkill,
    team: ResolvedSkill,
    source: string
): string {
    const { header, versionTag, body } = splitBuiltInSkill(builtIn.content);
    const sections = extractProtectedSections(builtIn.name, body);
    const precedence =
        sections.length > 0
            ? `They take precedence over the built-in guidance below when the two conflict, except these protected sections, which the migration tools check and which always apply: ${sections.map((section) => `"${section.title}"`).join(', ')}.`
            : 'They take precedence over the built-in guidance below when the two conflict.';
    return [
        header,
        ...(versionTag ? [versionTag] : []),
        managedComment('override', team, source),
        '',
        `# Team Rules: ${team.name}`,
        '',
        `> Your team's rules for this skill. ${precedence}`,
        '',
        teamBody(team),
        '',
        '---',
        '',
        '# Built-in Guidance',
        '',
        '> Applies where the team rules above are silent.',
        '',
        body.replace(/\s+$/, ''),
        '',
    ].join('\n');
}

/** Team rules only, plus the built-in skill's protected sections. */
export function composeReplace(builtIn: BuiltInSkill, team: ResolvedSkill, source: string): string {
    const { versionTag, body } = splitBuiltInSkill(builtIn.content);
    const sections = extractProtectedSections(builtIn.name, body);
    const lines = [
        '---',
        `name: ${builtIn.name}`,
        `description: ${quoteYaml(team.skill.header.description ?? builtIn.name)}`,
        '---',
        ...(versionTag ? [versionTag] : []),
        managedComment('replace', team, source),
        '',
        teamBody(team),
        '',
    ];
    if (sections.length > 0) {
        lines.push(
            '---',
            '',
            '# Protected Migration Contract',
            '',
            `> Kept from the built-in \`${builtIn.name}\` skill because the migration tools check these rules. They apply even where the team rules above differ.`,
            '',
            sections.map((section) => section.text).join('\n\n'),
            ''
        );
    }
    return lines.join('\n');
}
