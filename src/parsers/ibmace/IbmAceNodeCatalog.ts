/**
 * IBM ACE / IIB Node Catalog
 *
 * Built-in node recognition table for IBM App Connect Enterprise 11/12 and
 * IBM Integration Bus 9/10. Node names, groups, terminal facts and the
 * ACE/IIB availability delta follow the IBM built-in node documentation as
 * summarised by the Trinity "IIBACE to Spring Boot Modernization" skills
 * (assessment-review/iib-node-catalog.md). Logic Apps targets are this
 * extension's own mapping.
 *
 * An unrecognised node type is still a node: callers must count it and raise a
 * gap rather than dropping it.
 *
 * @module parsers/ibmace/IbmAceNodeCatalog
 */

import type { IbmAceNodeBlocker, IbmAceNodeDefinition, IbmAceNodeGroup } from './types';

type Def = Omit<IbmAceNodeDefinition, 'name' | 'group' | 'availability'> & {
    readonly availability?: IbmAceNodeDefinition['availability'];
};

const CATALOG = new Map<string, IbmAceNodeDefinition>();

function add(group: IbmAceNodeGroup, entries: Record<string, Def>): void {
    for (const [name, def] of Object.entries(entries)) {
        CATALOG.set(name, { name, group, availability: 'both', ...def });
    }
}

const connectorDecision = (what: string, recommendation: string): IbmAceNodeBlocker => ({
    category: 'unsupported-adapter',
    severity: 'high',
    reason: `${what} has no direct Logic Apps equivalent; a connector decision is required.`,
    recommendation,
});

const withdrawn = (what: string): IbmAceNodeBlocker => ({
    category: 'unsupported-feature',
    severity: 'high',
    reason: `${what} was withdrawn from IBM ACE 11/12 and has no Logic Apps equivalent.`,
    recommendation:
        'Decide whether the capability is still required and select a replacement transport.',
});

const correlation: IbmAceNodeBlocker = {
    category: 'correlation',
    severity: 'medium',
    reason: 'Aggregation/collection correlates multiple messages and holds state between them.',
    recommendation:
        'Use a stateful workflow with parallel branches and a join, or Service Bus sessions for correlated fan-in.',
};

const asyncPair: IbmAceNodeBlocker = {
    category: 'correlation',
    severity: 'medium',
    reason: 'Asynchronous request/response node pairs correlate the reply in a separate flow thread.',
    recommendation:
        'Use the HTTP action asynchronous pattern (202 + location polling) or webhook actions in a stateful workflow.',
};

// -----------------------------------------------------------------------------
// 1.1 WebSphere MQ
// -----------------------------------------------------------------------------
add('mq', {
    MQInput: {
        purpose: 'Receive from an MQ queue; starts a flow',
        trigger: {
            type: 'custom',
            category: 'polling',
            transport: 'listener',
            logicAppsTrigger: 'IBM MQ - When a message is available in a queue (built-in)',
            connector: 'mq',
        },
        hasCatchTerminal: true,
    },
    MQOutput: {
        purpose: 'Write to an MQ queue',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'IBM MQ - Send message (built-in)',
            connector: 'mq',
        },
    },
    MQReply: {
        purpose: 'Reply to the ReplyToQ/ReplyToQMgr of the input message',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'IBM MQ - Send message to ReplyToQ (built-in)',
            connector: 'mq',
        },
    },
    MQGet: {
        purpose: 'Get a message mid-flow',
        action: {
            type: 'queue-receive',
            category: 'integration',
            logicAppsAction: 'IBM MQ - Receive message (built-in)',
            connector: 'mq',
        },
    },
    MQHeader: {
        purpose: 'Add, modify or delete MQ headers',
        action: { type: 'compose', category: 'data', logicAppsAction: 'Compose (MQMD properties)' },
    },
    MQOptimizedFlow: {
        purpose: 'Optimised MQ publish path',
        availability: 'iib-only',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'IBM MQ - Send message',
            connector: 'mq',
        },
        blocker: withdrawn('MQOptimizedFlow'),
    },
    MQJMSTransform: {
        purpose: 'MQ message to JMS-compatible format',
        action: { type: 'compose', category: 'data', logicAppsAction: 'Compose' },
    },
    JMSMQTransform: {
        purpose: 'JMS message to MQ-compatible format',
        action: { type: 'compose', category: 'data', logicAppsAction: 'Compose' },
    },
});

