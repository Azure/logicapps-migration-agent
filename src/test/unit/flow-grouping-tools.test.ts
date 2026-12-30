import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import type { CancellationToken, Disposable, ExtensionContext } from 'vscode';
import { testHost } from '../setup';
import * as biztalk from '../helpers/biztalk';
import * as tibco from '../helpers/tibco';
import { createWorkspace, disposeWorkspace, setSourcePlatform } from '../helpers/workspace';
import { registerMigrationLMTools } from '../../copilot/MigrationLMTools';
import { ArtifactScanner } from '../../stages/discovery/ArtifactScanner';
import { InventoryService } from '../../stages/discovery/InventoryService';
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
            unlinkedPorts: ['SP_Vip'],
            explanation: '',
        };
        const flow = await invoke('migration_detectFlowGroups', { groupId: proposed.id });
        assert.deepEqual((flow.group as FlowGroup).endpointNames, ['RP_Orders']);
        assert.deepEqual(flow.unlinkedPorts, ['SP_Vip']);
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

    it('stores the proposed BizTalk groups unchanged, but no groups that split them', async () => {
        await setSourcePlatform('biztalk');
        // The port name RP_OrderStatus contains the name of the other orchestration
        for (const [orchestration, port] of [
            ['Order', 'RP_Order'],
            ['Status', 'RP_OrderStatus'],
        ]) {
            fs.writeFileSync(
                path.join(workspace, `${orchestration}.odx`),
                `#if __DESIGNER_DATA\r\n<?xml version="1.0"?><om:MetaModel xmlns:om="http://schemas.microsoft.com/BizTalk/2003/DesignerData"><om:Element Type="Module"><om:Property Name="Name" Value="Contoso" /><om:Element Type="ServiceDeclaration"><om:Property Name="Name" Value="${orchestration}" /><om:Element Type="ServiceBody"><om:Element Type="Expression" /></om:Element></om:Element></om:Element></om:MetaModel>\r\n#endif`
            );
            fs.writeFileSync(
                path.join(workspace, `${orchestration}Bindings.xml`),
                `<BindingInfo><ModuleRefCollection><ModuleRef Name="Contoso"><Services><Service Name="Contoso.${orchestration}"><Ports><Port Name="In"><ReceivePortRef Name="${port}" /></Port></Ports></Service></Services></ModuleRef></ModuleRefCollection><ReceivePortCollection><ReceivePort Name="${port}"><ReceiveLocations><ReceiveLocation Name="${port}_File" /></ReceiveLocations></ReceivePort></ReceivePortCollection></BindingInfo>`
            );
        }
        const scan = await ArtifactScanner.getInstance().scan(workspace, 'biztalk');
        await InventoryService.getInstance().createFromScanResult(scan, 'Contoso');

        const detected = await invoke('migration_detectFlowGroups', {});
        const groups = detected.proposedGroups as FlowGroup[];
        const store = (stored: unknown[]) =>
            invoke('migration_discovery_storeFlowGroups', { groups: stored });
        assert.equal((await store(groups)).success, true);
        assert.deepEqual(
            testHost.flowGroups?.groups.map((group) => [group.id, group.artifactIds]),
            groups.map((group) => [group.id, group.artifactIds])
        );

        const [order, status] = groups;
        const split = [
            { ...order, artifactIds: order.artifactIds.slice(0, 1) },
            { ...status, artifactIds: [...status.artifactIds, ...order.artifactIds.slice(1)] },
        ];
        assert.match(String((await store(split)).error), /Group independence validation failed/);
    });

    it('leaves the grouping of other platforms to Copilot', async () => {
        await setSourcePlatform('tibco');
        const flow = await tibco.preparePlanning();
        const detected = await invoke('migration_detectFlowGroups', {});
        assert.equal(detected.success, true);
        assert.doesNotMatch(
            JSON.stringify(detected),
            /proposedGroups|sharedArtifactIds|endpointNames|unlinkedPorts|missingProjects/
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
        assert.doesNotMatch(
            JSON.stringify(single),
            /sharedWithOtherFlows|endpointNames|unlinkedPorts/
        );
    });
});
