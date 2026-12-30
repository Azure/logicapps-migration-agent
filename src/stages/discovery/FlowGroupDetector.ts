/**
 * Flow Group Detector
 *
 * Groups discovered BizTalk artifacts into logical flows without Copilot:
 * - orchestrations linked by call chains form one flow;
 * - maps, schemas, pipelines, ports, projects and code attach to the flows that use them;
 * - artifacts used by several flows are marked shared instead of forcing those flows to merge.
 *
 * The same inventory always produces the same groups, IDs and names. MuleSoft and TIBCO
 * sources are grouped by Copilot.
 *
 * @module stages/discovery/FlowGroupDetector
 */

import * as path from 'path';
import { createHash } from 'crypto';
import type { ParsedArtifact } from './types';
import type {
    ArtifactConnection,
    FlowGroup,
    FlowGroupsResult,
    MissingProjectReference,
} from '../../services/LLMFlowGenerator';
import { isBizTalkPlatform } from '../../types/platforms';

type JsonObject = Record<string, unknown>;

const ROOT_TYPES: ReadonlySet<string> = new Set(['orchestration']);
const MAP_TYPES: ReadonlySet<string> = new Set(['map']);
const SCHEMA_TYPES: ReadonlySet<string> = new Set(['schema']);
const PIPELINE_TYPES: ReadonlySet<string> = new Set(['pipeline']);
const PROJECT_EXTENSIONS: ReadonlySet<string> = new Set(['.btproj', '.csproj', '.vbproj']);
const MAX_LISTED = 5;

/** Connection types that make two groups depend on each other. */
export const BLOCKING_CONNECTION_TYPES: ReadonlySet<string> = new Set([
    'subscription-filter',
    'message-type-subscription',
    'map-source-schema',
    'map-target-schema',
    'orchestration-uses-map',
    'orchestration-calls',
    'binding-references',
]);

export type FlowGroupingMode = 'deterministic' | 'copilot';

/** Resolve the `discovery.groupingMode` setting, which applies to BizTalk sources only. */
export function resolveGroupingMode(
    setting: unknown,
    platform: string | undefined
): FlowGroupingMode {
    return isBizTalkPlatform(platform) && setting !== 'copilot' ? 'deterministic' : 'copilot';
}

// =============================================================================
// Small helpers
// =============================================================================

function asObject(value: unknown): JsonObject | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as JsonObject)
        : undefined;
}

function asString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
    return Array.isArray(value)
        ? value.map(asString).filter((item): item is string => item !== undefined)
        : [];
}

function objectsOf(value: unknown): JsonObject[] {
    return Array.isArray(value)
        ? value.map(asObject).filter((item): item is JsonObject => item !== undefined)
        : [];
}

function biztalkExtension(artifact: ParsedArtifact): JsonObject {
    return asObject(asObject(artifact.ir?.extensions)?.biztalk) ?? {};
}

function byName(a: string, b: string): number {
    return a.localeCompare(b, 'en', { sensitivity: 'base' }) || a.localeCompare(b);
}

/** Reduce a type name, assembly-qualified name or file path to its lower-case simple name. */
export function simpleName(reference: string): string {
    const typeName = reference.split(',')[0].split('+')[0].trim();
    const fileName = typeName.split(/[\\/]/).pop() ?? typeName;
    // Only extensions of referenced files: `Contoso.Orchestrations.Process` is a type name
    const withoutExtension = fileName.replace(/\.(xsd|btm|odx|btp|xslt?)$/i, '');
    const segments = withoutExtension.split('.');
    return (segments[segments.length - 1] ?? '').trim().toLowerCase();
}

/** BizTalk files record Windows separators; use the separators of this OS. */
function nativePath(filePath: string): string {
    return filePath.replace(/[\\/]+/g, path.sep);
}

function normalizePath(filePath: string): string {
    return path
        .resolve(nativePath(filePath))
        .replace(/[\\/]+$/, '')
        .toLowerCase();
}

function isWithin(filePath: string, directory: string): boolean {
    return normalizePath(filePath).startsWith(normalizePath(directory) + path.sep);
}

function artifactPath(artifact: ParsedArtifact): string {
    return artifact.absolutePath || artifact.sourcePath;
}

function isProject(artifact: ParsedArtifact): boolean {
    return PROJECT_EXTENSIONS.has(path.extname(artifactPath(artifact)).toLowerCase());
}

function slug(value: string): string {
    const result = value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60)
        .replace(/-+$/g, '');
    return result || 'flow';
}

function shortHash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 6);
}