// -----------------------------------------------------------------------------
// 1.2 JMS
// -----------------------------------------------------------------------------
add('jms', {
    JMSInput: {
        purpose: 'Receive from a JMS destination',
        trigger: {
            type: 'service-bus',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger:
                'Service Bus - When messages are available in a queue/topic (built-in)',
            connector: 'serviceBus',
        },
        hasCatchTerminal: true,
    },
    JMSOutput: {
        purpose: 'Send to a JMS destination',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'Service Bus - Send message',
            connector: 'serviceBus',
        },
    },
    JMSReply: {
        purpose: 'Reply to the JMS reply-to destination',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'Service Bus - Send message (ReplyTo)',
            connector: 'serviceBus',
        },
    },
    JMSReceive: {
        purpose: 'Receive mid-flow',
        action: {
            type: 'queue-receive',
            category: 'integration',
            logicAppsAction: 'Service Bus - Receive messages',
            connector: 'serviceBus',
        },
    },
    JMSHeader: {
        purpose: 'Manipulate JMS headers and properties',
        action: {
            type: 'compose',
            category: 'data',
            logicAppsAction: 'Compose (message properties)',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.3 HTTP and REST
// -----------------------------------------------------------------------------
add('http', {
    HTTPInput: {
        purpose: 'Receive an HTTP request; starts a flow',
        trigger: {
            type: 'http',
            category: 'request-response',
            transport: 'web',
            logicAppsTrigger: 'When an HTTP request is received (Request)',
        },
        hasCatchTerminal: true,
    },
    HTTPReply: {
        purpose: 'Send the HTTP response',
        action: { type: 'http-response', category: 'integration', logicAppsAction: 'Response' },
    },
    HTTPRequest: {
        purpose: 'Synchronous outbound HTTP call',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP' },
    },
    HTTPAsyncRequest: {
        purpose: 'Asynchronous outbound HTTP call (paired)',
        action: {
            type: 'http-call',
            category: 'integration',
            logicAppsAction: 'HTTP (asynchronous pattern)',
        },
        blocker: asyncPair,
    },
    HTTPAsyncResponse: {
        purpose: 'Receives the paired async HTTP response',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP Webhook' },
        blocker: asyncPair,
    },
    HTTPHeader: {
        purpose: 'Manipulate HTTP headers',
        action: { type: 'compose', category: 'data', logicAppsAction: 'Compose (headers)' },
    },
    RESTRequest: {
        purpose: 'Synchronous REST call from a Swagger/OpenAPI definition',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP + Swagger' },
    },
    RESTAsyncRequest: {
        purpose: 'Asynchronous REST call (paired)',
        action: {
            type: 'http-call',
            category: 'integration',
            logicAppsAction: 'HTTP (asynchronous pattern)',
        },
        blocker: asyncPair,
    },
    RESTAsyncResponse: {
        purpose: 'Receives the paired async REST response',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP Webhook' },
        blocker: asyncPair,
    },
    AppConnectRESTRequest: {
        purpose: 'Call an App Connect REST API',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP' },
    },
});

// -----------------------------------------------------------------------------
// 1.4 SOAP and web services
// -----------------------------------------------------------------------------
add('soap', {
    SOAPInput: {
        purpose: 'SOAP provider entry point',
        trigger: {
            type: 'http',
            category: 'request-response',
            transport: 'web',
            logicAppsTrigger:
                'When an HTTP request is received (SOAP envelope, or front with APIM SOAP pass-through)',
        },
        hasCatchTerminal: true,
    },
    SOAPReply: {
        purpose: 'Send the SOAP response',
        action: {
            type: 'http-response',
            category: 'integration',
            logicAppsAction: 'Response (SOAP envelope)',
        },
    },
    SOAPRequest: {
        purpose: 'Synchronous SOAP consumer call',
        action: {
            type: 'http-call',
            category: 'integration',
            logicAppsAction: 'HTTP (SOAP envelope)',
        },
    },
    SOAPAsyncRequest: {
        purpose: 'Asynchronous SOAP call (paired)',
        action: {
            type: 'http-call',
            category: 'integration',
            logicAppsAction: 'HTTP (asynchronous pattern)',
        },
        blocker: asyncPair,
    },
    SOAPAsyncResponse: {
        purpose: 'Receives the paired async SOAP response',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP Webhook' },
        hasCatchTerminal: true,
        blocker: asyncPair,
    },
    SOAPExtract: {
        purpose: 'Extract the SOAP body / route on envelope content',
        action: {
            type: 'compose',
            category: 'data',
            logicAppsAction: 'Compose (xpath on SOAP body)',
        },
    },
    SOAPEnvelope: {
        purpose: 'Add or remove the SOAP envelope',
        action: { type: 'compose', category: 'data', logicAppsAction: 'Compose (SOAP envelope)' },
    },
    EndpointLookup: {
        purpose: 'Resolve an endpoint from the registry',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'App settings / APIM named values lookup',
        },
        blocker: {
            category: 'unsupported-feature',
            severity: 'medium',
            reason: 'WSRR service registry lookups have no Logic Apps equivalent.',
            recommendation:
                'Replace with app settings, Key Vault references or API Management backends.',
        },
    },
    RegistryLookup: {
        purpose: 'Query the service registry',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'App settings / APIM named values lookup',
        },
        blocker: {
            category: 'unsupported-feature',
            severity: 'medium',
            reason: 'WSRR service registry lookups have no Logic Apps equivalent.',
            recommendation:
                'Replace with app settings, Key Vault references or API Management backends.',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.5 File and managed file transfer
// -----------------------------------------------------------------------------
add('file', {
    FileInput: {
        purpose: 'Poll a directory and process files; starts a flow',
        trigger: {
            type: 'file',
            category: 'polling',
            transport: 'listener',
            logicAppsTrigger: 'File System / SFTP / Blob - When a file is added',
            connector: 'fileSystem',
        },
        hasCatchTerminal: true,
    },
    FileRead: {
        purpose: 'Read a file or a record mid-flow',
        action: {
            type: 'file-read',
            category: 'integration',
            logicAppsAction: 'File System - Get file content',
            connector: 'fileSystem',
        },
    },
    FileOutput: {
        purpose: 'Write records to a file',
        action: {
            type: 'file-write',
            category: 'integration',
            logicAppsAction: 'File System - Create file',
            connector: 'fileSystem',
        },
    },
    FileExists: {
        purpose: "Test for a file's presence without reading it",
        availability: 'ace-only',
        action: {
            type: 'file-read',
            category: 'integration',
            logicAppsAction: 'File System - Get file metadata',
            connector: 'fileSystem',
        },
    },
    FileIterator: {
        purpose: 'Iterate the files a directory scan matched',
        availability: 'ace-only',
        action: {
            type: 'foreach',
            category: 'control-flow',
            logicAppsAction: 'File System - List files + For each',
            connector: 'fileSystem',
        },
    },
    FTEInput: {
        purpose: 'Receive a file from an MQ FTE transfer',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Blob/SFTP - When a file is added (MFT landing zone)',
        },
        blocker: connectorDecision(
            'IBM MQ Managed File Transfer',
            'Land files in Blob Storage or SFTP and trigger from there.'
        ),
    },
    FTEOutput: {
        purpose: 'Initiate an MQ FTE transfer',
        action: {
            type: 'file-write',
            category: 'integration',
            logicAppsAction: 'Blob/SFTP - Create file',
        },
        blocker: connectorDecision(
            'IBM MQ Managed File Transfer',
            'Write to Blob Storage or SFTP instead of initiating an FTE transfer.'
        ),
    },
    CDInput: {
        purpose: 'Receive a file from Connect:Direct',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Blob/SFTP - When a file is added (Connect:Direct landing zone)',
        },
        blocker: connectorDecision(
            'Connect:Direct',
            'Land files in Blob Storage or SFTP and trigger from there.'
        ),
    },
    CDOutput: {
        purpose: 'Initiate a Connect:Direct transfer',
        action: {
            type: 'file-write',
            category: 'integration',
            logicAppsAction: 'Blob/SFTP - Create file',
        },
        blocker: connectorDecision(
            'Connect:Direct',
            'Write to Blob Storage or SFTP instead of initiating a Connect:Direct transfer.'
        ),
    },
});

// -----------------------------------------------------------------------------
// 1.6 Database
// -----------------------------------------------------------------------------
add('database', {
    Database: {
        purpose: 'Run SQL against a configured data source',
        action: {
            type: 'database-execute',
            category: 'integration',
            logicAppsAction: 'SQL Server - Execute query (built-in)',
            connector: 'sql',
        },
    },
    DatabaseInput: {
        purpose: 'Poll a database and start a flow',
        trigger: {
            type: 'database',
            category: 'polling',
            transport: 'listener',
            logicAppsTrigger:
                'SQL Server - When an item is created/modified, or Recurrence + query',
            connector: 'sql',
        },
    },
    DatabaseRetrieve: {
        purpose: 'Enrich a message from a database',
        action: {
            type: 'database-query',
            category: 'integration',
            logicAppsAction: 'SQL Server - Execute query (built-in)',
            connector: 'sql',
        },
    },
    DatabaseRoute: {
        purpose: 'Route based on a database lookup',
        action: {
            type: 'switch',
            category: 'control-flow',
            logicAppsAction: 'SQL Server - Execute query + Switch',
            connector: 'sql',
        },
    },
    ChangeDataCapture: {
        purpose: 'Consume database change events',
        availability: 'ace-only',
        trigger: {
            type: 'database',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'SQL Server - When an item is modified (change tracking)',
            connector: 'sql',
        },
        blocker: {
            category: 'unsupported-feature',
            severity: 'medium',
            reason: 'Change Data Capture semantics differ from Logic Apps SQL triggers.',
            recommendation:
                'Use the SQL trigger with change tracking, or stream changes through Event Hubs.',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.7 Transformation and compute
// -----------------------------------------------------------------------------
add('transformation', {
    Compute: {
        purpose: 'ESQL transformation and routing',
        action: {
            type: 'custom',
            category: 'data',
            logicAppsAction: 'Call a local function (.NET port of the ESQL module)',
        },
    },
    JavaCompute: {
        purpose: 'Java transformation and routing',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Call a local function (.NET port of the Java class)',
        },
        blocker: {
            category: 'custom-code',
            severity: 'medium',
            reason: 'JavaCompute logic must be re-implemented; Logic Apps cannot run Java in-process.',
            recommendation:
                'Port the Java logic to C# as a Logic Apps Standard .NET local function.',
        },
    },
    '.NETCompute': {
        purpose: '.NET transformation',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Call a local function (.NET custom code)',
        },
        blocker: {
            category: 'custom-code',
            severity: 'low',
            reason: '.NETCompute assemblies must be repackaged for the target runtime.',
            recommendation:
                'Move the .NET code into Logic Apps Standard custom code (local functions).',
        },
    },
    Mapping: {
        purpose: 'Graphical .map transformation',
        action: {
            type: 'transform',
            category: 'data',
            logicAppsAction: 'Data Mapper / Transform XML',
        },
    },
    XSLTransform: {
        purpose: 'XSLT transformation',
        action: {
            type: 'transform',
            category: 'data',
            logicAppsAction: 'Transform XML (XSLT map)',
        },
    },
    ResetContentDescriptor: {
        purpose: 'Re-interpret the bitstream in another domain',
        action: {
            type: 'parse',
            category: 'data',
            logicAppsAction: 'Parse JSON / Flat File Decoding / xml()',
        },
    },
    DecisionService: {
        purpose: 'Business-rule evaluation',
        availability: 'iib-only',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Rules engine (Azure Logic Apps Rules Engine) / .NET local function',
        },
        blocker: {
            category: 'rules',
            severity: 'high',
            reason: 'Business rules require a rule engine decision.',
            recommendation:
                'Use the Azure Logic Apps Rules Engine or port the rules to a .NET local function.',
        },
    },
    ODMRules: {
        purpose: 'Invoke IBM Operational Decision Manager rules',
        availability: 'ace-only',
        action: {
            type: 'http-call',
            category: 'integration',
            logicAppsAction: 'HTTP (ODM REST) / Rules Engine',
        },
        blocker: {
            category: 'rules',
            severity: 'high',
            reason: 'IBM ODM rules require a rule engine decision.',
            recommendation:
                'Call ODM over REST, or migrate rules to the Azure Logic Apps Rules Engine.',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.8 Routing and control
// -----------------------------------------------------------------------------
add('routing', {
    Filter: {
        purpose: 'Route on an ESQL boolean expression',
        action: { type: 'condition', category: 'control-flow', logicAppsAction: 'Condition' },
    },
    Route: {
        purpose: 'Route on XPath expressions to named terminals',
        action: {
            type: 'switch',
            category: 'control-flow',
            logicAppsAction: 'Switch / Condition (xpath)',
        },
    },
    RouteToLabel: {
        purpose: 'Dynamic routing to Label nodes',
        action: { type: 'switch', category: 'control-flow', logicAppsAction: 'Switch' },
    },
    Label: {
        purpose: 'Named target of RouteToLabel',
        action: { type: 'scope', category: 'control-flow', logicAppsAction: 'Switch case' },
        noFailureTerminal: true,
    },
    FlowOrder: {
        purpose: 'Force sequential execution of branches',
        action: {
            type: 'scope',
            category: 'control-flow',
            logicAppsAction: 'Sequential scopes (runAfter)',
        },
    },
    Passthrough: {
        purpose: 'No-op; used for labelling and versioning',
        action: { type: 'compose', category: 'utility', logicAppsAction: 'Compose (or omit)' },
        noFailureTerminal: true,
    },
    Check: {
        purpose: 'Validate message against domain/set/type',
        action: {
            type: 'validate',
            category: 'data',
            logicAppsAction: 'XML Validation / Parse JSON',
        },
    },
    Validate: {
        purpose: 'Validate the message body',
        action: {
            type: 'validate',
            category: 'data',
            logicAppsAction: 'XML Validation / Parse JSON',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.9 Aggregation, collection and sequencing
// -----------------------------------------------------------------------------
add('aggregation', {
    AggregateControl: {
        purpose: 'Start a named aggregation (fan-out)',
        action: {
            type: 'parallel',
            category: 'control-flow',
            logicAppsAction: 'Parallel branches',
        },
        noFailureTerminal: true,
        blocker: correlation,
    },
    AggregateRequest: {
        purpose: 'Register one request in the aggregation',
        action: { type: 'parallel', category: 'control-flow', logicAppsAction: 'Parallel branch' },
        noFailureTerminal: true,
        blocker: correlation,
    },
    AggregateReply: {
        purpose: 'Correlate and join replies (fan-in)',
        action: {
            type: 'compose',
            category: 'control-flow',
            logicAppsAction: 'Join branches + Compose',
        },
        hasCatchTerminal: true,
        blocker: correlation,
    },
    Collector: {
        purpose: 'Collect correlated messages into a group',
        action: {
            type: 'custom',
            category: 'control-flow',
            logicAppsAction: 'Service Bus sessions + Until loop',
        },
        hasCatchTerminal: true,
        blocker: correlation,
    },
    GroupScatter: {
        purpose: 'Scatter a group of messages',
        action: {
            type: 'foreach',
            category: 'control-flow',
            logicAppsAction: 'For each (parallel)',
        },
        blocker: correlation,
    },
    GroupGather: {
        purpose: 'Gather a scattered group',
        action: {
            type: 'compose',
            category: 'control-flow',
            logicAppsAction: 'Append to array variable',
        },
        blocker: correlation,
    },
    GroupComplete: {
        purpose: 'Mark a group complete',
        action: { type: 'compose', category: 'control-flow', logicAppsAction: 'Compose' },
        blocker: correlation,
    },
    Sequence: {
        purpose: 'Assign sequence numbers',
        action: {
            type: 'set-variable',
            category: 'data',
            logicAppsAction: 'Increment variable / Service Bus sequence number',
        },
    },
    Resequence: {
        purpose: 'Restore message order',
        action: {
            type: 'custom',
            category: 'control-flow',
            logicAppsAction: 'Service Bus sessions (in-order delivery)',
        },
        hasCatchTerminal: true,
        blocker: {
            category: 'correlation',
            severity: 'medium',
            reason: 'Resequencing holds state across messages.',
            recommendation: 'Use Service Bus sessions for ordered delivery.',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.10 Error handling and timers
// -----------------------------------------------------------------------------
add('error-handling', {
    TryCatch: {
        purpose: 'Localised exception boundary',
        action: {
            type: 'scope',
            category: 'control-flow',
            logicAppsAction: 'Scope (try) + Scope runAfter Failed (catch)',
        },
        noFailureTerminal: true,
        hasCatchTerminal: true,
    },
    Throw: {
        purpose: 'Raise an exception',
        action: {
            type: 'terminate',
            category: 'control-flow',
            logicAppsAction: 'Terminate (Failed)',
        },
    },
    Trace: {
        purpose: 'Write trace output',
        action: {
            type: 'compose',
            category: 'utility',
            logicAppsAction: 'Tracked properties / Compose',
        },
        noFailureTerminal: true,
    },
    TimeoutControl: {
        purpose: 'Schedule a timeout event',
        action: {
            type: 'delay',
            category: 'utility',
            logicAppsAction: 'Delay / Service Bus scheduled message',
        },
    },
    TimeoutNotification: {
        purpose: 'Fire on a timeout; starts a flow',
        trigger: {
            type: 'timer',
            category: 'polling',
            transport: 'listener',
            logicAppsTrigger: 'Recurrence',
        },
        hasCatchTerminal: true,
    },
    Scheduler: {
        purpose: 'Time-driven flow start on a configured schedule',
        availability: 'ace-only',
        trigger: {
            type: 'timer',
            category: 'polling',
            transport: 'listener',
            logicAppsTrigger: 'Recurrence',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.11 Callable flows
// -----------------------------------------------------------------------------
add('callable', {
    CallableInput: {
        purpose: 'Entry point of a callable flow',
        trigger: {
            type: 'manual',
            category: 'request-response',
            transport: 'callable',
            logicAppsTrigger: 'When an HTTP request is received (nested workflow)',
        },
    },
    CallableReply: {
        purpose: 'Reply from a callable flow',
        action: { type: 'http-response', category: 'integration', logicAppsAction: 'Response' },
    },
    CallableFlowInvoke: {
        purpose: 'Synchronously invoke a callable flow',
        action: {
            type: 'call-workflow',
            category: 'workflow',
            logicAppsAction: 'Invoke a workflow in this logic app',
        },
    },
    CallableFlowAsyncInvoke: {
        purpose: 'Asynchronously invoke a callable flow',
        action: {
            type: 'call-workflow',
            category: 'workflow',
            logicAppsAction: 'Invoke a workflow (asynchronous response)',
        },
        blocker: asyncPair,
    },
    CallableFlowAsyncResponse: {
        purpose: 'Receive the async callable response',
        action: {
            type: 'call-workflow',
            category: 'workflow',
            logicAppsAction: 'Invoke a workflow (asynchronous response)',
        },
        blocker: asyncPair,
    },
});

// -----------------------------------------------------------------------------
// 1.12 Subflow construction
// -----------------------------------------------------------------------------
add('subflow-construction', {
    Input: {
        purpose: 'Subflow input terminal',
        trigger: {
            type: 'manual',
            category: 'request-response',
            transport: 'callable',
            logicAppsTrigger: 'When an HTTP request is received (nested workflow) or inline scope',
        },
        noFailureTerminal: true,
    },
    Output: {
        purpose: 'Subflow output terminal',
        action: {
            type: 'http-response',
            category: 'workflow',
            logicAppsAction: 'Response (nested workflow) or end of scope',
        },
        noFailureTerminal: true,
    },
});

// -----------------------------------------------------------------------------
// 1.13 TCP/IP
// -----------------------------------------------------------------------------
const tcpipBlocker = connectorDecision(
    'Raw TCP/IP socket handling',
    'Front the socket protocol with an Azure Function, a container app, or an on-premises relay.'
);
add('tcpip', {
    TCPIPServerInput: {
        purpose: 'Accept a socket connection; starts a flow',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Custom (socket relay)',
        },
        hasCatchTerminal: true,
        blocker: tcpipBlocker,
    },
    TCPIPServerReceive: {
        purpose: 'Receive more bytes on a server connection',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Custom (socket relay)',
        },
        blocker: tcpipBlocker,
    },
    TCPIPServerOutput: {
        purpose: 'Write bytes on a server connection',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Custom (socket relay)',
        },
        blocker: tcpipBlocker,
    },
    TCPIPClientInput: {
        purpose: 'Client-side inbound socket',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Custom (socket relay)',
        },
        hasCatchTerminal: true,
        blocker: tcpipBlocker,
    },
    TCPIPClientReceive: {
        purpose: 'Client-side receive',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Custom (socket relay)',
        },
        blocker: tcpipBlocker,
    },
    TCPIPClientOutput: {
        purpose: 'Client-side send',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Custom (socket relay)',
        },
        blocker: tcpipBlocker,
    },
});

// -----------------------------------------------------------------------------
// 1.14 Enterprise adapters
// -----------------------------------------------------------------------------
const sapBlocker: IbmAceNodeBlocker = {
    category: 'unsupported-adapter',
    severity: 'medium',
    reason: 'WebSphere Adapter for SAP must be replaced with the Logic Apps SAP connector.',
    recommendation:
        'Use the SAP built-in connector (requires SAP NCo and network line of sight to SAP).',
};
const hostBlocker = (system: string): IbmAceNodeBlocker => ({
    category: 'unsupported-adapter',
    severity: 'medium',
    reason: `${system} transactions require a connector decision.`,
    recommendation: `Use the Logic Apps Standard IBM ${system} built-in connector (Host Integration Server metadata required).`,
});
add('adapter', {
    SAPInput: {
        purpose: 'SAP adapter inbound',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'SAP - When a message is received (built-in)',
            connector: 'sap',
        },
        hasCatchTerminal: true,
        blocker: sapBlocker,
    },
    SAPRequest: {
        purpose: 'SAP adapter request',
        action: {
            type: 'sap-call',
            category: 'integration',
            logicAppsAction: 'SAP - Call BAPI / Send IDoc (built-in)',
            connector: 'sap',
        },
        blocker: sapBlocker,
    },
    SAPReply: {
        purpose: 'SAP adapter reply',
        action: {
            type: 'sap-call',
            category: 'integration',
            logicAppsAction: 'SAP - Respond to SAP server',
            connector: 'sap',
        },
        blocker: sapBlocker,
    },
    SiebelInput: {
        purpose: 'Siebel adapter inbound',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Custom (Siebel)',
        },
        hasCatchTerminal: true,
        blocker: connectorDecision(
            'Siebel adapter',
            'Expose Siebel via REST/SOAP and use HTTP, or build a custom connector.'
        ),
    },
    SiebelRequest: {
        purpose: 'Siebel adapter request',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'HTTP / custom connector (Siebel)',
        },
        blocker: connectorDecision(
            'Siebel adapter',
            'Expose Siebel via REST/SOAP and use HTTP, or build a custom connector.'
        ),
    },
    PeopleSoftInput: {
        purpose: 'PeopleSoft adapter inbound',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Custom (PeopleSoft)',
        },
        hasCatchTerminal: true,
        blocker: connectorDecision(
            'PeopleSoft adapter',
            'Use PeopleSoft Integration Broker REST/SOAP services with HTTP.'
        ),
    },
    PeopleSoftRequest: {
        purpose: 'PeopleSoft adapter request',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'HTTP / custom connector (PeopleSoft)',
        },
        blocker: connectorDecision(
            'PeopleSoft adapter',
            'Use PeopleSoft Integration Broker REST/SOAP services with HTTP.'
        ),
    },
    JDEdwardsInput: {
        purpose: 'JD Edwards adapter inbound',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Custom (JD Edwards)',
        },
        blocker: connectorDecision(
            'JD Edwards adapter',
            'Use JD Edwards AIS REST services with HTTP.'
        ),
    },
    JDEdwardsRequest: {
        purpose: 'JD Edwards adapter request',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'HTTP / custom connector (JD Edwards)',
        },
        blocker: connectorDecision(
            'JD Edwards adapter',
            'Use JD Edwards AIS REST services with HTTP.'
        ),
    },
    CICSRequest: {
        purpose: 'CICS transaction call',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'IBM CICS - Call a CICS program (built-in)',
        },
        blocker: hostBlocker('CICS'),
    },
    IMSRequest: {
        purpose: 'IMS transaction call',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'IBM IMS - Call an IMS program (built-in)',
        },
        blocker: hostBlocker('IMS'),
    },
    CORBARequest: {
        purpose: 'CORBA call',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Custom (CORBA bridge)',
        },
        blocker: connectorDecision(
            'CORBA',
            'Wrap the CORBA service behind a REST facade or Azure Function.'
        ),
    },
    SalesforceRequest: {
        purpose: 'Salesforce API call',
        action: {
            type: 'salesforce-operation',
            category: 'integration',
            logicAppsAction: 'Salesforce connector',
            connector: 'salesforce',
        },
    },
    LoopBackRequest: {
        purpose: 'LoopBack connector call',
        action: {
            type: 'http-call',
            category: 'integration',
            logicAppsAction: 'HTTP / matching managed connector',
        },
    },
});

// -----------------------------------------------------------------------------
// 1.15 Messaging and eventing
// -----------------------------------------------------------------------------
add('eventing', {
    KafkaConsumer: {
        purpose: 'Consume from a Kafka topic',
        trigger: {
            type: 'kafka',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Event Hubs (Kafka endpoint) - When events are available (built-in)',
            connector: 'eventHub',
        },
    },
    KafkaProducer: {
        purpose: 'Publish to a Kafka topic',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'Event Hubs - Send event (built-in)',
            connector: 'eventHub',
        },
    },
    KafkaRead: {
        purpose: 'Read a specific Kafka message by offset',
        availability: 'ace-only',
        action: {
            type: 'queue-receive',
            category: 'integration',
            logicAppsAction: 'Event Hubs - Receive events',
            connector: 'eventHub',
        },
        blocker: {
            category: 'unsupported-feature',
            severity: 'medium',
            reason: 'Offset-based reads are not supported by the Logic Apps Event Hubs connector.',
            recommendation:
                'Use a .NET local function with the Event Hubs/Kafka SDK for offset reads.',
        },
    },
    MQTTSubscribe: {
        purpose: 'Subscribe to an MQTT topic',
        trigger: {
            type: 'event-grid',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Event Grid (MQTT broker) - When an event occurs',
        },
    },
    MQTTPublish: {
        purpose: 'Publish to an MQTT topic',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Event Grid - Publish event (MQTT broker)',
        },
    },
    Publication: {
        purpose: 'Publish/subscribe output',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'Service Bus - Send message to topic',
            connector: 'serviceBus',
        },
        noFailureTerminal: true,
    },
    MQPublication: {
        purpose: 'Publish/subscribe output',
        availability: 'ace-only',
        action: {
            type: 'queue-send',
            category: 'integration',
            logicAppsAction: 'Service Bus - Send message to topic',
            connector: 'serviceBus',
        },
        noFailureTerminal: true,
    },
    SCADAInput: {
        purpose: 'SCADA (MQTT v3 legacy)',
        availability: 'iib-only',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Event Grid (MQTT broker)',
        },
        blocker: withdrawn('SCADAInput'),
    },
    SCADAOutput: {
        purpose: 'SCADA (MQTT v3 legacy)',
        availability: 'iib-only',
        action: {
            type: 'custom',
            category: 'integration',
            logicAppsAction: 'Event Grid (MQTT broker)',
        },
        blocker: withdrawn('SCADAOutput'),
    },
    'Real-timeInput': {
        purpose: 'Real-time transport (legacy)',
        availability: 'iib-only',
        trigger: {
            type: 'custom',
            category: 'event',
            transport: 'listener',
            logicAppsTrigger: 'Custom',
        },
        blocker: withdrawn('Real-timeInput'),
    },
    'Real-timeOptimizedFlow': {
        purpose: 'Real-time transport (legacy)',
        availability: 'iib-only',
        action: { type: 'custom', category: 'integration', logicAppsAction: 'Custom' },
        blocker: withdrawn('Real-timeOptimizedFlow'),
    },
});

