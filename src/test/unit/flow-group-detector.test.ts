import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { createWorkspace, disposeWorkspace, discoverSample } from '../helpers/biztalk';
import { ArtifactScanner } from '../../stages/discovery/ArtifactScanner';
import { InventoryService } from '../../stages/discovery/InventoryService';
import {
    compareInventoryWithGroups,
    detectFlowGroups,
    findCrossGroupDependencies,
    findMissingProjectReferences,
    findUndeclaredSharedArtifacts,
    humanizeName,
    resolveGroupingMode,
    scopeEndpointsToFlow,
    simpleName,
    subscribedReceivePorts,
} from '../../stages/discovery/FlowGroupDetector';
import { ArtifactCategory, ParsedArtifact } from '../../stages/discovery/types';
import { createEmptyIRDocument, IRDocument } from '../../ir/types';
import { LLMFlowGenerator } from '../../services/LLMFlowGenerator';

const appRoot = path.resolve('/contoso-app');

function artifact(
    id: string,
    name: string,
    type: ArtifactCategory,
    relativePath: string,
    ir: Record<string, unknown> = {}
): ParsedArtifact {
    return {
        id,
        name,
        type,
        sourcePath: relativePath,
        absolutePath: path.join(appRoot, relativePath),
        ir: { ...createEmptyIRDocument(id, name, 'biztalk'), ...ir } as unknown as IRDocument,
        fileSize: 1,
        lastModified: '2026-01-01T00:00:00.000Z',
        parserId: 'test',
    };
}

const transform = (mapTypeName: string) => ({
    type: 'compose',
    actions: [
        {
            type: 'transform',
            config: { mapReference: mapTypeName },
            sourceMapping: { biztalk: { shapeType: 'Transform', mapTypeName } },
        },
    ],
});

const receive = (name: string, port: string, extra: Record<string, unknown> = {}) => ({
    name,
    sourceMapping: { biztalk: { receivePortName: port, adapterType: 'FILE', ...extra } },
});

const send = (name: string, adapterType: string, filter?: string) => ({
    name,
    sourceMapping: { biztalk: { adapterType, ...(filter ? { filter } : {}) } },
});

/** A BizTalk application with shared canonical schemas and one binding file for several flows. */
function sampleApplication(): ParsedArtifact[] {
    return [
        artifact(
            'orch-invoice',
            'InvoiceNotification',
            'orchestration',
            'Orchestrations/InvoiceNotification.odx',
            {
                actions: [
                    transform('Contoso.Maps.InvoiceToNotification'),
                    {
                        type: 'call-workflow',
                        sourceMapping: {
                            biztalk: {
                                shapeType: 'CallOrchestration',
                                calledOrchestration: 'Contoso.Orchestrations.SendNotification',
                            },
                        },
                    },
                ],
                extensions: {
                    biztalk: {
                        orchestrationName: 'InvoiceNotification',
                        namespace: 'Contoso.Orchestrations',
                        messageTypes: [
                            'Contoso.Cdm.Invoice',
                            'Contoso.Schemas.Notification',
                            'System.Xml.XmlDocument',
                        ],
                    },
                },
            }
        ),
        artifact(
            'orch-send',
            'SendNotification',
            'orchestration',
            'Orchestrations/SendNotification.odx'
        ),
        artifact(
            'orch-customer',
            'CustomerSync',
            'orchestration',
            'Orchestrations/CustomerSync.odx',
            {
                actions: [transform('Contoso.Maps.InvoiceToCustomer')],
                extensions: {
                    biztalk: { messageTypes: ['Contoso.Cdm.Invoice', 'Contoso.Schemas.Customer'] },
                },
            }
        ),
        artifact(
            'map-notification',
            'InvoiceToNotification',
            'map',
            'Maps/InvoiceToNotification.btm',
            {
                maps: [
                    {
                        id: 'm1',
                        name: 'InvoiceToNotification',
                        sourceSchema: 'Contoso.Cdm.Invoice',
                        targetSchema: 'Contoso.Schemas.Notification',
                    },
                ],
            }
        ),
        artifact('map-customer', 'InvoiceToCustomer', 'map', 'Maps/InvoiceToCustomer.btm', {
            maps: [
                {
                    id: 'm2',
                    name: 'InvoiceToCustomer',
                    sourceSchema: '..\\Cdm\\Invoice.xsd',
                    targetSchema: 'Contoso.Schemas.Customer',
                },
            ],
        }),
        artifact('schema-invoice', 'Invoice', 'schema', 'Cdm/Invoice.xsd'),
        artifact('schema-notification', 'Notification', 'schema', 'Schemas/Notification.xsd'),
        artifact('schema-customer', 'Customer', 'schema', 'Schemas/Customer.xsd'),
        artifact('schema-unused', 'Unused', 'schema', 'Schemas/Unused.xsd'),
        artifact('pipeline-receive', 'RcvInvoice', 'pipeline', 'Pipelines/RcvInvoice.btp'),
        artifact(
            'project-orchestrations',
            'Orchestrations',
            'custom-code',
            'Orchestrations/Orchestrations.btproj',
            {
                extensions: {
                    biztalk: {
                        projectReferences: [
                            path.join(appRoot, 'Cdm', 'Cdm.btproj'),
                            path.join(appRoot, 'Common', 'Common.btproj'),
                        ],
                    },
                },
            }
        ),
        artifact('project-cdm', 'Cdm', 'custom-code', 'Cdm/Cdm.btproj'),
        artifact('binding-app', 'Contoso.Application', 'binding', 'Deployment/Bindings.xml', {
            endpoints: {
                receive: [
                    receive('RL_Invoice_File', 'RP_Invoice', {
                        pipeline:
                            'Contoso.Pipelines.RcvInvoice, Contoso.Pipelines, Version=1.0.0.0, Culture=neutral',
                    }),
                    receive('RL_Customer_File', 'RP_Customer'),
                    receive('RL_Archive', 'RP_Archive'),
                    receive('RL_Orphan', 'RP_Orphan'),
                ],
                send: [
                    send('SP_Notification_SB', 'SB-Messaging'),
                    send(
                        'SP_Customer_Out',
                        'FILE',
                        '<?xml version="1.0"?><Filter><Group><Statement Property="BTS.ReceivePortName" Operator="0" Value="RP_Customer" /></Group></Filter>'
                    ),
                    send('SP_Archive', 'FILE', 'BTS.ReceivePortName == RP_Archive'),
                ],
            },
            extensions: {
                biztalk: {
                    orchestrationBindings: [
                        {
                            orchestrationName: 'Contoso.Orchestrations.InvoiceNotification',
                            portBindings: [
                                { portName: 'ReceiveInvoice', boundTo: 'RP_Invoice' },
                                { portName: 'SendNotification', boundTo: 'SP_Notification_SB' },
                            ],
                        },
                    ],
                },
            },
        }),
    ];
}