/** Turn `Orch_OrderNotification` or `Company.Sales.OrderNotification` into `Order Notification`. */
export function humanizeName(name: string): string {
    const base = name.split(/[.\\/]/).pop() || name;
    const words = base
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .split(/[\s_-]+/)
        .filter(Boolean);
    const meaningful = words.filter((word) => !/^(orch|orchestration|odx)$/i.test(word));
    // "Orchestration_1" keeps its full name: "1" would say nothing
    return (meaningful.some((word) => /\D/.test(word)) ? meaningful : words)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

function listNames(names: readonly string[]): string {
    const shown = names.slice(0, MAX_LISTED).join(', ');
    return names.length > MAX_LISTED ? `${shown} (+${names.length - MAX_LISTED} more)` : shown;
}

/** Visit every nested object of an IR fragment (actions, branches, scopes, source mappings). */
function visitObjects(value: unknown, visit: (node: JsonObject) => void, depth = 0): void {
    if (depth > 60 || value === null || typeof value !== 'object') {
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            visitObjects(item, visit, depth + 1);
        }
        return;
    }
    const node = value as JsonObject;
    visit(node);
    for (const child of Object.values(node)) {
        if (child !== null && typeof child === 'object') {
            visitObjects(child, visit, depth + 1);
        }
    }
}

/** The candidates whose files are the fewest folders away from an artifact. */
function closestTo<T>(
    from: ParsedArtifact,
    candidates: readonly T[],
    artifactOf: (candidate: T) => ParsedArtifact
): T[] {
    const distance = (candidate: T) =>
        path
            .relative(path.dirname(artifactPath(from)), artifactPath(artifactOf(candidate)))
            .split(path.sep)
            .filter((segment) => segment === '..').length;
    const closest = Math.min(...candidates.map(distance));
    return candidates.filter((candidate) => distance(candidate) === closest);
}

// =============================================================================
// Artifact lookup by referenced type/file name
// =============================================================================

class ArtifactIndex {
    private readonly entries = new Map<string, ParsedArtifact[]>();
    private readonly byPath = new Map<string, ParsedArtifact>();
    private readonly byTypeName = new Map<string, ParsedArtifact[]>();

    constructor(artifacts: readonly ParsedArtifact[]) {
        const projectTypeNames = new Map<string, string>();
        for (const artifact of artifacts) {
            for (const item of objectsOf(biztalkExtension(artifact).itemTypeNames)) {
                const itemPath = asString(item.path);
                const typeName = asString(item.typeName);
                if (itemPath && typeName) {
                    projectTypeNames.set(normalizePath(itemPath), typeName);
                }
            }
        }
        for (const artifact of artifacts) {
            const names = new Set<string>([simpleName(artifact.name)]);
            const filePath = normalizePath(artifactPath(artifact));
            this.byPath.set(filePath, artifact);
            for (const schema of artifact.ir?.schemas ?? []) {
                if (schema.name) {
                    names.add(simpleName(schema.name));
                }
            }
            for (const map of artifact.ir?.maps ?? []) {
                if (map.name) {
                    names.add(simpleName(map.name));
                }
            }
            const extension = biztalkExtension(artifact);
            const orchestrationName = asString(extension.orchestrationName);
            const typeName = orchestrationName
                ? [asString(extension.namespace), orchestrationName].filter(Boolean).join('.')
                : projectTypeNames.get(filePath);
            if (typeName) {
                names.add(simpleName(typeName));
                const key = typeName.toLowerCase();
                this.byTypeName.set(key, [...(this.byTypeName.get(key) ?? []), artifact]);
            }
            for (const name of names) {
                if (name) {
                    const list = this.entries.get(name) ?? [];
                    list.push(artifact);
                    this.entries.set(name, list);
                }
            }
        }
    }

    /**
     * Artifacts that a reference in `from` names: the exact file when it is a path, the exact
     * .NET type when a project or orchestration declares it, otherwise by simple name. When
     * applications or versions side by side use the same name, the closest folder wins.
     */
    find(reference: string, types: ReadonlySet<string>, from: ParsedArtifact): ParsedArtifact[] {
        const file = this.byPath.get(
            normalizePath(path.join(path.dirname(artifactPath(from)), nativePath(reference)))
        );
        if (file && types.has(file.type)) {
            return [file];
        }
        const ofType = (artifacts: readonly ParsedArtifact[] = []) =>
            artifacts.filter((artifact) => types.has(artifact.type));
        const typeName = reference.split(',')[0].split('+')[0].trim().toLowerCase();
        const exact = ofType(this.byTypeName.get(typeName));
        const candidates =
            exact.length > 0
                ? exact
                : this.disambiguate(reference, ofType(this.entries.get(simpleName(reference))));
        return closestTo(from, candidates, (candidate) => candidate);
    }

    /** Prefer candidates whose folders match the namespace of a qualified reference. */
    private disambiguate(reference: string, candidates: ParsedArtifact[]): ParsedArtifact[] {
        if (candidates.length <= 1) {
            return candidates;
        }
        const qualifiers = reference
            .split(',')[0]
            .split('+')[0]
            .trim()
            .toLowerCase()
            .split('.')
            .slice(0, -1);
        if (qualifiers.length === 0) {
            return candidates;
        }
        const scored = candidates.map((candidate) => {
            const location = artifactPath(candidate)
                .toLowerCase()
                .split(/[\\/.]/);
            return {
                candidate,
                score: qualifiers.filter((qualifier) => location.includes(qualifier)).length,
            };
        });
        const best = Math.max(...scored.map((entry) => entry.score));
        return best === 0
            ? candidates
            : scored.filter((entry) => entry.score === best).map((entry) => entry.candidate);
    }
}

