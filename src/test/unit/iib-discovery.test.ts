import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { createWorkspace, disposeWorkspace } from '../helpers/workspace';
import { fixturePath as bizTalkFixturePath } from '../helpers/biztalk';
import sample from '../fixtures/iib/sample.json';
import palette from '../fixtures/iib/ibm-node-palette.json';
import { testHost } from '../setup';
import { buildCompactSummary } from '../../copilot/MigrationLMTools';
import { defaultParserRegistry } from '../../parsers';
import {
    IIBEsqlParser,
    IIBMapParser,
    IIBMessageFlowParser,
    IIBPolicyParser,
    IIBProjectParser,
    IIB_DISCOVERY_CONNECTORS,
    IIB_NODE_CATALOG,
    discoveryKey,
    isKnownNodeType,
    lookupDiscoveryConnector,
    lookupNodeMapping,
    normalizeNodeType,
} from '../../parsers/iib';
import { ArtifactScanner } from '../../stages/discovery/ArtifactScanner';
import { IRValidator } from '../../ir/validation';
import { InventoryService } from '../../stages/discovery/InventoryService';
import { PlatformDetector } from '../../stages/discovery/PlatformDetector';
import { PlanningService } from '../../stages/planning/PlanningService';
import { ParsedArtifact, ScanResult } from '../../stages/discovery/types';

const fixturePath = path.resolve(__dirname, '../../../src/test/fixtures/iib/workspace');
const servicePath = path.join(fixturePath, 'OrderService');
const policyProjectPath = path.join(fixturePath, 'OrderPolicies');

type Loose = Record<string, unknown>;

function byName(scan: ScanResult, name: string, type: string): ParsedArtifact {
    const artifact = scan.parsedArtifacts.find((a) => a.name === name && a.type === type);
    assert.ok(artifact, `${type} artifact ${name} not found`);
    return artifact;
}

function iib(artifact: ParsedArtifact): Loose {
    return (artifact.ir.extensions as Record<string, Loose>).iib;
}

function action(artifact: ParsedArtifact, nodeId: string): Loose {
    const found = artifact.ir.actions.find((a) => a.id === `action-${artifact.name}-${nodeId}`);
    assert.ok(found, `action for node ${nodeId} not found in ${artifact.name}`);
    return found as unknown as Loose;
}

/** Writes a minimal ACE message flow: nodes are `[id, ComIbm type, attributes]`, wires `[from, terminal, to]`. */
function writeFlow(
    dir: string,
    name: string,
    nodes: [string, string, string?][],
    wires: [string, string, string][] = []
): string {
    const file = path.join(dir, `${name}.msgflow`);
    fs.writeFileSync(
        file,
        `<?xml version="1.0" encoding="UTF-8"?>
<ecore:EPackage xmi:version="2.0" xmlns:xmi="http://www.omg.org/XMI" xmlns:ecore="http://www.eclipse.org/emf/2002/Ecore" xmlns:eflow="http://www.ibm.com/wbi/2005/eflow" xmlns:utility="http://www.ibm.com/wbi/2005/eflow_utility" nsURI="${name}.msgflow" nsPrefix="${name}.msgflow">
  <eClassifiers xmi:type="eflow:FCMComposite" name="FCMComposite_1">
    <composition>
${nodes.map(([id, type, attrs = '']) => `      <nodes xmi:type="${type}.msgnode:FCMComposite_1" xmi:id="${id}" ${attrs}><translation xmi:type="utility:ConstantString" string="${id}"/></nodes>`).join('\n')}
${wires.map(([from, terminal, to]) => `      <connections xmi:type="eflow:FCMConnection" xmi:id="${from}-${terminal}-${to}" sourceNode="${from}" sourceTerminalName="OutTerminal.${terminal}" targetNode="${to}" targetTerminalName="InTerminal.in"/>`).join('\n')}
    </composition>
  </eClassifiers>
</ecore:EPackage>`
    );
    return file;
}

async function parseFlow(file: string) {
    const result = await new IIBMessageFlowParser().parse(file);
    assert.equal(result.success, true, file);
    assert.ok(result.ir);
    return result.ir;
}

