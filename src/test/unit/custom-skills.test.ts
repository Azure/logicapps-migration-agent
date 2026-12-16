import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    composeOverride,
    composeReplace,
    countRoles,
    describeCounts,
    describeUse,
    extractProtectedSections,
    insertAgentTeamSection,
    isValidSkillName,
    parseSkillMarkdown,
    parseTeamFile,
    PROTECTED_SECTIONS,
    readSyncRecord,
    renderAgentTeamSection,
    resolveCustomSkills,
    scanCustomSkillsFolder,
    suggestStages,
    syncSkillsFolder,
    SYNC_RECORD_FILE,
    teamSectionMarker,
    type AppliedTeamSkill,
    type BuiltInSkill,
    type ResolveOptions,
    type ResolvedSkill,
    type ScanResult,
} from '../../services/customSkills';

const VERSION_TAG = '<!-- skills v10.27.0 -->';
const REPO_SKILLS = path.resolve(__dirname, '../../../resources/skills');

function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'custom-skills-test-'));
}

function writeFile(file: string, content: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf-8');
}

function skillMd(
    name: string,
    description: string,
    extra = '',
    body = '# Rules\n\n- Rule.\n'
): string {
    return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${body}`;
}

function builtIn(name: string, body: string): BuiltInSkill {
    return {
        name,
        content: `---\nname: ${name}\ndescription: Built-in ${name}.\n---\n${VERSION_TAG}\n${body}`,
    };
}

const PLANNING_BODY = [
    '# Skill: Planning Rules',
    '',
    '## 1. Workflow Split Policy',
    '',
    'One workflow per orchestration.',
    '',
    '---',
    '',
    '## 5. Required Planning Store Sequence',
    '',
    '1. storeMeta',
    '2. finalize',
    '',
].join('\n');

const BUILT_INS: BuiltInSkill[] = [
    builtIn('logic-apps-planning-rules', PLANNING_BODY),
    builtIn('source-to-logic-apps-mapping', '# Mapping\n\nFILE → File System.\n'),
];

function options(overrides: Partial<ResolveOptions> = {}): ResolveOptions {
    return {
        builtInNames: new Set(BUILT_INS.map((skill) => skill.name)),
        platform: 'biztalk',
        trusted: true,
        scriptsApproved: () => true,
        ...overrides,
    };
}

describe('Custom skills: SKILL.md headers', () => {
    it('reads quoted, folded and list values', () => {
        const parsed = parseSkillMarkdown(
            [
                '---',
                'name: "orders-planning"',
                'description: >',
                '  Planning rules for order flows.',
                '  Use when planning Logic Apps.',
                'migration-role: Replace   # team choice',
                'migration-target: logic-apps-planning-rules',
                'migration-stages: [plan, execute]',
                'migration-platforms:',
                '  - biztalk',
                '  - tibco',
                '---',
                'Body',
            ].join('\r\n')
        );
        assert.equal(parsed.hasHeader, true);
        assert.equal(parsed.header.name, 'orders-planning');
        assert.equal(
            parsed.header.description,
            'Planning rules for order flows. Use when planning Logic Apps.'
        );
        assert.equal(parsed.header.role, 'Replace');
        assert.equal(parsed.header.target, 'logic-apps-planning-rules');
        assert.deepEqual(parsed.header.stages, ['plan', 'execute']);
        assert.deepEqual(parsed.header.platforms, ['biztalk', 'tibco']);
        assert.equal(parsed.body, 'Body');
    });

    it('enforces the Agent Skills name rules', () => {
        assert.equal(isValidSkillName('naming-standards'), true);
        assert.equal(isValidSkillName('v2-rules'), true);
        for (const name of [
            'Naming',
            'naming_standards',
            'naming--rules',
            '-naming',
            'a.b',
            'x'.repeat(65),
        ]) {
            assert.equal(isValidSkillName(name), false, name);
        }
        assert.equal(parseSkillMarkdown('# No header').hasHeader, false);
    });

    it('parses the team file and reports invalid JSON', () => {
        const team = parseTeamFile(
            JSON.stringify({
                platforms: 'biztalk',
                skills: { 'naming-standards': { role: 'global' }, broken: 'yes' },
            })
        );
        assert.deepEqual(team.platforms, ['biztalk']);
        assert.equal(team.skills['naming-standards'].role, 'global');
        assert.match(team.problems[0], /"broken"/);
        assert.match(parseTeamFile('{ nope').problems[0], /not valid JSON/);
    });
});

describe('Custom skills: scanning a folder', () => {
    let root: string;

    beforeEach(() => {
        root = tempDir();
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('finds valid and invalid skills, extra files and scripts', () => {
        const folder = path.join(root, 'team-skills');
        writeFile(
            path.join(folder, 'naming', 'SKILL.md'),
            skillMd('naming-standards', 'Naming rules for workflows.')
        );
        writeFile(path.join(folder, 'naming', 'references', 'examples.md'), '# Examples');
        writeFile(path.join(folder, 'naming', 'scripts', 'check.ps1'), 'Write-Host ok');
        writeFile(path.join(folder, 'Bad_Skill', 'SKILL.md'), skillMd('Bad_Skill', 'Bad name.'));
        writeFile(
            path.join(folder, 'no-description', 'SKILL.md'),
            '---\nname: no-description\n---\nBody'
        );
        writeFile(path.join(folder, 'not-a-skill', 'README.md'), 'Just notes');
        writeFile(path.join(folder, '.hidden', 'SKILL.md'), skillMd('hidden', 'Hidden.'));
        writeFile(
            path.join(folder, 'migration-skills.json'),
            '{"skills":{"naming-standards":{"role":"global"}}}'
        );

        const scan = scanCustomSkillsFolder(folder);
        assert.equal(scan.exists, true);
        assert.deepEqual(scan.problems, []);
        assert.deepEqual(scan.skills.map((skill) => skill.folderName).sort(), [
            'Bad_Skill',
            'naming',
            'no-description',
        ]);
        const naming = scan.skills.find((skill) => skill.folderName === 'naming');
        assert.ok(naming);
        assert.deepEqual(naming.problems, []);
        assert.deepEqual(naming.extraFiles, ['references/examples.md', 'scripts/check.ps1']);
        assert.deepEqual(naming.scripts, ['scripts/check.ps1']);
        assert.match(
            scan.skills.find((s) => s.folderName === 'Bad_Skill')?.problems[0] ?? '',
            /Invalid name/
        );
        assert.match(
            scan.skills.find((s) => s.folderName === 'no-description')?.problems[0] ?? '',
            /no description/
        );
        assert.equal(scan.teamFile?.skills['naming-standards'].role, 'global');
    });

    it('treats extensionless scripts as scripts', () => {
        const folder = path.join(root, 'team-skills');
        writeFile(path.join(folder, 'tools', 'SKILL.md'), skillMd('tools', 'Tooling.'));
        writeFile(path.join(folder, 'tools', 'scripts', 'validate'), 'echo ok');
        writeFile(path.join(folder, 'tools', 'run'), '#!/usr/bin/env python3\nprint(1)');
        writeFile(path.join(folder, 'tools', 'notes.txt'), 'plain notes');

        const tools = scanCustomSkillsFolder(folder).skills.find(
            (skill) => skill.folderName === 'tools'
        );
        assert.ok(tools);
        assert.deepEqual(tools.scripts.sort(), ['run', 'scripts/validate']);
    });

    it('accepts a single skill folder and repository skill roots, never the destination', () => {
        const single = path.join(root, 'one');
        writeFile(path.join(single, 'SKILL.md'), skillMd('one-skill', 'Single skill.'));
        assert.deepEqual(
            scanCustomSkillsFolder(single).skills.map((s) => s.header.name),
            ['one-skill']
        );

        const repo = path.join(root, 'repo');
        const destination = path.join(repo, '.github', 'skills');
        writeFile(
            path.join(destination, 'logic-apps-planning-rules', 'SKILL.md'),
            skillMd('logic-apps-planning-rules', 'Provisioned.')
        );
        writeFile(
            path.join(repo, '.claude', 'skills', 'naming', 'SKILL.md'),
            skillMd('naming-standards', 'Naming.')
        );
        writeFile(
            path.join(repo, '.agents', 'skills', 'naming', 'SKILL.md'),
            skillMd('naming-standards', 'Duplicate.')
        );
        const scan = scanCustomSkillsFolder(repo, [destination]);
        assert.deepEqual(scan.roots, [
            path.join(repo, '.claude', 'skills'),
            path.join(repo, '.agents', 'skills'),
        ]);
        assert.equal(scan.skills.length, 2);
        assert.deepEqual(scan.skills[0].problems, []);
        assert.match(scan.skills[1].problems[0], /Another skill named "naming-standards"/);

        const own = scanCustomSkillsFolder(destination, [destination]);
        assert.match(own.problems[0], /folder the extension writes skills to/);
        const missing = scanCustomSkillsFolder(path.join(root, 'missing'));
        assert.equal(missing.exists, false);
        assert.match(missing.problems[0], /Folder not found/);
    });

    it('treats a .github/skills linked to the team folder as the destination', () => {
        const team = path.join(root, 'team');
        writeFile(path.join(team, 'naming', 'SKILL.md'), skillMd('naming-standards', 'Naming.'));
        const workspace = path.join(root, 'workspace');
        fs.mkdirSync(path.join(workspace, '.github'), { recursive: true });
        const destination = path.join(workspace, '.github', 'skills');
        fs.symlinkSync(team, destination, 'junction');

        const scan = scanCustomSkillsFolder(team, [destination]);
        assert.deepEqual(scan.skills, []);
        assert.match(scan.problems[0], /folder the extension writes skills to/);
        fs.unlinkSync(destination);
    });
});

function scanOf(root: string, files: Record<string, string>, teamFile?: object): ScanResult {
    for (const [rel, content] of Object.entries(files)) {
        writeFile(path.join(root, ...rel.split('/')), content);
    }
    if (teamFile) {
        writeFile(path.join(root, 'migration-skills.json'), JSON.stringify(teamFile));
    }
    return scanCustomSkillsFolder(root);
}

describe('Custom skills: roles', () => {
    let root: string;

    beforeEach(() => {
        root = tempDir();
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('overrides built-in skills by name and adds other skills for suggested steps', () => {
        const scan = scanOf(root, {
            'planning/SKILL.md': skillMd('logic-apps-planning-rules', 'Team planning rules.'),
            'maps/SKILL.md': skillMd(
                'maps-as-functions',
                'Generate maps as Azure Functions and test them.'
            ),
            'misc/SKILL.md': skillMd('team-notes', 'General notes.'),
        });
        const [planning, maps, notes] = resolveCustomSkills(scan, options());
        assert.equal(planning.role, 'override');
        assert.equal(planning.source, 'name-match');
        assert.equal(planning.target, 'logic-apps-planning-rules');
        assert.equal(describeUse(planning), 'overrides built-in');
        assert.equal(maps.role, 'add');
        assert.deepEqual(maps.stages, ['execute']);
        assert.equal(describeUse(maps), 'added · Execute');
        assert.deepEqual(notes.stages, ['analyse', 'plan', 'create', 'execute']);
        assert.deepEqual(suggestStages('Architecture decisions for planning'), ['plan']);
    });

    it('prefers the user choice, then the team file, then the skill header', () => {
        const scan = scanOf(
            root,
            {
                'a/SKILL.md': skillMd(
                    'orders-planning',
                    'Orders.',
                    'migration-role: add\nmigration-stages: analyse\n'
                ),
                'b/SKILL.md': skillMd('naming-standards', 'Naming.', 'migration-role: ignore\n'),
                'c/SKILL.md': skillMd(
                    'team-mapping',
                    'Mapping.',
                    'migration-role: replace\nmigration-target: source-to-logic-apps-mapping\n'
                ),
            },
            {
                skills: {
                    'naming-standards': { role: 'global' },
                    'orders-planning': { role: 'add', stages: ['create'] },
                },
            }
        );
        const resolved = resolveCustomSkills(
            scan,
            options({
                settings: {
                    'orders-planning': { role: 'replace', target: 'logic-apps-planning-rules' },
                },
            })
        );
        const byName = new Map(resolved.map((item) => [item.name, item]));
        assert.equal(byName.get('orders-planning')?.role, 'replace');
        assert.equal(byName.get('orders-planning')?.source, 'settings');
        assert.equal(byName.get('orders-planning')?.target, 'logic-apps-planning-rules');
        assert.equal(byName.get('naming-standards')?.role, 'global');
        assert.equal(byName.get('naming-standards')?.source, 'team-file');
        assert.equal(byName.get('team-mapping')?.role, 'replace');
        assert.equal(byName.get('team-mapping')?.source, 'skill-header');
        assert.equal(
            describeUse(byName.get('team-mapping') as ResolvedSkill),
            'replaces source-to-logic-apps-mapping'
        );
    });

    it('skips conflicting, out-of-platform, unapproved and misnamed skills', () => {
        const scan = scanOf(root, {
            'a/SKILL.md': skillMd('logic-apps-planning-rules', 'Team planning A.'),
            'b/SKILL.md': skillMd(
                'planning-b',
                'Team planning B.',
                'migration-target: logic-apps-planning-rules\n'
            ),
            'c/SKILL.md': skillMd('tibco-only', 'TIBCO rules.', 'migration-platforms: tibco\n'),
            'd/SKILL.md': skillMd('scripted', 'Has scripts.'),
            'd/run.sh': 'echo hi',
            'e/SKILL.md': skillMd(
                'source-to-logic-apps-mapping',
                'Mapping.',
                'migration-role: global\n'
            ),
            'f/SKILL.md': skillMd(
                'typo-target',
                'Typo.',
                'migration-role: override\nmigration-target: no-such-skill\n'
            ),
        });
        const resolve = (overrides: Partial<ResolveOptions>) =>
            new Map(resolveCustomSkills(scan, options(overrides)).map((item) => [item.name, item]));
        const byName = resolve({ scriptsApproved: () => false });
        assert.equal(byName.get('logic-apps-planning-rules')?.status, 'active');
        assert.equal(byName.get('planning-b')?.status, 'skipped');
        assert.match(byName.get('planning-b')?.reason ?? '', /already overrides/);
        assert.match(byName.get('tibco-only')?.reason ?? '', /Only for tibco/);
        assert.match(byName.get('scripted')?.reason ?? '', /haven't approved/);
        assert.match(
            byName.get('source-to-logic-apps-mapping')?.reason ?? '',
            /matches the built-in skill/
        );
        assert.equal(byName.get('typo-target')?.role, 'add');
        assert.match(byName.get('typo-target')?.notes[0] ?? '', /not a built-in skill/);
        assert.match(
            resolve({ trusted: false }).get('scripted')?.reason ?? '',
            /trusted workspaces/
        );
        assert.equal(resolve({}).get('scripted')?.status, 'active');
    });
});

describe('Custom skills: composing built-in skills', () => {
    const team = (body: string, description = 'Team planning rules.'): ResolvedSkill => {
        const content = skillMd('orders-planning', description, '', body);
        const parsed = parseSkillMarkdown(content);
        return {
            skill: {
                folderName: 'orders-planning',
                dir: '/team/orders-planning',
                skillFile: '/team/orders-planning/SKILL.md',
                header: parsed.header,
                content,
                body: parsed.body,
                extraFiles: [],
                scripts: [],
                skillFileBytes: content.length,
                totalBytes: content.length,
                problems: [],
            },
            name: 'orders-planning',
            role: 'override',
            target: 'logic-apps-planning-rules',
            stages: [],
            source: 'team-file',
            status: 'active',
            notes: [],
        };
    };

    it('extracts protected sections', () => {
        assert.deepEqual(extractProtectedSections('logic-apps-planning-rules', PLANNING_BODY), [
            {
                title: '5. Required Planning Store Sequence',
                text: '## 5. Required Planning Store Sequence\n\n1. storeMeta\n2. finalize',
            },
        ]);
        assert.deepEqual(
            extractProtectedSections('source-to-logic-apps-mapping', PLANNING_BODY),
            []
        );
    });

    it('puts team rules before the built-in skill when overriding', () => {
        const composed = composeOverride(
            BUILT_INS[0],
            team('# Orders\n\nUse one workflow per order type.\n'),
            'team-skills/orders-planning'
        );
        assert.ok(composed.startsWith('---\nname: logic-apps-planning-rules\n'));
        assert.ok(composed.includes(VERSION_TAG));
        const teamAt = composed.indexOf('Use one workflow per order type.');
        const builtInAt = composed.indexOf('One workflow per orchestration.');
        assert.ok(teamAt > 0 && builtInAt > teamAt);
        assert.match(composed, /"5\. Required Planning Store Sequence"/);
        assert.match(composed, /team-skills\/orders-planning/);
        assert.equal(parseSkillMarkdown(composed).header.name, 'logic-apps-planning-rules');
    });

    it('keeps only team rules and protected sections when replacing', () => {
        const composed = composeReplace(
            BUILT_INS[0],
            team('# Orders\n\nTeam split policy.\n', 'Team: planning "rules".'),
            'team-skills/orders-planning'
        );
        const parsed = parseSkillMarkdown(composed);
        assert.equal(parsed.header.name, 'logic-apps-planning-rules');
        assert.equal(parsed.header.description, 'Team: planning "rules".');
        assert.ok(composed.includes('Team split policy.'));
        assert.ok(!composed.includes('One workflow per orchestration.'));
        assert.match(composed, /# Protected Migration Contract[\s\S]*2\. finalize/);
    });
});

describe('Custom skills: syncing .github/skills', () => {
    let root: string;
    let teamFolder: string;
    let skillsDir: string;

    beforeEach(() => {
        root = tempDir();
        teamFolder = path.join(root, 'team-skills');
        skillsDir = path.join(root, 'workspace', '.github', 'skills');
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    const sync = (team: readonly ResolvedSkill[], keepPrevious = false) =>
        syncSkillsFolder({
            skillsDir,
            builtIns: BUILT_INS,
            team,
            keepPrevious,
            versionTag: VERSION_TAG,
            sourceLabel: (item) => `team-skills/${item.skill.folderName}`,
        });
    const resolveTeam = () => resolveCustomSkills(scanCustomSkillsFolder(teamFolder), options());
    const read = (rel: string) => fs.readFileSync(path.join(skillsDir, ...rel.split('/')), 'utf-8');
    const exists = (rel: string) => fs.existsSync(path.join(skillsDir, ...rel.split('/')));

    it('keeps the previous rule for built-in skills without team skills', () => {
        const first = sync([]);
        assert.deepEqual([...first.written].sort(), [
            'logic-apps-planning-rules/SKILL.md',
            'source-to-logic-apps-mapping/SKILL.md',
        ]);
        assert.equal(first.teamChanged, false);
        assert.equal(exists(SYNC_RECORD_FILE), false);
        // A hand-edited file at the current version is left alone, as before
        writeFile(
            path.join(skillsDir, 'source-to-logic-apps-mapping', 'SKILL.md'),
            `${VERSION_TAG}\nEdited`
        );
        assert.deepEqual(sync([]).written, []);
        assert.equal(read('source-to-logic-apps-mapping/SKILL.md'), `${VERSION_TAG}\nEdited`);
    });

    it('writes, updates and removes team skills and restores built-in skills', () => {
        writeFile(
            path.join(teamFolder, 'planning', 'SKILL.md'),
            skillMd('logic-apps-planning-rules', 'Team planning.', '', 'Team rule one.\n')
        );
        writeFile(path.join(teamFolder, 'planning', 'references', 'notes.md'), 'Notes');
        writeFile(
            path.join(teamFolder, 'naming', 'SKILL.md'),
            skillMd('naming-standards', 'Naming.', 'migration-role: global\n')
        );
        sync([]);

        const applied = sync(resolveTeam());
        assert.equal(applied.teamChanged, true);
        assert.deepEqual(
            applied.applied.map((item) => `${item.name}:${item.role}`),
            ['logic-apps-planning-rules:override', 'naming-standards:global']
        );
        assert.match(
            read('logic-apps-planning-rules/SKILL.md'),
            /Team rule one\.[\s\S]*One workflow per orchestration\./
        );
        assert.equal(read('logic-apps-planning-rules/references/notes.md'), 'Notes');
        assert.equal(
            read('naming-standards/SKILL.md'),
            skillMd('naming-standards', 'Naming.', 'migration-role: global\n')
        );
        assert.deepEqual(
            readSyncRecord(skillsDir)?.skills.map((item) => item.name),
            ['logic-apps-planning-rules', 'naming-standards']
        );

        const again = sync(resolveTeam());
        assert.deepEqual(again.written, []);
        assert.equal(again.teamChanged, false);

        // Folder missing: what was synced stays
        const kept = sync([], true);
        assert.deepEqual(kept.removed, []);
        assert.equal(kept.applied.length, 2);
        assert.ok(exists('naming-standards/SKILL.md'));

        // Hand edits to a composed file are backed up before it changes
        writeFile(path.join(skillsDir, 'logic-apps-planning-rules', 'SKILL.md'), 'edited by hand');
        writeFile(
            path.join(teamFolder, 'planning', 'SKILL.md'),
            skillMd('logic-apps-planning-rules', 'Team planning.', '', 'Team rule two.\n')
        );
        const updated = sync(resolveTeam());
        assert.deepEqual(updated.backedUp, ['logic-apps-planning-rules/SKILL.md']);
        assert.equal(read('logic-apps-planning-rules/SKILL.md.bak'), 'edited by hand');
        assert.match(read('logic-apps-planning-rules/SKILL.md'), /Team rule two\./);

        const removed = sync([]);
        assert.equal(removed.teamChanged, true);
        assert.equal(exists('naming-standards'), false);
        assert.equal(exists('logic-apps-planning-rules/references'), false);
        assert.equal(read('logic-apps-planning-rules/SKILL.md'), BUILT_INS[0].content);
        assert.equal(exists(SYNC_RECORD_FILE), false);
    });

    it('does not overwrite a project skill the extension did not create', () => {
        writeFile(
            path.join(skillsDir, 'naming-standards', 'SKILL.md'),
            skillMd('naming-standards', 'Project skill.')
        );
        writeFile(
            path.join(teamFolder, 'naming', 'SKILL.md'),
            skillMd('naming-standards', 'Team naming.')
        );
        const result = sync(resolveTeam());
        assert.deepEqual(result.applied, []);
        assert.match(result.blocked[0].reason, /didn't create/);
        assert.match(read('naming-standards/SKILL.md'), /Project skill\./);
    });

    it('never takes over an existing folder, even with the same SKILL.md', () => {
        const content = skillMd('naming-standards', 'Team naming.');
        writeFile(path.join(skillsDir, 'naming-standards', 'SKILL.md'), content);
        writeFile(path.join(skillsDir, 'naming-standards', 'notes.txt'), 'project notes');
        writeFile(path.join(teamFolder, 'naming', 'SKILL.md'), content);
        writeFile(path.join(teamFolder, 'naming', 'notes.txt'), 'team notes');
        assert.equal(sync(resolveTeam()).applied.length, 0);
        sync([]);
        assert.equal(read('naming-standards/notes.txt'), 'project notes');
        assert.ok(exists('naming-standards/SKILL.md'));
    });

    it('re-adds a team skill whose old folder only holds backups', () => {
        writeFile(
            path.join(teamFolder, 'naming', 'SKILL.md'),
            skillMd('naming-standards', 'Naming.', 'migration-role: global\n')
        );
        sync(resolveTeam());
        writeFile(path.join(skillsDir, 'naming-standards', 'SKILL.md'), 'edited by hand');
        assert.deepEqual(sync([]).backedUp, ['naming-standards/SKILL.md']);
        assert.ok(exists('naming-standards/SKILL.md.bak'));
        const readded = sync(resolveTeam());
        assert.deepEqual(readded.blocked, []);
        assert.deepEqual(
            readded.applied.map((item) => item.name),
            ['naming-standards']
        );
        assert.equal(read('naming-standards/SKILL.md.bak'), 'edited by hand');
    });

    it('never writes or deletes through links in .github/skills', () => {
        const teamSkill = path.join(teamFolder, 'naming');
        writeFile(
            path.join(teamSkill, 'SKILL.md'),
            skillMd('naming-standards', 'Naming.', 'migration-role: global\n')
        );
        writeFile(path.join(teamSkill, 'reference.md'), 'Reference');
        fs.mkdirSync(skillsDir, { recursive: true });
        const link = path.join(skillsDir, 'naming-standards');
        fs.symlinkSync(teamSkill, link, 'junction');

        const linked = sync(resolveTeam());
        assert.deepEqual(linked.applied, []);
        assert.match(linked.blocked[0].reason, /is a link/);
        sync([]);
        assert.equal(fs.readFileSync(path.join(teamSkill, 'reference.md'), 'utf-8'), 'Reference');
        assert.ok(fs.existsSync(path.join(teamSkill, 'SKILL.md')));

        // A link that later replaces a synced folder is left alone as well
        fs.unlinkSync(link);
        assert.equal(sync(resolveTeam()).applied.length, 1);
        fs.rmSync(link, { recursive: true, force: true });
        fs.symlinkSync(teamSkill, link, 'junction');
        assert.deepEqual(sync([]).removed, []);
        assert.equal(fs.readFileSync(path.join(teamSkill, 'reference.md'), 'utf-8'), 'Reference');
        fs.unlinkSync(link);
    });
});

describe('Custom skills: agent guidance', () => {
    const applied: AppliedTeamSkill[] = [
        {
            name: 'logic-apps-planning-rules',
            role: 'override',
            teamSkill: 'orders-planning',
            stages: [],
            description: 'Team planning.',
        },
        {
            name: 'maps-as-functions',
            role: 'add',
            teamSkill: 'maps-as-functions',
            stages: ['execute'],
            description: 'Maps | as functions.',
        },
        {
            name: 'naming-standards',
            role: 'global',
            teamSkill: 'naming-standards',
            stages: ['analyse', 'plan', 'create', 'execute'],
            description: 'Naming.',
        },
    ];

    it('adds a Team Skills section to each agent before its required skills', () => {
        const analyser = renderAgentTeamSection('analyser', applied);
        assert.ok(analyser.includes('`naming-standards`'));
        assert.ok(!analyser.includes('`maps-as-functions`'));
        assert.ok(analyser.includes('`logic-apps-planning-rules` (team rules first)'));
        const converter = renderAgentTeamSection('converter', applied);
        assert.ok(converter.includes('Maps \\| as functions.'));
        assert.notEqual(teamSectionMarker(analyser), teamSectionMarker(converter));
        assert.equal(renderAgentTeamSection('planner', []), '');

        const agent = '---\nname: x\n---\n# Agent\n\n## Required Skills\n\nRead skills.\n';
        const withSection = insertAgentTeamSection(agent, converter);
        assert.ok(
            withSection.indexOf('## Team Skills') < withSection.indexOf('## Required Skills')
        );
        assert.equal(teamSectionMarker(withSection), teamSectionMarker(converter));
        assert.equal(insertAgentTeamSection(agent, ''), agent);
    });

    it('summarizes roles', () => {
        assert.equal(
            describeCounts({
                override: 2,
                replace: 1,
                add: 3,
                global: 1,
                ignored: 1,
                skipped: 1,
                invalid: 1,
            }),
            '2 override built-in skills, 1 replaces a built-in skill, 3 added, 1 global; 2 skipped'
        );
        assert.equal(describeCounts(countRoles([])), 'no team skills are active');
    });
});

describe('Custom skills: protected sections in bundled skills', () => {
    // Each protected heading must exist in every platform variant of the skill
    const expectedCounts: Record<string, Record<string, number>> = {
        'detect-logical-groups': { biztalk: 2, mulesoft: 2, tibco: 2 },
        'analyse-source-design': { biztalk: 2, mulesoft: 2, tibco: 2 },
        'logic-apps-planning-rules': { biztalk: 2, mulesoft: 2, tibco: 2 },
        'planning-decision-guidance': { '': 1 },
        'conversion-task-plan-rules': { biztalk: 4, mulesoft: 4, tibco: 4 },
        'dotnet-local-functions-logic-apps': { biztalk: 1, mulesoft: 1, tibco: 1 },
        'dependency-and-decompilation-analysis': { biztalk: 1, mulesoft: 1, tibco: 1 },
        'workflow-json-generation-rules': { biztalk: 1, mulesoft: 1, tibco: 1 },
        'connections-json-generation-rules': { biztalk: 1, mulesoft: 0, tibco: 0 },
    };

    it('finds the sections the migration tools check in every platform variant', () => {
        assert.deepEqual(
            Object.keys(expectedCounts).sort(),
            Object.keys(PROTECTED_SECTIONS).sort()
        );
        for (const [skill, variants] of Object.entries(expectedCounts)) {
            for (const [platform, count] of Object.entries(variants)) {
                const file = path.join(REPO_SKILLS, skill, platform, 'SKILL.md');
                const sections = extractProtectedSections(skill, fs.readFileSync(file, 'utf-8'));
                assert.equal(sections.length, count, `${skill}/${platform}`);
                for (const section of sections) {
                    assert.ok(section.text.startsWith('#'), `${skill}/${platform}`);
                    assert.ok(!/\n---\s*$/.test(section.text), `${skill}/${platform}`);
                }
            }
        }
        const conversion = extractProtectedSections(
            'conversion-task-plan-rules',
            fs.readFileSync(
                path.join(REPO_SKILLS, 'conversion-task-plan-rules', 'biztalk', 'SKILL.md'),
                'utf-8'
            )
        );
        assert.deepEqual(
            conversion.map((section) => section.title),
            [
                '2. Mandatory Task Order',
                '3. Task ID Rules',
                '4. Required Task Fields',
                '5. Output Path Conventions',
            ]
        );
    });
});