// =============================================================================
// BizTalk binding model
// =============================================================================

interface ReceivePortModel {
    port: string;
    locations: { name: string; adapter?: string }[];
    pipelines: string[];
    maps: string[];
}

interface SendPortModel {
    port: string;
    adapter?: string;
    filter: string;
    pipelines: string[];
    maps: string[];
}

interface BindingModel {
    artifact: ParsedArtifact;
    receivePorts: Map<string, ReceivePortModel>;
    sendPorts: Map<string, SendPortModel>;
    sendGroups: Map<string, { members: string[]; filter: string }>;
    orchestrationBindings: { orchestrationName: string; boundTo: string[] }[];
}

function readBinding(artifact: ParsedArtifact): BindingModel {
    const endpoints = asObject((artifact.ir as unknown as JsonObject)?.endpoints) ?? {};
    const extension = biztalkExtension(artifact);

    const receivePorts = new Map<string, ReceivePortModel>();
    const receivePort = (name: string): ReceivePortModel => {
        const existing = receivePorts.get(name);
        if (existing) {
            return existing;
        }
        const created: ReceivePortModel = { port: name, locations: [], pipelines: [], maps: [] };
        receivePorts.set(name, created);
        return created;
    };
    for (const endpoint of objectsOf(endpoints.receive)) {
        const biztalk = asObject(asObject(endpoint.sourceMapping)?.biztalk) ?? {};
        const location = asString(endpoint.name) ?? asString(biztalk.receiveLocationName);
        const portName = asString(biztalk.receivePortName) ?? location;
        if (!portName) {
            continue;
        }
        const port = receivePort(portName);
        if (location) {
            port.locations.push({
                name: location,
                adapter: asString(biztalk.adapterType) ?? asString(endpoint.transport),
            });
        }
        port.pipelines.push(...asStringArray([biztalk.pipeline, biztalk.sendPipeline]));
    }
    for (const detail of objectsOf(extension.receivePortDetails)) {
        const name = asString(detail.name);
        if (name) {
            receivePort(name).maps.push(
                ...asStringArray(detail.inboundMaps),
                ...asStringArray(detail.outboundMaps)
            );
        }
    }

    const sendPorts = new Map<string, SendPortModel>();
    for (const endpoint of objectsOf(endpoints.send)) {
        const biztalk = asObject(asObject(endpoint.sourceMapping)?.biztalk) ?? {};
        const name = asString(endpoint.name) ?? asString(biztalk.sendPortName);
        if (!name) {
            continue;
        }
        sendPorts.set(name, {
            port: name,
            adapter: asString(biztalk.adapterType) ?? asString(endpoint.transport),
            filter: asString(biztalk.filter) ?? '',
            pipelines: asStringArray([biztalk.pipeline, biztalk.receivePipeline]),
            maps: [...asStringArray(biztalk.inboundMaps), ...asStringArray(biztalk.outboundMaps)],
        });
    }

    const sendGroups = new Map<string, { members: string[]; filter: string }>();
    for (const group of objectsOf(endpoints.sendGroups)) {
        const name = asString(group.name);
        if (name) {
            const filter = objectsOf(group.filters)
                .map((item) => asString(item.value) ?? '')
                .join(' ');
            sendGroups.set(name, { members: asStringArray(group.sendEndpoints), filter });
        }
    }

    const orchestrationBindings = objectsOf(extension.orchestrationBindings).map((binding) => ({
        orchestrationName: asString(binding.orchestrationName) ?? '',
        boundTo: objectsOf(binding.portBindings)
            .map((portBinding) => asString(portBinding.boundTo))
            .filter((name): name is string => name !== undefined),
    }));

    return { artifact, receivePorts, sendPorts, sendGroups, orchestrationBindings };
}

/**
 * Orchestrations and maps an orchestration uses. The parser lists them at any nesting level; the
 * actions cover inventories saved by earlier versions. Partner ports link orchestrations like calls.
 */
export function orchestrationReferences(orchestration: ParsedArtifact): {
    calls: string[];
    callers: string[];
    maps: string[];
} {
    const extension = biztalkExtension(orchestration);
    const calls = new Set([
        ...asStringArray(extension.calledOrchestrations),
        ...asStringArray(extension.sendsToOrchestrations),
    ]);
    const callers = asStringArray(extension.receivesFromOrchestrations);
    const maps = new Set(asStringArray(extension.usedMaps));
    const add = (target: Set<string>, value: unknown) => {
        const reference = asString(value);
        if (reference) {
            target.add(reference);
        }
    };
    visitObjects(orchestration.ir?.actions, (node) => {
        add(calls, node.calledOrchestration);
        add(calls, node.startedOrchestration);
        if (node.type === 'call-workflow') {
            add(calls, asObject(node.config)?.workflowName);
        }
        add(maps, node.mapReference);
        add(maps, node.mapTypeName);
    });
    return { calls: [...calls], callers, maps: [...maps] };
}

