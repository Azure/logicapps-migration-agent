/**
 * IBM ACE Message Flow Parser
 *
 * Parses IBM App Connect Enterprise / Integration Bus message flows
 * (`.msgflow`) and subflows (`.subflow`) — EMF/XMI documents rooted at
 * `ecore:EPackage` — into IR documents.
 *
 * Follows the Trinity IIB/ACE assessment rules:
 * - every node is enumerated, including unrecognised/user-defined nodes
 *   (each raises a gap rather than being dropped);
 * - XMI wrappers (FCMComposite, FCMSource, FCMSink, subflow instances) are
 *   resolved to the node they represent;
 * - subflows are expanded recursively during post-enrichment;
 * - connections are recorded as `source.terminal -> target.terminal` and
 *   unwired Failure/Catch terminals are reported with their consequence;
 * - hardcoded credentials are reported by location only.
 *
 * @module parsers/ibmace/IbmAceMessageFlowParser
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AbstractParser, ParseErrorAccumulator } from '../AbstractParser';
import { ArtifactSummary, IArtifactParser } from '../IParser';
import { ParseErrorCodes, ParseOptions, ParserCapabilities, ProgressCallback } from '../types';
import { parseXml } from '../utils/xml';
import { IRAction, IRDocument, IRGap, IRTrigger } from '../../ir/types';
import type { ConfigRecord, RunAfterState } from '../../ir/types/common';
import type { ParsedArtifact } from '../../stages/discovery/types';
import type { LoggingService } from '../../services/LoggingService';
import { getNodeDefinition, resolveBuiltInNodeType } from './IbmAceNodeCatalog';
import {
    IBMACE_PLATFORM,
    MASKED_VALUE,
    buildIrDocument,
    childElements,
    createCredentialGap,
    createGap,
    forEachAttribute,
    isCredentialName,
    isHardcodedCredentialValue,
    localName,
    sanitizeId,
} from './IbmAceHelpers';
import type {
    IbmAceConnection,
    IbmAceCredentialFinding,
    IbmAceEsqlExtension,
    IbmAceEsqlReference,
    IbmAceExternalDependency,
    IbmAceFlowExtension,
    IbmAceFlowProperty,
    IbmAceMessageFlow,
    IbmAceNode,
    IbmAceNodeDefinition,
    IbmAceTransport,
    IbmAceUnwiredTerminal,
} from './types';

type ParseOpts = Required<Omit<ParseOptions, 'onProgress' | 'cancellationToken' | 'basePath'>> & {
    onProgress?: ProgressCallback;
    cancellationToken?: vscode.CancellationToken;
    basePath: string;
};

/** Node attributes that are XMI/layout bookkeeping rather than node properties. */
const IGNORED_NODE_ATTRIBUTES = new Set(['location', 'rotation']);

/** Property names that reveal an external dependency, by dependency kind. */
const DEPENDENCY_PROPERTIES: readonly {
    readonly kind: IbmAceExternalDependency['kind'];
    readonly pattern: RegExp;
    readonly groups?: readonly string[];
}[] = [
    { kind: 'mq-queue', pattern: /^queueName$/i, groups: ['mq'] },
    {
        kind: 'jms-destination',
        pattern: /^(source|destination|reply)\w*(Queue|Topic)\w*$/i,
        groups: ['jms'],
    },
    {
        kind: 'http-endpoint',
        pattern: /^(webServiceURL|URLSpecifier|urlSpecifier|baseURL|serviceURL)$/i,
    },
    { kind: 'database', pattern: /^(dataSource|dataSourceName)$/i },
    { kind: 'file-directory', pattern: /^(inputDirectory|outputDirectory|directory)$/i },
    { kind: 'kafka-topic', pattern: /^topicName$/i, groups: ['eventing'] },
    { kind: 'email', pattern: /^(smtpServer|emailServer|serverName)$/i, groups: ['email'] },
    { kind: 'tcpip', pattern: /^(hostname|connectionDetails)$/i, groups: ['tcpip'] },
];

/** Properties copied into trigger configuration, by node type. */
const TRIGGER_CONFIG_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
    HTTPInput: ['URLSpecifier', 'messageDomainProperty', 'useHTTPS', 'timeoutForClient'],
    SOAPInput: ['urlSelector', 'wsdlFileName', 'selectedPortType', 'selectedBinding'],
    MQInput: [
        'queueName',
        'queueManagerName',
        'transactionMode',
        'messageDomainProperty',
        'backoutQueue',
    ],
    JMSInput: ['sourceQueueName', 'sourceTopicName', 'connectionFactoryName', 'transactionMode'],
    FileInput: ['inputDirectory', 'filenamePattern', 'pollingInterval', 'processedFileAction'],
    DatabaseInput: ['dataSource', 'pollingInterval'],
    KafkaConsumer: ['topicName', 'bootstrapServers', 'groupId'],
    EmailInput: ['emailServer', 'pollingInterval'],
    TimeoutNotification: ['uniqueIdentifier', 'operationMode', 'timeoutInterval'],
    Scheduler: ['schedule', 'startTime', 'interval'],
    CallableInput: ['callableFlowName'],
};

export class IbmAceMessageFlowParser extends AbstractParser implements IArtifactParser {
    readonly capabilities: ParserCapabilities = {
        platform: 'ibmace',
        fileExtensions: ['.msgflow', '.subflow'],
        fileTypes: ['flow'],
        supportsFolder: false,
        description: 'Parses IBM ACE/IIB message flows and subflows into IR',
    };

