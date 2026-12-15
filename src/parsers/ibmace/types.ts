/**
 * IBM App Connect Enterprise (ACE) / Integration Bus (IIB) Parser Types
 *
 * Shared model types produced by the IBM ACE parsers and stored under
 * `IRDocument.extensions.ibmace`.
 *
 * @module parsers/ibmace/types
 */

import type { ActionCategory, ActionType } from '../../ir/types/actions';
import type { GapCategory, GapSeverity } from '../../ir/types/common';
import type { TriggerCategory, TriggerType } from '../../ir/types/triggers';

// =============================================================================
// Node Catalog
// =============================================================================

/** Node catalog group, aligned with the IBM built-in node documentation. */
export type IbmAceNodeGroup =
    | 'mq'
    | 'jms'
    | 'http'
    | 'soap'
    | 'file'
    | 'database'
    | 'transformation'
    | 'routing'
    | 'aggregation'
    | 'error-handling'
    | 'callable'
    | 'subflow-construction'
    | 'tcpip'
    | 'adapter'
    | 'eventing'
    | 'sca'
    | 'email'
    | 'security'
    | 'subflow'
    | 'user-defined';

/** How an entry point is reached (Trinity transport classification). */
export type IbmAceTransport = 'web' | 'listener' | 'callable';

/** Product line(s) in which a node is available. */
export type IbmAceNodeAvailability = 'both' | 'ace-only' | 'iib-only';

/** Blocker or gap raised whenever a node type is present. */
export interface IbmAceNodeBlocker {
    readonly category: GapCategory;
    readonly severity: GapSeverity;
    readonly reason: string;
    readonly recommendation: string;
}

/** Catalog definition of one built-in node type. */
export interface IbmAceNodeDefinition {
    readonly name: string;
    readonly group: IbmAceNodeGroup;
    readonly purpose: string;
    readonly availability: IbmAceNodeAvailability;
    /** Set for nodes that start a flow. */
    readonly trigger?: {
        readonly type: TriggerType;
        readonly category: TriggerCategory;
        readonly transport: IbmAceTransport;
        readonly logicAppsTrigger: string;
        readonly connector?: string;
    };
    /** Set for processing / output nodes. */
    readonly action?: {
        readonly type: ActionType;
        readonly category: ActionCategory;
        readonly logicAppsAction: string;
        readonly connector?: string;
    };
    readonly blocker?: IbmAceNodeBlocker;
    /** Node has no Failure terminal (IBM "Handling errors in message flows"). */
    readonly noFailureTerminal?: boolean;
    /** Node has a Catch terminal. */
    readonly hasCatchTerminal?: boolean;
}

// =============================================================================
// Message Flow Model
// =============================================================================

/** ESQL module reference from a node property like `esql://routine/com.acme#Flow_Compute.Main`. */
export interface IbmAceEsqlReference {
    readonly raw: string;
    /** Broker schema; empty string for the default schema */
    readonly schema: string;
    readonly module: string;
    readonly routine?: string;
}

/** A node in a message flow, after resolving the XMI wrapper. */
export interface IbmAceNode {
    /** xmi:id of the node within the flow */
    readonly id: string;
    /** Display label (translation string) */
    readonly label: string;
    /** Raw xmi:type, e.g. "ComIbmWSInput.msgnode:FCMComposite_1" */
    readonly xmiType: string;
    /** Resolved IBM node type, e.g. "HTTPInput", or subflow name */
    readonly nodeType: string;
    readonly group: IbmAceNodeGroup;
    /** Whether the node type was recognised in the built-in catalog */
    readonly known: boolean;
    /** Subflow reference (e.g. "com/acme/common/ErrorHandler.subflow") when this node is a subflow instance */
    readonly subflowRef?: string;
    /** Scalar node properties (credential values masked) */
    readonly properties: Readonly<Record<string, string>>;
    /** ESQL routine reference for Compute/Filter/Database nodes */
    readonly esqlRef?: IbmAceEsqlReference;
    /** Java class for JavaCompute nodes */
    readonly javaClass?: string;
    /** Map reference for Mapping nodes */
    readonly mapRef?: string;
    /** XSL stylesheet for XSLTransform nodes */
    readonly stylesheet?: string;
}

/** A connection between two node terminals. */
export interface IbmAceConnection {
    readonly sourceNode: string;
    readonly sourceTerminal: string;
    readonly targetNode: string;
    readonly targetTerminal: string;
}

/** An unwired error terminal and its documented runtime consequence. */
export interface IbmAceUnwiredTerminal {
    readonly nodeId: string;
    readonly nodeLabel: string;
    readonly nodeType: string;
    readonly terminal: 'failure' | 'catch';
    readonly consequence: string;
}

/** External system touched by a flow. */
export interface IbmAceExternalDependency {
    readonly kind:
        | 'mq-queue'
        | 'jms-destination'
        | 'http-endpoint'
        | 'database'
        | 'file-directory'
        | 'kafka-topic'
        | 'email'
        | 'tcpip'
        | 'policy'
        | 'adapter';
    readonly name: string;
    readonly nodeId: string;
    readonly nodeType: string;
    readonly details?: Readonly<Record<string, string>>;
}

/** Location of a hardcoded credential. The value is never captured. */
export interface IbmAceCredentialFinding {
    readonly filePath: string;
    readonly location: string;
    readonly property: string;
}