// -----------------------------------------------------------------------------
// 1.16 SCA
// -----------------------------------------------------------------------------
add('sca', {
    SCAInput: {
        purpose: 'WebSphere Process Server SCA inbound',
        availability: 'iib-only',
        trigger: {
            type: 'http',
            category: 'request-response',
            transport: 'web',
            logicAppsTrigger: 'When an HTTP request is received',
        },
        hasCatchTerminal: true,
        blocker: withdrawn('SCAInput'),
    },
    SCAReply: {
        purpose: 'WebSphere Process Server SCA reply',
        availability: 'iib-only',
        action: { type: 'http-response', category: 'integration', logicAppsAction: 'Response' },
        blocker: withdrawn('SCAReply'),
    },
    SCARequest: {
        purpose: 'WebSphere Process Server SCA request',
        availability: 'iib-only',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP' },
        blocker: withdrawn('SCARequest'),
    },
    SCAAsyncRequest: {
        purpose: 'Async SCA request',
        availability: 'iib-only',
        action: {
            type: 'http-call',
            category: 'integration',
            logicAppsAction: 'HTTP (asynchronous pattern)',
        },
        blocker: withdrawn('SCAAsyncRequest'),
    },
    SCAAsyncResponse: {
        purpose: 'Async SCA response',
        availability: 'iib-only',
        action: { type: 'http-call', category: 'integration', logicAppsAction: 'HTTP Webhook' },
        hasCatchTerminal: true,
        blocker: withdrawn('SCAAsyncResponse'),
    },
});