    protected async doParse(
        inputPath: string,
        options: ParseOpts,
        errors: ParseErrorAccumulator
    ): Promise<IRDocument | null> {
        this.reportProgress(
            options.onProgress,
            1,
            3,
            `Reading message flow: ${path.basename(inputPath)}`
        );

        const content = await this.readFile(inputPath, errors);
        if (content === null) {
            return null;
        }

        this.reportProgress(options.onProgress, 2, 3, 'Analyzing message flow nodes');
        const flow = this.extractFlow(inputPath, content, errors);
        if (!flow) {
            return null;
        }

        if (this.isCancelled(options.cancellationToken)) {
            errors.addError(ParseErrorCodes.CANCELLED, 'Parse operation was cancelled');
            return null;
        }

        this.reportProgress(options.onProgress, 3, 3, 'Converting message flow to IR');
        // Unrecognised nodes are reported as UNINVENTORIED_NODE gaps rather than parse warnings
        return this.toIr(inputPath, flow);
    }

    override async getArtifactSummary(filePath: string): Promise<ArtifactSummary> {
        const name = path.basename(filePath, path.extname(filePath));
        const content = await fs.promises.readFile(filePath, 'utf-8').catch(() => null);
        const flow = content ? this.extractFlow(filePath, content) : null;
        if (!flow) {
            return { name, type: 'flow' };
        }
        const subflows = flow.nodes.filter((n) => n.subflowRef).map((n) => n.subflowRef as string);
        return {
            name: flow.name,
            type: flow.kind,
            elementCount: flow.nodes.length,
            references: subflows,
            description: `${flow.nodes.length} node(s), ${flow.connections.length} connection(s)`,
        };
    }

    // =========================================================================
    // XMI extraction
    // =========================================================================