describe('Deterministic flow group detection', () => {
    it('groups call chains and messaging routes, sharing canonical schemas and bindings', () => {
        const result = detectFlowGroups(sampleApplication());

        assert.equal(result.detectionMode, 'deterministic');
        assert.deepEqual(
            result.groups.map((group) => [group.id, group.name]),
            [
                ['flow-customersync', 'Customer Sync'],
                ['flow-invoicenotification', 'Invoice Notification'],
                ['flow-rp-archive', 'RP Archive Route'],
                ['flow-rp-customer', 'RP Customer Route'],
            ]
        );

        const invoice = result.groups.find((group) => group.id === 'flow-invoicenotification');
        assert.ok(invoice);
        assert.deepEqual(invoice.artifactIds, [
            'binding-app',
            'map-notification',
            'orch-invoice',
            'orch-send',
            'pipeline-receive',
            'project-cdm',
            'project-orchestrations',
            'schema-invoice',
            'schema-notification',
        ]);
        assert.deepEqual(invoice.endpointNames, [
            'RL_Invoice_File',
            'RP_Invoice',
            'SP_Notification_SB',
        ]);
        assert.deepEqual(invoice.entryPoint, {
            type: 'receive-location',
            name: 'RL_Invoice_File',
        });
        assert.deepEqual(invoice.exitPoints, [{ type: 'send-port', name: 'SP_Notification_SB' }]);
        assert.equal(invoice.category, 'message-flow');
        assert.match(
            invoice.description,
            /Orchestrations: InvoiceNotification, SendNotification\./
        );
        assert.match(invoice.description, /Receives: RL_Invoice_File \(FILE\)\./);
        assert.match(invoice.description, /Sends: SP_Notification_SB \(SB-Messaging\)\./);

        const customer = result.groups.find((group) => group.id === 'flow-customersync');
        assert.ok(customer);
        assert.deepEqual(customer.artifactIds, [
            'map-customer',
            'orch-customer',
            'project-cdm',
            'project-orchestrations',
            'schema-customer',
            'schema-invoice',
        ]);
        assert.equal(customer.endpointNames, undefined);
        assert.equal(customer.category, 'business-process');

        const route = result.groups.find((group) => group.id === 'flow-rp-customer');
        assert.ok(route);
        assert.deepEqual(route.artifactIds, ['binding-app']);
        assert.deepEqual(route.endpointNames, [
            'RL_Customer_File',
            'RP_Customer',
            'SP_Customer_Out',
        ]);

        assert.deepEqual(result.sharedArtifactIds, [
            'binding-app',
            'project-cdm',
            'project-orchestrations',
            'schema-invoice',
        ]);
        assert.deepEqual(result.ungroupedArtifactIds, ['schema-unused']);
        assert.deepEqual(result.missingProjects, [
            {
                project: 'Common',
                path: path.join(appRoot, 'Common', 'Common.btproj'),
                referencedBy: ['Orchestrations'],
            },
        ]);
        assert.match(result.explanation, /Ports not linked to a flow [^:]*: RP_Orphan\./);
        assert.match(
            result.explanation,
            /Referenced projects missing from the source folder: Common/
        );
    });

    it('returns identical groups regardless of inventory order', () => {
        const artifacts = sampleApplication();
        const expected = detectFlowGroups(artifacts);
        for (const order of [
            [...artifacts].reverse(),
            [...artifacts.slice(5), ...artifacts.slice(0, 5)],
        ]) {
            assert.deepEqual(detectFlowGroups(order), expected);
        }
    });

    it('keeps the IDs of same-named flows when their clusters change', () => {
        const appA = artifact('c1111111', 'Process', 'orchestration', 'AppA/Process.odx');
        const appB = (calls?: string) =>
            artifact('c2222222', 'Process', 'orchestration', 'AppB/Process.odx', {
                actions: calls
                    ? [
                          {
                              type: 'call-workflow',
                              sourceMapping: {
                                  biztalk: {
                                      shapeType: 'CallOrchestration',
                                      calledOrchestration: calls,
                                  },
                              },
                          },
                      ]
                    : [],
            });
        const idOf = (groups: { id: string; artifactIds: string[] }[], artifactId: string) =>
            groups.find((group) => group.artifactIds.includes(artifactId))?.id;

        const before = detectFlowGroups([appA, appB()]).groups;
        const after = detectFlowGroups([
            appA,
            appB('Helper'),
            artifact('c0000000', 'Helper', 'orchestration', 'AppB/Helper.odx'),
        ]).groups;

        assert.notEqual(idOf(before, 'c1111111'), idOf(before, 'c2222222'));
        assert.match(idOf(before, 'c1111111') ?? '', /^flow-process-[0-9a-f]{6}$/);
        assert.equal(idOf(after, 'c1111111'), idOf(before, 'c1111111'));
        assert.equal(idOf(after, 'c2222222'), idOf(before, 'c2222222'));
    });

    it('links maps only to schemas with the exact referenced name', () => {
        const artifacts = [
            artifact('s-order', 'Order', 'schema', 'Schemas/Order.xsd', {
                schemas: [{ id: 's1', name: 'Order', targetNamespace: 'urn:order' }],
            }),
            artifact('s-po', 'PurchaseOrder', 'schema', 'Schemas/PurchaseOrder.xsd', {
                schemas: [{ id: 's2', name: 'PurchaseOrder', targetNamespace: 'urn:po' }],
            }),
            artifact('m-po', 'PurchaseOrderToInvoice', 'map', 'Maps/PO.btm', {
                maps: [
                    {
                        id: 'm',
                        name: 'PurchaseOrderToInvoice',
                        sourceSchema: 'Company.Schemas.PurchaseOrder',
                    },
                ],
            }),
        ];
        const edges = LLMFlowGenerator.getInstance()
            .buildArtifactConnectionGraph(artifacts)
            .connections.filter((c) => c.type === 'map-source-schema')
            .map((c) => `${c.fromId}->${c.toId}`);
        assert.deepEqual(edges, ['s-po->m-po']);
    });

    it('links schemas to the property schemas they use', () => {
        const schema = (id: string, name: string, propertySchemas: string[] = []) =>
            artifact(id, name, 'schema', `Schemas/${name}.xsd`, {
                schemas: [
                    {
                        id,
                        name,
                        targetNamespace: id,
                        sourceMapping: { biztalk: { propertySchemas } },
                    },
                ],
            });
        const edges = LLMFlowGenerator.getInstance()
            .buildArtifactConnectionGraph([
                schema('s-input', 'Input', ['.\\InputProperties.xsd']),
                schema('s-properties', 'InputProperties'),
                schema('s-other', 'Properties'),
            ])
            .connections.map((c) => `${c.fromId}->${c.toId} ${c.type}`);
        assert.deepEqual(edges, ['s-input->s-properties schema-reference']);
    });

    it('matches project references written with either path separator', () => {
        const references = [
            `${appRoot}/Cdm/Cdm.btproj`,
            [appRoot, 'Common', 'Common.btproj'].join('\\'),
        ];
        const missing = findMissingProjectReferences([
            artifact(
                'project-orch',
                'Orchestrations',
                'custom-code',
                'Orch/Orchestrations.btproj',
                {
                    extensions: { biztalk: { projectReferences: references } },
                }
            ),
            artifact('project-cdm', 'Cdm', 'custom-code', 'Cdm/Cdm.btproj'),
        ]);
        assert.deepEqual(
            missing.map((m) => m.project),
            ['Common']
        );
    });

    it('does not merge orchestrations whose names only overlap', () => {
        const result = detectFlowGroups([
            artifact('orch-order', 'Order', 'orchestration', 'Orch/Order.odx', {
                actions: [
                    {
                        type: 'call-workflow',
                        sourceMapping: {
                            biztalk: {
                                shapeType: 'StartOrchestration',
                                startedOrchestration: 'OrderStatus',
                            },
                        },
                    },
                ],
            }),
            artifact('orch-order-status', 'OrderStatus', 'orchestration', 'Orch/OrderStatus.odx'),
            artifact('orch-order-audit', 'OrderAudit', 'orchestration', 'Orch/OrderAudit.odx'),
        ]);
        assert.deepEqual(
            result.groups.map((group) => group.artifactIds),
            [['orch-order', 'orch-order-status'], ['orch-order-audit']]
        );
    });

    it('follows calls to an orchestration whose name looks like a file extension', () => {
        const result = detectFlowGroups([
            artifact('orch-receive', 'Receive', 'orchestration', 'Orch/Receive.odx', {
                actions: [
                    {
                        type: 'call-workflow',
                        sourceMapping: {
                            biztalk: {
                                shapeType: 'CallOrchestration',
                                calledOrchestration: 'Contoso.Orchestrations.Process',
                            },
                        },
                    },
                ],
            }),
            artifact('orch-process', 'Process', 'orchestration', 'Orch/Process.odx'),
        ]);
        assert.deepEqual(
            result.groups.map((group) => [group.id, group.artifactIds]),
            [['flow-receive', ['orch-process', 'orch-receive']]]
        );
    });

    it('keeps the loose flow-ref matching of other platforms', () => {
        const callEdges = (platform: 'biztalk' | 'mulesoft') => {
            const flow = (id: string, name: string, calls?: string): ParsedArtifact => ({
                ...artifact(id, name, 'flow', `${name}.xml`),
                ir: {
                    ...createEmptyIRDocument(id, name, platform),
                    actions: calls
                        ? [{ type: 'call-workflow', config: { workflowName: calls } }]
                        : [],
                } as unknown as IRDocument,
            });
            return LLMFlowGenerator.getInstance()
                .buildArtifactConnectionGraph([
                    flow('f1', 'main-flow', 'order-sub-flow'),
                    flow('f2', 'order-sub-flow-v2'),
                ])
                .connections.map((c) => c.type);
        };
        assert.deepEqual(callEdges('mulesoft'), ['call-workflow']);
        assert.deepEqual(callEdges('biztalk'), []);
    });
});