/** Flow-level user-defined or promoted property. */
export interface IbmAceFlowProperty {
    readonly name: string;
    readonly defaultValue?: string;
}

/** Product version evidence. */
export interface IbmAceVersionHints {
    readonly aceOnlyNodes: readonly string[];
    readonly iibOnlyNodes: readonly string[];
}

/** Parsed message flow or subflow. */
export interface IbmAceMessageFlow {
    readonly name: string;
    readonly kind: 'msgflow' | 'subflow';
    /** Flow reference used by other flows (from nsURI), e.g. "com/acme/OrderFlow.msgflow" */
    readonly flowRef: string;
    readonly schema: string;
    readonly nodes: readonly IbmAceNode[];
    readonly connections: readonly IbmAceConnection[];
    readonly properties: readonly IbmAceFlowProperty[];
    readonly credentialFindings: readonly IbmAceCredentialFinding[];
}

/** `extensions.ibmace` payload of a message flow IR document. */
export interface IbmAceFlowExtension {
    readonly artifactKind: 'msgflow' | 'subflow';
    readonly flowRef: string;
    readonly schema: string;
    readonly transport: IbmAceTransport | 'none';
    readonly nodeCount: number;
    readonly nodeTypes: Readonly<Record<string, number>>;
    readonly nodes: readonly IbmAceNode[];
    readonly connections: readonly IbmAceConnection[];
    readonly properties: readonly IbmAceFlowProperty[];
    readonly subflowRefs: readonly string[];
    readonly esqlRefs: readonly IbmAceEsqlReference[];
    readonly javaClasses: readonly string[];
    readonly mapRefs: readonly string[];
    readonly unknownNodeTypes: readonly string[];
    readonly unwiredTerminals: readonly IbmAceUnwiredTerminal[];
    readonly externalDependencies: readonly IbmAceExternalDependency[];
    readonly credentialFindings: readonly IbmAceCredentialFinding[];
    readonly versionHints: IbmAceVersionHints;
    /** Populated by post-enrichment. */
    readonly expandedNodeCount?: number;
    readonly resolvedSubflows?: Readonly<Record<string, string>>;
    readonly unresolvedSubflows?: readonly string[];
    readonly resolvedEsqlModules?: Readonly<Record<string, string>>;
    readonly unresolvedEsqlModules?: readonly string[];
}

// =============================================================================
// ESQL Model
// =============================================================================

export interface IbmAceEsqlRoutine {
    readonly name: string;
    readonly kind: 'function' | 'procedure';
    readonly module?: string;
    readonly startLine: number;
    readonly lineCount: number;
    /** External language routine (LANGUAGE JAVA / DATABASE / .NET) */
    readonly language?: string;
}

export interface IbmAceEsqlModule {
    readonly name: string;
    readonly moduleType: 'compute' | 'filter' | 'database' | 'other';
    readonly startLine: number;
    readonly lineCount: number;
    readonly routines: readonly string[];
}

export interface IbmAceEsqlStatement {
    readonly line: number;
    readonly text: string;
}

/** `extensions.ibmace` payload of an ESQL IR document. */
export interface IbmAceEsqlExtension {
    readonly artifactKind: 'esql';
    readonly schema: string;
    readonly path: readonly string[];
    readonly lineCount: number;
    readonly modules: readonly IbmAceEsqlModule[];
    readonly routines: readonly IbmAceEsqlRoutine[];
    readonly dynamicSql: readonly IbmAceEsqlStatement[];
    readonly throws: readonly IbmAceEsqlStatement[];
    readonly handlers: readonly IbmAceEsqlStatement[];
    readonly propagates: readonly IbmAceEsqlStatement[];
    readonly externalVariables: readonly string[];
    readonly sharedVariables: readonly string[];
    readonly databaseTables: readonly string[];
    readonly credentialFindings: readonly IbmAceCredentialFinding[];
}

// =============================================================================
// Policy Model
// =============================================================================

export interface IbmAcePolicy {
    readonly name: string;
    readonly policyType: string;
    readonly template?: string;
    /** Policy properties; credential-like values are masked */
    readonly properties: Readonly<Record<string, string>>;
}

/** `extensions.ibmace` payload of a policy IR document. */
export interface IbmAcePolicyExtension {
    readonly artifactKind: 'policy';
    readonly policyProject: string;
    readonly policies: readonly IbmAcePolicy[];
    readonly credentialFindings: readonly IbmAceCredentialFinding[];
}

// =============================================================================
// Map Model
// =============================================================================

/** `extensions.ibmace` payload of a graphical map IR document. */
export interface IbmAceMapExtension {
    readonly artifactKind: 'map';
    readonly inputs: readonly string[];
    readonly outputs: readonly string[];
    readonly transformCounts: Readonly<Record<string, number>>;
    readonly customCode: readonly string[];
}

// =============================================================================
// Project Model
// =============================================================================

export type IbmAceProjectKind =
    | 'application'
    | 'library'
    | 'shared-library'
    | 'rest-api'
    | 'policy-project'
    | 'integration-project'
    | 'unknown';

/** `extensions.ibmace` payload of a project IR document. */
export interface IbmAceProjectExtension {
    readonly artifactKind: 'project';
    readonly projectKind: IbmAceProjectKind;
    readonly natures: readonly string[];
    readonly referencedProjects: readonly string[];
    readonly sharedLibraries: readonly string[];
    readonly productVersion: string;
    readonly artifactCounts: Readonly<Record<string, number>>;
}