    /** Parse the XMI document into the message flow model. */
    extractFlow(
        filePath: string,
        content: string,
        errors?: ParseErrorAccumulator
    ): IbmAceMessageFlow | null {
        const doc = parseXml(content);
        const root = doc?.documentElement;
        if (!doc || !root) {
            errors?.addError(ParseErrorCodes.INVALID_XML, 'Message flow is not valid XML', {
                filePath,
            });
            return null;
        }
        if (localName(root) !== 'EPackage') {
            errors?.addError(
                ParseErrorCodes.INVALID_FLOW,
                `Expected an ecore:EPackage message flow root, found <${root.tagName}>`,
                { filePath }
            );
            return null;
        }

        const namespaces = new Map<string, string>();
        forEachAttribute(root, (name, value) => {
            if (name.startsWith('xmlns:')) {
                namespaces.set(name.slice('xmlns:'.length), value);
            }
        });

        const ext = path.extname(filePath).toLowerCase();
        const kind: IbmAceMessageFlow['kind'] = ext === '.subflow' ? 'subflow' : 'msgflow';
        const flowRef = normalizeRef(root.getAttribute('nsURI') || path.basename(filePath));
        const name = path.basename(flowRef).replace(/\.(msgflow|subflow)$/i, '');
        const schemaDir = path.posix.dirname(flowRef);
        const schema = schemaDir === '.' ? '' : schemaDir.replace(/\//g, '.');

        const composite = childElements(root).find(
            (el) => localName(el) === 'eClassifiers' && /FCMComposite$/.test(xmiType(el))
        );
        if (!composite) {
            errors?.addError(
                ParseErrorCodes.INVALID_FLOW,
                'Message flow has no eflow:FCMComposite classifier',
                {
                    filePath,
                }
            );
            return null;
        }

        const credentialFindings: IbmAceCredentialFinding[] = [];
        const properties: IbmAceFlowProperty[] = [];
        for (const feature of childElements(composite).filter(
            (el) => localName(el) === 'eStructuralFeatures'
        )) {
            const propName = feature.getAttribute('name') || '';
            if (!propName) {
                continue;
            }
            const raw = feature.hasAttribute('defaultValueLiteral')
                ? (feature.getAttribute('defaultValueLiteral') ?? undefined)
                : undefined;
            const credential = isCredentialName(propName);
            if (credential && isHardcodedCredentialValue(raw)) {
                credentialFindings.push({
                    filePath,
                    location: `flow property ${propName}`,
                    property: propName,
                });
            }
            properties.push({
                name: propName,
                defaultValue: credential && raw ? MASKED_VALUE : raw,
            });
        }

        const composition = childElements(composite).find((el) => localName(el) === 'composition');
        const nodes: IbmAceNode[] = [];
        const connections: IbmAceConnection[] = [];

        for (const el of composition ? childElements(composition) : []) {
            const tag = localName(el);
            if (tag === 'nodes') {
                nodes.push(this.extractNode(el, namespaces, filePath, credentialFindings));
            } else if (tag === 'connections') {
                const sourceNode = el.getAttribute('sourceNode') || '';
                const targetNode = el.getAttribute('targetNode') || '';
                if (sourceNode && targetNode) {
                    connections.push({
                        sourceNode,
                        sourceTerminal: terminalName(el.getAttribute('sourceTerminalName')),
                        targetNode,
                        targetTerminal: terminalName(el.getAttribute('targetTerminalName')),
                    });
                }
            }
        }

        return { name, kind, flowRef, schema, nodes, connections, properties, credentialFindings };
    }

    private extractNode(
        el: Element,
        namespaces: Map<string, string>,
        filePath: string,
        credentialFindings: IbmAceCredentialFinding[]
    ): IbmAceNode {
        const type = xmiType(el);
        const id = el.getAttribute('xmi:id') || el.getAttribute('id') || '';
        const translation = childElements(el).find((c) => localName(c) === 'translation');
        const label = translation?.getAttribute('string') || translation?.getAttribute('key') || id;

        let nodeType: string;
        let known = true;
        let subflowRef: string | undefined;
        let definition: IbmAceNodeDefinition | undefined;

        if (type === 'eflow:FCMSource') {
            nodeType = 'Input';
        } else if (type === 'eflow:FCMSink') {
            nodeType = 'Output';
        } else {
            const prefix = type.includes(':') ? type.slice(0, type.indexOf(':')) : type;
            if (/\.(subflow|msgflow)$/i.test(prefix)) {
                subflowRef = normalizeRef(namespaces.get(prefix) ?? prefix);
                nodeType = path.posix.basename(subflowRef).replace(/\.(subflow|msgflow)$/i, '');
            } else {
                const builtIn = resolveBuiltInNodeType(prefix);
                nodeType = builtIn ?? prefix.replace(/\.msgnode$/i, '');
                definition = builtIn ? getNodeDefinition(builtIn) : undefined;
                known = definition !== undefined;
            }
        }
        definition = definition ?? (subflowRef ? undefined : getNodeDefinition(nodeType));

        const properties: Record<string, string> = {};
        const record = (propName: string, value: string): void => {
            if (isCredentialName(propName)) {
                if (isHardcodedCredentialValue(value)) {
                    credentialFindings.push({
                        filePath,
                        location: `node "${label}" (${nodeType}) property ${propName}`,
                        property: propName,
                    });
                }
                properties[propName] = value ? MASKED_VALUE : '';
                return;
            }
            properties[propName] = value;
        };

        forEachAttribute(el, (attrName, value) => {
            if (
                attrName.startsWith('xmi:') ||
                attrName.startsWith('xmlns') ||
                IGNORED_NODE_ATTRIBUTES.has(attrName)
            ) {
                return;
            }
            record(attrName, value);
        });
        // Complex properties are serialised as child elements
        for (const child of childElements(el)) {
            const childName = localName(child);
            if (
                childName === 'translation' ||
                childName === 'shortDescription' ||
                childName === 'longDescription'
            ) {
                continue;
            }
            forEachAttribute(child, (attrName, value) => {
                if (!attrName.startsWith('xmi:') && !attrName.startsWith('xmlns')) {
                    record(`${childName}.${attrName}`, value);
                }
            });
        }

        const esqlExpression =
            properties['computeExpression'] ??
            properties['filterExpression'] ??
            properties['statement'];
        const mapExpression = properties['mappingExpression'];

        return {
            id,
            label,
            xmiType: type,
            nodeType,
            group: subflowRef ? 'subflow' : (definition?.group ?? 'user-defined'),
            known: subflowRef ? true : known && definition !== undefined,
            subflowRef,
            properties,
            esqlRef: esqlExpression ? parseEsqlReference(esqlExpression) : undefined,
            javaClass: properties['javaClass'] || undefined,
            mapRef: mapExpression ? mapExpression.replace(/^[a-z]+:\/\//i, '') : undefined,
            stylesheet: properties['stylesheetName'] || undefined,
        };
    }

    // =========================================================================
    // IR conversion
    // =========================================================================

    private toIr(filePath: string, flow: IbmAceMessageFlow): IRDocument {
        const artifactName = path.basename(filePath);
        const nodeById = new Map(flow.nodes.map((n) => [n.id, n]));
        const actionIds = new Map<string, string>();
        const usedIds = new Set<string>();
        for (const node of flow.nodes) {
            let candidate = sanitizeId(node.label);
            if (usedIds.has(candidate)) {
                candidate = `${candidate}_${sanitizeId(node.id)}`;
            }
            usedIds.add(candidate);
            actionIds.set(node.id, candidate);
        }

        const triggers: IRTrigger[] = [];
        const actions: IRAction[] = [];
        const triggerNodeIds = new Set<string>();
        let transport: IbmAceTransport | 'none' = 'none';

        for (const node of flow.nodes) {
            const def = node.subflowRef ? undefined : getNodeDefinition(node.nodeType);
            if (def?.trigger && (flow.kind === 'subflow' || node.nodeType !== 'Input')) {
                triggerNodeIds.add(node.id);
                if (transport === 'none') {
                    transport = def.trigger.transport;
                }
                triggers.push(this.buildTrigger(node, def, actionIds.get(node.id) as string));
            }
        }

        for (const node of flow.nodes) {
            if (triggerNodeIds.has(node.id)) {
                continue;
            }
            const runAfter: Record<string, RunAfterState[]> = {};
            for (const conn of flow.connections.filter((c) => c.targetNode === node.id)) {
                if (triggerNodeIds.has(conn.sourceNode) || !nodeById.has(conn.sourceNode)) {
                    continue;
                }
                const key = actionIds.get(conn.sourceNode) as string;
                const state = terminalToRunAfterState(conn.sourceTerminal);
                const states = runAfter[key] ?? [];
                if (!states.includes(state)) {
                    states.push(state);
                }
                runAfter[key] = states;
            }
            actions.push(this.buildAction(node, actionIds.get(node.id) as string, runAfter));
        }

        const unwiredTerminals = this.findUnwiredTerminals(flow, triggerNodeIds);
        const externalDependencies = this.collectDependencies(flow);
        const nodeTypes: Record<string, number> = {};
        for (const node of flow.nodes) {
            nodeTypes[node.nodeType] = (nodeTypes[node.nodeType] ?? 0) + 1;
        }

        const aceOnly = new Set<string>();
        const iibOnly = new Set<string>();
        for (const node of flow.nodes) {
            const availability = node.subflowRef
                ? undefined
                : getNodeDefinition(node.nodeType)?.availability;
            if (availability === 'ace-only') {
                aceOnly.add(node.nodeType);
            } else if (availability === 'iib-only') {
                iibOnly.add(node.nodeType);
            }
        }

        const esqlRefs = uniqueBy(
            flow.nodes.flatMap((n) => (n.esqlRef ? [n.esqlRef] : [])),
            (r) => `${r.schema}#${r.module}`
        );
        const subflowRefs = unique(flow.nodes.flatMap((n) => (n.subflowRef ? [n.subflowRef] : [])));
        const unknownNodeTypes = unique(flow.nodes.filter((n) => !n.known).map((n) => n.nodeType));

        const gaps = this.buildGaps(
            flow,
            artifactName,
            unwiredTerminals,
            triggerNodeIds,
            aceOnly,
            iibOnly
        );

        const extension: IbmAceFlowExtension = {
            artifactKind: flow.kind,
            flowRef: flow.flowRef,
            schema: flow.schema,
            transport,
            nodeCount: flow.nodes.length,
            nodeTypes,
            nodes: flow.nodes,
            connections: flow.connections,
            properties: flow.properties,
            subflowRefs,
            esqlRefs,
            javaClasses: unique(flow.nodes.flatMap((n) => (n.javaClass ? [n.javaClass] : []))),
            mapRefs: unique(flow.nodes.flatMap((n) => (n.mapRef ? [n.mapRef] : []))),
            unknownNodeTypes,
            unwiredTerminals,
            externalDependencies,
            credentialFindings: flow.credentialFindings,
            versionHints: { aceOnlyNodes: [...aceOnly], iibOnlyNodes: [...iibOnly] },
        };

        const blockerCount = gaps.filter(
            (g) => g.severity === 'high' || g.severity === 'critical'
        ).length;
        const score =
            flow.nodes.length * 1.5 +
            blockerCount * 8 +
            unknownNodeTypes.length * 6 +
            subflowRefs.length * 2 +
            esqlRefs.length * 3;

        return buildIrDocument({
            idPrefix: flow.kind,
            name: flow.name,
            filePath,
            artifactType: 'flow',
            fileType: flow.kind,
            platformVersion:
                aceOnly.size > 0 && iibOnly.size === 0
                    ? 'ACE 11/12'
                    : iibOnly.size > 0 && aceOnly.size === 0
                      ? 'IIB 9/10'
                      : '',
            complexityScore: score,
            notes: [
                `IBM ACE ${flow.kind === 'subflow' ? 'subflow' : 'message flow'} ${flow.flowRef}`,
                `${flow.nodes.length} node(s), ${flow.connections.length} connection(s), transport: ${transport}`,
                subflowRefs.length > 0
                    ? `Subflows referenced: ${subflowRefs.join(', ')}`
                    : 'No subflows referenced',
                esqlRefs.length > 0
                    ? `ESQL modules referenced: ${esqlRefs.map((r) => (r.schema ? `${r.schema}.${r.module}` : r.module)).join(', ')}`
                    : 'No ESQL modules referenced',
            ],
            extension,
            partial: { triggers, actions, gaps },
        });
    }

    private buildTrigger(node: IbmAceNode, def: IbmAceNodeDefinition, id: string): IRTrigger {
        const trigger = def.trigger as NonNullable<IbmAceNodeDefinition['trigger']>;
        const config: Record<string, string> = {};
        for (const key of TRIGGER_CONFIG_PROPERTIES[node.nodeType] ?? []) {
            if (node.properties[key] !== undefined) {
                config[key] = node.properties[key];
            }
        }
        if (trigger.type === 'http') {
            config['method'] = 'POST';
            if (node.properties['URLSpecifier']) {
                config['relativePath'] = node.properties['URLSpecifier'];
            }
        }
        if (node.nodeType === 'MQInput') {
            config['customType'] = 'ibm-mq';
        }

        return {
            id: `trigger-${id}`,
            name: node.label,
            type: trigger.type,
            category: trigger.category,
            config,
            sourceMapping: { ibmace: this.sourceMapping(node) },
            targetMapping: {
                logicAppsAction: trigger.logicAppsTrigger,
                connector: trigger.connector,
                gap: def.blocker !== undefined,
                gapReason: def.blocker?.reason,
                alternative: def.blocker?.recommendation,
            },
        } as unknown as IRTrigger;
    }

    private buildAction(
        node: IbmAceNode,
        id: string,
        runAfter: Record<string, RunAfterState[]>
    ): IRAction {
        const def = node.subflowRef ? undefined : getNodeDefinition(node.nodeType);
        let type: string;
        let category: string;
        let logicAppsAction: string;
        let connector: string | undefined;
        let gapReason: string | undefined;
        let alternative: string | undefined;

        if (node.subflowRef) {
            type = 'call-workflow';
            category = 'workflow';
            logicAppsAction = 'Invoke nested workflow or inline Scope (subflow)';
        } else if (def?.action) {
            ({ type, category, logicAppsAction, connector } = def.action);
            gapReason = def.blocker?.reason;
            alternative = def.blocker?.recommendation;
        } else if (def?.trigger) {
            // Input node in a non-subflow context (e.g. Input used for testing)
            type = 'compose';
            category = 'utility';
            logicAppsAction = 'Compose';
        } else {
            type = 'custom';
            category = 'integration';
            logicAppsAction = 'Call a local function (.NET port of the user-defined node)';
            gapReason = `Unrecognised node type "${node.nodeType}" — likely a user-defined or vendor node.`;
            alternative =
                'Inspect the node implementation and re-implement it as a .NET local function.';
        }

        return {
            id,
            name: node.label,
            description: def?.purpose,
            type,
            category,
            runAfter,
            config: { ...node.properties },
            sourceMapping: { ibmace: this.sourceMapping(node) },
            targetMapping: {
                logicAppsAction,
                connector,
                gap: gapReason !== undefined,
                gapReason,
                alternative,
            },
        } as unknown as IRAction;
    }

    private sourceMapping(node: IbmAceNode): ConfigRecord {
        const mapping: Record<string, unknown> = {
            nodeId: node.id,
            nodeType: node.nodeType,
            xmiType: node.xmiType,
            label: node.label,
            group: node.group,
        };
        if (node.subflowRef) {
            mapping['subflowRef'] = node.subflowRef;
        }
        if (node.esqlRef) {
            mapping['esqlModule'] = node.esqlRef.schema
                ? `${node.esqlRef.schema}.${node.esqlRef.module}`
                : node.esqlRef.module;
        }
        if (node.javaClass) {
            mapping['javaClass'] = node.javaClass;
        }
        if (node.mapRef) {
            mapping['mapRef'] = node.mapRef;
        }
        return mapping as ConfigRecord;
    }

    private findUnwiredTerminals(
        flow: IbmAceMessageFlow,
        triggerNodeIds: Set<string>
    ): IbmAceUnwiredTerminal[] {
        const result: IbmAceUnwiredTerminal[] = [];
        for (const node of flow.nodes) {
            const def = node.subflowRef ? undefined : getNodeDefinition(node.nodeType);
            if (!def) {
                continue;
            }
            const isEntry = triggerNodeIds.has(node.id);
            const isIntegration = def.action?.category === 'integration';
            if (!isEntry && !isIntegration) {
                continue;
            }
            const wired = new Set(
                flow.connections
                    .filter((c) => c.sourceNode === node.id)
                    .map((c) => c.sourceTerminal.toLowerCase())
            );
            if (!def.noFailureTerminal && !wired.has('failure')) {
                result.push({
                    nodeId: node.id,
                    nodeLabel: node.label,
                    nodeType: node.nodeType,
                    terminal: 'failure',
                    consequence: failureConsequence(node.nodeType),
                });
            }
            if (isEntry && def.hasCatchTerminal && !wired.has('catch')) {
                result.push({
                    nodeId: node.id,
                    nodeLabel: node.label,
                    nodeType: node.nodeType,
                    terminal: 'catch',
                    consequence: catchConsequence(node.nodeType, wired.has('failure')),
                });
            }
        }
        return result;
    }

    private collectDependencies(flow: IbmAceMessageFlow): IbmAceExternalDependency[] {
        const deps: IbmAceExternalDependency[] = [];
        const seen = new Set<string>();
        const push = (dep: IbmAceExternalDependency): void => {
            const key = `${dep.kind}|${dep.name}|${dep.nodeId}`;
            if (!seen.has(key)) {
                seen.add(key);
                deps.push(dep);
            }
        };

        for (const node of flow.nodes) {
            for (const [propName, value] of Object.entries(node.properties)) {
                if (!value || value === MASKED_VALUE) {
                    continue;
                }
                // A qualified policy must be resolved before treating its value as an endpoint.
                if (/^\{[^}]+\}:[\w.-]+$/.test(value)) {
                    push({
                        kind: 'policy',
                        name: value,
                        nodeId: node.id,
                        nodeType: node.nodeType,
                        details: { property: propName },
                    });
                    continue;
                }
                const simpleName = propName.includes('.')
                    ? propName.slice(propName.lastIndexOf('.') + 1)
                    : propName;
                for (const rule of DEPENDENCY_PROPERTIES) {
                    if (rule.groups && !rule.groups.includes(node.group)) {
                        continue;
                    }
                    if (rule.pattern.test(simpleName)) {
                        const details: Record<string, string> = { property: propName };
                        if (rule.kind === 'mq-queue' && node.properties['queueManagerName']) {
                            details['queueManager'] = node.properties['queueManagerName'];
                        }
                        if (rule.kind === 'http-endpoint' && node.properties['requestTimeout']) {
                            details['timeoutSeconds'] = node.properties['requestTimeout'];
                        }
                        push({
                            kind: rule.kind,
                            name: value,
                            nodeId: node.id,
                            nodeType: node.nodeType,
                            details,
                        });
                        break;
                    }
                }
            }
            if (node.group === 'adapter') {
                push({
                    kind: 'adapter',
                    name: node.nodeType,
                    nodeId: node.id,
                    nodeType: node.nodeType,
                });
            }
        }
        return deps;
    }

    private buildGaps(
        flow: IbmAceMessageFlow,
        artifactName: string,
        unwired: readonly IbmAceUnwiredTerminal[],
        triggerNodeIds: Set<string>,
        aceOnly: Set<string>,
        iibOnly: Set<string>
    ): IRGap[] {
        const gaps: IRGap[] = [];
        const flowId = sanitizeId(flow.name);

        // Blockers / connector decisions, one gap per node type
        const byType = new Map<string, IbmAceNode[]>();
        for (const node of flow.nodes) {
            const list = byType.get(node.nodeType) ?? [];
            list.push(node);
            byType.set(node.nodeType, list);
        }
        for (const [nodeType, nodes] of byType) {
            const first = nodes[0] as IbmAceNode;
            if (first.subflowRef) {
                continue;
            }
            if (!first.known) {
                gaps.push(
                    createGap({
                        id: `gap-${flowId}-uninventoried-${sanitizeId(nodeType)}`,
                        category: 'custom-code',
                        severity: 'medium',
                        title: `Unrecognised node type: ${nodeType}`,
                        description: `${nodes.length} node(s) of type "${nodeType}" (${nodes.map((n) => n.label).join(', ')}) are not IBM built-in nodes. They are counted as user-defined nodes and need manual analysis.`,
                        feature: 'UNINVENTORIED_NODE',
                        artifacts: [artifactName],
                        resolution:
                            'Locate the user-defined node implementation and re-implement its behaviour as a .NET local function.',
                        details: { nodeType, xmiType: first.xmiType },
                    })
                );
                continue;
            }
            const def = getNodeDefinition(nodeType);
            if (def?.blocker) {
                gaps.push(
                    createGap({
                        id: `gap-${flowId}-${sanitizeId(nodeType)}`,
                        category: def.blocker.category,
                        severity: def.blocker.severity,
                        title: `${nodeType} node requires a migration decision`,
                        description: `${def.blocker.reason} Affected node(s): ${nodes.map((n) => n.label).join(', ')}.`,
                        feature: nodeType,
                        artifacts: [artifactName],
                        resolution: def.blocker.recommendation,
                        strategy: 'alternative',
                        details: { nodeType },
                    })
                );
            }
        }

        // ESQL compute logic needs rewriting
        const esqlNodes = flow.nodes.filter((n) => n.esqlRef);
        if (esqlNodes.length > 0) {
            gaps.push(
                createGap({
                    id: `gap-${flowId}-esql-logic`,
                    category: 'complex-logic',
                    severity: 'medium',
                    title: 'ESQL logic must be rewritten',
                    description: `${esqlNodes.length} node(s) execute ESQL (${unique(esqlNodes.map((n) => (n.esqlRef as IbmAceEsqlReference).module)).join(', ')}). ESQL has no Logic Apps runtime and must be converted.`,
                    feature: 'ESQL',
                    artifacts: [artifactName],
                    resolution:
                        'Port each ESQL module to a .NET local function; only straight-copy Compute or single-test Filter ESQL may use workflow expressions.',
                    strategy: 'alternative',
                })
            );
        }

        // Transactional input
        const transactional = flow.nodes.filter(
            (n) => triggerNodeIds.has(n.id) && /^yes$/i.test(n.properties['transactionMode'] ?? '')
        );
        if (transactional.length > 0) {
            gaps.push(
                createGap({
                    id: `gap-${flowId}-transaction`,
                    category: 'transaction',
                    severity: 'medium',
                    title: 'Transactional (syncpoint) message input',
                    description: `Input node(s) ${transactional.map((n) => n.label).join(', ')} run under a transaction. Logic Apps does not provide XA/syncpoint transactions across actions.`,
                    feature: 'transactionMode',
                    artifacts: [artifactName],
                    resolution:
                        'Use peek-lock with explicit complete/abandon, idempotent processing and dead-lettering.',
                    strategy: 'alternative',
                })
            );
        }

        // Entry nodes with no error handling at all
        for (const nodeId of triggerNodeIds) {
            const node = flow.nodes.find((n) => n.id === nodeId) as IbmAceNode;
            const missing = unwired.filter((u) => u.nodeId === nodeId);
            const def = getNodeDefinition(node.nodeType);
            const expected = (def?.noFailureTerminal ? 0 : 1) + (def?.hasCatchTerminal ? 1 : 0);
            if (expected > 0 && missing.length === expected) {
                gaps.push(
                    createGap({
                        id: `gap-${flowId}-unhandled-${sanitizeId(node.label)}`,
                        category: 'other',
                        severity: 'low',
                        title: `No error handling wired on ${node.label}`,
                        description: missing
                            .map((m) => `${m.terminal}: ${m.consequence}`)
                            .join(' '),
                        feature: 'error-handling',
                        artifacts: [artifactName],
                        resolution:
                            'Model the default behaviour explicitly with a Scope and runAfter Failed handler, plus dead-lettering.',
                        strategy: 'alternative',
                    })
                );
            }
        }

        // Hardcoded credentials (CRITICAL, location only)
        flow.credentialFindings.forEach((finding, i) => {
            gaps.push(
                createCredentialGap(
                    `gap-${flowId}-credential-${i + 1}`,
                    artifactName,
                    finding.location,
                    finding.property
                )
            );
        });

        if (aceOnly.size > 0 && iibOnly.size > 0) {
            gaps.push(
                createGap({
                    id: `gap-${flowId}-version-conflict`,
                    category: 'other',
                    severity: 'low',
                    title: 'Conflicting product version evidence',
                    description: `Flow uses ACE-only nodes (${[...aceOnly].join(', ')}) and IIB-only nodes (${[...iibOnly].join(', ')}).`,
                    feature: 'product-version',
                    artifacts: [artifactName],
                    resolution: 'Confirm the source product version before planning.',
                })
            );
        }

        return gaps;
    }

    // =========================================================================
    // Post-enrichment: subflow expansion and ESQL resolution
    // =========================================================================

    postEnrich(artifacts: ParsedArtifact[], logger: LoggingService): void {
        const flowEntries: { index: number; ext: IbmAceFlowExtension }[] = [];
        const esqlModules = new Map<
            string,
            { sourcePath: string; ext: IbmAceEsqlExtension; module: string }
        >();
        const esqlByModule = new Map<
            string,
            { sourcePath: string; ext: IbmAceEsqlExtension; module: string }
        >();

        artifacts.forEach((artifact, index) => {
            if (artifact.ir?.metadata?.source?.platform !== IBMACE_PLATFORM) {
                return;
            }
            const ext = artifact.ir.extensions?.[IBMACE_PLATFORM] as unknown as
                | { artifactKind?: string }
                | undefined;
            if (ext?.artifactKind === 'msgflow' || ext?.artifactKind === 'subflow') {
                flowEntries.push({ index, ext: ext as unknown as IbmAceFlowExtension });
            } else if (ext?.artifactKind === 'esql') {
                const esql = ext as unknown as IbmAceEsqlExtension;
                for (const mod of esql.modules) {
                    const entry = { sourcePath: artifact.sourcePath, ext: esql, module: mod.name };
                    esqlModules.set(`${esql.schema}#${mod.name}`.toLowerCase(), entry);
                    esqlByModule.set(mod.name.toLowerCase(), entry);
                }
            }
        });

        if (flowEntries.length === 0) {
            return;
        }

        const flowsByRef = new Map<string, { index: number; ext: IbmAceFlowExtension }>();
        const flowsByName = new Map<string, { index: number; ext: IbmAceFlowExtension }>();
        for (const entry of flowEntries) {
            flowsByRef.set(entry.ext.flowRef.toLowerCase(), entry);
            flowsByName.set(path.posix.basename(entry.ext.flowRef).toLowerCase(), entry);
        }
        const findFlow = (ref: string): { index: number; ext: IbmAceFlowExtension } | undefined =>
            flowsByRef.get(ref.toLowerCase()) ??
            flowsByName.get(path.posix.basename(ref).toLowerCase());

        const expandedCache = new Map<string, number>();
        const expand = (ext: IbmAceFlowExtension, stack: Set<string>): number => {
            const cached = expandedCache.get(ext.flowRef);
            if (cached !== undefined) {
                return cached;
            }
            stack.add(ext.flowRef);
            let total = 0;
            for (const node of ext.nodes) {
                if (!node.subflowRef) {
                    total++;
                    continue;
                }
                const target = findFlow(node.subflowRef);
                // Unresolved or recursive subflows count as one node
                total += target && !stack.has(target.ext.flowRef) ? expand(target.ext, stack) : 1;
            }
            stack.delete(ext.flowRef);
            expandedCache.set(ext.flowRef, total);
            return total;
        };

        for (const { index, ext } of flowEntries) {
            const artifact = artifacts[index] as ParsedArtifact;
            const artifactName = path.basename(artifact.sourcePath);
            const flowId = sanitizeId(
                path.posix.basename(ext.flowRef).replace(/\.(msgflow|subflow)$/i, '')
            );
            const existingIds = new Set(artifact.ir.gaps.map((g) => g.id));
            const newGaps: IRGap[] = [];
            const addGap = (gap: IRGap): void => {
                if (!existingIds.has(gap.id)) {
                    existingIds.add(gap.id);
                    newGaps.push(gap);
                }
            };

            const resolvedSubflows: Record<string, string> = {};
            const unresolvedSubflows: string[] = [];
            for (const ref of ext.subflowRefs) {
                const target = findFlow(ref);
                if (target) {
                    resolvedSubflows[ref] = (artifacts[target.index] as ParsedArtifact).sourcePath;
                } else {
                    unresolvedSubflows.push(ref);
                    addGap(
                        createGap({
                            id: `gap-${flowId}-unexpanded-${sanitizeId(ref)}`,
                            category: 'other',
                            severity: 'medium',
                            title: `Subflow not found: ${ref}`,
                            description: `The flow references subflow "${ref}", which was not found in the source folder. Its nodes cannot be expanded or counted.`,
                            feature: 'UNEXPANDED_SUBFLOW',
                            artifacts: [artifactName],
                            resolution:
                                'Add the shared library or application that defines the subflow to the source folder.',
                        })
                    );
                }
            }

            const resolvedEsqlModules: Record<string, string> = {};
            const unresolvedEsqlModules: string[] = [];
            for (const ref of ext.esqlRefs) {
                const qualified = ref.schema ? `${ref.schema}.${ref.module}` : ref.module;
                const match =
                    esqlModules.get(`${ref.schema}#${ref.module}`.toLowerCase()) ??
                    esqlByModule.get(ref.module.toLowerCase());
                if (!match) {
                    unresolvedEsqlModules.push(qualified);
                    addGap(
                        createGap({
                            id: `gap-${flowId}-esql-missing-${sanitizeId(qualified)}`,
                            category: 'custom-code',
                            severity: 'medium',
                            title: `ESQL module not found: ${qualified}`,
                            description: `A node references ESQL module "${qualified}" (${ref.raw}) that was not found in any .esql file.`,
                            feature: 'ESQL',
                            artifacts: [artifactName],
                            resolution:
                                'Add the .esql source (or shared library) to the source folder.',
                        })
                    );
                    continue;
                }
                resolvedEsqlModules[qualified] = match.sourcePath;
                if (match.ext.dynamicSql.length > 0) {
                    addGap(
                        createGap({
                            id: `gap-${flowId}-dynamic-sql-${sanitizeId(qualified)}`,
                            category: 'complex-logic',
                            severity: 'high',
                            title: `Dynamic SQL in ESQL module ${qualified}`,
                            description: `ESQL file ${match.sourcePath} uses PASSTHRU/EVAL dynamic statements (lines ${match.ext.dynamicSql.map((s) => s.line).join(', ')}). Dynamic SQL is a mandatory migration blocker.`,
                            feature: 'PASSTHRU/EVAL',
                            artifacts: [artifactName, path.basename(match.sourcePath)],
                            resolution:
                                'Replace with parameterised SQL (stored procedure or SQL connector query) after review.',
                        })
                    );
                }
            }

            const expandedNodeCount = expand(ext, new Set());
            const enrichedExt: IbmAceFlowExtension = {
                ...ext,
                expandedNodeCount,
                resolvedSubflows,
                unresolvedSubflows,
                resolvedEsqlModules,
                unresolvedEsqlModules,
            };

            artifacts[index] = {
                ...artifact,
                ir: {
                    ...artifact.ir,
                    gaps: [...artifact.ir.gaps, ...newGaps],
                    extensions: {
                        ...artifact.ir.extensions,
                        [IBMACE_PLATFORM]: enrichedExt as unknown as ConfigRecord,
                    },
                },
            };
        }

        logger.debug('IBM ACE post-enrichment complete', {
            flows: flowEntries.length,
            esqlModules: esqlModules.size,
        });
    }
}

// =============================================================================
// Helpers
// =============================================================================

function xmiType(el: Element): string {
    return el.getAttribute('xmi:type') || '';
}

function normalizeRef(ref: string): string {
    return ref.replace(/\\/g, '/').replace(/^\/+/, '');
}

/** "OutTerminal.failure" -> "failure"; "InTerminal.in" -> "in". */
function terminalName(raw: string | null): string {
    if (!raw) {
        return '';
    }
    return raw.replace(/^(Out|In)Terminal\./, '');
}

function terminalToRunAfterState(terminal: string): RunAfterState {
    const t = terminal.toLowerCase();
    if (t === 'failure' || t === 'catch' || t === 'error') {
        return 'Failed';
    }
    if (t === 'timeout') {
        return 'TimedOut';
    }
    return 'Succeeded';
}

/**
 * Parse an ESQL routine reference such as
 * `esql://routine/com.acme#OrderFlow_Compute.Main` or `esql://routine/#Mod.Main`.
 */
export function parseEsqlReference(raw: string): IbmAceEsqlReference | undefined {
    const match = /^esql:\/\/routine\/([^#]*)#([^.]+)(?:\.(.+))?$/i.exec(raw.trim());
    if (match) {
        const schema = match[1] === '{default}' ? '' : (match[1] ?? '');
        return { raw, schema, module: match[2] as string, routine: match[3] };
    }
    // Plain "Module" or "Module.Main" values
    const plain = /^([A-Za-z_][\w]*)(?:\.(\w+))?$/.exec(raw.trim());
    if (plain) {
        return { raw, schema: '', module: plain[1] as string, routine: plain[2] };
    }
    return undefined;
}

function failureConsequence(nodeType: string): string {
    if (nodeType === 'MQInput') {
        return 'Unwired Failure: the message is put to the input queue backout queue, or the queue manager dead-letter queue if no backout queue is defined.';
    }
    if (nodeType === 'HTTPInput' || nodeType === 'SOAPInput') {
        return 'Unwired Failure: exceptions beyond the node are not propagated to Failure; the client receives an error response.';
    }
    return 'Unwired Failure: the failure becomes an exception thrown from the node; in-flight message changes are reversed and the transaction may roll back.';
}

function catchConsequence(nodeType: string, failureWired: boolean): string {
    if (failureWired) {
        return 'Unwired Catch: the Failure flow starts immediately when a downstream exception occurs.';
    }
    if (nodeType === 'MQInput') {
        return 'Unwired Catch and Failure: default processing backs the message out until the backout threshold, then moves it to the backout queue or DLQ.';
    }
    return `Unwired Catch and Failure: default ${nodeType} processing applies.`;
}

function unique<T>(values: readonly T[]): T[] {
    return [...new Set(values)];
}

function uniqueBy<T>(values: readonly T[], key: (value: T) => string): T[] {
    const seen = new Map<string, T>();
    for (const value of values) {
        const k = key(value);
        if (!seen.has(k)) {
            seen.set(k, value);
        }
    }
    return [...seen.values()];
}
