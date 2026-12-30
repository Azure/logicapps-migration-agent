/**
 * Flow Group Detector
 *
 * Groups discovered BizTalk artifacts into logical flows without Copilot:
 * - every orchestration that no other one calls starts a flow, with the orchestrations it calls;
 * - every receive port that only feeds send ports is a flow without an orchestration;
 * - maps, schemas, pipelines, ports, projects and code attach to the flows that use them;
 * - artifacts used by several flows are marked shared instead of merging those flows.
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
    /** The pipelines and maps that decide which message types the port publishes */
    receivePipelines: string[];
    inboundMaps: string[];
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
    orchestrationBindings: {
        orchestrationName: string;
        boundTo: { portName: string; isReceivePort: boolean }[];
    }[];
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
        const created: ReceivePortModel = {
            port: name,
            locations: [],
            pipelines: [],
            maps: [],
            receivePipelines: [],
            inboundMaps: [],
        };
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
        port.receivePipelines.push(...asStringArray([biztalk.pipeline]));
    }
    for (const detail of objectsOf(extension.receivePortDetails)) {
        const name = asString(detail.name);
        if (name) {
            const port = receivePort(name);
            port.inboundMaps.push(...asStringArray(detail.inboundMaps));
            port.maps.push(...port.inboundMaps, ...asStringArray(detail.outboundMaps));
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
        boundTo: objectsOf(binding.portBindings).flatMap((portBinding) =>
            asStringArray([portBinding.boundTo]).map((portName) => ({
                portName,
                isReceivePort: portBinding.isReceivePort === true,
            }))
        ),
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

/** Schemas a map reads and writes. BizTalk maps record them as sourceSchema and targetSchema. */
function mapSchemaReferences(artifact: ParsedArtifact): { sources: string[]; targets: string[] } {
    const maps = objectsOf(artifact.ir?.maps);
    return {
        sources: maps.flatMap((map) =>
            asStringArray([map.sourceSchema, asObject(map.source)?.schemaRef])
        ),
        targets: maps.flatMap((map) =>
            asStringArray([map.targetSchema, asObject(map.target)?.schemaRef])
        ),
    };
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

/** Values that a filter compares a property with, in `<Statement>` elements or `A == "B"` terms. */
function comparedValues(filter: string, property: string): string[] {
    const values: (string | undefined)[] = [];
    for (const statement of filter.match(/<Statement\b[^>]*>/gi) ?? []) {
        const attribute = (name: string) =>
            new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(statement)?.[1];
        if (
            attribute('Property')?.toLowerCase() === property.toLowerCase() &&
            (attribute('Operator') ?? '0') === '0'
        ) {
            values.push(attribute('Value')?.replace(/&amp;/g, '&'));
        }
    }
    const term = `${property.replace('.', '\\.')}\\s*==\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"')]+))`;
    for (const match of filter.matchAll(new RegExp(term, 'gi'))) {
        values.push(match[1] ?? match[2] ?? match[3]);
    }
    return asStringArray(values);
}

/**
 * What a BizTalk subscription filter routes from: receive ports, or messages of a type. Statements
 * in one group apply together, so a receive port is more exact than a message type next to it.
 */
export function readSubscription(filter: string): {
    receivePorts: string[];
    messageTypes: string[];
} {
    const receivePorts = new Set<string>();
    const messageTypes = new Set<string>();
    for (const group of filter.match(/<Group\b[\s\S]*?<\/Group>/gi) ?? [filter]) {
        const ports = comparedValues(group, 'BTS.ReceivePortName');
        ports.forEach((port) => receivePorts.add(port));
        if (ports.length === 0) {
            comparedValues(group, 'BTS.MessageType').forEach((type) => messageTypes.add(type));
        }
    }
    return { receivePorts: [...receivePorts], messageTypes: [...messageTypes] };
}

// =============================================================================
// Detection
// =============================================================================

interface Cluster {
    key: string;
    /** The entry orchestration first, then the orchestrations it calls */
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

    const uses = new Map<string, Set<string>>();
    const addUse = (from: string, to: string) => {
        if (from !== to) {
            const set = uses.get(from) ?? new Set<string>();
            set.add(to);
            uses.set(from, set);
        }
    };
    /** Types of the parts of multi-part messages, otherwise the message types themselves. */
    const bodyTypes = (messageTypes: readonly string[]) =>
        messageTypes.flatMap((type) => multiPartTypes.get(type.toLowerCase()) ?? [type]);
    /** Message types (`namespace#root`) of the schemas that an artifact refers to. */
    const messageTypesOf = (references: readonly string[], from: ParsedArtifact) =>
        references.flatMap((reference) =>
            index
                .find(reference, SCHEMA_TYPES, from)
                .flatMap((schema) => objectsOf(schema.ir?.schemas))
                .map((schema) => {
                    // `Orders+Header` names one root of a schema with several roots
                    const root = /\+([^,]+)/.exec(reference)?.[1] ?? asString(schema.rootElement);
                    return asStringArray([schema.targetNamespace, root]).join('#');
                })
        );

    const callees = new Map(roots.map((root) => [root.id, new Set<string>()]));
    for (const root of roots) {
        const { calls, callers, maps } = orchestrationReferences(root);
        const linkedRoots = (references: string[]) =>
            references
                .flatMap((reference) => index.find(reference, ROOT_TYPES, root))
                .filter(({ id }) => id !== root.id && callees.has(id));
        linkedRoots(calls).forEach((callee) => callees.get(root.id)?.add(callee.id));
        linkedRoots(callers).forEach((caller) => callees.get(caller.id)?.add(root.id));
        for (const reference of maps) {
            for (const map of index.find(reference, MAP_TYPES, root)) {
                addUse(root.id, map.id);
            }
        }
        for (const type of bodyTypes(asStringArray(biztalkExtension(root).messageTypes))) {
            for (const schema of index.find(type, SCHEMA_TYPES, root)) {
                addUse(root.id, schema.id);
            }
        }
    }

    // ── Maps, pipelines and schemas use schemas ──
    for (const artifact of sorted) {
        const { sources, targets } = mapSchemaReferences(artifact);
        for (const reference of [
            ...(artifact.type === 'pipeline' ? pipelineSchemaReferences(artifact) : []),
            ...(artifact.type === 'schema' ? importedSchemaReferences(artifact) : []),
            ...sources,
            ...targets,
        ]) {
            for (const schema of index.find(reference, SCHEMA_TYPES, artifact)) {
                addUse(artifact.id, schema.id);
            }
        }
    }

    // ── One flow per entry orchestration: nothing calls it, except orchestrations it calls ──
    const reached = new Map(roots.map(({ id }) => [id, new Set([id])]));
    for (const ids of reached.values()) {
        // Orchestrations found on the way are added to the set, so the loop visits them too
        for (const id of ids) {
            callees.get(id)?.forEach((callee) => ids.add(callee));
        }
    }
    const reaches = (from: string, to: string) => reached.get(from)?.has(to) === true;
    const clusters: Cluster[] = [];
    for (const root of [...roots].sort((a, b) => byName(a.name, b.name) || byName(a.id, b.id))) {
        const isEntry = roots.every(({ id }) => !reaches(id, root.id) || reaches(root.id, id));
        // Orchestrations that call each other start one flow together
        if (isEntry && !clusters.some((cluster) => reaches(cluster.key, root.id))) {
            const called = roots.filter(({ id }) => id !== root.id && reaches(root.id, id));
            clusters.push(newCluster(root.id, [root, ...called]));
        }
    }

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
    const attributePort = (
        cluster: Cluster,
        from: BindingModel,
        portName: string,
        isReceivePort = false
    ) => {
        cluster.bindings.add(from.artifact.id);
        const sources = definingBindings(portName, from);
        if (sources.length === 0) {
            // The port is known by name only: no file in the source folder defines it
            if (isReceivePort) {
                cluster.receivePorts.set(portKey(from, portName), portName);
            } else {
                cluster.sendPorts.set(portName, undefined);
            }
        }
        for (const binding of sources) {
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

    // Receive ports with the message types they publish, as far as the source tells
    const receivers = bindings.flatMap((binding) =>
        [...binding.receivePorts.values()].map((port) => {
            const find = (references: readonly string[], types: ReadonlySet<string>) =>
                references.flatMap((reference) => index.find(reference, types, binding.artifact));
            const maps = find(port.inboundMaps, MAP_TYPES);
            const published =
                maps.length > 0
                    ? maps.flatMap((map) => messageTypesOf(mapSchemaReferences(map).targets, map))
                    : find(port.receivePipelines, PIPELINE_TYPES).flatMap((pipeline) =>
                          messageTypesOf(pipelineSchemaReferences(pipeline), pipeline)
                      );
            return { binding, portName: port.port, key: portKey(binding, port.port), published };
        })
    );
    // Send ports and groups with the receive ports and message types their filters ask for
    const subscribers = bindings.flatMap((binding) =>
        [...binding.sendPorts, ...binding.sendGroups].map(([portName, { filter }]) => {
            const { receivePorts, messageTypes } = readSubscription(filter);
            const keys = receivePorts.flatMap((receivePort) =>
                definingBindings(receivePort, binding).map((source) => portKey(source, receivePort))
            );
            return { binding, portName, keys, messageTypes };
        })
    );
    const subscribersOf = (keys: readonly string[], published: readonly string[]) =>
        subscribers.filter(
            (subscriber) =>
                subscriber.keys.some((key) => keys.includes(key)) ||
                subscriber.messageTypes.some((type) => published.includes(type))
        );
    const attributeSubscribers = (cluster: Cluster) => {
        const sources = receivers.filter(({ key }) => cluster.receivePorts.has(key));
        const published = [
            ...sources.flatMap((source) => source.published),
            ...cluster.roots.flatMap((root) =>
                messageTypesOf(
                    bodyTypes(asStringArray(biztalkExtension(root).messageBoxPublications)),
                    root
                )
            ),
        ];
        for (const { binding, portName } of subscribersOf(
            [...cluster.receivePorts.keys()],
            published
        )) {
            attributePort(cluster, binding, portName);
        }
    };

    // Ports bound to an orchestration
    for (const binding of bindings) {
        for (const { orchestrationName, boundTo } of binding.orchestrationBindings) {
            const [root] = index.find(orchestrationName, ROOT_TYPES, binding.artifact);
            for (const cluster of clusters.filter(({ roots: members }) => members.includes(root))) {
                for (const { portName, isReceivePort } of boundTo) {
                    attributePort(cluster, binding, portName, isReceivePort);
                }
            }
        }
    }
    // Receive ports whose messages start an orchestration through the MessageBox
    for (const cluster of clusters) {
        for (const root of cluster.roots) {
            for (const start of objectsOf(biztalkExtension(root).messageBoxSubscriptions)) {
                const { receivePorts, messageTypes } = readSubscription(
                    asString(start.filter) ?? ''
                );
                const types = [
                    ...messageTypes,
                    ...messageTypesOf(bodyTypes(asStringArray([start.messageType])), root),
                ];
                const sources =
                    receivePorts.length > 0
                        ? closestTo(
                              root,
                              receivers.filter(({ portName }) => receivePorts.includes(portName)),
                              ({ binding }) => binding.artifact
                          )
                        : receivers.filter(({ published }) =>
                              published.some((type) => types.includes(type))
                          );
                for (const { binding, portName } of sources) {
                    attributePort(cluster, binding, portName);
                }
            }
        }
    }
    clusters.forEach(attributeSubscribers);

    // ── Receive ports that feed send ports without an orchestration ──
    const routes = new Map<string, Cluster>();
    for (const { binding, portName, key, published } of receivers) {
        if (!attributedPorts.has(key) && subscribersOf([key], published).length > 0) {
            // The same port in several files is one route, for example one file per environment
            const route = routes.get(portName) ?? newCluster(`route:${portName}`, [], portName);
            routes.set(portName, route);
            attributePort(route, binding, portName);
        }
    }
    routes.forEach(attributeSubscribers);
    clusters.push(...routes.values());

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
    const groups = buildGroups(populated, byId);
    const grouped = new Set(groups.flatMap((group) => group.artifactIds));
    const ungroupedArtifactIds = sorted
        .filter((artifact) => !grouped.has(artifact.id))
        .map((artifact) => artifact.id);

    const unlinkedPorts = findUnlinkedPorts(sorted, groups);
    const missingProjects = findMissingProjectReferences(sorted);

    return {
        groups,
        ungroupedArtifactIds,
        sharedArtifactIds,
        unlinkedPorts,
        missingProjects,
        detectionMode: 'deterministic',
        explanation: explain({
            artifactCount: sorted.length,
            groups,
            routes: populated.filter((cluster) => cluster.roots.length === 0).length,
            sharedCount: sharedArtifactIds.length,
            ungroupedCount: ungroupedArtifactIds.length,
            unlinkedPortCount: unlinkedPorts.length,
            missingProjects,
        }),
    };
}

/** The parts of file paths that tell the files apart, such as `Sales` and `Purchasing`. */
function distinctFolders(filePaths: readonly string[]): string[] {
    const paths = filePaths.map((file) => file.replace(/\.[^.\\/]*$/, '').split(/[\\/]/));
    const longest = Math.max(...paths.map((segments) => segments.length));
    let start = 0;
    while (start < longest - 1 && new Set(paths.map((segments) => segments[start])).size === 1) {
        start++;
    }
    let end = start + 1;
    const names = () => paths.map((segments) => segments.slice(start, end).join('/'));
    while (end < longest && new Set(names()).size < paths.length) {
        end++;
    }
    return names();
}

/** Names of flows. Flows that share a name also show the folder of their orchestration. */
function flowNames(clusters: readonly Cluster[], byId: Map<string, ParsedArtifact>): string[] {
    const names = clusters.map(({ roots, routePort = 'flow' }) =>
        roots.length > 0 ? humanizeName(roots[0].name) : `${humanizeName(routePort)} Route`
    );
    return names.map((name, position) => {
        const same = [...clusters.keys()].filter((other) => names[other] === name);
        const files = same.map((other) => {
            const { roots, bindings, routePort } = clusters[other];
            const binding = byId.get([...bindings][0]);
            return artifactPath(roots[0] ?? binding) + (roots[0] ? '' : `/${routePort}`);
        });
        return same.length > 1
            ? `${name} (${distinctFolders(files)[same.indexOf(position)]})`
            : name;
    });
}

function buildGroups(clusters: Cluster[], byId: Map<string, ParsedArtifact>): FlowGroup[] {
    const names = flowNames(clusters, byId);
    const candidates = clusters.map((cluster, position) => {
        const [primary] = cluster.roots;
        const roots = [...cluster.roots].sort((a, b) => byName(a.name, b.name));
        const baseName = primary ? primary.name : (cluster.routePort ?? 'flow');
        return { cluster, roots, primary, baseName, name: names[position] };
    });
    const slugCounts = new Map<string, number>();
    for (const candidate of candidates) {
        const base = slug(candidate.baseName);
        slugCounts.set(base, (slugCounts.get(base) ?? 0) + 1);
    }

    const groups = candidates.map(({ cluster, roots, primary, baseName, name: flowName }) => {
        // Flows sharing a name are all suffixed from their own identity, so re-detection
        // can never hand one flow's ID (and saved progress) to another flow.
        const base = slug(baseName);
        const id =
            (slugCounts.get(base) ?? 0) > 1
                ? `flow-${base}-${shortHash(cluster.key)}`
                : `flow-${base}`;

        const artifactIds = [...cluster.members].sort(byName);
        const maps = artifactIds
            .map((artifactId) => byId.get(artifactId))
            .filter((artifact): artifact is ParsedArtifact => artifact?.type === 'map')
            .map((artifact) => artifact.name)
            .sort(byName);
        const receiveLocations = [...cluster.receiveLocations.keys()].sort(byName);
        const receivePorts = [...new Set(cluster.receivePorts.values())].sort(byName);
        const sendPorts = [...cluster.sendPorts.keys()].sort(byName);
        const endpointNames = [
            ...new Set([
                ...receiveLocations,
                ...receivePorts,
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
        } else if (receivePorts.length > 0) {
            entryPoint = { type: 'receive-port', name: receivePorts[0] };
        } else if (primary) {
            entryPoint = { type: 'orchestration', name: primary.name };
        }

        const group: FlowGroup = {
            id,
            name: flowName,
            description: parts.join(' '),
            category: receivePorts.length > 0 ? 'message-flow' : 'business-process',
            artifactIds,
            summary: {
                receivePorts: receiveLocations.length || receivePorts.length,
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
    sharedCount: number;
    ungroupedCount: number;
    unlinkedPortCount: number;
    missingProjects: MissingProjectReference[];
}): string {
    const sentences = [
        `Grouped ${details.artifactCount} artifacts deterministically into ${details.groups.length} flow(s): ` +
            `${details.groups.length - details.routes} orchestration flow(s), each with one entry orchestration and the orchestrations it calls, ` +
            `and ${details.routes} messaging route(s) from a receive port directly to send ports.`,
        `Maps, schemas, pipelines, ports and projects belong to the flows that reference them; ` +
            `${details.sharedCount} artifact(s) used by several flows are shared and listed in each of them.`,
    ];
    if (details.ungroupedCount > 0) {
        sentences.push(`${details.ungroupedCount} artifact(s) are not referenced by any flow.`);
    }
    if (details.unlinkedPortCount > 0) {
        sentences.push(`${details.unlinkedPortCount} port(s) are not linked to any flow.`);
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
 * Ports in the binding files that no flow uses, for example because they route by a promoted
 * property or serve orchestrations that are not in the source folder.
 */
export function findUnlinkedPorts(
    artifacts: readonly ParsedArtifact[],
    groups: readonly Pick<FlowGroup, 'endpointNames'>[]
): string[] {
    const used = new Set(
        groups.flatMap((group) => group.endpointNames ?? []).map((name) => name.toLowerCase())
    );
    const ports = artifacts
        .filter((artifact) => artifact.type === 'binding')
        .map(readBinding)
        .flatMap((binding) => [...binding.receivePorts.keys(), ...binding.sendPorts.keys()]);
    return [...new Set(ports)].filter((port) => !used.has(port.toLowerCase())).sort(byName);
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
    if (!endpointNames) {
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