/** Schemas a pipeline names in its component settings (`DocumentSpecNames`, `EnvelopeSpecName`…). */
function pipelineSchemaReferences(pipeline: ParsedArtifact): string[] {
    const references: string[] = [];
    visitObjects(pipeline.ir?.messageProcessing, (node) => {
        for (const [name, value] of Object.entries(node)) {
            if (/SpecNames?$/i.test(name)) {
                references.push(...asStringArray((asString(value) ?? '').split('|')));
            }
        }
    });
    return references;
}

/** Schemas a schema imports, includes or promotes properties to. */
export function importedSchemaReferences(schema: ParsedArtifact): string[] {
    return objectsOf(schema.ir?.schemas).flatMap((entry) => [
        ...asStringArray(entry.imports),
        ...asStringArray(asObject(asObject(entry.sourceMapping)?.biztalk)?.propertySchemas),
    ]);
}

/** Receive ports a BizTalk subscription filter routes from (`BTS.ReceivePortName == X`). */
export function subscribedReceivePorts(filter: string): string[] {
    const ports = new Set<string>();
    for (const statement of filter.match(/<Statement\b[^>]*>/gi) ?? []) {
        const attribute = (name: string) =>
            new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(statement)?.[1];
        const operator = attribute('Operator') ?? '0';
        const value = attribute('Value');
        if (
            attribute('Property')?.toLowerCase() === 'bts.receiveportname' &&
            operator === '0' &&
            value
        ) {
            ports.add(value);
        }
    }
    for (const match of filter.matchAll(/BTS\.ReceivePortName\s*==\s*["']?([^"'\s)]+)["']?/gi)) {
        ports.add(match[1]);
    }
    return [...ports];
}

// =============================================================================
// Detection
// =============================================================================

interface Cluster {
    key: string;
    roots: ParsedArtifact[];
    routePort?: string;
    seeds: Set<string>;
    members: Set<string>;
    bindings: Set<string>;
    receiveLocations: Map<string, string | undefined>;
    /** Names of receive ports and send port groups by binding file and port */
    receivePorts: Map<string, string>;
    sendGroups: Map<string, string>;
    sendPorts: Map<string, string | undefined>;
}

function newCluster(key: string, roots: ParsedArtifact[], routePort?: string): Cluster {
    return {
        key,
        roots,
        routePort,
        seeds: new Set(roots.map((root) => root.id)),
        members: new Set(),
        bindings: new Set(),
        receiveLocations: new Map(),
        receivePorts: new Map(),
        sendGroups: new Map(),
        sendPorts: new Map(),
    };
}

/**
 * Find project references (recorded by `.btproj` files) whose projects were not scanned.
 */
export function findMissingProjectReferences(
    artifacts: readonly ParsedArtifact[]
): MissingProjectReference[] {
    const scanned = new Set(artifacts.map((artifact) => normalizePath(artifactPath(artifact))));
    const missing = new Map<string, MissingProjectReference>();
    for (const artifact of artifacts) {
        for (const reference of asStringArray(biztalkExtension(artifact).projectReferences)) {
            const key = normalizePath(reference);
            if (scanned.has(key)) {
                continue;
            }
            const entry = missing.get(key) ?? {
                project: (reference.split(/[\\/]/).pop() ?? reference).replace(/\.[^.]+$/, ''),
                path: reference,
                referencedBy: [],
            };
            if (!entry.referencedBy.includes(artifact.name)) {
                entry.referencedBy.push(artifact.name);
                entry.referencedBy.sort(byName);
            }
            missing.set(key, entry);
        }
    }
    return [...missing.values()].sort((a, b) => byName(a.project, b.project));
}

/**
 * Deterministically group artifacts into logical flows.
 */