describe('IBM IIB / ACE node catalog', () => {
    let workspace: string;
    beforeEach(() => {
        workspace = createWorkspace();
    });
    afterEach(() => disposeWorkspace(workspace));

    it('covers every built-in node in the ACE 12 and ACE 13 palettes and older IIB versions', () => {
        const names = [
            ...palette.ace12Builtin,
            ...palette.ace13Additions,
            ...palette.olderVersions,
        ];
        assert.deepEqual(
            names.filter((name) => !isKnownNodeType(name.replace(/\s+/g, ''))),
            []
        );
        // ...and the catalog has no node that IBM does not document.
        const ibm = new Set(names.map((name) => discoveryKey(name)));
        assert.deepEqual(
            IIB_NODE_CATALOG.filter(
                (entry) =>
                    ![entry.name, ...(entry.aliases ?? [])].some((n) => ibm.has(discoveryKey(n)))
            ).map((entry) => entry.name),
            []
        );
    });

    it('documents every IBM node and discovery application in the mapping skill', () => {
        const skill = fs.readFileSync(
            path.resolve(
                __dirname,
                '../../../resources/skills/source-to-logic-apps-mapping/iib/SKILL.md'
            ),
            'utf8'
        );
        const names = [
            ...palette.ace12Builtin,
            ...palette.ace13Additions,
            ...palette.olderVersions,
        ];
        assert.deepEqual(
            names.filter((name) => !skill.includes(`| ${name} |`)),
            []
        );
        assert.deepEqual(
            IIB_DISCOVERY_CONNECTORS.filter((c) => !skill.includes(`| ${c.app} |`)).map(
                (c) => c.app
            ),
            []
        );
    });

    it('documents the IIB runtime semantics that decide migration parity', () => {
        const skillsRoot = path.resolve(__dirname, '../../../resources/skills');
        const required: Record<string, string[]> = {
            'source-to-logic-apps-mapping': [
                'Runtime Semantics That Decide Parity',
                'destinationAndMessage',
                'DELETE NONE',
                'WildcardMatch',
                'labelPrefix',
                'IgnoreMissed',
                'EmailOutputHeader',
                'week-year',
                'Route To Last',
                'timeoutLocation',
                'asyncRequestCorrelator',
                'parsedRecordSequence',
                'X-Original-HTTP-Command',
                'JSON.Array',
                'Invoice[1]',
                'RESTORED',
            ],
            'analyse-source-design': [
                'attributeLinks',
                'internal_npcompiler',
                'DEAD_CODE',
                'asynchronous RESPONSE nodes',
                'EVERY node without an incoming wire',
            ],
            'detect-logical-groups': ['uniqueIdentifier', 'attributeLinks', 'TCP/IP pairs'],
            'dependency-and-decompilation-analysis': [
                'WBIMB_ESQL_SYS_LIB',
                'MbCredential',
                'mbsharedlib://',
                '__decompiled__',
            ],
            'logic-apps-planning-rules': [
                'Parity Policy',
                'DEAD_CODE',
                '3.2f Aggregation',
                '3.2g HTTP APIs',
            ],
            'workflow-json-generation-rules': [
                'IBM IIB / ACE Workflow Patterns',
                '"repetitions": 1',
                '"retryPolicy": { "type": "none" }',
                'relativePathParameters',
                '"operationId": "browseBatch"',
            ],
            'connections-json-generation-rules': [
                'Endpoints That Are Not Connections',
                'HTTP listener settings',
            ],
            'conversion-task-plan-rules': [
                'build-effective-config',
                'build-parity-fixtures',
                'Include the error paths',
            ],
            'runtime-validation-and-testing': [
                'Golden Parity Fixtures',
                'Prefer evidence from the real runtime',
            ],
            'dotnet-local-functions-logic-apps': [
                'EsqlDateFormat',
                'PageResultRequestControl',
                'public static class XPathCase',
            ],
            'no-stubs-code-generation': ['Parity Over Cleanup'],
            'cloud-deployment-and-testing': ['NodeTimeZone'],
        };
        const missing = Object.entries(required).flatMap(([skill, tokens]) => {
            const text = fs.readFileSync(path.join(skillsRoot, skill, 'iib', 'SKILL.md'), 'utf8');
            return tokens.filter((token) => !text.includes(token)).map((t) => `${skill}: ${t}`);
        });
        assert.deepEqual(missing, []);
    });

    it('resolves the XMI types used in .msgflow files to the palette node', () => {
        const xmiTypes = { ...palette.xmiTypes, ...palette.xmiTypesInferred };
        const resolved = Object.entries(xmiTypes).map(([name, type]) => [
            name,
            lookupNodeMapping(normalizeNodeType(`${type}.msgnode`)).name,
        ]);
        assert.deepEqual(
            resolved.filter(([name, actual]) => name !== actual),
            []
        );
    });

    it('maps every IBM discovery connector node to its application', () => {
        const unresolved: string[] = [];
        for (const token of [
            ...palette.ace12DiscoveryTokens.request,
            ...palette.ace13DiscoveryTokens,
        ]) {
            const mapping = lookupNodeMapping(`ApplicationConnectorRequest_${token}`);
            if (!mapping.discovery || mapping.role !== 'request' || mapping.family !== 'saas') {
                unresolved.push(token);
            }
        }
        for (const token of palette.ace12DiscoveryTokens.input) {
            const mapping = lookupNodeMapping(`ApplicationConnectorInput_${token}`);
            if (!mapping.discovery?.input || !mapping.trigger) {
                unresolved.push(`${token} (input)`);
            }
        }
        const ibmApps = new Set<string>();
        for (const node of palette.ace13DiscoveryNodes) {
            const name = node.replace(/\s*\(deprecated\)$/, '');
            const app = name.replace(/ (Input|Request)$/, '');
            const match = lookupDiscoveryConnector(name.replace(/\s+/g, ''));
            const isInput = name.endsWith(' Input');
            const sameApp =
                match &&
                [match.connector.app, ...(match.connector.tokens ?? [])].some(
                    (n) => discoveryKey(n) === discoveryKey(app)
                );
            if (!match || !sameApp || match.kind !== (isInput ? 'input' : 'request')) {
                unresolved.push(node);
            } else {
                ibmApps.add(match.connector.app);
            }
        }
        assert.deepEqual(unresolved, []);

        // Only IBM applications, with an Input node exactly where IBM ships one.
        const appOf = (nodeType: string) =>
            lookupDiscoveryConnector(nodeType.replace(/\s+/g, ''))?.connector.app;
        for (const token of palette.ace12DiscoveryTokens.request) {
            ibmApps.add(appOf(`ApplicationConnectorRequest_${token}`) ?? token);
        }
        const ibmInputs = new Set(
            [
                ...palette.ace13DiscoveryNodes.filter((n) => n.endsWith(' Input')),
                ...palette.ace12DiscoveryTokens.input.map((t) => `ApplicationConnectorInput_${t}`),
            ].map(appOf)
        );
        assert.deepEqual(
            IIB_DISCOVERY_CONNECTORS.filter((c) => !ibmApps.has(c.app)).map((c) => c.app),
            []
        );
        assert.deepEqual(
            IIB_DISCOVERY_CONNECTORS.filter((c) => Boolean(c.input) !== ibmInputs.has(c.app)).map(
                (c) => c.app
            ),
            []
        );
    });

    it('uses Logic Apps built-in connector ids that exist in the reference catalog', () => {
        const catalog = fs.readFileSync(
            path.resolve(
                __dirname,
                '../../../resources/referenceWorkflowsAndConnections/catalog.json'
            ),
            'utf8'
        );
        const missing = IIB_DISCOVERY_CONNECTORS.filter(
            (c) =>
                c.connector?.startsWith('/serviceProviders/') &&
                !catalog.includes(`"${c.connector}"`)
        ).map((c) => c.connector);
        assert.deepEqual(missing, []);
        for (const c of IIB_DISCOVERY_CONNECTORS.filter((entry) => entry.connector)) {
            assert.ok(c.logicApps && c.trigger !== undefined, c.app);
        }
    });

    it('parses ACE connector, discovery connector, If and Terminate nodes from real XMI types', async () => {
        const ir = await parseFlow(
            writeFlow(
                workspace,
                'Tickets',
                [
                    [
                        'Orders',
                        'com_ibm_connector_kafka_ComIbmEventInput',
                        'topicName="orders" bootstrapServers="broker:9092" groupId="ace"',
                    ],
                    ['Check', 'ComIbmJSONataIf'],
                    [
                        'Incident',
                        'ComIbmApplicationConnectorRequest_servicenow',
                        'applicationConnectorType="servicenow"',
                    ],
                    [
                        'Shift',
                        'ComIbmApplicationConnectorRequest_kronos',
                        'applicationConnectorType="kronos"',
                    ],
                    [
                        'Weather',
                        'ComIbmApplicationConnectorRequest_ibmtwc',
                        'applicationConnectorType="ibmtwc"',
                    ],
                    ['Stop', 'ComIbmTerminate'],
                ],
                [
                    ['Orders', 'out', 'Check'],
                    ['Check', 'Critical', 'Incident'],
                    ['Check', 'Staffing', 'Shift'],
                    ['Check', 'Else', 'Stop'],
                    ['Incident', 'out', 'Weather'],
                ]
            )
        );
        const find = (id: string) =>
            ir.actions.find((a) => a.id === `action-Tickets-${id}`) as unknown as Loose;
        const gap = (id: string) =>
            ir.gaps.find((g) => g.id === `gap-iib-Tickets-${id}`) as unknown as Loose | undefined;
        const target = (id: string) => find(id).targetMapping as Loose;

        assert.equal(ir.triggers[0].type, 'kafka');
        assert.deepEqual(ir.triggers[0].config, {
            topicName: 'orders',
            bootstrapServers: 'broker:9092',
            groupId: 'ace',
        });
        assert.equal(find('Check').type, 'switch');
        assert.deepEqual(Object.keys(find('Check').cases as Loose), ['Critical', 'Staffing']);
        assert.deepEqual(find('Check').default, { actions: ['action-Tickets-Stop'] });
        assert.equal(find('Stop').type, 'terminate');

        assert.equal(target('Incident').connector, 'service-now');
        assert.equal(target('Incident').gap, false);
        assert.equal((find('Incident').config as Loose).applicationConnectorType, 'servicenow');
        assert.equal(gap('Incident'), undefined);
        assert.equal(target('Shift').connector, 'ukgprohcm');
        assert.equal(gap('Shift')?.severity, 'low');
        assert.equal(gap('Shift')?.title, 'UKG Request node "Shift"');
        assert.equal(find('Weather').type, 'http-call');
        assert.equal(gap('Weather')?.severity, 'medium');
        assert.equal(gap('Weather')?.category, 'unsupported-adapter');

        const connections = Object.fromEntries(ir.connections.map((c) => [c.id, c.type]));
        assert.equal(connections['iib-kafka-orders'], 'kafka');
        assert.equal(connections['iib-saas-servicenow'], 'custom');
        assert.equal(connections['iib-saas-kronos'], 'custom');
        assert.equal(connections['iib-saas-ibmtwc'], 'rest');
        const extension = (ir.extensions as Record<string, Loose>).iib;
        assert.deepEqual(extension.unmappedNodeTypes, []);
        const incident = (extension.nodes as Loose[]).find((n) => n.id === 'Incident');
        assert.equal(incident?.paletteName, 'ServiceNow Request');

        const events = await parseFlow(
            writeFlow(workspace, 'Events', [
                ['Push', 'ComIbmApplicationConnectorInput_github'],
                ['Bus', 'ComIbmMicrosoftAzureServiceBusInput'],
                ['Amqp', 'ComIbmAMQPConsumer', 'sourceAddress="orders" hostname="broker"'],
                ['Custom', 'ComIbmApplicationConnectorRequest_acmeerp'],
            ])
        );
        const triggers = Object.fromEntries(events.triggers.map((t) => [t.name, t]));
        assert.equal(triggers.Push.type, 'custom');
        assert.equal(triggers.Push.category, 'polling');
        assert.equal(triggers.Bus.type, 'service-bus');
        assert.equal(triggers.Amqp.type, 'service-bus');
        assert.ok(events.connections.some((c) => c.id === 'iib-amqp-orders'));
        assert.deepEqual((events.extensions as Record<string, Loose>).iib.unmappedNodeTypes, [
            'ApplicationConnectorRequest_acmeerp',
        ]);
    });

    it('links callable flows and MQTT topics, and maps the Scheduler to a timer trigger', async () => {
        const callee = await parseFlow(
            writeFlow(
                workspace,
                'Callee',
                [
                    ['In', 'ComIbmCallableInput', 'endpointName="OrderLookup"'],
                    ['Out', 'ComIbmCallableReply'],
                ],
                [['In', 'out', 'Out']]
            )
        );
        const caller = await parseFlow(
            writeFlow(
                workspace,
                'Caller',
                [
                    ['Http', 'ComIbmWSInput', 'URLSpecifier="/orders"'],
                    ['Lookup', 'ComIbmCallableFlowInvoke', 'targetEndpointName="OrderLookup"'],
                    ['Reply', 'ComIbmWSReply'],
                ],
                [
                    ['Http', 'out', 'Lookup'],
                    ['Lookup', 'out', 'Reply'],
                ]
            )
        );
        const alerts = await parseFlow(
            writeFlow(
                workspace,
                'Alerts',
                [
                    ['Tick', 'ComIbmScheduler', 'interval="300" startTime="08:00"'],
                    ['Publish', 'ComIbmMQTTPublish', 'topicName="plant/alerts"'],
                ],
                [['Tick', 'out', 'Publish']]
            )
        );
        const monitor = await parseFlow(
            writeFlow(workspace, 'Monitor', [
                ['Sub', 'ComIbmMQTTSubscribe', 'topicName="plant/alerts"'],
            ])
        );

        assert.deepEqual(callee.triggers[0].config, { endpointName: 'OrderLookup' });
        const invoke = caller.actions.find(
            (a) => a.id === 'action-Caller-Lookup'
        ) as unknown as Loose;
        assert.equal(invoke.type, 'call-workflow');
        assert.equal((invoke.config as Loose).targetEndpointName, 'OrderLookup');
        for (const ir of [callee, caller]) {
            assert.ok(ir.connections.some((c) => c.id === 'iib-callable-OrderLookup'));
        }

        assert.equal(alerts.triggers[0].type, 'timer');
        assert.deepEqual(alerts.triggers[0].config, { interval: '300', startTime: '08:00' });
        for (const ir of [alerts, monitor]) {
            assert.ok(ir.connections.some((c) => c.id === 'iib-mqtt-plant/alerts'));
        }
    });
});