describe('Deterministic flow grouping of the BizTalk sample', () => {
    let workspace: string;

    beforeEach(() => {
        workspace = createWorkspace();
    });
    afterEach(() => disposeWorkspace(workspace));

    it('links the orchestration to its map, message schemas and projects', async () => {
        await discoverSample();
        const artifacts = await InventoryService.getInstance().getAllParsedArtifacts();
        const result = detectFlowGroups(artifacts);
        const nameOf = (id: string) => artifacts.find((a) => a.id === id)?.name;

        assert.equal(result.groups.length, 1);
        assert.equal(result.groups[0].id, 'flow-helloschedule');
        assert.equal(result.groups[0].name, 'Hello Schedule');
        assert.deepEqual(result.groups[0].artifactIds.map(nameOf).sort(), [
            'HelloSchedule',
            'InvoiceSchema',
            'Maps',
            'Orchestrations',
            'POSchema',
            'POToInvoice',
            'Schemas',
        ]);
        assert.deepEqual(result.ungroupedArtifactIds.map(nameOf), ['HelloApplicationDeployment']);
        assert.deepEqual(result.sharedArtifactIds, []);
        assert.deepEqual(result.missingProjects, []);
        assert.deepEqual(findMissingProjectReferences(artifacts), []);
    });

    it('reports referenced projects that were not scanned', async () => {
        await discoverSample();
        const artifacts = (await InventoryService.getInstance().getAllParsedArtifacts()).filter(
            (a) => a.name !== 'Schemas' && a.name !== 'POSchema' && a.name !== 'InvoiceSchema'
        );
        assert.deepEqual(
            findMissingProjectReferences(artifacts).map((missing) => [
                missing.project,
                missing.referencedBy,
            ]),
            [['Schemas', ['Maps', 'Orchestrations']]]
        );
    });
});