export function detectFlowGroups(artifacts: readonly ParsedArtifact[]): FlowGroupsResult {
    const sorted = [...artifacts].sort((a, b) => byName(a.id, b.id));
    const byId = new Map(sorted.map((artifact) => [artifact.id, artifact]));
    const index = new ArtifactIndex(sorted);
    const orchestrations = sorted.filter((artifact) => ROOT_TYPES.has(artifact.type));
    // Files that only declare types, such as generated service contracts, are not flows
    const roots = orchestrations.filter(
        (artifact) => biztalkExtension(artifact).hasShapes !== false
    );
    const multiPartTypes = new Map<string, string[]>();
    for (const artifact of orchestrations) {
        for (const type of objectsOf(biztalkExtension(artifact).multiPartTypes)) {
            const name = asString(type.name);
            if (name) {
                multiPartTypes.set(name.toLowerCase(), asStringArray(type.partTypes));
            }
        }
    }

    // ── Call chains: union roots that call, start or send directly to each other (exact names) ──
    const parent = new Map(roots.map((root) => [root.id, root.id]));
    const find = (id: string): string => {
        let current = id;
        while (parent.get(current) !== current) {
            current = parent.get(current) as string;
        }
        parent.set(id, current);
        return current;
    };
    const union = (a: string, b: string) => {
        const rootA = find(a);
        const rootB = find(b);
        if (rootA !== rootB) {
            if (rootA < rootB) {
                parent.set(rootB, rootA);
            } else {
                parent.set(rootA, rootB);
            }
        }
    };

    const uses = new Map<string, Set<string>>();
    const addUse = (from: string, to: string) => {
        if (from !== to) {
            const set = uses.get(from) ?? new Set<string>();
            set.add(to);
            uses.set(from, set);
        }
    };
    const calledRoots = new Set<string>();

    for (const root of roots) {
        const { calls, callers, maps } = orchestrationReferences(root);
        const linkedRoots = (references: string[]) =>
            references
                .flatMap((reference) => index.find(reference, ROOT_TYPES, root))
                .filter(({ id }) => id !== root.id && parent.has(id));
        for (const callee of linkedRoots(calls)) {
            union(root.id, callee.id);
            calledRoots.add(callee.id);
        }
        for (const caller of linkedRoots(callers)) {
            union(root.id, caller.id);
            calledRoots.add(root.id);
        }
        for (const reference of maps) {
            for (const map of index.find(reference, MAP_TYPES, root)) {
                addUse(root.id, map.id);
            }
        }
        for (const messageType of asStringArray(biztalkExtension(root).messageTypes)) {
            // A multi-part message refers to its schemas through its parts
            const types = multiPartTypes.get(messageType.toLowerCase()) ?? [messageType];
            for (const schema of types.flatMap((type) => index.find(type, SCHEMA_TYPES, root))) {
                addUse(root.id, schema.id);
            }
        }
    }

    // ── Maps, pipelines and schemas use schemas ──
    for (const artifact of sorted) {
        const schemaReferences = [
            ...(artifact.type === 'pipeline' ? pipelineSchemaReferences(artifact) : []),
            ...(artifact.type === 'schema' ? importedSchemaReferences(artifact) : []),
        ];
        for (const map of artifact.ir?.maps ?? []) {
            const btm = map as unknown as JsonObject;
            const references = [
                asString(btm.sourceSchema),
                asString(btm.targetSchema),
                asString(map.source?.schemaRef),
                asString(map.target?.schemaRef),
            ];
            schemaReferences.push(...asStringArray(references));
        }
        for (const reference of schemaReferences) {
            for (const schema of index.find(reference, SCHEMA_TYPES, artifact)) {
                addUse(artifact.id, schema.id);
            }
        }
    }

    // ── Build clusters from call chains ──
    const clustersByRoot = new Map<string, Cluster>();
    const clusters: Cluster[] = [];
    for (const root of roots) {
        const key = find(root.id);
        let cluster = clustersByRoot.get(key);
        if (!cluster) {
            cluster = newCluster(key, []);
            clustersByRoot.set(key, cluster);
            clusters.push(cluster);
        }
        cluster.roots.push(root);
        cluster.seeds.add(root.id);
    }
    const clusterOfRoot = (rootId: string) => clustersByRoot.get(find(rootId));

    // ── Attribute binding ports to flows ──
    const bindings = sorted
        .filter((artifact) => artifact.type === 'binding')
        .map((artifact) => readBinding(artifact));
    const attributedPorts = new Set<string>();
    const portKey = (binding: BindingModel, portName: string) =>
        `${binding.artifact.id}:${portName}`;
    /** Files that define a port: the same file, otherwise the closest ones. */
    const definingBindings = (portName: string, from: BindingModel): BindingModel[] => {
        const defines = (binding: BindingModel) =>
            binding.receivePorts.has(portName) ||
            binding.sendPorts.has(portName) ||
            binding.sendGroups.has(portName);
        return defines(from)
            ? [from]
            : closestTo(from.artifact, bindings.filter(defines), (binding) => binding.artifact);
    };
    const attributePort = (cluster: Cluster, from: BindingModel, portName: string) => {
        cluster.bindings.add(from.artifact.id);
        for (const binding of definingBindings(portName, from)) {
            const key = portKey(binding, portName);
            const receive = binding.receivePorts.get(portName);
            const send = binding.sendPorts.get(portName);
            cluster.bindings.add(binding.artifact.id);
            attributedPorts.add(key);
            if (receive) {
                cluster.receivePorts.set(key, receive.port);
                for (const location of receive.locations) {
                    cluster.receiveLocations.set(location.name, location.adapter);
                }
            } else if (send) {
                cluster.sendPorts.set(send.port, send.adapter);
            } else if (!cluster.sendGroups.has(key)) {
                cluster.sendGroups.set(key, portName);
                for (const member of binding.sendGroups.get(portName)?.members ?? []) {
                    attributePort(cluster, binding, member);
                }
            }
            const port = receive ?? send;
            for (const artifact of [
                ...(port?.pipelines ?? []).flatMap((pipeline) =>
                    index.find(pipeline, PIPELINE_TYPES, binding.artifact)
                ),
                ...(port?.maps ?? []).flatMap((map) =>
                    index.find(map, MAP_TYPES, binding.artifact)
                ),
            ]) {
                cluster.seeds.add(artifact.id);
            }
        }
    };

    // Send ports and groups that a filter subscribes to receive ports, in any binding file
    const subscriptions = bindings.flatMap((binding) =>
        [...binding.sendPorts, ...binding.sendGroups].map(([portName, { filter }]) => ({
            binding,
            portName,
            receivePorts: subscribedReceivePorts(filter).flatMap((receivePort) =>
                definingBindings(receivePort, binding).map((source) => portKey(source, receivePort))
            ),
        }))
    );
    const attributeSubscribers = (cluster: Cluster) => {
        for (const { binding, portName, receivePorts } of subscriptions) {
            if (receivePorts.some((key) => cluster.receivePorts.has(key))) {
                attributePort(cluster, binding, portName);
            }
        }
    };

    for (const binding of bindings) {
        for (const { orchestrationName, boundTo } of binding.orchestrationBindings) {
            const [root] = index.find(orchestrationName, ROOT_TYPES, binding.artifact);
            const cluster = root && parent.has(root.id) ? clusterOfRoot(root.id) : undefined;
            if (cluster) {
                boundTo.forEach((portName) => attributePort(cluster, binding, portName));
            }
        }
    }
    clusters.forEach(attributeSubscribers);

    // ── Messaging-only routes: receive ports subscribed by send ports, no orchestration ──
    const subscribed = new Set(subscriptions.flatMap(({ receivePorts }) => receivePorts));
    for (const binding of bindings) {
        for (const portName of [...binding.receivePorts.keys()].sort(byName)) {
            const key = portKey(binding, portName);
            if (subscribed.has(key) && !attributedPorts.has(key)) {
                const route = newCluster(`route:${key}`, [], portName);
                clusters.push(route);
                attributePort(route, binding, portName);
                attributeSubscribers(route);
            }
        }
    }

    // ── Attach what each flow uses (transitively), then bindings ──
    for (const cluster of clusters) {
        const queue = [...cluster.seeds];
        while (queue.length > 0) {
            const id = queue.shift() as string;
            if (cluster.members.has(id) || !byId.has(id)) {
                continue;
            }
            cluster.members.add(id);
            for (const used of uses.get(id) ?? []) {
                if (!ROOT_TYPES.has(byId.get(used)?.type ?? '')) {
                    queue.push(used);
                }
            }
        }
        cluster.bindings.forEach((id) => cluster.members.add(id));
    }

    // ── Attach projects containing members, the projects they reference, and their code ──
    const projects = sorted.filter(isProject);
    const projectByPath = new Map(projects.map((p) => [normalizePath(artifactPath(p)), p]));
    const codeFiles = sorted.filter(
        (artifact) => artifact.type === 'custom-code' && !isProject(artifact)
    );
    for (const cluster of clusters) {
        const memberPaths = [...cluster.members]
            .map((id) => byId.get(id))
            .filter((artifact): artifact is ParsedArtifact => artifact !== undefined)
            .map(artifactPath);
        const attached = new Set<ParsedArtifact>(
            projects.filter((project) => {
                const directory = path.dirname(artifactPath(project));
                return memberPaths.some((memberPath) => isWithin(memberPath, directory));
            })
        );
        const pending = [...attached];
        while (pending.length > 0) {
            const project = pending.shift() as ParsedArtifact;
            for (const reference of asStringArray(biztalkExtension(project).projectReferences)) {
                const referenced = projectByPath.get(normalizePath(reference));
                if (referenced && !attached.has(referenced)) {
                    attached.add(referenced);
                    pending.push(referenced);
                }
            }
        }
        for (const project of attached) {
            cluster.members.add(project.id);
            const directory = path.dirname(artifactPath(project));
            for (const code of codeFiles) {
                if (isWithin(artifactPath(code), directory)) {
                    cluster.members.add(code.id);
                }
            }
        }
    }

    const populated = clusters.filter((cluster) => cluster.members.size > 0);

    // ── Shared artifacts: used by more than one flow ──
    const usage = new Map<string, number>();
    for (const cluster of populated) {
        for (const id of cluster.members) {
            usage.set(id, (usage.get(id) ?? 0) + 1);
        }
    }
    const sharedArtifactIds = [...usage]
        .filter(([, count]) => count > 1)
        .map(([id]) => id)
        .sort(byName);

    // ── Name and describe each flow ──
    const groups = buildGroups(populated, byId, calledRoots);
    const grouped = new Set(groups.flatMap((group) => group.artifactIds));
    const ungroupedArtifactIds = sorted
        .filter((artifact) => !grouped.has(artifact.id))
        .map((artifact) => artifact.id);

    const unattributedPorts = bindings.flatMap((binding) => [
        ...[...binding.receivePorts.keys(), ...binding.sendPorts.keys()].filter(
            (port) => !attributedPorts.has(portKey(binding, port))
        ),
    ]);
    const missingProjects = findMissingProjectReferences(sorted);

    return {
        groups,
        ungroupedArtifactIds,
        sharedArtifactIds,
        missingProjects,
        detectionMode: 'deterministic',
        explanation: explain({
            artifactCount: sorted.length,
            groups,
            routes: populated.filter((cluster) => cluster.roots.length === 0).length,
            rootCount: roots.length,
            sharedCount: sharedArtifactIds.length,
            ungroupedCount: ungroupedArtifactIds.length,
            unattributedPorts: [...new Set(unattributedPorts)].sort(byName),
            missingProjects,
        }),
    };
}