describe('IBM IIB / ACE Discovery stage', () => {
    let workspace: string;
    let scan: ScanResult;
    beforeEach(async () => {
        workspace = createWorkspace();
        scan = await ArtifactScanner.getInstance().scan(fixturePath, 'iib');
    });
    afterEach(() => disposeWorkspace(workspace));

    it('detects an ACE workspace from flows, ESQL, descriptors, and policies', async () => {
        const detection = await PlatformDetector.getInstance().detect(fixturePath);
        assert.equal(detection.platform, 'iib');
        assert.equal(detection.version, 'ACE 11+');
        assert.equal(detection.confidence, 100);
        assert.ok(detection.indicators.some((i) => i.match.includes('message flow/subflow')));
        assert.ok(detection.indicators.some((i) => i.match.includes('ESQL')));
        assert.deepEqual(detection.alternativePlatforms, []);
    });

    it('discovers every fixture file with IIB categories and no parse errors', () => {
        assert.deepEqual(scan.parseErrors, []);
        assert.deepEqual(scan.skippedFiles, []);
        assert.deepEqual(
            scan.parsedArtifacts.map((a) => a.sourcePath.split(path.sep).join('/')).sort(),
            [...sample.files].sort()
        );
        const categories = Object.fromEntries(
            scan.parsedArtifacts.map((a) => [a.sourcePath.split(path.sep).join('/'), a.type])
        );
        assert.equal(categories['OrderService/OrderIntake.msgflow'], 'flow');
        assert.equal(categories['OrderService/AuditReject.subflow'], 'flow');
        assert.equal(categories['OrderService/com/contoso/orders/OrderLogic.esql'], 'esql');
        assert.equal(categories['OrderService/OrderToShipment.map'], 'map');
        assert.equal(categories['OrderPolicies/OrderMQ.policyxml'], 'policy');
        for (const artifact of scan.parsedArtifacts) {
            assert.equal(artifact.ir.metadata.source.platform, 'iib', artifact.sourcePath);
        }
    });

    it('converts the message flow node graph into a trigger, wired actions, and gaps', () => {
        const flow = byName(scan, 'OrderIntake', 'flow');
        const [trigger] = flow.ir.triggers as unknown as Loose[];
        assert.equal(flow.ir.triggers.length, 1);
        assert.equal(trigger.id, 'trigger-OrderIntake-OrdersIn');
        assert.equal((trigger.config as Loose).queueName, 'ORDERS.IN');
        assert.equal((trigger.targetMapping as Loose).connector, 'mq');

        const validate = action(flow, 'Validate');
        assert.equal(validate.type, 'azure-function');
        assert.equal(
            validate.runAfter,
            undefined,
            'first node after the input node starts the workflow'
        );
        assert.deepEqual(validate.config, {
            language: 'esql',
            functionName: 'ValidateOrder',
            esqlModule: 'ValidateOrder',
            brokerSchema: 'com.contoso.orders',
            routine: 'Main',
            dataSource: 'ORDERSDB',
            esqlFile: 'OrderLogic',
        });

        assert.equal(action(flow, 'IsPriority').type, 'condition');
        const toShipment = action(flow, 'ToShipment');
        assert.equal(toShipment.type, 'transform');
        assert.equal((toShipment.config as Loose).mapReference, 'OrderToShipment');
        assert.deepEqual(toShipment.runAfter, { 'action-OrderIntake-IsPriority': ['Succeeded'] });

        const reject = action(flow, 'Reject');
        assert.equal(reject.type, 'call-workflow');
        assert.equal((reject.config as Loose).workflowName, 'AuditReject');
        // IIB runs Reject when EITHER wire fires; runAfter keeps one satisfiable predecessor.
        assert.deepEqual(reject.runAfter, { 'action-OrderIntake-Validate': ['Failed'] });
        const rejectSource = (reject.sourceMapping as Record<string, Loose>).iib;
        assert.equal(rejectSource.joinMode, 'any');
        assert.deepEqual(rejectSource.alternatePredecessors, [
            {
                node: 'IsPriority',
                terminal: 'false',
                state: 'Succeeded',
                ref: 'action-OrderIntake-IsPriority',
            },
        ]);
        assert.deepEqual(action(flow, 'IsPriority').branches, {
            true: { actions: ['action-OrderIntake-ToShipment'] },
            false: { actions: ['action-OrderIntake-Reject'] },
        });

        // The input node's catch terminal runs only when the run fails.
        assert.deepEqual(action(flow, 'OnError').runAfter, {
            'trigger-OrderIntake-OrdersIn': ['Failed', 'TimedOut'],
        });
        assert.deepEqual(
            flow.ir.errorHandling?.handlers.map((h) => [h.id, h.type, h.actions]),
            [
                [
                    'handler-OrderIntake-OrdersIn-catch',
                    'catch',
                    [{ id: 'action-OrderIntake-OnError', type: 'call-workflow' }],
                ],
            ]
        );
        assert.deepEqual(iib(flow).unreachableNodes, []);

        assert.deepEqual(
            flow.ir.gaps.map((g) => g.id),
            [
                'gap-iib-OrderIntake-Validate',
                'gap-iib-OrderIntake-ToShipment',
                'gap-iib-missing-OrderIntake-Subflow-SharedErrorHandler',
            ]
        );
        assert.deepEqual(flow.ir.gaps[0].affectedElements, [
            '#/actions/action-OrderIntake-Validate',
        ]);
        assert.deepEqual(iib(flow).unresolvedSubflows, ['SharedErrorHandler']);
        assert.deepEqual(iib(flow).unresolvedEsqlModules, []);
        assert.deepEqual(iib(flow).unresolvedMaps, []);
        assert.deepEqual(iib(flow).promotedProperties, ['rejectQueue']);
        assert.deepEqual(
            flow.ir.dependencies?.customCode?.map((d) => [
                d.name,
                (d as unknown as Loose).assemblyRef,
                d.usedBy,
            ]),
            [
                ['ValidateOrder', 'OrderLogic', ['#/actions/action-OrderIntake-Validate']],
                ['IsPriority', 'OrderLogic', ['#/actions/action-OrderIntake-IsPriority']],
            ]
        );
    });

    it('exposes the IIB node graph to the agent through migration_getArtifactDetails', () => {
        const flow = byName(scan, 'OrderIntake', 'flow');
        assert.equal(buildCompactSummary(flow).iib, undefined, 'search results stay compact');

        // The tool returns JSON, so assert on what the agent actually receives.
        const details = JSON.parse(
            JSON.stringify(buildCompactSummary(flow, { includeIibDetails: true }).iib)
        ) as Loose;
        assert.equal((details.nodes as unknown[]).length, iib(flow).nodeCount);
        assert.equal((details.wires as unknown[]).length, iib(flow).connectionCount);
        assert.deepEqual(details.unresolvedSubflows, ['SharedErrorHandler']);
        assert.deepEqual(details.entryPoints, [
            {
                name: 'Orders In',
                type: 'custom',
                nodeType: 'MQInput',
                config: { queueName: 'ORDERS.IN' },
                logicAppsTrigger: 'IBM MQ built-in trigger: Receive messages',
            },
        ]);
        assert.deepEqual(details.esqlFiles, [
            {
                module: 'ValidateOrder',
                qualifiedName: 'com.contoso.orders.ValidateOrder',
                esqlFile: 'OrderLogic',
                usedBy: ['#/actions/action-OrderIntake-Validate'],
            },
            {
                module: 'IsPriority',
                qualifiedName: 'com.contoso.orders.IsPriority',
                esqlFile: 'OrderLogic',
                usedBy: ['#/actions/action-OrderIntake-IsPriority'],
            },
        ]);
        assert.deepEqual(
            (details.gaps as Loose[]).map((g) => g.id),
            flow.ir.gaps.map((g) => g.id)
        );
        assert.equal(details.truncated, undefined);

        const esql = buildCompactSummary(byName(scan, 'OrderLogic', 'esql'), {
            includeIibDetails: true,
        }).iib as Loose;
        assert.equal(esql.recommendedTarget, 'dotnet-local-function');
    });

    it('links producer and consumer flows through the shared MQ queue connection', () => {
        const intake = byName(scan, 'OrderIntake', 'flow');
        const dispatch = byName(scan, 'ShipmentDispatch', 'flow');
        assert.deepEqual(
            intake.ir.connections.map((c) => c.id),
            ['iib-mq-queue-ORDERS.IN', 'iib-datasource-ORDERSDB', 'iib-mq-queue-SHIPMENTS.OUT']
        );
        assert.deepEqual(
            dispatch.ir.connections.map((c) => c.id),
            ['iib-mq-queue-SHIPMENTS.OUT', 'iib-http-carrier.example.com']
        );
        const javaCompute = action(dispatch, 'Enrich');
        assert.equal((javaCompute.config as Loose).javaClass, 'com.contoso.ship.CarrierAdapter');
        assert.equal(dispatch.ir.gaps[0].severity, 'high');
    });

    it('treats subflows as invocable workflows without triggers', () => {
        const subflow = byName(scan, 'AuditReject', 'flow');
        assert.equal(iib(subflow).artifactKind, 'subflow');
        assert.deepEqual(subflow.ir.triggers, []);
        assert.equal(action(subflow, 'Audit').runAfter, undefined);
        assert.deepEqual(action(subflow, 'RejectOut').runAfter, {
            'action-AuditReject-Audit': ['Succeeded'],
        });
    });

    it('routes labels, keeps fan-in satisfiable, and never loops runAfter', async () => {
        const node = (id: string, type: string, attrs = '') =>
            `<nodes xmi:type="${type}.msgnode:FCMComposite_1" xmi:id="${id}" ${attrs}><translation xmi:type="utility:ConstantString" string="${id}"/></nodes>`;
        const wire = (from: string, terminal: string, to: string) =>
            `<connections xmi:type="eflow:FCMConnection" xmi:id="${from}-${terminal}-${to}" sourceNode="${from}" sourceTerminalName="OutTerminal.${terminal}" targetNode="${to}" targetTerminalName="InTerminal.in"/>`;
        const flowPath = path.join(workspace, 'Dispatch.msgflow');
        fs.writeFileSync(
            flowPath,
            `<?xml version="1.0" encoding="UTF-8"?>
<ecore:EPackage xmi:version="2.0" xmlns:xmi="http://www.omg.org/XMI" xmlns:ecore="http://www.eclipse.org/emf/2002/Ecore" xmlns:eflow="http://www.ibm.com/wbi/2005/eflow" xmlns:utility="http://www.ibm.com/wbi/2005/eflow_utility" nsURI="Dispatch.msgflow" nsPrefix="Dispatch.msgflow">
  <eClassifiers xmi:type="eflow:FCMComposite" name="FCMComposite_1">
    <composition>
      ${node('In', 'ComIbmWSInput')}
      ${node('Router', 'ComIbmRouteToLabel')}
      ${node('GetLabel', 'ComIbmLabel', 'labelName="get"')}
      ${node('PostLabel', 'ComIbmLabel', 'labelName="post"')}
      ${node('GetData', 'ComIbmCompute')}
      ${node('PostData', 'ComIbmCompute')}
      ${node('Reply', 'ComIbmWSReply')}
      ${node('Retry', 'ComIbmCompute')}
      ${node('Callback', 'ComIbmSOAPAsyncResponse')}
      ${node('Notify', 'ComIbmCompute')}
      ${node('DeadA', 'ComIbmCompute')}
      ${node('DeadB', 'ComIbmCompute')}
      ${wire('In', 'out', 'Router')}
      ${wire('GetLabel', 'out', 'GetData')}
      ${wire('PostLabel', 'out', 'PostData')}
      ${wire('GetData', 'out', 'Reply')}
      ${wire('PostData', 'out', 'Reply')}
      ${wire('PostData', 'failure', 'Retry')}
      ${wire('Retry', 'out', 'PostData')}
      ${wire('Callback', 'out', 'Notify')}
      ${wire('DeadA', 'out', 'DeadB')}
      ${wire('DeadB', 'out', 'DeadA')}
    </composition>
  </eClassifiers>
</ecore:EPackage>`
        );
        const result = await new IIBMessageFlowParser().parse(flowPath);
        assert.equal(result.success, true);
        assert.ok(result.ir);
        const ir = result.ir;
        const runAfter = (id: string) =>
            ir.actions.find((a) => a.id === `action-Dispatch-${id}`)?.runAfter;

        assert.equal(runAfter('Router'), undefined, 'entry action after the input node');
        assert.deepEqual(runAfter('GetLabel'), { 'action-Dispatch-Router': ['Succeeded'] });
        assert.deepEqual(runAfter('PostLabel'), { 'action-Dispatch-Router': ['Succeeded'] });
        const router = ir.actions.find(
            (a) => a.id === 'action-Dispatch-Router'
        ) as unknown as Loose;
        assert.deepEqual(router.cases, {
            get: { actions: ['action-Dispatch-GetLabel'] },
            post: { actions: ['action-Dispatch-PostLabel'] },
        });

        // Fan-in after exclusive branches: one predecessor in runAfter, the other recorded.
        assert.deepEqual(runAfter('Reply'), { 'action-Dispatch-GetData': ['Succeeded'] });
        // The Retry -> PostData loop stays out of runAfter.
        assert.deepEqual(runAfter('PostData'), { 'action-Dispatch-PostLabel': ['Succeeded'] });
        assert.deepEqual(runAfter('Retry'), { 'action-Dispatch-PostData': ['Failed'] });

        // An async response node starts its own thread without an incoming wire.
        assert.equal(runAfter('Callback'), undefined);
        assert.deepEqual(runAfter('Notify'), { 'action-Dispatch-Callback': ['Succeeded'] });
        // A loop no entry point reaches is flagged, not turned into a runAfter cycle.
        assert.equal(runAfter('DeadA'), undefined);
        assert.equal(runAfter('DeadB'), undefined);
        assert.deepEqual(((ir.extensions as Record<string, Loose>).iib as Loose).unreachableNodes, [
            'DeadA',
            'DeadB',
        ]);
        assert.deepEqual(
            new IRValidator().validate(ir).issues.filter((i) => i.severity === 'error'),
            []
        );
    });

    it('summarizes ESQL modules while ignoring comments and string literals', () => {
        const esql = byName(scan, 'OrderLogic', 'esql');
        const ext = iib(esql);
        assert.deepEqual(ext.modules, [
            { name: 'ValidateOrder', type: 'COMPUTE' },
            { name: 'IsPriority', type: 'FILTER' },
        ]);
        assert.equal(ext.brokerSchema, 'com.contoso.orders');
        assert.deepEqual(ext.externalVariables, ['MAX_ITEMS']);
        assert.deepEqual(ext.sharedVariables, ['orderCache']);
        const features = ext.features as Loose;
        assert.equal(features.passthru, 1);
        assert.equal(features.loops, 0);
        assert.equal(features.throwStatements, 1);
        assert.equal(ext.recommendedTarget, 'dotnet-local-function');
    });

    it('counts each ESQL loop once, not its END keyword', () => {
        const loops = (body: string) =>
            IIBEsqlParser.analyze('Loops', `CREATE COMPUTE MODULE M\n${body}\nEND MODULE;`).features
                .loops;
        assert.equal(loops('WHILE a < 3 DO SET a = a + 1; END WHILE; WHILE b DO END WHILE;'), 2);
        assert.equal(loops('REPEAT SET a = a + 1; UNTIL a > 3 END REPEAT;'), 1);
        assert.equal(loops('L1 : LOOP LEAVE L1; END LOOP L1;'), 1);
        assert.equal(loops('FOR item AS InputRoot.XMLNSC.Order.Item[] DO END FOR;'), 1);
    });

    it('parses graphical maps and masks secrets in ACE policies', () => {
        const map = byName(scan, 'OrderToShipment', 'map');
        assert.deepEqual(iib(map).transforms, { move: 2, assign: 1 });
        assert.equal(map.ir.maps[0].source?.schemaRef, 'OrderSchema.xsd');

        const policy = byName(scan, 'OrderMQ', 'policy');
        const [connection] = policy.ir.connections;
        assert.equal(connection.id, 'iib-policy-OrderMQ');
        assert.equal(policy.ir.metadata.id, 'iib-policyfile-OrderMQ');
        assert.equal(policy.ir.metadata.source.application, 'OrderPolicies');
        assert.equal(connection.type, 'mq-series');
        const config = connection.config as unknown as Loose;
        assert.equal(config.password, '***');
        assert.equal(config.queueManagerHostname, 'mq.contoso.example');
    });

    it('masks credentials in user-defined policy settings', async () => {
        const policyPath = path.join(workspace, 'Partner.policyxml');
        fs.writeFileSync(
            policyPath,
            `<policies><policy policyType="UserDefined" policyName="Partner" policyTemplate="UserDefined">
<apiKey>sk_live_123</apiKey><pwd>hunter2</pwd><accessToken>eyJhbGci</accessToken>
<clientSecret>s3cret</clientSecret><connectionString>Endpoint=sb://x/;SharedAccessKey=abc</connectionString>
<jdbcUrl>jdbc:db2://db:50000/ORD:user=app;password=pw;</jdbcUrl>
<tokenUrl>https://login.example/token</tokenUrl><endpointUrl>https://api.example</endpointUrl>
<saslMechanism>PLAIN</saslMechanism>
</policy></policies>`
        );
        const result = await new IIBPolicyParser().parse(policyPath);
        assert.ok(result.ir);
        assert.deepEqual(result.ir.connections[0].config, {
            policyType: 'UserDefined',
            apiKey: '***',
            pwd: '***',
            accessToken: '***',
            clientSecret: '***',
            connectionString: '***',
            jdbcUrl: '***',
            tokenUrl: 'https://login.example/token',
            endpointUrl: 'https://api.example',
            saslMechanism: 'PLAIN',
        });
    });

    it('parses application and policy projects with references and versions', async () => {
        const parser = new IIBProjectParser();
        assert.equal(parser.canParse(servicePath), true);
        assert.deepEqual(await parser.getProjectDependencies(servicePath), ['OrderCommonLib']);
        assert.equal(await parser.detectVersion(servicePath), 'IIB 9/10 or ACE');
        assert.equal(await parser.detectVersion(policyProjectPath), 'ACE 11+');
        const result = await parser.parse(servicePath);
        assert.equal(result.success, true);
        assert.ok(result.ir);
        assert.equal(result.ir.metadata.name, 'OrderService');
        const ext = (result.ir.extensions as Record<string, Loose>).iib;
        assert.equal(ext.projectType, 'application');
        assert.deepEqual(ext.artifactCounts, { flow: 3, map: 1, esql: 1 });
    });

    it('offers message flows and subflows for planning after discovery', async () => {
        await InventoryService.getInstance().createFromScanResult(scan, 'OrderService', 'ACE 11+');
        const flows = PlanningService.getInstance().buildFlowsFromDiscovery();
        assert.deepEqual(flows.map((f) => f.name).sort(), [
            'AuditReject',
            'OrderIntake',
            'ShipmentDispatch',
        ]);
    });

    it('records malformed flow XML as an explicit parse failure', async () => {
        const invalidPath = path.join(workspace, 'Broken.msgflow');
        fs.writeFileSync(invalidPath, '<');
        const result = await new IIBMessageFlowParser().parse(invalidPath);
        assert.equal(result.success, false);
        assert.equal(result.ir, null);
        assert.deepEqual(testHost.logs.splice(0), [
            { level: 'WARN', message: '[Parser] IIB flow file is not valid XML' },
        ]);
    });
});

