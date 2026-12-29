import * as assert from 'assert/strict';
import * as path from 'path';
import { createWorkspace, disposeWorkspace, generatedAt } from '../helpers/workspace';
import { ArtifactScanner } from '../../stages/discovery/ArtifactScanner';
import { PlatformDetector } from '../../stages/discovery/PlatformDetector';
import { InventoryService } from '../../stages/discovery/InventoryService';
import { PlanningService } from '../../stages/planning/PlanningService';
import {
    FlowPlanningResult,
    PlanningCacheService,
} from '../../stages/planning/PlanningCacheService';
import { ConversionService } from '../../stages/conversion/ConversionService';
import { ConversionFileService } from '../../stages/conversion/ConversionFileService';
import { PlanningFlow } from '../../stages/planning/types';
import { ConversionTaskPlan } from '../../stages/conversion/types';

const fixturePath = path.resolve(__dirname, '../../../src/test/fixtures/iib/workspace');

// Fixed planner/converter responses exercise stage contracts, not LLM output.
function cachedPlan(flow: PlanningFlow): FlowPlanningResult {
    return {
        flowId: flow.id,
        flowName: flow.name,
        generatedAt,
        mermaid: 'flowchart LR\n    ReceiveOrder --> Validate --> RouteShipment',
        explanation: 'Receive MQ orders, validate them, and route priority orders.',
        workflows: [
            {
                name: 'order-intake',
                description: 'IBM MQ trigger, ESQL validation as a local function, map, MQ send.',
                triggerType: 'IBM MQ',
                actions: ['Validate_Order', 'Is_Priority', 'Transform_Order', 'Send_Shipment'],
                sourceArtifactIds: flow.artifactIds,
            },
        ],
        azureComponents: [],
        connectorMappings: [],
        actionMappings: [{ source: 'Validate Order (Compute)', target: 'Local function' }],
        gaps: [
            {
                component: 'Validate Order',
                gap: 'ESQL module must be rewritten as a .NET local function.',
                severity: 'medium',
                recommendation: 'Port ValidateOrder ESQL to C# and review behavior.',
            },
        ],
        patterns: [],
        summary: 'Finalized order intake migration plan.',
    };
}

function conversionPlan(flow: PlanningFlow): ConversionTaskPlan {
    return {
        flowId: flow.id,
        flowName: flow.name,
        generatedAt,
        summary: 'Generate the order intake workflow, validate it, and optionally deploy.',
        tasks: [
            {
                id: 'generate-workflow',
                type: 'generate-workflow',
                name: 'Generate order intake workflow',
                description: 'Implement MQ trigger, validation, routing, and shipment send.',
                artifactIds: flow.artifactIds,
                dependsOn: [],
                status: 'pending',
                order: 1,
            },
            {
                id: 'test-workflows',
                type: 'test-workflows',
                name: 'Validate order intake workflow',
                description: 'Validate priority, non-priority, and failure paths.',
                dependsOn: ['generate-workflow'],
                status: 'pending',
                order: 2,
            },
            {
                id: 'cloud-deploy-test',
                type: 'cloud-deploy-test',
                name: 'Deploy and test in Azure',
                description: 'Optional cloud deployment.',
                dependsOn: ['test-workflows'],
                optional: true,
                status: 'pending',
                order: 3,
            },
        ],
    };
}

describe('IBM IIB / ACE migration stage handoff (deterministic agent responses)', () => {
    let workspace: string;
    beforeEach(() => {
        workspace = createWorkspace();
    });
    afterEach(() => disposeWorkspace(workspace));

    it('preserves message flow identity through discovery, planning, conversion, and disk reloads', async () => {
        const detection = await PlatformDetector.getInstance().detect(fixturePath);
        assert.equal(detection.platform, 'iib');
        const scan = await ArtifactScanner.getInstance().scan(fixturePath, 'iib');
        assert.deepEqual(scan.parseErrors, []);
        const inventory = InventoryService.getInstance();
        await inventory.createFromScanResult(scan, 'OrderService', detection.version);
        inventory.dispose();
        await InventoryService.getInstance().initialize();
        assert.equal(InventoryService.getInstance().getInventory()?.platform, 'iib');
        assert.equal(InventoryService.getInstance().getInventory()?.platformVersion, 'ACE 11+');

        const flow = PlanningService.getInstance()
            .buildFlowsFromDiscovery()
            .find((f) => f.name === 'OrderIntake');
        assert.ok(flow);
        const source = scan.parsedArtifacts.find(
            (a) => a.name === 'OrderIntake' && a.type === 'flow'
        );
        assert.ok(source);
        assert.deepEqual(flow.artifactIds, [source.id]);
        await PlanningCacheService.getInstance().store(cachedPlan(flow));
        PlanningService.getInstance().dispose();
        PlanningCacheService.resetInstance();
        await PlanningService.getInstance().initialize();
        const reloaded = PlanningService.getInstance().buildFlowsFromDiscovery();
        assert.equal(reloaded.find((f) => f.id === flow.id)?.status, 'planned');

        const conversion = ConversionService.getInstance();
        assert.deepEqual(
            conversion.buildFlowsFromPlanning().map((f) => [f.id, f.artifactIds]),
            [[flow.id, [source.id]]],
            'only the planned message flow is offered for conversion'
        );
        const plan = conversionPlan(flow);
        ConversionFileService.getInstance().storeTaskPlan(flow.id, plan);
        await conversion.storeTaskPlan(flow.id, plan);
        for (const task of plan.tasks) {
            await conversion.storeTaskOutput(flow.id, task.id, {
                completedAt: generatedAt,
                summary: task.optional
                    ? 'Skipped optional deployment in offline tests.'
                    : `Recorded deterministic ${task.id} response.`,
            });
        }
        conversion.dispose();
        const restored = ConversionService.getInstance();
        await restored.initialize();
        assert.equal(restored.getFlows()[0].status, 'completed');
        assert.deepEqual(restored.getFlows()[0].artifactIds, [source.id]);
        assert.deepEqual(
            restored.getTaskPlan(flow.id)?.tasks.map((task) => task.status),
            ['completed', 'completed', 'skipped']
        );
    });
});