function buildGroups(
    clusters: Cluster[],
    byId: Map<string, ParsedArtifact>,
    calledRoots: Set<string>
): FlowGroup[] {
    const candidates = clusters.map((cluster) => {
        const roots = [...cluster.roots].sort((a, b) => byName(a.name, b.name));
        const entryRoots = roots.filter((root) => !calledRoots.has(root.id));
        const primary = entryRoots[0] ?? roots[0];
        const baseName = primary ? primary.name : (cluster.routePort ?? 'flow');
        // Stable identity: the entry orchestration, or the route's binding and port
        const identity = primary ? primary.id : cluster.key;
        return { cluster, roots, primary, baseName, identity };
    });
    const slugCounts = new Map<string, number>();
    for (const candidate of candidates) {
        const base = slug(candidate.baseName);
        slugCounts.set(base, (slugCounts.get(base) ?? 0) + 1);
    }

    const groups = candidates.map(({ cluster, roots, primary, baseName, identity }) => {
        // Flows sharing a name are all suffixed from their own identity, so re-detection
        // can never hand one flow's ID (and saved progress) to another flow.
        const base = slug(baseName);
        const id =
            (slugCounts.get(base) ?? 0) > 1
                ? `flow-${base}-${shortHash(identity)}`
                : `flow-${base}`;

        const artifactIds = [...cluster.members].sort(byName);
        const maps = artifactIds
            .map((artifactId) => byId.get(artifactId))
            .filter((artifact): artifact is ParsedArtifact => artifact?.type === 'map')
            .map((artifact) => artifact.name)
            .sort(byName);
        const receiveLocations = [...cluster.receiveLocations.keys()].sort(byName);
        const sendPorts = [...cluster.sendPorts.keys()].sort(byName);
        const endpointNames = [
            ...new Set([
                ...receiveLocations,
                ...cluster.receivePorts.values(),
                ...sendPorts,
                ...cluster.sendGroups.values(),
            ]),
        ].sort(byName);

        const withAdapter = (name: string, adapter: string | undefined) =>
            adapter ? `${name} (${adapter})` : name;
        const parts: string[] = [];
        if (roots.length > 0) {
            parts.push(`Orchestrations: ${listNames(roots.map((root) => root.name))}.`);
        } else {
            parts.push(
                `Messaging route without an orchestration (receive port ${cluster.routePort}).`
            );
        }
        if (receiveLocations.length > 0) {
            parts.push(
                `Receives: ${listNames(receiveLocations.map((name) => withAdapter(name, cluster.receiveLocations.get(name))))}.`
            );
        }
        if (sendPorts.length > 0) {
            parts.push(
                `Sends: ${listNames(sendPorts.map((name) => withAdapter(name, cluster.sendPorts.get(name))))}.`
            );
        }
        if (maps.length > 0) {
            parts.push(`Maps: ${listNames(maps)}.`);
        }

        let entryPoint: FlowGroup['entryPoint'];
        if (receiveLocations.length > 0) {
            entryPoint = { type: 'receive-location', name: receiveLocations[0] };
        } else if (cluster.routePort) {
            entryPoint = { type: 'receive-port', name: cluster.routePort };
        } else if (primary) {
            entryPoint = { type: 'orchestration', name: primary.name };
        }

        const group: FlowGroup = {
            id,
            name: roots.length > 0 ? humanizeName(baseName) : `${humanizeName(baseName)} Route`,
            description: parts.join(' '),
            category:
                receiveLocations.length > 0 || cluster.routePort
                    ? 'message-flow'
                    : 'business-process',
            artifactIds,
            summary: {
                receivePorts: receiveLocations.length || cluster.receivePorts.size,
                orchestrations: roots.length,
                maps: maps.length,
                sendPorts: sendPorts.length,
            },
            ...(entryPoint ? { entryPoint } : {}),
            ...(sendPorts.length > 0
                ? {
                      exitPoints: sendPorts.map((name) => ({
                          type: 'send-port' as const,
                          name,
                      })),
                  }
                : {}),
            ...(endpointNames.length > 0 ? { endpointNames } : {}),
        };
        return group;
    });
    return groups.sort((a, b) => byName(a.name, b.name) || byName(a.id, b.id));
}