describe('IBM IIB / ACE parsers do not affect other platforms', () => {
    let workspace: string;
    beforeEach(() => {
        workspace = createWorkspace();
    });
    afterEach(() => disposeWorkspace(workspace));

    it('never claims BizTalk or generic files', () => {
        const generic = [
            'BindingInfo.xml',
            'Schema.xsd',
            'Map.btm',
            'Orch.odx',
            'App.btproj',
            'a.json',
            'svc.wsdl',
        ];
        const iibParsers = [
            new IIBMessageFlowParser(),
            new IIBEsqlParser(),
            new IIBMapParser(),
            new IIBPolicyParser(),
            new IIBProjectParser(),
        ];
        for (const name of generic) {
            const file = path.join(workspace, name);
            fs.writeFileSync(file, '<root/>');
            for (const parser of iibParsers) {
                assert.equal(
                    parser.canParse(file),
                    false,
                    `${parser.constructor.name} claimed ${name}`
                );
            }
        }
        const sourceMap = path.join(workspace, 'bundle.js.map');
        fs.writeFileSync(sourceMap, '{"version":3,"mappings":""}');
        assert.equal(new IIBMapParser().canParse(sourceMap), false);
        assert.equal(defaultParserRegistry.findForPath(sourceMap), undefined);
    });

    it('keeps BizTalk detection and parser selection unchanged', async () => {
        const detection = await PlatformDetector.getInstance().detect(bizTalkFixturePath);
        assert.equal(detection.platform, 'biztalk');
        assert.ok(!detection.alternativePlatforms.some((p) => p.platform === 'iib'));

        const scan = await ArtifactScanner.getInstance().scan(bizTalkFixturePath, 'biztalk');
        assert.deepEqual(scan.parseErrors, []);
        for (const artifact of scan.parsedArtifacts) {
            assert.notEqual(artifact.parserId, 'iib', artifact.sourcePath);
            assert.notEqual(artifact.ir.metadata.source.platform, 'iib', artifact.sourcePath);
            assert.deepEqual(
                buildCompactSummary(artifact, { includeIibDetails: true }),
                buildCompactSummary(artifact),
                `migration_getArtifactDetails output changed for ${artifact.sourcePath}`
            );
        }
    });

    it('ships an IIB variant of every platform-specific agent skill', () => {
        const skillsRoot = path.resolve(__dirname, '../../../resources/skills');
        const platformSkills = fs
            .readdirSync(skillsRoot)
            .filter((name) => fs.existsSync(path.join(skillsRoot, name, 'mulesoft', 'SKILL.md')));
        assert.ok(platformSkills.length > 0);
        for (const skill of platformSkills) {
            const file = path.join(skillsRoot, skill, 'iib', 'SKILL.md');
            assert.ok(fs.existsSync(file), `missing ${skill}/iib/SKILL.md`);
            assert.match(
                fs.readFileSync(file, 'utf-8'),
                new RegExp(`^---\\r?\\nname: ${skill}\\r?\\n`)
            );
        }
    });
});
