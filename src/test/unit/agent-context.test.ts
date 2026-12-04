import * as assert from 'assert/strict';
import { testHost } from '../setup';
import { startAgentChat } from '../../copilot/AgentChat';
import { sliceReferenceDoc } from '../../services/ReferenceDocRegistry';

describe('Agent context budget', () => {
    beforeEach(() => {
        testHost.executedCommands.length = 0;
        testHost.unavailableCommands.clear();
    });
    afterEach(() => testHost.unavailableCommands.clear());

    it('sends phase prompts to a new chat and still sends them when New Chat is unavailable', async () => {
        await startAgentChat('Plan flow A');
        assert.deepEqual(
            testHost.executedCommands.map(({ command }) => command),
            [
                'workbench.action.chat.open',
                'workbench.action.chat.newChat',
                'workbench.action.chat.open',
            ]
        );
        assert.deepEqual(testHost.executedCommands[2].args, [
            { mode: 'agent', query: 'Plan flow A' },
        ]);

        testHost.executedCommands.length = 0;
        testHost.unavailableCommands.add('workbench.action.chat.newChat');
        await startAgentChat('Plan flow B');
        assert.deepEqual(testHost.executedCommands.at(-1), {
            command: 'workbench.action.chat.open',
            args: [{ mode: 'agent', query: 'Plan flow B' }],
        });
    });

    it('does not interleave concurrent launches into one new chat', async () => {
        await Promise.all([startAgentChat('Analyse A'), startAgentChat('Analyse B')]);
        const sequence = testHost.executedCommands.map(({ command, args }) =>
            args.length > 0 ? (args[0] as { query: string }).query : command
        );
        assert.deepEqual(sequence, [
            'workbench.action.chat.open',
            'workbench.action.chat.newChat',
            'Analyse A',
            'workbench.action.chat.open',
            'workbench.action.chat.newChat',
            'Analyse B',
        ]);
    });

    describe('reference doc reads', () => {
        const largeDoc = [
            '# Connector guide',
            '## SFTP',
            'Connect to an SFTP server. '.repeat(8),
            '### Triggers',
            'When a file is added or modified.',
            '```bash',
            '# not a heading',
            '```',
            '## Service Bus',
            'Queue and topic details. '.repeat(2_000),
        ].join('\n');

        it('returns docs within the limit unchanged, even with a query', () => {
            const content = '# Small doc\nSFTP details.';
            assert.deepEqual(sliceReferenceDoc(content, { query: 'missing' }), {
                content,
                totalChars: content.length,
                truncated: false,
            });
        });

        it('returns only the matching sections of an oversized doc with their heading path', () => {
            const slice = sliceReferenceDoc(largeDoc, { query: 'sftp' });
            assert.equal(slice.truncated, false);
            assert.equal(slice.matchedSections, 2);
            assert.ok(slice.content.includes('[Connector guide > SFTP]\n### Triggers'));
            assert.ok(slice.content.includes('# not a heading\n```'));
            assert.ok(!slice.content.includes('Queue and topic'));
        });

        it('pages an oversized doc at line boundaries and outlines it on the first page', () => {
            const first = sliceReferenceDoc(largeDoc, { maxChars: 1_000 });
            assert.equal(first.truncated, true);
            assert.ok(first.content.length <= 1_000 && first.content.endsWith('\n'));
            assert.deepEqual(first.outline, [
                '# Connector guide',
                '## SFTP',
                '### Triggers',
                '## Service Bus',
            ]);
            const second = sliceReferenceDoc(largeDoc, {
                maxChars: 1_000,
                offset: first.nextOffset,
            });
            assert.equal(first.content + second.content, largeDoc.slice(0, second.nextOffset));
            assert.equal(second.outline, undefined);
        });

        it('returns matching lines with nearby context from an oversized single section', () => {
            const rows = Array.from(
                { length: 3_000 },
                (_, index) =>
                    `\t\t[Connector ${index}](https://example.com/${index})\n\t\t\n\t\tYes`
            );
            rows[1_500] = '\t\t[SFTP - SSH](https://example.com/sftpwithssh)\n\t\t\n\t\tYes';
            const slice = sliceReferenceDoc(`### List of Connectors\n${rows.join('\n')}`, {
                query: 'SFTP',
            });
            assert.equal(slice.matchedSections, 1);
            assert.ok(slice.content.startsWith('### List of Connectors\n…\n'));
            assert.ok(slice.content.includes('[SFTP - SSH](https://example.com/sftpwithssh)'));
            assert.ok(slice.content.length < 400);
        });
    });
});