function explain(details: {
    artifactCount: number;
    groups: FlowGroup[];
    routes: number;
    rootCount: number;
    sharedCount: number;
    ungroupedCount: number;
    unattributedPorts: string[];
    missingProjects: MissingProjectReference[];
}): string {
    const sentences = [
        `Grouped ${details.artifactCount} artifacts deterministically into ${details.groups.length} flow(s): ` +
            `${details.groups.length - details.routes} built from ${details.rootCount} orchestration(s) ` +
            `joined only when they call, start or send directly to each other, and ${details.routes} messaging-only route(s).`,
        `Maps, schemas, pipelines, ports and projects belong to the flows that reference them; ` +
            `${details.sharedCount} artifact(s) used by several flows are shared and listed in each of them.`,
    ];
    if (details.ungroupedCount > 0) {
        sentences.push(`${details.ungroupedCount} artifact(s) are not referenced by any flow.`);
    }
    if (details.unattributedPorts.length > 0) {
        sentences.push(
            `Ports not linked to a flow by orchestration bindings or subscription filters: ${listNames(details.unattributedPorts)}.`
        );
    }
    if (details.missingProjects.length > 0) {
        sentences.push(
            `Referenced projects missing from the source folder: ${listNames(details.missingProjects.map((p) => p.project))}. Add them and rescan.`
        );
    }
    return sentences.join(' ');
}

