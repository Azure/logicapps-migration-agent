import * as assert from 'assert/strict';
import type { CancellationToken, Disposable, ExtensionContext } from 'vscode';
import { testHost } from '../setup';
import * as biztalk from '../helpers/biztalk';
import * as tibco from '../helpers/tibco';
import { createWorkspace, disposeWorkspace, setSourcePlatform } from '../helpers/workspace';
import { registerMigrationLMTools } from '../../copilot/MigrationLMTools';
import { FlowGroup } from '../../services/LLMFlowGenerator';

describe('Flow grouping tools', () => {
    let workspace: string;
    let registrations: Disposable[];

    beforeEach(() => {
        workspace = createWorkspace();
        const context: ExtensionContext = Object.create({ subscriptions: [] });
        registrations = registerMigrationLMTools(context);
    });
    afterEach(async () => {
        registrations.forEach((registration) => registration.dispose());
        await setSourcePlatform(undefined);
        disposeWorkspace(workspace);
    });

    const token: CancellationToken = {
        isCancellationRequested: false,
        onCancellationRequested: () => ({ dispose: () => undefined }),
    };
    const invoke = async (name: string, input: unknown): Promise<Record<string, unknown>> => {
        const tool = testHost.tools.get(name);
        assert.ok(tool, `Missing tool: ${name}`);
        const result = await tool.invoke({ input, toolInvocationToken: undefined }, token);
        return JSON.parse((result?.content[0] as { value: string }).value);
    };

    it('proposes BizTalk groups and returns the endpoints and shared artifacts of one flow', async () => {
        await setSourcePlatform('biztalk');
        await biztalk.discoverSample();
        const detected = await invoke('migration_detectFlowGroups', {});
        const [proposed] = detected.proposedGroups as FlowGroup[];
        assert.equal(proposed.id, 'flow-helloschedule');

        const schema = (detected.artifacts as { id: string; type: string }[]).find(
            (artifact) => artifact.type === 'schema'
        );
        assert.ok(schema);
        testHost.flowGroups = {
            groups: [{ ...proposed, endpointNames: ['RP_Orders'] }],
            ungroupedArtifactIds: [],
            sharedArtifactIds: [schema.id],
            explanation: '',
        };
        const flow = await invoke('migration_detectFlowGroups', { groupId: proposed.id });
        assert.deepEqual((flow.group as FlowGroup).endpointNames, ['RP_Orders']);
        assert.deepEqual(
            (flow.artifacts as { id: string; sharedWithOtherFlows?: boolean }[])
                .filter((artifact) => artifact.sharedWithOtherFlows)
                .map((artifact) => artifact.id),
            [schema.id]
        );
    });

    it('rejects BizTalk groups that share undeclared artifacts', async () => {
        await setSourcePlatform('biztalk');
        await biztalk.discoverSample();
        const detected = await invoke('migration_detectFlowGroups', {});
        const [proposed] = detected.proposedGroups as FlowGroup[];
        const rejected = await invoke('migration_discovery_storeFlowGroups', {
            groups: [proposed, { ...proposed, id: 'flow-copy', name: 'Copy' }],
        });
        assert.match(String(rejected.error), /sharedArtifactIds/);
    });

    it('leaves the grouping of other platforms to Copilot', async () => {
        await setSourcePlatform('tibco');
        const flow = await tibco.preparePlanning();
        const detected = await invoke('migration_detectFlowGroups', {});
        assert.equal(detected.success, true);
        assert.doesNotMatch(
            JSON.stringify(detected),
            /proposedGroups|sharedArtifactIds|endpointNames|missingProjects/
        );

        testHost.flowGroups = {
            groups: [
                {
                    id: flow.id,
                    name: flow.name,
                    description: '',
                    category: 'message-flow',
                    artifactIds: [...flow.artifactIds],
                    endpointNames: ['Ignored'],
                },
            ],
            ungroupedArtifactIds: [],
            sharedArtifactIds: [...flow.artifactIds],
            explanation: '',
        };
        const single = await invoke('migration_detectFlowGroups', { groupId: flow.id });
        assert.doesNotMatch(JSON.stringify(single), /sharedWithOtherFlows|endpointNames/);
    });
});
