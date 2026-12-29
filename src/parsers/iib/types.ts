/**
 * IBM Integration Bus (IIB) / App Connect Enterprise (ACE) parser types
 *
 * In-memory model of IIB/ACE artifacts produced by the IIB parsers before
 * conversion into IR documents.
 *
 * @module parsers/iib/types
 */

/**
 * Functional role of a message flow node, used to classify nodes into
 * triggers, actions, and gaps.
 */
export type IIBNodeRole =
    | 'input'
    | 'output'
    | 'request'
    | 'reply'
    | 'route'
    | 'transform'
    | 'validate'
    | 'error'
    | 'aggregation'
    | 'timer'
    | 'construction'
    | 'database'
    | 'callable'
    | 'security'
    | 'subflow'
    | 'subflow-terminal'
    | 'unknown';

/**
 * Kind of node instance found in a `.msgflow` / `.subflow` composition.
 */
export type IIBNodeKind =
    /** Built-in or plug-in node (`*.msgnode`) */
    | 'builtin'
    /** Reference to another subflow or message flow */
    | 'subflow-ref'
    /** Subflow `Input` terminal (eflow:FCMSource) */
    | 'subflow-input'
    /** Subflow `Output` terminal (eflow:FCMSink) */
    | 'subflow-output';

/**
 * A node instance inside a message flow composition.
 */
export interface IIBFlowNode {
    /** xmi:id of the node (unique within the flow) */
    readonly id: string;
    /** Display label (translation string) */
    readonly label: string;
    /** Raw xmi:type value */
    readonly rawType: string;
    /** Normalized node type (e.g. `MQInput`, `Compute`) or subflow name */
    readonly nodeType: string;
    /** Node instance kind */
    readonly kind: IIBNodeKind;
    /** Node properties (attributes other than xmi metadata and layout) */
    readonly properties: Readonly<Record<string, string>>;
    /** For subflow references: the referenced artifact path (e.g. `gen/Foo.subflow`) */
    readonly subflowPath?: string;
}

/**
 * A wire between two node terminals.
 */
export interface IIBFlowConnection {
    readonly id: string;
    readonly sourceNode: string;
    readonly sourceTerminal: string;
    readonly targetNode: string;
    readonly targetTerminal: string;
}

/**
 * A promoted / user-defined property declared on the flow.
 */
export interface IIBPromotedProperty {
    readonly name: string;
    readonly defaultValue?: string;
}

/**
 * Reference from a node to an ESQL routine.
 */
export interface IIBEsqlRoutineRef {
    readonly nodeId: string;
    readonly nodeType: string;
    readonly brokerSchema: string;
    readonly module: string;
    readonly routine: string;
    readonly expression: string;
}

/**
 * Parsed message flow / subflow.
 */
export interface IIBMessageFlowModel {
    readonly name: string;
    readonly kind: 'msgflow' | 'subflow';
    /** Broker schema derived from the flow's nsURI path (dot separated, may be empty) */
    readonly brokerSchema: string;
    /** nsURI of the flow (e.g. `gen/TemperatureConverter.msgflow`) */
    readonly nsUri: string;
    readonly nodes: readonly IIBFlowNode[];
    readonly connections: readonly IIBFlowConnection[];
    readonly promotedProperties: readonly IIBPromotedProperty[];
}

/**
 * An ESQL module declared in a `.esql` file.
 */
export interface IIBEsqlModule {
    readonly name: string;
    readonly type: 'COMPUTE' | 'FILTER' | 'DATABASE' | 'OTHER';
}

/**
 * Notable ESQL constructs that affect Logic Apps conversion.
 */
export interface IIBEsqlFeatures {
    readonly passthru: number;
    readonly databaseStatements: number;
    readonly propagate: number;
    readonly throwStatements: number;
    readonly externalCalls: number;
    readonly parseOrAsBitstream: number;
    readonly loops: number;
    readonly cast: number;
}

/**
 * Parsed ESQL file summary.
 */
export interface IIBEsqlFileModel {
    readonly name: string;
    readonly brokerSchema: string;
    readonly modules: readonly IIBEsqlModule[];
    readonly functions: readonly string[];
    readonly procedures: readonly string[];
    /** `DECLARE x EXTERNAL ...` user-defined properties (BAR-overridable) */
    readonly externalVariables: readonly string[];
    /** `DECLARE x SHARED ...` shared (cross-instance) variables */
    readonly sharedVariables: readonly string[];
    /** `PATH` imports of other broker schemas */
    readonly pathImports: readonly string[];
    readonly lineCount: number;
    readonly features: IIBEsqlFeatures;
}