describe('Deterministic flow grouping of BizTalk source files', () => {
    let workspace: string;

    beforeEach(() => {
        workspace = createWorkspace();
    });
    afterEach(() => disposeWorkspace(workspace));

    /** A designer element with its properties and nested elements, as stored in `.odx` files. */
    const shape = (type: string, properties: Record<string, string>, ...children: string[]) =>
        `<om:Element Type="${type}">${Object.entries(properties)
            .map(([name, value]) => `<om:Property Name="${name}" Value="${value}" />`)
            .join('')}${children.join('')}</om:Element>`;
    const message = (type: string) =>
        shape('MessageDeclaration', { Type: type, Name: 'Message_1' });
    const call = (orchestration: string) =>
        shape('Call', { Invokee: orchestration, Name: 'Call_1' });
    const transform = (map: string) =>
        shape('Construct', { Name: 'Construct_1' }, shape('Transform', { ClassName: map }));
    const odx = (
        namespace: string,
        name: string,
        content: { declares?: string; messages?: string; body?: string }
    ) =>
        '#if __DESIGNER_DATA\r\n#error Do not define __DESIGNER_DATA.\r\n' +
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>\r\n' +
        '<om:MetaModel xmlns:om="http://schemas.microsoft.com/BizTalk/2003/DesignerData">' +
        shape(
            'Module',
            { Name: namespace },
            content.declares ?? '',
            shape(
                'ServiceDeclaration',
                { Name: name },
                content.messages ?? '',
                shape('ServiceBody', { Signal: 'False' }, content.body ?? '')
            )
        ) +
        '</om:MetaModel>\r\n#endif // __DESIGNER_DATA\r\n';
    const xsd = (name: string, annotations = '') =>
        `<xs:schema xmlns:b="http://schemas.microsoft.com/BizTalk/2003" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:${name}">${annotations}<xs:element name="${name}" type="xs:string" /></xs:schema>`;
    const btproj = (assembly: string, items: string) =>
        `<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup><AssemblyName>${assembly}</AssemblyName></PropertyGroup><ItemGroup>${items}</ItemGroup></Project>`;
    const binding = (orchestration: string, port: string, pipeline = 'Contoso.Receive') =>
        `<BindingInfo><ModuleRefCollection><ModuleRef Name="Contoso"><Services><Service Name="${orchestration}"><Ports><Port Name="Port_1" BindingOption="1"><ReceivePortRef Name="${port}" /></Port></Ports></Service></Services></ModuleRef></ModuleRefCollection><SendPortCollection /><ReceivePortCollection><ReceivePort Name="${port}" IsTwoWay="false"><ReceiveLocations><ReceiveLocation Name="${port}_File"><Address>C:\\in\\*.xml</Address><ReceiveLocationTransportType Name="FILE" /><ReceivePipeline Name="${pipeline}" FullyQualifiedName="${pipeline}, Contoso" Type="1" /></ReceiveLocation></ReceiveLocations></ReceivePort></ReceivePortCollection></BindingInfo>`;

    const detect = async (files: Record<string, string>) => {
        for (const [file, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true });
            fs.writeFileSync(path.join(workspace, file), content);
        }
        const scan = await ArtifactScanner.getInstance().scan(workspace, 'biztalk');
        assert.deepEqual(scan.parseErrors, []);
        await InventoryService.getInstance().createFromScanResult(scan, 'Contoso');
        const artifacts = await InventoryService.getInstance().getAllParsedArtifacts();
        const fileOf = (id: string) => {
            const found = artifacts.find((a) => a.id === id);
            return path
                .relative(workspace, path.resolve(workspace, found?.sourcePath ?? ''))
                .replace(/\\/g, '/');
        };
        return { groups: detectFlowGroups(artifacts).groups, fileOf };
    };
    /** Scan the files and return the files of each flow, by flow ID. */
    const groupFiles = async (files: Record<string, string>) => {
        const { groups, fileOf } = await detect(files);
        return Object.fromEntries(
            groups.map((group) => [group.id, group.artifactIds.map(fileOf).sort()])
        );
    };

    const expression = shape('Expression', { Name: 'Expression_1' });
    const steps = call('Contoso.Notify') + transform('Contoso.OrderToInvoice');
    const branches = {
        'an else branch': shape(
            'Decision',
            { Name: 'Decide' },
            shape('DecisionBranch', { Name: 'Rule_1', Expression: 'true' }, expression),
            shape('DecisionBranch', { IsGhostBranch: 'True', Name: 'Else' }, steps)
        ),
        'a group': shape('Task', { Name: 'Group' }, expression, steps),
        'a listen branch': shape(
            'Listen',
            { Name: 'Listen' },
            shape('ListenBranch', { Name: 'Branch' }, steps)
        ),
        'an exception handler': shape(
            'Scope',
            { Name: 'Scope' },
            shape('Catch', { Name: 'Catch', ExceptionType: 'General Exception' }, steps)
        ),
    };
    for (const [branch, body] of Object.entries(branches)) {
        it(`follows calls and maps nested in ${branch}`, async () => {
            const flows = await groupFiles({
                'Receive.odx': odx('Contoso', 'Receive', { body }),
                'Notify.odx': odx('Contoso', 'Notify', { body: expression }),
                'OrderToInvoice.btm':
                    '<mapsource Name="BizTalk Map"><SrcTree /><TrgTree /></mapsource>',
            });
            assert.deepEqual(flows, {
                'flow-receive': ['Notify.odx', 'OrderToInvoice.btm', 'Receive.odx'],
            });
        });
    }

    it('joins orchestrations whose ports are bound directly to each other', async () => {
        const port = (modifier: string, type: string, partner: string) =>
            shape(
                'PortDeclaration',
                { PortModifier: modifier, Name: 'Port_1' },
                shape('DirectBindingAttribute', {
                    PartnerPort: 'Port_1',
                    PartnerService: partner,
                    DirectBindingType: type,
                })
            );
        const orchestration = (name: string, ports = '') =>
            odx('Contoso', name, { messages: ports, body: expression });
        const flows = await groupFiles({
            // Either end can name the other one; the owner of the binding names itself
            'Archive.odx': orchestration(
                'Archive',
                port('Implements', 'PartnerPort', 'Contoso.Order')
            ),
            'Cancel.odx': orchestration(
                'Cancel',
                port('Implements', 'PartnerPort', 'Contoso.Cancel')
            ),
            'Order.odx': orchestration(
                'Order',
                port('Uses', 'PartnerPort', 'Contoso.Order') +
                    port('Uses', 'PartnerPort', 'Contoso.Cancel')
            ),
            'Report.odx': orchestration('Report', port('Implements', 'MessageBox', '')),
        });
        assert.deepEqual(flows, {
            'flow-order': ['Archive.odx', 'Cancel.odx', 'Order.odx'],
            'flow-report': ['Report.odx'],
        });
    });

    it('adds the schemas of multi-part messages and pipelines with their imports', async () => {
        const reference = (location: string) =>
            `<xs:annotation><xs:appinfo><b:imports><b:namespace prefix="p" uri="urn:p" location="${location}" /></b:imports></xs:appinfo></xs:annotation>`;
        const part = shape('PartDeclaration', { ClassName: 'Contoso.Order', Name: 'Body' });
        const flows = await groupFiles({
            // The multi-part type is declared in another orchestration file, which is not a flow
            'Contract.odx': odx('Contoso', 'Contract', {
                declares: shape('MultipartMessageType', { Name: 'OrderMessage' }, part),
            }),
            'Receive.odx': odx('Contoso', 'Receive', {
                messages: message('Contoso.OrderMessage'),
                body: expression,
            }),
            'Order.xsd': xsd('Order', reference('.\\Properties.xsd')),
            'Properties.xsd': xsd('Properties', '<xs:import schemaLocation=".\\Common.xsd" />'),
            'Common.xsd': xsd('Common'),
            'Batch.xsd': xsd('Batch'),
            'Unused.xsd': xsd('Unused'),
            'Receive.btp':
                '<Document><PolicyFilePath>BTSReceivePolicy.xml</PolicyFilePath><Stages><Stage CategoryId="1"><Components><Component><Name>Microsoft.BizTalk.Component.FFDasmComp</Name><Properties><Property Name="DocumentSpecNames"><Value>Contoso.Batch|Contoso.Order</Value></Property></Properties></Component></Components></Stage></Stages></Document>',
            'Bindings.xml': binding('Contoso.Receive', 'RP_Orders'),
        });
        assert.deepEqual(flows, {
            'flow-receive': [
                'Batch.xsd',
                'Bindings.xml',
                'Common.xsd',
                'Order.xsd',
                'Properties.xsd',
                'Receive.btp',
                'Receive.odx',
            ],
        });
    });

    it('finds artifacts whose type name differs from their file name', async () => {
        const flows = await groupFiles({
            'Orders/Orders.btproj': btproj(
                'Orders',
                '<Pipeline Include="Pipelines\\Rcv.btp"><TypeName>ReceiveOrders</TypeName><Namespace>Contoso</Namespace></Pipeline>' +
                    '<Schema Include="OrderV2.xsd"><TypeName>Order</TypeName><Namespace>Contoso</Namespace></Schema>'
            ),
            'Orders/Receive.odx': odx('Contoso', 'Receive', {
                messages: message('Contoso.Order'),
                body: expression,
            }),
            'Orders/OrderV2.xsd': xsd('OrderV2'),
            'Orders/Pipelines/Rcv.btp': '<Document><Stages /></Document>',
            // Same simple name, but another type
            'Archive/Order.xsd': xsd('Order'),
            'Bindings.xml': binding('Contoso.Receive', 'RP_Orders', 'Contoso.ReceiveOrders'),
        });
        assert.deepEqual(flows, {
            'flow-receive': [
                'Bindings.xml',
                'Orders/OrderV2.xsd',
                'Orders/Orders.btproj',
                'Orders/Pipelines/Rcv.btp',
                'Orders/Receive.odx',
            ],
        });
    });

    it('links ports defined in other binding files, whatever their names', async () => {
        const services = (ports: string) =>
            `<ModuleRefCollection><ModuleRef Name="Contoso"><Services><Service Name="Contoso.Receive"><Ports>${ports}</Ports></Service></Services></ModuleRef></ModuleRefCollection>`;
        const sendPort = (name: string, filter = '') =>
            `<SendPort Name="${name}" IsStatic="true"><PrimaryTransport><Address>C:\\out</Address><TransportType Name="FILE" /></PrimaryTransport><Filter>${filter}</Filter></SendPort>`;
        const receivePort = (name: string) =>
            `<ReceivePort Name="${name}" IsTwoWay="false"><ReceiveLocations><ReceiveLocation Name="${name}_File"><Address>C:\\in</Address><ReceiveLocationTransportType Name="FILE" /></ReceiveLocation></ReceiveLocations></ReceivePort>`;
        const from = (port: string) =>
            `&lt;Filter&gt;&lt;Group&gt;&lt;Statement Property="BTS.ReceivePortName" Operator="0" Value="${port}" /&gt;&lt;/Group&gt;&lt;/Filter&gt;`;
        const file = (content: string) =>
            `<?xml version="1.0" encoding="utf-8"?>\r\n<BindingInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${content}</BindingInfo>`;
        const { groups, fileOf } = await detect({
            'Receive.odx': odx('Contoso', 'Receive', { body: expression }),
            'Deploy/Orchestrations.xml': file(
                services(
                    '<Port Name="In"><ReceivePortRef Name="RP_Orders" /></Port><Port Name="Out"><SendPortRef Name="SP_Invoices" /></Port>'
                )
            ),
            'Deploy/Ports.xml': file(
                `<SendPortCollection>${sendPort('SP_Invoices')}</SendPortCollection><ReceivePortCollection>${receivePort('RP_Orders')}${receivePort('RP_Files')}</ReceivePortCollection>`
            ),
            'Deploy/Subscribers.xml': file(
                `<SendPortCollection>${sendPort('SP_Archive', from('RP_Orders'))}${sendPort('SP_Files', from('RP_Files'))}</SendPortCollection>`
            ),
        });
        const bindingFiles = ['Orchestrations', 'Ports', 'Subscribers'];
        assert.deepEqual(
            groups.map((group) => [
                group.id,
                group.entryPoint?.name,
                group.exitPoints?.map((exit) => exit.name),
                group.artifactIds.map(fileOf).sort(),
            ]),
            [
                [
                    'flow-receive',
                    'RP_Orders_File',
                    ['SP_Archive', 'SP_Invoices'],
                    [...bindingFiles.map((name) => `Deploy/${name}.xml`), 'Receive.odx'],
                ],
                [
                    'flow-rp-files',
                    'RP_Files_File',
                    ['SP_Files'],
                    ['Deploy/Ports.xml', 'Deploy/Subscribers.xml'],
                ],
            ]
        );
    });

    it('keeps versions side by side apart when they use the same type names', async () => {
        const version = (folder: string) => ({
            [`${folder}/Receive.odx`]: odx('Contoso', 'Receive', {
                messages: message('Contoso.Order'),
                body: call('Contoso.Notify'),
            }),
            [`${folder}/Notify.odx`]: odx('Contoso', 'Notify', {
                body: expression,
            }),
            [`${folder}/Schemas/Order.xsd`]: xsd('Order'),
            [`${folder}/Deploy/Bindings.xml`]: binding('Contoso.Receive', 'RP_Orders'),
        });
        const flows = await groupFiles({ ...version('V1'), ...version('V2') });
        assert.deepEqual(
            Object.values(flows).sort((a, b) => a[0].localeCompare(b[0])),
            ['V1', 'V2'].map((folder) => [
                `${folder}/Deploy/Bindings.xml`,
                `${folder}/Notify.odx`,
                `${folder}/Receive.odx`,
                `${folder}/Schemas/Order.xsd`,
            ])
        );
    });
});

