/**
 * IIB / ACE Message Flow Parser
 *
 * Parses IBM Integration Bus / App Connect Enterprise message flows
 * (`.msgflow`) and subflows (`.subflow`) — Eclipse EMF/XMI documents — into
 * IR documents. Each node becomes a trigger (entry-point nodes) or an action.
 * Terminal wiring becomes `runAfter` (one primary predecessor per node, see
 * `computeWiring`), Filter/Route branch membership, and input-node error
 * handlers. Transport resources (queues, data sources, endpoints, policies)
 * become IR connections.
 *
 * @module parsers/iib/IIBMessageFlowParser
 */

import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { IArtifactParser, ArtifactSummary } from '../IParser';
import { ParseOptions, ParserCapabilities, ParseErrorCodes, ProgressCallback } from '../types';
import { IRDocument, createEmptyIRDocument } from '../../ir/types';
import { IRAction, RunAfterConfig } from '../../ir/types/actions';
import { IRTrigger } from '../../ir/types/triggers';
import { IRConnection } from '../../ir/types/connections';
import { IRErrorHandler, IRGap } from '../../ir/types/advanced';
import { RunAfterState } from '../../ir/types/common';
import { getChildElements, getAllChildElements, parseXml } from '../utils/xml';
import { discoveryConnectionType } from './IIBDiscoveryConnectors';
import { IIBNodeMapping, lookupNodeMapping, normalizeNodeType } from './IIBNodeCatalog';
import { enrichIibReferences } from './IIBPostEnrichment';
import { ParsedArtifact } from '../../stages/discovery/types';
import { LoggingService } from '../../services/LoggingService';
import {
    IIBEsqlRoutineRef,
    IIBFlowConnection,
    IIBFlowNode,
    IIBMessageFlowModel,
    IIBPromotedProperty,
} from './types';

const LAYOUT_ATTRIBUTES = new Set(['xmi:type', 'xmi:id', 'location', 'xsi:type']);

const RESOURCE_CONNECTION_LIMIT = 50;

const ERROR_TERMINALS = new Set(['failure', 'catch', 'timeout', 'expire', 'error']);

/**
 * Input-node properties copied into trigger config when present (JMS, Kafka, MQTT, AMQP,
 * email, callable flow, database, TCP/IP, adapter and discovery connector inputs).
 */
const TRIGGER_CONFIG_KEYS = [
    'topicName',
    'subscriptionTopic',
    'sourceQueueName',
    'durableSubscriptionID',
    'connectionFactoryName',
    'initialContextFactory',
    'locationJndiBindings',
    'bootstrapServers',
    'groupId',
    'initialOffset',
    'clientId',
    'endpointName',
    'callableEndpointName',
    'emailServer',
    'connectionDetails',
    'dataSource',
    'policyUrl',
    'applicationConnectorType',
    'sourceAddress',
    'hostname',
    'virtualHost',
    'durableSubscription',
];

/** Property names that hold a callable-flow endpoint (CallableInput / CallableFlowInvoke). */
const CALLABLE_ENDPOINT_KEYS = ['endpointName', 'callableEndpointName', 'targetEndpointName'];

/** An incoming wire, or the implicit RouteToLabel → Label route (no wire in the XMI). */
interface WireRef {
    readonly source: string;
    readonly terminal: string;
    readonly viaLabel?: boolean;
}

interface NodeWiring {
    /** Predecessor used for `runAfter`; undefined for workflow entry actions. */
    readonly primary?: WireRef;
    /** Other incoming wires. IIB runs a node when a message arrives on ANY wire. */
    readonly alternates: readonly WireRef[];
    /** False when no wire or label route from an entry point reaches the node. */
    readonly reachable: boolean;
}

/**
 * Parser for IIB/ACE `.msgflow` and `.subflow` files.
 */