// =============================================================================
// Validation and scoping helpers
// =============================================================================

export interface CrossGroupDependency {
    fromGroup: string;
    toGroup: string;
    fromArtifactId: string;
    toArtifactId: string;
    dependencyType: string;
    evidence: string;
}

interface GroupMembership {
    id: string;
    name: string;
    artifactIds?: readonly string[];
}

/** Artifacts placed in more than one group without being declared shared. */
export function findUndeclaredSharedArtifacts(
    groups: readonly GroupMembership[],
    sharedArtifactIds: ReadonlySet<string>
): { artifactId: string; groups: string[] }[] {
    const memberships = new Map<string, string[]>();
    for (const group of groups) {
        for (const artifactId of new Set(group.artifactIds ?? [])) {
            if (!sharedArtifactIds.has(artifactId)) {
                memberships.set(artifactId, [...(memberships.get(artifactId) ?? []), group.name]);
            }
        }
    }
    return [...memberships]
        .filter(([, names]) => names.length > 1)
        .map(([artifactId, names]) => ({ artifactId, groups: names }));
}

/** Dependencies between groups; edges touching shared artifacts are allowed. */
export function findCrossGroupDependencies(
    groups: readonly GroupMembership[],
    connections: readonly ArtifactConnection[],
    sharedArtifactIds: ReadonlySet<string>
): CrossGroupDependency[] {
    const groupOf = new Map<string, GroupMembership>();
    for (const group of groups) {
        for (const artifactId of group.artifactIds ?? []) {
            if (!sharedArtifactIds.has(artifactId)) {
                groupOf.set(artifactId, group);
            }
        }
    }
    return connections
        .filter((connection) => BLOCKING_CONNECTION_TYPES.has(connection.type))
        .map((connection) => ({
            connection,
            from: groupOf.get(connection.fromId),
            to: groupOf.get(connection.toId),
        }))
        .filter(({ from, to }) => from !== undefined && to !== undefined && from.id !== to.id)
        .map(({ connection, from, to }) => ({
            fromGroup: from?.name || from?.id || 'unknown',
            toGroup: to?.name || to?.id || 'unknown',
            fromArtifactId: connection.fromId,
            toArtifactId: connection.toId,
            dependencyType: connection.type,
            evidence: connection.evidence,
        }));
}

/**
 * Artifacts added to or removed from the inventory since the groups were detected.
 */
export function compareInventoryWithGroups(
    inventoryIds: readonly string[],
    result: Pick<FlowGroupsResult, 'groups' | 'ungroupedArtifactIds' | 'sharedArtifactIds'>
): { added: string[]; removed: string[] } {
    const known = new Set([
        ...result.groups.flatMap((group) => group.artifactIds ?? []),
        ...(result.ungroupedArtifactIds ?? []),
        ...(result.sharedArtifactIds ?? []),
    ]);
    const current = new Set(inventoryIds);
    return {
        added: [...current].filter((id) => !known.has(id)).sort(byName),
        removed: [...known].filter((id) => !current.has(id)).sort(byName),
    };
}

/**
 * Keep only the endpoints of an artifact that belong to a flow. Without endpoint names
 * (groups stored by older versions) every endpoint is kept.
 */
export function scopeEndpointsToFlow<R, S>(
    receive: readonly R[],
    send: readonly S[],
    endpointNames: readonly string[] | undefined
): { receive: R[]; send: S[]; omitted: number } {
    if (!endpointNames || endpointNames.length === 0) {
        return { receive: [...receive], send: [...send], omitted: 0 };
    }
    const names = new Set(endpointNames.map((name) => name.toLowerCase()));
    const belongs = (endpoint: unknown, extraName: string) => {
        const node = asObject(endpoint) ?? {};
        const biztalk = asObject(asObject(node.sourceMapping)?.biztalk) ?? {};
        return [asString(node.name), asString(biztalk[extraName])].some(
            (name) => typeof name === 'string' && names.has(name.toLowerCase())
        );
    };
    const scopedReceive = receive.filter((endpoint) => belongs(endpoint, 'receivePortName'));
    const scopedSend = send.filter((endpoint) => belongs(endpoint, 'sendPortName'));
    return {
        receive: scopedReceive,
        send: scopedSend,
        omitted: receive.length - scopedReceive.length + (send.length - scopedSend.length),
    };
}