describe('Flow group validation and scoping helpers', () => {
    const groups = [
        { id: 'a', name: 'A', artifactIds: ['orch-a', 'schema-cdm', 'binding'] },
        { id: 'b', name: 'B', artifactIds: ['orch-b', 'schema-cdm', 'binding', 'map-b'] },
    ];
    const connections = [
        {
            fromId: 'schema-cdm',
            toId: 'map-b',
            type: 'map-source-schema' as const,
            evidence: 'cdm',
        },
        {
            fromId: 'binding',
            toId: 'orch-a',
            type: 'binding-references' as const,
            evidence: 'bind',
        },
        {
            fromId: 'orch-a',
            toId: 'map-b',
            type: 'orchestration-uses-map' as const,
            evidence: 'uses',
        },
        { fromId: 'orch-a', toId: 'orch-b', type: 'shared-namespace' as const, evidence: 'ns' },
    ];

    it('allows dependencies on shared artifacts but rejects other cross-group links', () => {
        const shared = new Set(['schema-cdm', 'binding']);
        assert.deepEqual(findUndeclaredSharedArtifacts(groups, shared), []);
        assert.deepEqual(
            findCrossGroupDependencies(groups, connections, shared).map((d) => [
                d.fromGroup,
                d.toGroup,
                d.dependencyType,
            ]),
            [['A', 'B', 'orchestration-uses-map']]
        );
        assert.deepEqual(findUndeclaredSharedArtifacts(groups, new Set(['binding'])), [
            { artifactId: 'schema-cdm', groups: ['A', 'B'] },
        ]);
    });

    it('scopes binding endpoints to the ports of one flow', () => {
        const receiveEndpoints = [
            {
                name: 'RL_Invoice_File',
                sourceMapping: { biztalk: { receivePortName: 'RP_Invoice' } },
            },
            {
                name: 'RL_Customer_File',
                sourceMapping: { biztalk: { receivePortName: 'RP_Customer' } },
            },
        ];
        const sendEndpoints = [{ name: 'SP_Notification_SB' }, { name: 'SP_Customer_Out' }];

        const scoped = scopeEndpointsToFlow(receiveEndpoints, sendEndpoints, [
            'RP_Invoice',
            'sp_notification_sb',
        ]);
        assert.deepEqual(
            scoped.receive.map((e) => e.name),
            ['RL_Invoice_File']
        );
        assert.deepEqual(
            scoped.send.map((e) => e.name),
            ['SP_Notification_SB']
        );
        assert.equal(scoped.omitted, 2);
        assert.equal(scopeEndpointsToFlow(receiveEndpoints, sendEndpoints, undefined).omitted, 0);
    });

    it('reads receive-port subscriptions from XML and text filters', () => {
        assert.deepEqual(
            subscribedReceivePorts(
                '<Filter><Group><Statement Property="BTS.ReceivePortName" Operator="0" Value="RP_A" />' +
                    '<Statement Property="BTS.MessageType" Operator="0" Value="x#y" /></Group>' +
                    '<Group><Statement Value="RP_B" Operator="0" Property="BTS.ReceivePortName" /></Group>' +
                    '<Group><Statement Property="BTS.ReceivePortName" Operator="1" Value="RP_C" /></Group></Filter>'
            ),
            ['RP_A', 'RP_B']
        );
        assert.deepEqual(subscribedReceivePorts('BTS.ReceivePortName == "RP_D"'), ['RP_D']);
    });

    it('reports artifacts added or removed since grouping', () => {
        const grouped = {
            groups: [
                {
                    id: 'a',
                    name: 'A',
                    description: '',
                    category: 'other' as const,
                    artifactIds: ['x', 'y'],
                },
            ],
            ungroupedArtifactIds: ['z'],
            sharedArtifactIds: ['y'],
        };
        assert.deepEqual(compareInventoryWithGroups(['x', 'y', 'z'], grouped), {
            added: [],
            removed: [],
        });
        assert.deepEqual(compareInventoryWithGroups(['x', 'z', 'cdm-schema'], grouped), {
            added: ['cdm-schema'],
            removed: ['y'],
        });
    });

    it('names and resolves references deterministically', () => {
        assert.equal(humanizeName('Orch_InvoiceNotification'), 'Invoice Notification');
        assert.equal(humanizeName('Contoso.HR.ProcessXMLInvoice'), 'Process XML Invoice');
        assert.equal(humanizeName('Orchestration_1'), 'Orchestration 1');
        assert.equal(
            simpleName('Contoso.Pipelines.Rcv, Contoso.Pipelines, Version=1.0.0.0'),
            'rcv'
        );
        assert.equal(simpleName('..\\Cdm\\Invoice.xsd'), 'invoice');
        assert.equal(simpleName('Contoso.Schemas.Order+OrderLine'), 'order');
        assert.equal(resolveGroupingMode(undefined, 'biztalk'), 'deterministic');
        assert.equal(resolveGroupingMode(undefined, 'mulesoft'), 'copilot');
        assert.equal(resolveGroupingMode('copilot', 'biztalk'), 'copilot');
        assert.equal(resolveGroupingMode('deterministic', 'tibco'), 'copilot');
    });
});