export class IIBMessageFlowParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'iib',
        fileExtensions: ['.msgflow', '.subflow'],
        fileTypes: ['flow'],
        supportsFolder: false,
        description:
            'Parses IBM IIB/ACE message flows and subflows (node graph, terminals, ESQL/map references)',
    };

    override canParse(filePath: string): boolean {
        const ext = path.extname(filePath).toLowerCase();
        return ext === '.msgflow' || ext === '.subflow';
    }

    /**
     * Resolve ESQL module / subflow / map references across parsed artifacts.
     */
    postEnrich(artifacts: ParsedArtifact[], logger: LoggingService): void {
        enrichIibReferences(artifacts, logger);
    }

    protected async doParse(
        inputPath: string,
        options: Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
            onProgress?: ProgressCallback;
            cancellationToken?: vscode.CancellationToken;
            basePath: string;
        },
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        this.reportProgress(
            options.onProgress,
            1,
            3,
            `Reading IIB flow: ${path.basename(inputPath)}`
        );

        const content = await this.readFile(inputPath, errors);
        if (!content) {
            return null;
        }

        this.reportProgress(options.onProgress, 2, 3, 'Analyzing IIB node graph');
        const model = this.parseModel(inputPath, content, errors);
        if (!model) {
            return null;
        }

        if (this.isCancelled(options.cancellationToken)) {
            errors.addError(ParseErrorCodes.CANCELLED, 'Parse operation was cancelled');
            return null;
        }

        this.reportProgress(options.onProgress, 3, 3, 'Converting IIB flow to IR');
        return this.toIr(inputPath, model);
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const content = await fs.promises.readFile(filePath, 'utf-8').catch(() => null);
        const model = content ? this.parseModel(filePath, content) : null;
        if (!model) {
            return { name: path.basename(filePath, path.extname(filePath)), type: 'flow' };
        }
        return {
            name: model.name,
            type: 'flow',
            elementCount: model.nodes.length,
            references: model.nodes.filter((n) => n.kind === 'subflow-ref').map((n) => n.nodeType),
            description: `${model.kind} with ${model.nodes.length} node(s), ${model.connections.length} connection(s)`,
        };
    }

    // =========================================================================
    // Model extraction
    // =========================================================================

    /**
     * Parse the XMI document into a flow model.
     */
    parseModel(
        filePath: string,
        content: string,
        errors?: ParseErrorAccumulator
    ): IIBMessageFlowModel | null {
        const doc = parseXml(content);
        const root = doc?.documentElement;
        if (!doc || !root) {
            errors?.addError(ParseErrorCodes.INVALID_XML, 'IIB flow file is not valid XML', {
                filePath,
            });
            return null;
        }

        if (!/EPackage$/.test(root.tagName)) {
            errors?.addError(
                ParseErrorCodes.INVALID_FLOW,
                `IIB flow root element must be ecore:EPackage (found ${root.tagName})`,
                { filePath }
            );
            return null;
        }

        const ext = path.extname(filePath).toLowerCase();
        const kind: 'msgflow' | 'subflow' = ext === '.subflow' ? 'subflow' : 'msgflow';
        const name = path.basename(filePath, path.extname(filePath));
        const nsUri = root.getAttribute('nsURI') || `${name}${ext}`;
        const namespaces = this.collectNamespaces(root);

        const composition = doc.getElementsByTagName('composition')[0];
        const nodes: IIBFlowNode[] = [];
        const connections: IIBFlowConnection[] = [];

        if (composition) {
            for (const el of getChildElements(composition, 'nodes')) {
                const node = this.parseNode(el, namespaces);
                if (node) {
                    nodes.push(node);
                }
            }
            for (const el of getChildElements(composition, 'connections')) {
                const sourceNode = el.getAttribute('sourceNode');
                const targetNode = el.getAttribute('targetNode');
                if (!sourceNode || !targetNode) {
                    continue;
                }
                connections.push({
                    id: el.getAttribute('xmi:id') || `${sourceNode}->${targetNode}`,
                    sourceNode,
                    targetNode,
                    sourceTerminal: this.terminalName(el.getAttribute('sourceTerminalName')),
                    targetTerminal: this.terminalName(el.getAttribute('targetTerminalName')),
                });
            }
        } else {
            errors?.addWarning(
                ParseErrorCodes.INVALID_FLOW,
                'IIB flow has no composition element',
                {
                    filePath,
                }
            );
        }

        return {
            name,
            kind,
            brokerSchema: this.brokerSchemaFromNsUri(nsUri),
            nsUri,
            nodes,
            connections,
            promotedProperties: this.collectPromotedProperties(doc),
        };
    }

    private parseNode(el: Element, namespaces: Map<string, string>): IIBFlowNode | null {
        const rawType = el.getAttribute('xmi:type') || el.getAttribute('xsi:type') || '';
        const id = el.getAttribute('xmi:id') || '';
        if (!rawType || !id) {
            return null;
        }

        const properties: Record<string, string> = {};
        for (const attr of Array.from(el.attributes)) {
            if (!LAYOUT_ATTRIBUTES.has(attr.name) && !attr.name.startsWith('xmlns')) {
                properties[attr.name] = attr.value;
            }
        }
        // Complex properties (e.g. Route filter tables) are nested elements.
        for (const child of getAllChildElements(el)) {
            if (child.tagName === 'translation' || child.tagName.startsWith('color')) {
                continue;
            }
            for (const attr of Array.from(child.attributes)) {
                if (LAYOUT_ATTRIBUTES.has(attr.name) || attr.name.startsWith('xmlns')) {
                    continue;
                }
                const key = `${child.tagName}.${attr.name}`;
                properties[key] = properties[key]
                    ? `${properties[key]} | ${attr.value}`
                    : attr.value;
            }
        }

        const label = this.readTranslation(el) || id;
        const prefix = rawType.split(':')[0];

        if (rawType === 'eflow:FCMSource') {
            return { id, label, rawType, nodeType: 'Input', kind: 'subflow-input', properties };
        }
        if (rawType === 'eflow:FCMSink') {
            return { id, label, rawType, nodeType: 'Output', kind: 'subflow-output', properties };
        }
        if (/\.(subflow|msgflow)$/i.test(prefix)) {
            const subflowPath = namespaces.get(prefix) || prefix;
            const nodeType = path.basename(
                subflowPath.replace(/\\/g, '/'),
                path.extname(subflowPath)
            );
            return { id, label, rawType, nodeType, kind: 'subflow-ref', properties, subflowPath };
        }

        return {
            id,
            label,
            rawType,
            nodeType: normalizeNodeType(prefix),
            kind: 'builtin',
            properties,
        };
    }

    private readTranslation(el: Element): string | undefined {
        const translation = getChildElements(el, 'translation')[0];
        if (!translation) {
            return undefined;
        }
        const value = translation.getAttribute('string') || translation.getAttribute('key');
        return value ? value.replace(/\s+/g, ' ').trim() : undefined;
    }

    private collectNamespaces(root: Element): Map<string, string> {
        const map = new Map<string, string>();
        for (const attr of Array.from(root.attributes)) {
            if (attr.name.startsWith('xmlns:')) {
                map.set(attr.name.substring('xmlns:'.length), attr.value);
            }
        }
        return map;
    }

    private collectPromotedProperties(doc: Document): IIBPromotedProperty[] {
        const props: IIBPromotedProperty[] = [];
        const seen = new Set<string>();
        for (const el of Array.from(doc.getElementsByTagName('eStructuralFeatures'))) {
            const name = el.getAttribute('name');
            if (name && !seen.has(name)) {
                seen.add(name);
                const defaultValue = el.getAttribute('defaultValueLiteral') || undefined;
                props.push(defaultValue !== undefined ? { name, defaultValue } : { name });
            }
        }
        return props;
    }

    private terminalName(raw: string | null): string {
        if (!raw) {
            return 'out';
        }
        const idx = raw.lastIndexOf('.');
        return idx >= 0 ? raw.substring(idx + 1) : raw;
    }

    private brokerSchemaFromNsUri(nsUri: string): string {
        const dir = path.posix.dirname(nsUri.replace(/\\/g, '/'));
        return dir === '.' ? '' : dir.replace(/\//g, '.');
    }

    // =========================================================================
    // Reference extraction
    // =========================================================================

    /**
     * Extract ESQL routine references (`esql://routine/<schema>#<Module>.<Routine>`).
     */
    static extractEsqlRefs(model: IIBMessageFlowModel): IIBEsqlRoutineRef[] {
        const refs: IIBEsqlRoutineRef[] = [];
        for (const node of model.nodes) {
            for (const value of Object.values(node.properties)) {
                const match = /^esql:\/\/routine\/([^#]*)#([^.]+)(?:\.(.+))?$/.exec(value.trim());
                if (match) {
                    refs.push({
                        nodeId: node.id,
                        nodeType: node.nodeType,
                        brokerSchema: match[1] || '',
                        module: match[2],
                        routine: match[3] || 'Main',
                        expression: value,
                    });
                }
            }
        }
        return refs;
    }

    /**
     * Extract graphical map references (`msl://{schema}#MapName`).
     */
    static extractMapRefs(model: IIBMessageFlowModel): { nodeId: string; map: string }[] {
        const refs: { nodeId: string; map: string }[] = [];
        for (const node of model.nodes) {
            for (const value of Object.values(node.properties)) {
                const match = /^msl:\/\/(?:\{[^}]*\})?[^#]*#(.+)$/.exec(value.trim());
                if (match) {
                    refs.push({ nodeId: node.id, map: match[1] });
                }
            }
        }
        return refs;
    }

    // =========================================================================
    // IR conversion
    // =========================================================================

    private toIr(inputPath: string, model: IIBMessageFlowModel): IRDocument {
        const ir = createEmptyIRDocument(`iib-${model.kind}-${model.name}`, model.name, 'iib');
        const flowKey = this.sanitize(model.name);
        const nodeById = new Map(model.nodes.map((n) => [n.id, n]));
        const esqlRefs = IIBMessageFlowParser.extractEsqlRefs(model);
        const mapRefs = IIBMessageFlowParser.extractMapRefs(model);

        const triggers: IRTrigger[] = [];
        const actions: IRAction[] = [];
        const gaps: IRGap[] = [];
        const triggerNodeIds = new Set<string>();
        const unmappedNodeTypes = new Set<string>();

        for (const node of model.nodes) {
            if (node.kind !== 'builtin') {
                continue;
            }
            const mapping = lookupNodeMapping(node.nodeType);
            if (mapping.family === 'custom') {
                unmappedNodeTypes.add(node.nodeType);
            }
            if (mapping.trigger) {
                triggerNodeIds.add(node.id);
                triggers.push(this.toTrigger(model, node, mapping, flowKey));
            }
        }

        const wiring = this.computeWiring(model, triggerNodeIds);

        for (const node of model.nodes) {
            if (
                triggerNodeIds.has(node.id) ||
                node.kind === 'subflow-input' ||
                node.kind === 'subflow-output'
            ) {
                continue;
            }
            const mapping: IIBNodeMapping | undefined =
                node.kind === 'builtin' ? lookupNodeMapping(node.nodeType) : undefined;
            const action = this.toAction(model, node, mapping, flowKey, {
                nodeById,
                triggerNodeIds,
                wiring: wiring.get(node.id),
                esqlRef: esqlRefs.find((r) => r.nodeId === node.id),
                mapRef: mapRefs.find((r) => r.nodeId === node.id)?.map,
            });
            actions.push(action);

            if (mapping?.gap) {
                gaps.push(this.toGap(model, node, mapping, flowKey));
            }
        }

        this.attachBranches(model, flowKey, actions, nodeById, triggerNodeIds);
        const errorHandlers = this.inputErrorHandlers(
            model,
            flowKey,
            actions,
            nodeById,
            triggerNodeIds
        );

        const connections = this.collectResourceConnections(model);
        const customCode = this.collectCustomCode(model, esqlRefs);
        const complexityScore = this.complexityScore(model, gaps.length, esqlRefs.length);

        const extensions = {
            iib: {
                artifactKind: model.kind,
                flowName: model.name,
                brokerSchema: model.brokerSchema,
                nsUri: model.nsUri,
                sourceFile: path.basename(inputPath),
                nodeCount: model.nodes.length,
                connectionCount: model.connections.length,
                nodes: model.nodes.map((n) => {
                    const mapping =
                        n.kind === 'builtin' ? lookupNodeMapping(n.nodeType) : undefined;
                    return {
                        id: n.id,
                        label: n.label,
                        type: n.nodeType,
                        ...(mapping && mapping.name !== n.nodeType
                            ? { paletteName: mapping.name }
                            : {}),
                        kind: n.kind,
                        role:
                            n.kind === 'subflow-ref'
                                ? 'subflow'
                                : (mapping?.role ?? 'subflow-terminal'),
                        logicApps:
                            n.kind === 'subflow-ref'
                                ? 'Workflow (nested) or inline Scope'
                                : (mapping?.logicAppsAction ?? 'Scope boundary'),
                    };
                }),
                wires: model.connections.map((c) => ({
                    from: c.sourceNode,
                    fromTerminal: c.sourceTerminal,
                    to: c.targetNode,
                    toTerminal: c.targetTerminal,
                })),
                subflowReferences: Array.from(
                    new Set(
                        model.nodes.filter((n) => n.kind === 'subflow-ref').map((n) => n.nodeType)
                    )
                ),
                esqlRoutines: esqlRefs.map((r) => ({
                    node: r.nodeId,
                    brokerSchema: r.brokerSchema,
                    module: r.module,
                    routine: r.routine,
                })),
                mapReferences: Array.from(new Set(mapRefs.map((r) => r.map))),
                javaClasses: this.collectProperty(model, ['javaClass']),
                promotedProperties: model.promotedProperties.map((p) => p.name),
                unmappedNodeTypes: Array.from(unmappedNodeTypes),
                unreachableNodes: model.nodes
                    .filter(
                        (n) =>
                            !triggerNodeIds.has(n.id) &&
                            n.kind !== 'subflow-input' &&
                            n.kind !== 'subflow-output' &&
                            wiring.get(n.id)?.reachable === false
                    )
                    .map((n) => n.id),
            },
        };

        const nodeTypeCounts = new Map<string, number>();
        for (const node of model.nodes) {
            if (node.kind === 'builtin') {
                nodeTypeCounts.set(node.nodeType, (nodeTypeCounts.get(node.nodeType) ?? 0) + 1);
            }
        }

        return {
            ...ir,
            metadata: {
                ...ir.metadata,
                source: {
                    ...ir.metadata.source,
                    platform: 'iib',
                    application: model.brokerSchema,
                    artifact: {
                        ...ir.metadata.source.artifact,
                        name: model.name,
                        type: 'flow',
                        filePath: inputPath,
                        fileType: model.kind,
                    },
                },
                migration: {
                    ...ir.metadata.migration,
                    complexity:
                        complexityScore >= 70 ? 'high' : complexityScore >= 35 ? 'medium' : 'low',
                    complexityScore,
                    notes: [
                        `IIB ${model.kind}: ${model.nodes.length} node(s), ${model.connections.length} wire(s).`,
                        `Node types: ${
                            Array.from(nodeTypeCounts.entries())
                                .map(([t, c]) => `${t}${c > 1 ? ` x${c}` : ''}`)
                                .join(', ') || 'none'
                        }.`,
                        ...(triggers.length > 0
                            ? [`Entry points: ${triggers.map((t) => t.name).join(', ')}.`]
                            : model.kind === 'subflow'
                              ? [
                                    'Subflow: invoked by parent flows (nested workflow or inline Scope).',
                                ]
                              : ['No input node found: flow may be callable or invoked by label.']),
                        ...(gaps.length > 0
                            ? [`${gaps.length} node(s) need re-design or custom code (see gaps).`]
                            : []),
                    ],
                },
            },
            triggers,
            actions,
            connections,
            gaps,
            ...(errorHandlers.length > 0 ? { errorHandling: { handlers: errorHandlers } } : {}),
            ...(customCode.length > 0 ? { dependencies: { customCode } } : {}),
            extensions,
        } as unknown as IRDocument;
    }

    private toTrigger(
        model: IIBMessageFlowModel,
        node: IIBFlowNode,
        mapping: IIBNodeMapping,
        flowKey: string
    ): IRTrigger {
        const p = node.properties;
        const config: Record<string, unknown> = {};
        switch (mapping.family) {
            case 'http':
            case 'soap':
                config['relativePath'] = p['URLSpecifier'] || p['urlSelector'] || '/';
                config['method'] = p['httpMethod'] || 'POST';
                if (p['wsdlFileName']) {
                    config['wsdl'] = p['wsdlFileName'];
                }
                break;
            case 'mq':
                config['queueName'] = p['queueName'];
                config['queueManager'] = p['queueManagerName'] || p['connectionQueueManager'];
                break;
            case 'file':
                config['directory'] = p['inputDirectory'];
                config['filePattern'] = p['filenamePattern'];
                break;
            case 'timer':
                if (p['timeoutInterval'] || p['interval']) {
                    config['interval'] = p['timeoutInterval'] || p['interval'];
                }
                Object.assign(
                    config,
                    this.pick(p, [
                        'operationMode',
                        'uniqueIdentifier',
                        'startTime',
                        'startDate',
                        'timeZone',
                        'cronExpression',
                    ])
                );
                break;
            default:
                Object.assign(config, this.pick(p, TRIGGER_CONFIG_KEYS));
        }

        return {
            id: this.triggerId(flowKey, node.id),
            name: node.label,
            type: mapping.trigger?.type ?? 'custom',
            category: mapping.trigger?.category ?? 'event',
            config,
            outputs: {
                body: { type: this.bodyTypeFromDomain(p['messageDomainProperty']) },
            },
            sourceMapping: {
                iib: {
                    flow: model.name,
                    nodeId: node.id,
                    nodeType: node.nodeType,
                    properties: { ...p },
                    outgoing: this.outgoing(model, node.id),
                },
            },
            targetMapping: {
                logicAppsAction: mapping.logicAppsAction,
                connector: mapping.connector,
                gap: mapping.gap,
                ...(mapping.notes ? { notes: mapping.notes } : {}),
            },
        } as unknown as IRTrigger;
    }

    private toAction(
        model: IIBMessageFlowModel,
        node: IIBFlowNode,
        mapping: IIBNodeMapping | undefined,
        flowKey: string,
        ctx: {
            nodeById: Map<string, IIBFlowNode>;
            triggerNodeIds: Set<string>;
            wiring?: NodeWiring;
            esqlRef?: IIBEsqlRoutineRef;
            mapRef?: string;
        }
    ): IRAction {
        const p = node.properties;
        const isSubflow = node.kind === 'subflow-ref';
        const actionType = isSubflow ? 'call-workflow' : (mapping?.actionType ?? 'custom');
        const config: Record<string, unknown> = {};

        if (isSubflow) {
            config['workflowName'] = node.nodeType;
            config['subflowPath'] = node.subflowPath;
        } else if (actionType === 'call-workflow') {
            config['workflowName'] =
                p['targetEndpointName'] || p['calledFlowName'] || p['targetApplication'] || '';
            Object.assign(
                config,
                this.pick(p, ['targetEndpointName', 'targetApplication', 'targetServer'])
            );
        } else if (actionType === 'transform') {
            config['transformType'] = 'xslt';
            config['mapReference'] = ctx.mapRef || p['stylesheetName'] || p['stylesheet'] || '';
        } else if (actionType === 'azure-function') {
            if (ctx.esqlRef) {
                config['language'] = 'esql';
                config['functionName'] = ctx.esqlRef.module;
                config['esqlModule'] = ctx.esqlRef.module;
                config['brokerSchema'] = ctx.esqlRef.brokerSchema;
                config['routine'] = ctx.esqlRef.routine;
            } else if (p['javaClass']) {
                config['language'] = 'java';
                config['functionName'] = p['javaClass'].split('.').pop();
                config['javaClass'] = p['javaClass'];
            }
            if (p['computeMode']) {
                config['computeMode'] = p['computeMode'];
            }
            if (p['dataSource']) {
                config['dataSource'] = p['dataSource'];
            }
        } else if (actionType === 'switch' && node.nodeType === 'RouteToLabel') {
            config['cases'] = model.nodes
                .filter((n) => n.nodeType === 'Label')
                .map((n) => this.labelName(n));
        } else {
            Object.assign(
                config,
                this.pick(p, [
                    'queueName',
                    'queueManagerName',
                    'webServiceURL',
                    'httpMethod',
                    'requestTimeout',
                    'dataSource',
                    'outputDirectory',
                    'inputDirectory',
                    'outputFilename',
                    'remoteServer',
                    'serverDirectory',
                    'transferProtocol',
                    'labelName',
                    'topicName',
                    'publicationTopic',
                    'destinationQueueName',
                    'bootstrapServers',
                    'smtpServer',
                    'connectionDetails',
                    'policyUrl',
                    'aggregateName',
                    'folderName',
                    'timeoutInterval',
                    'applicationConnectorType',
                    'targetAddress',
                    'sourceAddress',
                    'hostname',
                    'virtualHost',
                    'transactionMode',
                    'statusCode',
                ])
            );
            if (ctx.esqlRef) {
                config['esqlModule'] = ctx.esqlRef.module;
                config['expression'] = ctx.esqlRef.expression;
            }
        }

        const targetMapping = isSubflow
            ? {
                  logicAppsAction: 'Workflow (nested) or inline Scope',
                  gap: false,
                  notes: 'Reusable subflow: nested workflow when shared by several flows, otherwise inline as a Scope.',
              }
            : {
                  logicAppsAction: mapping?.logicAppsAction ?? 'custom',
                  connector: mapping?.connector,
                  gap: mapping?.gap ?? true,
                  ...(mapping?.gap && mapping.notes ? { gapReason: mapping.notes } : {}),
                  ...(!mapping?.gap && mapping?.notes ? { notes: mapping.notes } : {}),
              };

        const wiring = ctx.wiring ?? { alternates: [], reachable: true };
        return {
            id: this.actionId(flowKey, node.id),
            name: node.label,
            type: actionType,
            category: isSubflow ? 'workflow' : (mapping?.actionCategory ?? 'integration'),
            runAfter: this.runAfterFor(wiring.primary, flowKey, ctx.nodeById, ctx.triggerNodeIds),
            config,
            sourceMapping: {
                iib: {
                    flow: model.name,
                    nodeId: node.id,
                    nodeType: isSubflow ? 'Subflow' : node.nodeType,
                    ...(isSubflow ? { subflow: node.nodeType } : {}),
                    properties: { ...p },
                    incoming: this.incoming(model, node.id),
                    outgoing: this.outgoing(model, node.id),
                    ...(wiring.primary && wiring.alternates.length > 0 ? { joinMode: 'any' } : {}),
                    ...(wiring.alternates.length > 0
                        ? {
                              alternatePredecessors: wiring.alternates.map((ref) =>
                                  this.describeWire(ref, flowKey, ctx.nodeById, ctx.triggerNodeIds)
                              ),
                          }
                        : {}),
                    ...(wiring.reachable ? {} : { unreachable: true }),
                },
            },
            targetMapping,
        } as unknown as IRAction;
    }

    private toGap(
        model: IIBMessageFlowModel,
        node: IIBFlowNode,
        mapping: IIBNodeMapping,
        flowKey: string
    ): IRGap {
        return {
            id: `gap-iib-${flowKey}-${this.sanitize(node.id)}`,
            category: mapping.gapCategory ?? 'unsupported-feature',
            severity: mapping.gapSeverity ?? 'medium',
            title: `${mapping.discovery ? mapping.name : node.nodeType} node "${node.label}"`,
            description:
                mapping.notes ??
                `IIB ${node.nodeType} node has no behavior-equivalent Logic Apps action.`,
            sourceFeature: {
                platform: 'iib',
                feature: node.nodeType,
                artifacts: [model.name],
            },
            affectedElements: [`#/actions/${this.actionId(flowKey, node.id)}`],
            resolution: {
                strategy:
                    mapping.gapCategory === 'custom-code'
                        ? 'azure-function'
                        : mapping.gapCategory === 'unsupported-adapter'
                          ? 'alternative'
                          : 'manual',
                pattern: mapping.logicAppsAction,
                description: mapping.notes,
            },
            status: 'pending',
            sourceMapping: { iib: { nodeId: node.id, nodeType: node.nodeType } },
        };
    }

    // =========================================================================
    // Wiring helpers
    // =========================================================================

    /**
     * Pick each node's `runAfter` predecessor.
     *
     * An IIB node runs whenever a message arrives on ANY incoming wire, but IR
     * `runAfter` uses Logic Apps semantics (ALL listed predecessors). Merging every
     * wire into `runAfter` can make a node impossible to run, so each node keeps one
     * primary predecessor: an incoming wire one step closer to a flow entry
     * (breadth-first depth), preferring non-error terminals. Other wires are kept as
     * alternates. Primary edges always point toward an entry, so `runAfter` cannot
     * loop even when the IIB flow does. RouteToLabel reaches Label nodes without a
     * wire, so that route is added explicitly.
     */
    private computeWiring(
        model: IIBMessageFlowModel,
        triggerNodeIds: Set<string>
    ): Map<string, NodeWiring> {
        const nodeIds = new Set(model.nodes.map((n) => n.id));
        const incoming = new Map<string, WireRef[]>();
        const successors = new Map<string, string[]>();
        const link = (target: string, ref: WireRef) => {
            incoming.set(target, [...(incoming.get(target) ?? []), ref]);
            successors.set(ref.source, [...(successors.get(ref.source) ?? []), target]);
        };
        for (const wire of model.connections) {
            if (nodeIds.has(wire.sourceNode) && nodeIds.has(wire.targetNode)) {
                link(wire.targetNode, { source: wire.sourceNode, terminal: wire.sourceTerminal });
            }
        }
        const labels = model.nodes.filter((n) => n.nodeType === 'Label');
        for (const router of model.nodes.filter((n) => n.nodeType === 'RouteToLabel')) {
            for (const label of labels) {
                link(label.id, {
                    source: router.id,
                    terminal: this.labelName(label),
                    viaLabel: true,
                });
            }
        }

        // Entry points: input nodes, the subflow Input node, and any other node that no
        // wire reaches. Asynchronous response nodes and user-defined input nodes start
        // their own thread. A Label is reached only through RouteToLabel.
        const entries = model.nodes.filter(
            (n) =>
                triggerNodeIds.has(n.id) ||
                n.kind === 'subflow-input' ||
                (!incoming.has(n.id) && n.nodeType !== 'Label')
        );
        const depth = new Map<string, number>(entries.map((n) => [n.id, 0]));
        const queue = entries.map((n) => n.id);
        // Breadth-first: for...of also visits the ids pushed during the loop.
        for (const current of queue) {
            for (const next of successors.get(current) ?? []) {
                if (!depth.has(next)) {
                    depth.set(next, (depth.get(current) ?? 0) + 1);
                    queue.push(next);
                }
            }
        }

        const wiring = new Map<string, NodeWiring>();
        for (const node of model.nodes) {
            const refs = incoming.get(node.id) ?? [];
            const own = depth.get(node.id);
            const candidates = own ? refs.filter((r) => depth.get(r.source) === own - 1) : [];
            const primary =
                candidates.find((r) => !this.isErrorTerminal(r.terminal)) ?? candidates[0];
            wiring.set(node.id, {
                primary,
                alternates: refs.filter((r) => r !== primary),
                reachable: own !== undefined,
            });
        }
        return wiring;
    }

    private runAfterFor(
        primary: WireRef | undefined,
        flowKey: string,
        nodeById: Map<string, IIBFlowNode>,
        triggerNodeIds: Set<string>
    ): RunAfterConfig | undefined {
        const source = primary ? nodeById.get(primary.source) : undefined;
        if (!primary || !source || source.kind === 'subflow-input') {
            return undefined;
        }
        if (triggerNodeIds.has(source.id)) {
            // Input-node `out` starts the workflow. Its catch/failure/timeout
            // terminals run only when the run fails (Try/Catch scopes in Logic Apps).
            return this.isErrorTerminal(primary.terminal)
                ? { [this.triggerId(flowKey, source.id)]: this.handlerStates(primary.terminal) }
                : undefined;
        }
        return { [this.actionId(flowKey, source.id)]: [this.terminalToState(primary.terminal)] };
    }

    private describeWire(
        ref: WireRef,
        flowKey: string,
        nodeById: Map<string, IIBFlowNode>,
        triggerNodeIds: Set<string>
    ): Record<string, unknown> {
        const source = nodeById.get(ref.source);
        const irRef =
            !source || source.kind === 'subflow-input'
                ? undefined
                : triggerNodeIds.has(source.id)
                  ? this.triggerId(flowKey, source.id)
                  : this.actionId(flowKey, source.id);
        return {
            node: ref.source,
            terminal: ref.terminal,
            state: this.terminalToState(ref.terminal),
            ...(irRef ? { ref: irRef } : {}),
            ...(ref.viaLabel ? { via: 'RouteToLabel' } : {}),
        };
    }

    /**
     * Record which actions each Filter/Route terminal leads to, using the IR
     * `branches` (condition) and `cases`/`default` (switch) shape with action IDs.
     */
    private attachBranches(
        model: IIBMessageFlowModel,
        flowKey: string,
        actions: IRAction[],
        nodeById: Map<string, IIBFlowNode>,
        triggerNodeIds: Set<string>
    ): void {
        const indexById = new Map(actions.map((a, i) => [a.id, i]));
        const labels = model.nodes.filter((n) => n.nodeType === 'Label');
        for (const node of model.nodes) {
            const index = indexById.get(this.actionId(flowKey, node.id));
            const action = index === undefined ? undefined : actions[index];
            if (index === undefined || !action) {
                continue;
            }
            if (action.type !== 'condition' && action.type !== 'switch') {
                continue;
            }
            const byTerminal = new Map<string, string[]>();
            const add = (terminal: string, targetId: string) => {
                const ids = byTerminal.get(terminal) ?? [];
                if (!ids.includes(targetId)) {
                    ids.push(targetId);
                }
                byTerminal.set(terminal, ids);
            };
            for (const wire of model.connections) {
                const target = nodeById.get(wire.targetNode);
                if (
                    wire.sourceNode !== node.id ||
                    this.isErrorTerminal(wire.sourceTerminal) ||
                    !target ||
                    triggerNodeIds.has(target.id) ||
                    target.kind === 'subflow-input' ||
                    target.kind === 'subflow-output'
                ) {
                    continue;
                }
                add(wire.sourceTerminal, this.actionId(flowKey, target.id));
            }
            if (node.nodeType === 'RouteToLabel') {
                for (const label of labels) {
                    add(this.labelName(label), this.actionId(flowKey, label.id));
                }
            }
            const branch = (terminal: string) => ({ actions: byTerminal.get(terminal) ?? [] });
            // Route uses a terminal named default; the ACE 13 If node uses Else.
            const isIf = node.nodeType === 'If' || node.nodeType === 'JSONataIf';
            const isDefault = (terminal: string) =>
                terminal === 'default' ||
                (isIf && ['default', 'else'].includes(terminal.toLowerCase()));
            if (action.type === 'condition') {
                const branches: Record<string, { actions: string[] }> = {
                    true: branch('true'),
                    false: branch('false'),
                };
                for (const terminal of byTerminal.keys()) {
                    branches[terminal] = branch(terminal);
                }
                actions[index] = { ...action, branches } as unknown as IRAction;
            } else {
                const cases: Record<string, { actions: string[] }> = {};
                for (const terminal of byTerminal.keys()) {
                    if (!isDefault(terminal)) {
                        cases[terminal] = branch(terminal);
                    }
                }
                const defaultTerminal = Array.from(byTerminal.keys()).find(isDefault);
                actions[index] = {
                    ...action,
                    cases,
                    ...(defaultTerminal ? { default: branch(defaultTerminal) } : {}),
                } as unknown as IRAction;
            }
        }
    }

    /**
     * Input-node catch/failure/timeout wiring as IR error handlers. In Logic Apps the
     * handler path becomes a Catch scope that runs after the main-path Try scope fails.
     */
    private inputErrorHandlers(
        model: IIBMessageFlowModel,
        flowKey: string,
        actions: IRAction[],
        nodeById: Map<string, IIBFlowNode>,
        triggerNodeIds: Set<string>
    ): IRErrorHandler[] {
        const typeById = new Map(actions.map((a) => [a.id, a.type]));
        const handlers = new Map<
            string,
            Record<string, unknown> & { actions: { id: string; type: string }[] }
        >();
        for (const wire of model.connections) {
            const source = nodeById.get(wire.sourceNode);
            const actionId = this.actionId(flowKey, wire.targetNode);
            const actionType = typeById.get(actionId);
            if (
                !source ||
                !actionType ||
                !triggerNodeIds.has(source.id) ||
                !this.isErrorTerminal(wire.sourceTerminal)
            ) {
                continue;
            }
            const id = `handler-${flowKey}-${this.sanitize(source.id)}-${this.sanitize(wire.sourceTerminal)}`;
            let handler = handlers.get(id);
            if (!handler) {
                const states = this.handlerStates(wire.sourceTerminal);
                handler = {
                    id,
                    name: `${source.label} ${wire.sourceTerminal}`,
                    type: 'catch',
                    trigger: { exceptionTypes: ['ANY'], runAfterStates: states },
                    actions: [],
                    sourceMapping: {
                        iib: {
                            nodeId: source.id,
                            nodeType: source.nodeType,
                            terminal: wire.sourceTerminal,
                        },
                    },
                    targetMapping: {
                        pattern: `Scope (Try) around the main path + Scope (Catch) with runAfter [${states.join(', ')}] on the Try scope`,
                        gap: false,
                    },
                };
                handlers.set(id, handler);
            }
            if (!handler.actions.some((a) => a.id === actionId)) {
                handler.actions.push({ id: actionId, type: actionType });
            }
        }
        return Array.from(handlers.values()) as unknown as IRErrorHandler[];
    }

    private isErrorTerminal(terminal: string): boolean {
        return ERROR_TERMINALS.has(terminal.toLowerCase());
    }

    private handlerStates(terminal: string): RunAfterState[] {
        return this.terminalToState(terminal) === 'TimedOut'
            ? ['TimedOut']
            : ['Failed', 'TimedOut'];
    }

    private labelName(node: IIBFlowNode): string {
        return node.properties['labelName'] || node.label;
    }

    private terminalToState(terminal: string): RunAfterState {
        const t = terminal.toLowerCase();
        if (t === 'timeout' || t === 'expire') {
            return 'TimedOut';
        }
        if (t === 'failure' || t === 'catch' || t === 'error') {
            return 'Failed';
        }
        return 'Succeeded';
    }

    private incoming(model: IIBMessageFlowModel, nodeId: string) {
        return model.connections
            .filter((c) => c.targetNode === nodeId)
            .map((c) => ({
                from: c.sourceNode,
                terminal: c.sourceTerminal,
                into: c.targetTerminal,
            }));
    }

    private outgoing(model: IIBMessageFlowModel, nodeId: string) {
        return model.connections
            .filter((c) => c.sourceNode === nodeId)
            .map((c) => ({ terminal: c.sourceTerminal, to: c.targetNode, into: c.targetTerminal }));
    }

    // =========================================================================
    // Resources, custom code, complexity
    // =========================================================================

    private collectResourceConnections(model: IIBMessageFlowModel): IRConnection[] {
        const byId = new Map<string, Record<string, unknown>>();

        const add = (
            id: string,
            name: string,
            type: string,
            category: string,
            config: Record<string, unknown>,
            connector: string,
            nodeId: string
        ) => {
            const existing = byId.get(id);
            if (existing) {
                const iib = (existing.sourceMapping as { iib: { nodes: string[] } }).iib;
                if (!iib.nodes.includes(nodeId)) {
                    iib.nodes.push(nodeId);
                }
                return;
            }
            if (byId.size >= RESOURCE_CONNECTION_LIMIT) {
                return;
            }
            byId.set(id, {
                id,
                name,
                type,
                category,
                config,
                sourceMapping: { iib: { nodes: [nodeId] } },
                targetMapping: { connector, gap: false },
            });
        };

        for (const node of model.nodes) {
            const p = node.properties;
            const mapping = node.kind === 'builtin' ? lookupNodeMapping(node.nodeType) : undefined;
            const family = mapping?.family ?? '';

            if (family === 'mq' && p['queueName']) {
                add(
                    `iib-mq-queue-${p['queueName']}`,
                    `MQ queue ${p['queueName']}`,
                    'mq-series',
                    'messaging',
                    { queueName: p['queueName'], queueManager: p['queueManagerName'] },
                    'mq',
                    node.id
                );
            }
            if (family === 'jms') {
                const dest =
                    p['sourceQueueName'] ||
                    p['destinationQueueName'] ||
                    p['subscriptionTopic'] ||
                    p['publicationTopic'];
                if (dest) {
                    add(
                        `iib-jms-${dest}`,
                        `JMS destination ${dest}`,
                        'service-bus',
                        'messaging',
                        { destination: dest },
                        'serviceBus',
                        node.id
                    );
                }
            }
            if (family === 'kafka' && p['topicName']) {
                add(
                    `iib-kafka-${p['topicName']}`,
                    `Kafka topic ${p['topicName']}`,
                    'kafka',
                    'messaging',
                    { topic: p['topicName'] },
                    'confluentKafka',
                    node.id
                );
            }
            if (family === 'mqtt' && p['topicName']) {
                add(
                    `iib-mqtt-${p['topicName']}`,
                    `MQTT topic ${p['topicName']}`,
                    'custom',
                    'messaging',
                    { topic: p['topicName'] },
                    'Event Grid MQTT broker',
                    node.id
                );
            }
            const amqpAddress = family === 'amqp' && (p['sourceAddress'] || p['targetAddress']);
            if (amqpAddress) {
                add(
                    `iib-amqp-${amqpAddress}`,
                    `AMQP address ${amqpAddress}`,
                    'service-bus',
                    'messaging',
                    {
                        address: amqpAddress,
                        ...this.pick(p, ['hostname', 'port', 'virtualHost']),
                    },
                    'serviceBus | rabbitmq',
                    node.id
                );
            }
            if (family === 'saas' && mapping) {
                // One connection per application, shared by its Input and Request nodes.
                const appName =
                    mapping.discovery?.app ?? mapping.name.replace(/(Input|Request)$/, '');
                const key = (mapping.discovery?.tokens?.[0] ?? appName)
                    .toLowerCase()
                    .replace(/[^a-z0-9]/g, '');
                add(
                    `iib-saas-${key}`,
                    `${appName} connection`,
                    discoveryConnectionType(mapping.connector),
                    mapping.discovery?.category ??
                        (mapping.connector === 'salesforce' ? 'crm' : 'api'),
                    {
                        application: appName,
                        ...this.pick(p, ['applicationConnectorType', 'policyUrl']),
                    },
                    mapping.connector ?? 'HTTP / custom connector',
                    node.id
                );
            }
            // Caller (CallableFlowInvoke) and callee (CallableInput) share the endpoint name.
            const endpoint =
                family === 'callable'
                    ? CALLABLE_ENDPOINT_KEYS.map((key) => p[key]).find(Boolean)
                    : undefined;
            if (endpoint) {
                add(
                    `iib-callable-${endpoint}`,
                    `Callable flow endpoint ${endpoint}`,
                    'http',
                    'api',
                    { endpointName: endpoint },
                    'Workflow (nested) / Request trigger',
                    node.id
                );
            }
            if (
                (family === 'http' || family === 'rest' || family === 'soap') &&
                p['webServiceURL']
            ) {
                const host = this.hostOf(p['webServiceURL']);
                add(
                    `iib-${family}-${host}`,
                    `${family.toUpperCase()} endpoint ${host}`,
                    family === 'soap' ? 'soap' : 'http',
                    'api',
                    { baseUrl: p['webServiceURL'] },
                    family === 'soap' ? 'soap' : 'http',
                    node.id
                );
            }
            if (family === 'file') {
                const dir = p['inputDirectory'] || p['outputDirectory'];
                if (dir) {
                    add(
                        `iib-file-${dir}`,
                        `File directory ${dir}`,
                        'file-system',
                        'file',
                        { directory: dir },
                        'FileSystem',
                        node.id
                    );
                }
            }
            if (p['dataSource']) {
                add(
                    `iib-datasource-${p['dataSource']}`,
                    `ODBC data source ${p['dataSource']}`,
                    'custom',
                    'database',
                    {
                        dataSourceName: p['dataSource'],
                        engine: 'unknown (resolve from odbc.ini / policy)',
                    },
                    'sql | jdbc | DB2 (by engine)',
                    node.id
                );
            }
            if (p['policyUrl']) {
                const policy = p['policyUrl'].replace(/^\{[^}]*\}:/, '');
                add(
                    `iib-policy-${policy}`,
                    policy,
                    'custom',
                    'custom',
                    { policyUrl: p['policyUrl'] },
                    'connections.json / app settings',
                    node.id
                );
            }
        }

        return Array.from(byId.values()) as unknown as IRConnection[];
    }

    private collectCustomCode(model: IIBMessageFlowModel, esqlRefs: IIBEsqlRoutineRef[]) {
        const deps: Record<string, unknown>[] = [];
        const seen = new Set<string>();
        for (const ref of esqlRefs) {
            const qualified = ref.brokerSchema ? `${ref.brokerSchema}.${ref.module}` : ref.module;
            if (seen.has(qualified)) {
                continue;
            }
            seen.add(qualified);
            deps.push({
                id: `esql-${this.sanitize(qualified)}`,
                name: ref.module,
                type: 'module',
                language: 'esql',
                components: [{ class: qualified, methods: [{ name: ref.routine }] }],
                usedBy: esqlRefs
                    .filter((r) => r.module === ref.module && r.brokerSchema === ref.brokerSchema)
                    .map((r) => `#/actions/${this.actionId(this.sanitize(model.name), r.nodeId)}`),
                targetMapping: { destination: 'azure-function', runtime: 'dotnet' },
            });
        }
        for (const javaClass of this.collectProperty(model, ['javaClass'])) {
            if (seen.has(javaClass)) {
                continue;
            }
            seen.add(javaClass);
            deps.push({
                id: `java-${this.sanitize(javaClass)}`,
                name: javaClass,
                type: 'module',
                language: 'java',
                components: [{ class: javaClass }],
                targetMapping: { destination: 'azure-function', runtime: 'dotnet' },
            });
        }
        return deps;
    }

    private complexityScore(
        model: IIBMessageFlowModel,
        gapCount: number,
        esqlCount: number
    ): number {
        const builtin = model.nodes.filter((n) => n.kind === 'builtin').length;
        const subflows = model.nodes.filter((n) => n.kind === 'subflow-ref').length;
        const score = builtin * 3 + subflows * 4 + gapCount * 8 + esqlCount * 4;
        return Math.min(100, score);
    }

    // =========================================================================
    // Small utilities
    // =========================================================================

    private collectProperty(model: IIBMessageFlowModel, keys: string[]): string[] {
        const values = new Set<string>();
        for (const node of model.nodes) {
            for (const key of keys) {
                if (node.properties[key]) {
                    values.add(node.properties[key]);
                }
            }
        }
        return Array.from(values);
    }

    private pick(props: Readonly<Record<string, string>>, keys: string[]): Record<string, string> {
        const result: Record<string, string> = {};
        for (const key of keys) {
            if (props[key]) {
                result[key] = props[key];
            }
        }
        return result;
    }

    private bodyTypeFromDomain(domain: string | undefined): 'xml' | 'json' | 'text' | 'binary' {
        switch ((domain || '').toUpperCase()) {
            case 'XMLNSC':
            case 'XMLNS':
            case 'XML':
            case 'SOAP':
                return 'xml';
            case 'JSON':
                return 'json';
            case 'BLOB':
                return 'binary';
            default:
                return 'text';
        }
    }

    private hostOf(url: string): string {
        const match = /^[a-z]+:\/\/([^/:?#]+)/i.exec(url);
        return match ? match[1] : url;
    }

    private actionId(flowKey: string, nodeId: string): string {
        return `action-${flowKey}-${this.sanitize(nodeId)}`;
    }

    private triggerId(flowKey: string, nodeId: string): string {
        return `trigger-${flowKey}-${this.sanitize(nodeId)}`;
    }

    private sanitize(value: string): string {
        return value.replace(/[^A-Za-z0-9_-]/g, '_');
    }
}