// -----------------------------------------------------------------------------
// 1.17 Email and security
// -----------------------------------------------------------------------------
add('email', {
    EmailInput: {
        purpose: 'Poll a mailbox; starts a flow',
        trigger: {
            type: 'email',
            category: 'polling',
            transport: 'listener',
            logicAppsTrigger: 'Office 365 Outlook / IMAP - When a new email arrives',
        },
    },
    EmailOutput: {
        purpose: 'Send email',
        action: {
            type: 'email-send',
            category: 'integration',
            logicAppsAction: 'SMTP / Office 365 Outlook - Send an email',
        },
    },
});
add('security', {
    SecurityPEP: {
        purpose: 'Policy enforcement point (authn/authz)',
        action: { type: 'custom', category: 'utility', logicAppsAction: 'Easy Auth / APIM policy' },
        blocker: {
            category: 'unsupported-feature',
            severity: 'high',
            reason: 'Security policy enforcement points require an identity design decision.',
            recommendation:
                'Move authentication/authorization to App Service Easy Auth, Entra ID or API Management policies.',
        },
    },
});

// =============================================================================
// XMI resolution
// =============================================================================

/** Legacy/internal node class names that map to a documented node name. */
const NODE_ALIASES: Readonly<Record<string, string>> = {
    WSInput: 'HTTPInput',
    WSReply: 'HTTPReply',
    WSRequest: 'HTTPRequest',
    HTTPAsyncRequest: 'HTTPAsyncRequest',
    JMSClientInput: 'JMSInput',
    JMSClientOutput: 'JMSOutput',
    JMSClientReply: 'JMSReply',
    JMSClientReceive: 'JMSReceive',
    JMSHeader: 'JMSHeader',
    MSLMapping: 'Mapping',
    XslMqsi: 'XSLTransform',
    Passthru: 'Passthrough',
    DotNetCompute: '.NETCompute',
    Throw: 'Throw',
    TryCatch: 'TryCatch',
    ResetContentDescriptor: 'ResetContentDescriptor',
    RouteToLabel: 'RouteToLabel',
    TimeoutControl: 'TimeoutControl',
    TimeoutNotification: 'TimeoutNotification',
    AggregateControl: 'AggregateControl',
    DatabaseRetrieve: 'DatabaseRetrieve',
    DatabaseRoute: 'DatabaseRoute',
    DataInsert: 'Database',
    DataUpdate: 'Database',
    DataDelete: 'Database',
    Warehouse: 'Database',
    Extract: 'Compute',
    RealtimeInput: 'Real-timeInput',
    RealtimeOptimizedFlow: 'Real-timeOptimizedFlow',
    CDCInput: 'ChangeDataCapture',
    ChangeDataCaptureInput: 'ChangeDataCapture',
    Publication: 'Publication',
    MQPublication: 'MQPublication',
    ODMRules: 'ODMRules',
    DecisionService: 'DecisionService',
    RESTRequest: 'RESTRequest',
    SOAPInput: 'SOAPInput',
    CallableInput: 'CallableInput',
};

/** Look up a node definition by its documented name. */
export function getNodeDefinition(nodeType: string): IbmAceNodeDefinition | undefined {
    return CATALOG.get(nodeType);
}

/** All catalogued node definitions. */
export function getAllNodeDefinitions(): readonly IbmAceNodeDefinition[] {
    return Array.from(CATALOG.values());
}

/**
 * Resolve an XMI node class (the prefix of `xmi:type`, e.g. `ComIbmWSInput.msgnode`)
 * to a documented node name. Returns undefined for non built-in nodes.
 */
export function resolveBuiltInNodeType(nodeClass: string): string | undefined {
    if (!/^ComIbm/i.test(nodeClass) || !/\.msgnode$/i.test(nodeClass)) {
        return undefined;
    }
    const stripped = nodeClass.replace(/^ComIbm/i, '').replace(/\.msgnode$/i, '');
    const aliased = NODE_ALIASES[stripped] ?? stripped;
    if (CATALOG.has(aliased)) {
        return aliased;
    }
    // Case-insensitive fallback for unusual casing in hand-edited flows
    const lower = aliased.toLowerCase();
    for (const name of CATALOG.keys()) {
        if (name.toLowerCase() === lower) {
            return name;
        }
    }
    return aliased;
}
