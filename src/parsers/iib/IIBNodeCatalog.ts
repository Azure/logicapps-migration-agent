/**
 * IIB / ACE Node Catalog
 *
 * Maps IBM Integration Bus / App Connect Enterprise message-flow node types to
 * Azure Logic Apps Standard equivalents. The catalog drives trigger/action
 * classification and gap detection in the IIB message-flow parser.
 *
 * Node coverage follows the IBM node palette (Toolbox: callable flow, error
 * handling, grouping, routing, security, subflows, timer, transformation;
 * Connectors: AMQP, CORBA, database, email, file, HTTP, CICS, IMS, IBM MQ, ODM,
 * Sterling Connect:Direct, JMS, Kafka, LoopBack, MQTT, .NET, Oracle JD Edwards,
 * PeopleSoft and Siebel, REST, SAP, Salesforce, SOAP, TCP/IP), the ACE 13
 * additions (Log4j, If, Terminate, AMQP Consumer/Producer), and nodes that
 * earlier IIB/WMB versions shipped and ACE 12 removed. Discovery connector
 * `<Application> Input` / `<Application> Request` nodes resolve through
 * {@link lookupDiscoveryConnector}.
 *
 * Aliases include the XMI type names used in `.msgflow` files where they differ
 * from the palette name (`WSInput` = HTTPInput, `JMSClientInput` = JMSInput,
 * `com_ibm_connector_kafka_ComIbmEventInput` = KafkaConsumer, ...).
 *
 * Sources (IBM Documentation, "Built-in nodes"):
 * - https://www.ibm.com/docs/en/app-connect/13.0.x?topic=development-built-in-nodes
 * - https://www.ibm.com/docs/en/app-connect/12.0.x?topic=development-built-in-nodes
 * - https://www.ibm.com/docs/en/integration-bus/10.0.0?topic=development-built-in-nodes
 *
 * @module parsers/iib/IIBNodeCatalog
 */

import { ActionCategory, ActionType } from '../../ir/types/actions';
import { TriggerCategory, TriggerType } from '../../ir/types/triggers';
import { GapCategory, GapSeverity } from '../../ir/types/common';
import {
    IIBDiscoveryConnector,
    IIBDiscoveryMatch,
    lookupDiscoveryConnector,
} from './IIBDiscoveryConnectors';
import { IIBNodeRole } from './types';

/**
 * Logic Apps mapping for one IIB node type.
 */
export interface IIBNodeMapping {
    /** Canonical node name (e.g. `MQInput`) */
    readonly name: string;
    /** Alternative normalized type keys (e.g. `WSInput` for `HTTPInput`) */
    readonly aliases?: readonly string[];
    readonly role: IIBNodeRole;
    /** Connector family (mq, http, soap, file, database, jms, ...) */
    readonly family: string;
    /** For input (entry-point) nodes */
    readonly trigger?: { readonly type: TriggerType; readonly category: TriggerCategory };
    readonly actionType: ActionType;
    readonly actionCategory: ActionCategory;
    /** Logic Apps Standard trigger/action recommendation */
    readonly logicAppsAction: string;
    /** Logic Apps connector (built-in service provider preferred) */
    readonly connector?: string;
    /** Whether there is no direct, behavior-equivalent Logic Apps target */
    readonly gap: boolean;
    readonly gapCategory?: GapCategory;
    readonly gapSeverity?: GapSeverity;
    readonly notes?: string;
    /** Discovery connector application (`<Application> Input` / `Request` nodes only) */
    readonly discovery?: IIBDiscoveryConnector;
}

type Entry = IIBNodeMapping;

const data = (
    name: string,
    actionType: ActionType,
    logicAppsAction: string,
    extra: Partial<Entry> = {}
): Entry => ({
    name,
    role: 'construction',
    family: 'core',
    actionType,
    actionCategory: 'data',
    logicAppsAction,
    gap: false,
    ...extra,
});

/**
 * Complete node catalog.
 */
export const IIB_NODE_CATALOG: readonly IIBNodeMapping[] = [
    // ---------------------------------------------------------------------
    // Construction
    // ---------------------------------------------------------------------
    data('Passthru', 'compose', 'Compose (no-op marker)', {
        aliases: ['Passthrough'],
        notes: 'Label/marker only. Usually removed; keep the label if used for correlation.',
    }),
    data('Trace', 'compose', 'trackedProperties / Application Insights', {
        notes: 'Replace with trackedProperties on adjacent actions. Do not log full payloads unless the source did and policy allows it.',
    }),
    data('Log', 'compose', 'trackedProperties / Application Insights (activity log entry)', {
        notes: 'Activity-log entry (ACE 12+). Emit the same event text and inserts as trackedProperties or an Application Insights custom event; keep the log level.',
    }),
    data('Log4j', 'compose', 'trackedProperties / Application Insights (application log)', {
        notes: 'ACE 13 Log4j 2.x application-logging node. Map the logger name, level and message to trackedProperties or an Application Insights trace; log4j2.xml appenders become diagnostic settings (Log Analytics / Application Insights).',
    }),
    data('Extract', 'compose', 'Compose (copy selected fields)', {
        notes: 'Deprecated IIB/WMB node that copies parts of a message tree. Compose the target with expressions.',
    }),
    data('ResetContentDescriptor', 'parse', 'Parse JSON / XML compose (re-parse domain)', {
        notes: 'Re-parse into the target domain. CCSID/encoding parity must be preserved (decodeBase64/base64ToString/xml()).',
    }),

    // ---------------------------------------------------------------------
    // Routing
    // ---------------------------------------------------------------------
    data('Filter', 'condition', 'Condition (If)', {
        role: 'route',
        actionCategory: 'control-flow',
        notes: 'ESQL FILTER module becomes a workflow expression. Wire true, false AND unknown terminals distinctly.',
    }),
    data('Route', 'switch', 'Switch / Condition chain', {
        role: 'route',
        actionCategory: 'control-flow',
        notes: 'Preserve filter-table order (first match wins) and the default terminal.',
    }),
    data('If', 'switch', 'Condition / Switch (JSONata conditions as workflow expressions)', {
        role: 'route',
        aliases: ['JSONataIf'],
        actionCategory: 'control-flow',
        notes: 'ACE 13 If node: one output terminal per JSONata condition (evaluated in order, first match wins) plus an Else terminal. Translate each JSONata condition to a workflow expression.',
    }),
    data('Terminate', 'terminate', 'Terminate (Succeeded for Commit, Failed for Rollback)', {
        role: 'error',
        actionCategory: 'utility',
        notes: 'ACE 13 Terminate node: stops the message immediately, then commits or rolls back. Without a reply node the input node answers automatically (HTTPInput: 204 on commit, fault with the configured status code on rollback; SOAPInput: SOAP fault 500; CallableInput: empty reply or exception list). Add the matching Response action before Terminate.',
    }),
    data('RouteToLabel', 'switch', 'Switch on routing key, or one workflow per operation', {
        role: 'route',
        actionCategory: 'control-flow',
        notes: 'LocalEnvironment.Destination.RouterList dispatch. For HTTP method/path routing prefer one workflow per operation (Request trigger method + relativePath) behind APIM.',
    }),
    data('Label', 'scope', 'Switch case / dedicated workflow', {
        role: 'route',
        actionCategory: 'control-flow',
        notes: 'Routing target for RouteToLabel; becomes a Switch case or the entry of a per-operation workflow.',
    }),
    data('FlowOrder', 'scope', 'Sequential Scopes (runAfter ordering)', {
        role: 'route',
        actionCategory: 'control-flow',
        notes: 'First then second terminal, strictly ordered. Use Parallel only if the source is order-independent.',
    }),
    data('Publication', 'queue-send', 'Service Bus built-in: Send message to topic', {
        role: 'output',
        aliases: ['MQPublication'],
        family: 'mq',
        actionCategory: 'integration',
        connector: 'serviceBus',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'medium',
        notes: 'IBM MQ built-in connector is queue-based. Map MQ pub/sub topics to Service Bus topics (or keep MQ via a bridge). Preserve topic-string construction.',
    }),

    // ---------------------------------------------------------------------
    // Transformation
    // ---------------------------------------------------------------------
    data('Compute', 'azure-function', 'Workflow expressions / Compose, or .NET local function', {
        role: 'transform',
        connector: 'localFunction',
        gap: true,
        gapCategory: 'custom-code',
        gapSeverity: 'medium',
        notes: 'ESQL module. Small logic -> expressions/Compose/Liquid; complex logic, loops, PASSTHRU or CREATE/PARSE -> .NET 8 local function (InvokeFunction). Honour compute mode (Message/LocalEnvironment/Exception).',
    }),
    data('JavaCompute', 'azure-function', '.NET local function (rewrite Java)', {
        role: 'transform',
        connector: 'localFunction',
        gap: true,
        gapCategory: 'custom-code',
        gapSeverity: 'high',
        notes: 'MbMessageAssembly logic must be rewritten in C# (.NET local function) or hosted as an Azure Function. Source .java is required.',
    }),
    data('DotNetCompute', 'azure-function', '.NET local function (port C#)', {
        role: 'transform',
        aliases: ['.NETCompute', 'NETCompute'],
        connector: 'localFunction',
        gap: true,
        gapCategory: 'custom-code',
        gapSeverity: 'low',
        notes: 'Port the .NET assembly logic into a Logic Apps .NET local function; NbMessage APIs must be replaced.',
    }),
    data('Mapping', 'transform', 'Transform XML (XSLT map in Artifacts/Maps) or Liquid', {
        role: 'transform',
        aliases: ['MSLMapping', 'GraphicalMapping'],
        gap: true,
        gapCategory: 'complex-logic',
        gapSeverity: 'medium',
        notes: 'Graphical (.map / MSL) maps must be re-authored as XSLT 3.0 (Transform XML) or Liquid (JSON). Use Data Mapper where possible.',
    }),
    data('XSLTransform', 'transform', 'Transform XML (reuse XSLT)', {
        role: 'transform',
        aliases: ['XslMqsi', 'XSLTransformation', 'XMLTransformation'],
        notes: 'Reuse the stylesheet in the Logic App Artifacts/Maps folder.',
    }),
    data('JMSMQTransform', 'compose', 'Compose (header/property mapping)', {
        role: 'transform',
        notes: 'JMS message -> MQ message model. Preserve MQRFH2 folder mapping.',
    }),
    data('MQJMSTransform', 'compose', 'Compose (header/property mapping)', {
        role: 'transform',
    }),
    data('JSONataMapping', 'transform', 'Transform JSON to JSON (Liquid) / Compose expressions', {
        role: 'transform',
        gap: true,
        gapCategory: 'complex-logic',
        gapSeverity: 'medium',
        notes: 'ACE 13 JSONata Mapping node: builds a JSON message from the Map Inputs with JSONata expressions and publishes a JSON schema for later nodes. Re-author each JSONata expression as a Liquid template or workflow expressions; keep complex JSONata in a local function. Use the generated schema for Parse JSON.',
    }),

    // ---------------------------------------------------------------------
    // Validation
    // ---------------------------------------------------------------------
    data('Validate', 'validate', 'XML Validation (schema in Artifacts/Schemas) / Parse JSON', {
        role: 'validate',
        notes: 'Preserve the Validate setting (None / Content / Content and Value) and the failure action.',
    }),
    data('Check', 'validate', 'XML Validation / Parse JSON (message template check)', {
        role: 'validate',
        notes: 'Deprecated predecessor of the Validate node (domain/set/type/format check). Validate against the schema and route the failure terminal.',
    }),

    // ---------------------------------------------------------------------
    // Timer
    // ---------------------------------------------------------------------
    data('Scheduler', 'custom', 'Recurrence trigger', {
        role: 'timer',
        family: 'timer',
        trigger: { type: 'timer', category: 'polling' },
        actionCategory: 'utility',
        notes: 'Runs the flow at regular intervals (ACE 12+). Use a Recurrence trigger with the same interval, start time and time zone.',
    }),
    data('TimeoutNotification', 'custom', 'Recurrence trigger', {
        role: 'timer',
        family: 'timer',
        trigger: { type: 'timer', category: 'polling' },
        actionCategory: 'utility',
        notes: 'Automatic mode -> Recurrence trigger. Controlled mode with a durable timeout store needs a scheduler (Service Bus scheduled messages).',
    }),
    data('TimeoutControl', 'delay', 'Service Bus scheduled message / Delay', {
        role: 'timer',
        family: 'timer',
        actionCategory: 'utility',
        gap: true,
        gapCategory: 'unsupported-feature',
        gapSeverity: 'medium',
        notes: 'Persisted timeout requests need a durable scheduler (Service Bus ScheduledEnqueueTimeUtc).',
    }),

    // ---------------------------------------------------------------------
    // Aggregation, collector, sequence
    // ---------------------------------------------------------------------
    data('AggregateControl', 'parallel', 'Parallel branches (scatter)', {
        role: 'aggregation',
        family: 'aggregation',
        actionCategory: 'control-flow',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'high',
        notes: 'Start of a stateful fan-out/fan-in. In-process fan-out -> Parallel branches in a stateful workflow; MQ request/reply fan-out -> correlated receive (Service Bus sessions / MQ correlation id) with timeout.',
    }),
    data('AggregateRequest', 'set-variable', 'Append branch metadata (folder name)', {
        role: 'aggregation',
        family: 'aggregation',
        actionCategory: 'utility',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'high',
        notes: 'Records the branch folder name. Duplicate folder names are legal - never de-duplicate.',
    }),
    data('AggregateReply', 'compose', 'Join parallel results / correlated receive loop', {
        role: 'aggregation',
        family: 'aggregation',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'high',
        notes: 'Preserve aggregate timeout, unknown-message handling, and the Out/Timeout/Unknown/Failure/Catch terminals. Requires stateful workflow.',
    }),
    data('Collector', 'until', 'Until loop over correlated receives', {
        role: 'aggregation',
        family: 'aggregation',
        actionCategory: 'control-flow',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'high',
        notes: 'Quantity/timeout release rules and collection expiry need a durable store (Service Bus sessions or Table storage).',
    }),
    data('GroupScatter', 'foreach', 'For each (fan-out)', {
        role: 'aggregation',
        family: 'aggregation',
        actionCategory: 'control-flow',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('GroupGather', 'compose', 'Join for-each outputs', {
        role: 'aggregation',
        family: 'aggregation',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('GroupComplete', 'compose', 'Compose completion signal', {
        role: 'aggregation',
        family: 'aggregation',
    }),
    data('Sequence', 'increment-variable', 'Increment variable / Service Bus session sequence', {
        role: 'aggregation',
        family: 'aggregation',
        actionCategory: 'utility',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('Resequence', 'custom', 'Service Bus sessions (ordered delivery)', {
        role: 'aggregation',
        family: 'aggregation',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'high',
        notes: 'Out-of-sequence handling and missing-message timeout require a durable resequencer.',
    }),

    // ---------------------------------------------------------------------
    // Callable flows
    // ---------------------------------------------------------------------
    data('CallableInput', 'custom', 'Request trigger (nested workflow)', {
        role: 'callable',
        aliases: ['CallableFlowInput'],
        family: 'callable',
        trigger: { type: 'http', category: 'request-response' },
    }),
    data('CallableReply', 'http-response', 'Response', {
        role: 'reply',
        aliases: ['CallableFlowReply'],
        family: 'callable',
        actionCategory: 'integration',
    }),
    data('CallableFlowInvoke', 'call-workflow', 'Workflow (call nested workflow)', {
        role: 'callable',
        family: 'callable',
        actionCategory: 'workflow',
    }),
    data('CallableFlowAsyncInvoke', 'call-workflow', 'Workflow (async) + correlation', {
        role: 'callable',
        family: 'callable',
        actionCategory: 'workflow',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('CallableFlowAsyncResponse', 'custom', 'Correlated callback workflow', {
        role: 'callable',
        family: 'callable',
        trigger: { type: 'http', category: 'webhook' },
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),

    // ---------------------------------------------------------------------
    // Error handling & security
    // ---------------------------------------------------------------------
    data('TryCatch', 'scope', 'Scope (Try) + Scope runAfter Failed (Catch)', {
        role: 'error',
        actionCategory: 'control-flow',
        notes: 'Try terminal -> Try scope; Catch terminal -> Catch scope with runAfter [Failed, TimedOut].',
    }),
    data('Throw', 'terminate', 'Terminate (Failed) with error code/message', {
        role: 'error',
        actionCategory: 'utility',
    }),
    data('SecurityPEP', 'custom', 'Easy Auth / API Management policy', {
        role: 'security',
        family: 'security',
        gap: true,
        gapCategory: 'unsupported-feature',
        gapSeverity: 'medium',
        notes: 'Move authentication/authorization to App Service Easy Auth or APIM. Assert identity propagation.',
    }),

    // ---------------------------------------------------------------------
    // IBM MQ
    // ---------------------------------------------------------------------
    data('MQInput', 'queue-receive', 'IBM MQ built-in trigger: Receive messages', {
        role: 'input',
        family: 'mq',
        trigger: { type: 'custom', category: 'event' },
        actionCategory: 'integration',
        connector: 'mq',
        notes: 'Logic Apps Standard IBM MQ built-in connector (queues). Preserve transactionality, backout queue/threshold and order. Re-platforming to Service Bus is a separate decision.',
    }),
    data('MQOutput', 'queue-send', 'IBM MQ built-in: Send message', {
        role: 'output',
        family: 'mq',
        actionCategory: 'integration',
        connector: 'mq',
    }),
    data('MQGet', 'queue-receive', 'IBM MQ built-in: Receive message (by correlation id)', {
        role: 'request',
        family: 'mq',
        actionCategory: 'integration',
        connector: 'mq',
    }),
    data('MQReply', 'queue-send', 'IBM MQ built-in: Send message to MQMD ReplyToQ', {
        role: 'reply',
        family: 'mq',
        actionCategory: 'integration',
        connector: 'mq',
        notes: 'Preserve CorrelId/MsgId propagation from the request MQMD.',
    }),
    data('MQHeader', 'compose', 'Compose MQ headers/properties', {
        family: 'mq',
    }),

    // ---------------------------------------------------------------------
    // JMS
    // ---------------------------------------------------------------------
    data('JMSInput', 'queue-receive', 'Service Bus built-in trigger (JMS) or IBM MQ trigger', {
        role: 'input',
        aliases: ['JMSClientInput'],
        family: 'jms',
        trigger: { type: 'service-bus', category: 'event' },
        actionCategory: 'integration',
        connector: 'serviceBus',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'medium',
        notes: 'No generic JMS connector. Use IBM MQ built-in when the JMS provider is MQ, otherwise Service Bus (Premium supports JMS 2.0).',
    }),
    data('JMSOutput', 'queue-send', 'Service Bus built-in: Send message', {
        role: 'output',
        aliases: ['JMSClientOutput'],
        family: 'jms',
        actionCategory: 'integration',
        connector: 'serviceBus',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'medium',
    }),
    data('JMSReply', 'queue-send', 'Service Bus built-in: Send message to ReplyTo', {
        role: 'reply',
        aliases: ['JMSClientReply'],
        family: 'jms',
        actionCategory: 'integration',
        connector: 'serviceBus',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'medium',
    }),
    data('JMSReceive', 'queue-receive', 'Service Bus built-in: Receive message', {
        role: 'request',
        aliases: ['JMSClientReceive'],
        family: 'jms',
        actionCategory: 'integration',
        connector: 'serviceBus',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'medium',
    }),
    data('JMSHeader', 'compose', 'Compose message properties', { family: 'jms' }),

    // ---------------------------------------------------------------------
    // HTTP
    // ---------------------------------------------------------------------
    data('HTTPInput', 'custom', 'Request trigger (When an HTTP request is received)', {
        role: 'input',
        aliases: ['WSInput'],
        family: 'http',
        trigger: { type: 'http', category: 'request-response' },
        actionCategory: 'integration',
        notes: 'A Request trigger has one method + relativePath. Wildcard URL specifiers routed by RouteToLabel usually become one workflow per operation behind API Management.',
    }),
    data('HTTPReply', 'http-response', 'Response', {
        role: 'reply',
        aliases: ['WSReply'],
        family: 'http',
        actionCategory: 'integration',
    }),
    data('HTTPRequest', 'http-call', 'HTTP action', {
        role: 'request',
        aliases: ['WSRequest'],
        family: 'http',
        actionCategory: 'integration',
        notes: 'Preserve timeout, retry, TLS and error-terminal behaviour (Failure/Error terminals -> runAfter Failed).',
    }),
    data('HTTPAsyncRequest', 'http-call', 'HTTP action (async pattern) + correlation', {
        role: 'request',
        family: 'http',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('HTTPAsyncResponse', 'custom', 'Correlated callback / HTTP Webhook', {
        role: 'reply',
        family: 'http',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('HTTPHeader', 'compose', 'Compose HTTP headers', { family: 'http' }),

    // ---------------------------------------------------------------------
    // REST
    // ---------------------------------------------------------------------
    data('RESTRequest', 'http-call', 'HTTP action (or HTTP + Swagger)', {
        role: 'request',
        family: 'rest',
        actionCategory: 'integration',
    }),
    data('RESTAsyncRequest', 'http-call', 'HTTP action (async pattern)', {
        role: 'request',
        family: 'rest',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('RESTAsyncResponse', 'custom', 'Correlated callback / HTTP Webhook', {
        role: 'reply',
        family: 'rest',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'medium',
    }),
    data('AppConnectRESTRequest', 'http-call', 'HTTP action (or Workflow action once migrated)', {
        role: 'request',
        family: 'rest',
        actionCategory: 'integration',
        notes: 'Calls an IBM App Connect (Designer/Dashboard) REST API. Point the HTTP action at the API, or call the migrated Logic Apps workflow directly.',
    }),

    // ---------------------------------------------------------------------
    // SOAP
    // ---------------------------------------------------------------------
    data(
        'SOAPInput',
        'custom',
        'Request trigger (SOAP envelope over HTTP) or APIM SOAP pass-through',
        {
            role: 'input',
            family: 'soap',
            trigger: { type: 'http', category: 'request-response' },
            actionCategory: 'integration',
            notes: 'Preserve WSDL contract, SOAP version, operation dispatch (SOAPAction / body QName) and faults. Consider APIM SOAP pass-through in front of the Request trigger.',
        }
    ),
    data('SOAPReply', 'http-response', 'Response (SOAP envelope / fault)', {
        role: 'reply',
        family: 'soap',
        actionCategory: 'integration',
    }),
    data('SOAPRequest', 'http-call', 'SOAP built-in connector / HTTP action with envelope', {
        role: 'request',
        family: 'soap',
        actionCategory: 'integration',
        connector: 'soap',
        notes: 'Use the SOAP built-in connector (WSDL) or HTTP with an explicit envelope. Distinguish SOAP fault, transport failure and timeout outcomes.',
    }),
    data('SOAPAsyncRequest', 'http-call', 'HTTP action (async) + persisted correlation', {
        role: 'request',
        family: 'soap',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'high',
        notes: 'Persist the correlator before dispatch; do not emulate with a blocking call.',
    }),
    data('SOAPAsyncResponse', 'custom', 'Correlated callback workflow', {
        role: 'reply',
        family: 'soap',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'correlation',
        gapSeverity: 'high',
    }),
    data('SOAPExtract', 'compose', 'Compose with xpath() on the envelope', { family: 'soap' }),
    data('SOAPEnvelope', 'compose', 'Compose SOAP envelope', { family: 'soap' }),

    // ---------------------------------------------------------------------
    // File / managed file transfer
    // ---------------------------------------------------------------------
    data('FileInput', 'file-read', 'File System / Azure Blob / SFTP built-in trigger', {
        role: 'input',
        family: 'file',
        trigger: { type: 'file', category: 'polling' },
        actionCategory: 'integration',
        connector: 'FileSystem',
        notes: 'Preserve file pattern, record detection (whole file / delimited / fixed), archive/backout directories and FTP/SFTP settings.',
    }),
    data('FileOutput', 'file-write', 'File System / Azure Blob / SFTP built-in: Create file', {
        role: 'output',
        family: 'file',
        actionCategory: 'integration',
        connector: 'FileSystem',
        notes: 'Preserve record append/finish-file semantics and file naming.',
    }),
    data('FileRead', 'file-read', 'File System / Azure Blob built-in: Read file', {
        role: 'request',
        family: 'file',
        actionCategory: 'integration',
        connector: 'FileSystem',
    }),
    data('FileExists', 'condition', 'Condition on Get file metadata', {
        role: 'request',
        family: 'file',
        actionCategory: 'control-flow',
        connector: 'FileSystem',
    }),
    data('FileIterator', 'foreach', 'For each record', {
        role: 'request',
        family: 'file',
        actionCategory: 'control-flow',
    }),
    data('FTEInput', 'file-read', 'Agreed managed-file-transfer replacement', {
        role: 'input',
        family: 'file',
        trigger: { type: 'custom', category: 'event' },
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'high',
        notes: 'MQ Managed File Transfer has no Logic Apps connector. Agree a replacement (SFTP/Blob + Event Grid).',
    }),
    data('FTEOutput', 'file-write', 'Agreed managed-file-transfer replacement', {
        role: 'output',
        family: 'file',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'high',
    }),
    data('CDInput', 'file-read', 'Agreed Connect:Direct replacement', {
        role: 'input',
        family: 'file',
        trigger: { type: 'custom', category: 'event' },
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'high',
    }),
    data('CDOutput', 'file-write', 'Agreed Connect:Direct replacement', {
        role: 'output',
        family: 'file',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'high',
    }),

    // ---------------------------------------------------------------------
    // Database
    // ---------------------------------------------------------------------
    data('Database', 'database-execute', 'SQL Server / JDBC / DB2 built-in: Execute query', {
        role: 'database',
        family: 'database',
        actionCategory: 'integration',
        connector: 'sql',
        notes: 'ESQL DATABASE module statements. Choose SQL Server, JDBC or DB2 built-in by DSN engine; keep statements parameterised.',
    }),
    data('DatabaseInput', 'database-query', 'SQL built-in trigger / Recurrence + query', {
        role: 'input',
        family: 'database',
        trigger: { type: 'database', category: 'polling' },
        actionCategory: 'integration',
        connector: 'sql',
        gap: true,
        gapCategory: 'unsupported-feature',
        gapSeverity: 'medium',
        notes: 'Event-table polling. Use the SQL built-in trigger (change tracking) or Recurrence + query + mark-processed.',
    }),
    data('DatabaseRetrieve', 'database-query', 'SQL / JDBC built-in: Execute query (enrich)', {
        role: 'database',
        family: 'database',
        actionCategory: 'integration',
        connector: 'sql',
    }),
    data('DatabaseRoute', 'database-query', 'Execute query + Switch', {
        role: 'database',
        family: 'database',
        actionCategory: 'integration',
        connector: 'sql',
    }),
    data('DataInsert', 'database-execute', 'SQL / JDBC built-in: Insert row', {
        role: 'database',
        aliases: ['DatabaseInsert'],
        family: 'database',
        actionCategory: 'integration',
        connector: 'sql',
    }),
    data('DataUpdate', 'database-execute', 'SQL / JDBC built-in: Update rows', {
        role: 'database',
        aliases: ['DatabaseUpdate'],
        family: 'database',
        actionCategory: 'integration',
        connector: 'sql',
    }),
    data('DataDelete', 'database-execute', 'SQL / JDBC built-in: Delete rows', {
        role: 'database',
        aliases: ['DatabaseDelete'],
        family: 'database',
        actionCategory: 'integration',
        connector: 'sql',
    }),
    data('Warehouse', 'database-execute', 'SQL / JDBC built-in: Insert row', {
        role: 'database',
        family: 'database',
        actionCategory: 'integration',
        connector: 'sql',
    }),
    data(
        'ChangeDataCapture',
        'database-query',
        'SQL built-in trigger (change tracking), or CDC stream -> Event Hubs trigger',
        {
            role: 'input',
            aliases: ['CDC'],
            family: 'database',
            trigger: { type: 'database', category: 'polling' },
            actionCategory: 'integration',
            connector: 'sql',
            gap: true,
            gapCategory: 'unsupported-feature',
            gapSeverity: 'medium',
            notes: 'Change Data Capture node (ACE 12+). SQL Server/Azure SQL: built-in SQL trigger on change tracking. Db2/Oracle: a CDC tool (for example Debezium or IBM Data Replication) streaming to Event Hubs or Kafka, consumed with the Event Hubs / Confluent Kafka trigger. Preserve the captured operations (insert/update/delete) and ordering.',
        }
    ),
    data(
        'LoopBackRequest',
        'database-execute',
        'Data-store connector for the LoopBack data source',
        {
            role: 'database',
            aliases: ['com_ibm_connector_loopback_ComIbmRequest'],
            family: 'database',
            actionCategory: 'integration',
            gap: true,
            gapCategory: 'unsupported-adapter',
            gapSeverity: 'medium',
            notes: 'LoopBack connector request (CRUD on MongoDB, Cloudant, PostgreSQL, MySQL, Oracle, SQL Server, Db2, Redis, ...). Read the LoopBack data source definition (datasources.json / credentials) and use the matching connector: SQL / Oracle / DB2 / JDBC built-in, Cosmos DB built-in, PostgreSQL / MySQL managed, or HTTP to the store API.',
        }
    ),

    // ---------------------------------------------------------------------
    // TCP/IP
    // ---------------------------------------------------------------------
    ...[
        'TCPIPServerInput',
        'TCPIPClientInput',
        'TCPIPServerOutput',
        'TCPIPClientOutput',
        'TCPIPServerReceive',
        'TCPIPClientReceive',
    ].map((name) =>
        data(name, 'custom', 'Custom TCP bridge (Azure Function / Container App)', {
            role: name.endsWith('Input') ? 'input' : name.endsWith('Output') ? 'output' : 'request',
            family: 'tcpip',
            trigger: name.endsWith('Input') ? { type: 'custom', category: 'event' } : undefined,
            actionCategory: 'integration',
            gap: true,
            gapCategory: 'unsupported-adapter',
            gapSeverity: 'high',
            notes: 'Logic Apps has no raw TCP/IP connector. Host a TCP listener/client (Azure Function, Container App) that hands off over HTTP or Service Bus; preserve record framing and connection reuse.',
        })
    ),

    // ---------------------------------------------------------------------
    // Email, Kafka, MQTT
    // ---------------------------------------------------------------------
    data('EmailInput', 'custom', 'Office 365 Outlook / IMAP trigger', {
        role: 'input',
        family: 'email',
        trigger: { type: 'email', category: 'polling' },
        actionCategory: 'integration',
        connector: 'office365',
    }),
    data('EmailOutput', 'email-send', 'SMTP built-in / Office 365 Outlook: Send email', {
        role: 'output',
        family: 'email',
        actionCategory: 'integration',
        connector: 'Smtp',
    }),
    data(
        'KafkaConsumer',
        'queue-receive',
        'Confluent Kafka built-in trigger (or Event Hubs Kafka endpoint)',
        {
            role: 'input',
            aliases: ['com_ibm_connector_kafka_ComIbmEventInput'],
            family: 'kafka',
            trigger: { type: 'kafka', category: 'event' },
            actionCategory: 'integration',
            connector: 'confluentKafka',
            notes: 'Use the Confluent Kafka built-in connector, or the Event Hubs built-in connector when re-platforming to Event Hubs (Kafka-compatible). Preserve consumer group, offset commit and partition ordering.',
        }
    ),
    data('KafkaProducer', 'queue-send', 'Confluent Kafka built-in: Send message (or Event Hubs)', {
        role: 'output',
        aliases: ['com_ibm_connector_kafka_ComIbmOutput'],
        family: 'kafka',
        actionCategory: 'integration',
        connector: 'confluentKafka',
    }),
    data('KafkaRead', 'queue-receive', 'Event Hubs: read by offset (custom)', {
        role: 'request',
        aliases: ['com_ibm_connector_kafka_ComIbmRequest'],
        family: 'kafka',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-feature',
        gapSeverity: 'medium',
        notes: 'Reads one message at a given partition and offset in mid-flow. Logic Apps has no offset read: use a local function or Azure Function with a Kafka / Event Hubs client.',
    }),
    data('MQTTSubscribe', 'queue-receive', 'Event Grid MQTT broker -> Event Grid trigger', {
        role: 'input',
        aliases: ['com_ibm_connector_mqtt_ComIbmEventInput'],
        family: 'mqtt',
        trigger: { type: 'event-grid', category: 'event' },
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'medium',
        notes: 'No MQTT connector. Use the Event Grid MQTT broker and route messages to Event Hubs or Service Bus (built-in triggers), or to an Event Grid subscription. Preserve QoS and retained-message behaviour.',
    }),
    data('MQTTPublish', 'queue-send', 'Event Grid MQTT broker publish (HTTP)', {
        role: 'output',
        aliases: ['com_ibm_connector_mqtt_ComIbmOutput'],
        family: 'mqtt',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'medium',
    }),
    data(
        'AMQPConsumer',
        'queue-receive',
        'Service Bus built-in trigger (AMQP 1.0), or RabbitMQ built-in trigger',
        {
            role: 'input',
            aliases: ['com_ibm_connector_amqp_ComIbmEventInput'],
            family: 'amqp',
            trigger: { type: 'service-bus', category: 'event' },
            actionCategory: 'integration',
            connector: 'serviceBus',
            notes: 'ACE 13 AMQP 1.0 consumer (hostname, port, virtualHost, sourceAddress, durableSubscription). Azure Service Bus speaks AMQP 1.0: map sourceAddress to a queue or topic subscription. If the broker stays, use the RabbitMQ built-in connector for RabbitMQ, or a bridge for other brokers. Preserve acknowledgement mode and durable subscriptions.',
        }
    ),
    data('AMQPProducer', 'queue-send', 'Service Bus built-in: Send message (AMQP 1.0)', {
        role: 'output',
        aliases: ['com_ibm_connector_amqp_ComIbmOutput'],
        family: 'amqp',
        actionCategory: 'integration',
        connector: 'serviceBus',
        notes: 'ACE 13 AMQP 1.0 producer. Map the target address to a Service Bus queue or topic. The RabbitMQ built-in connector only receives, so publishing to a broker that stays needs an AMQP client in a local function.',
    }),

    // ---------------------------------------------------------------------
    // Mainframe & enterprise applications
    // ---------------------------------------------------------------------
    data('CICSRequest', 'custom', 'IBM CICS Program Call built-in connector (HIS metadata)', {
        role: 'request',
        aliases: ['CICSIPICRequest'],
        family: 'mainframe',
        actionCategory: 'integration',
        connector: 'cicsProgramCall',
        notes: 'Generate HIDX metadata from the COMMAREA/channel copybook with HIS Designer; preserve CCSID.',
    }),
    data('IMSRequest', 'custom', 'IBM IMS Program Call built-in connector (HIS metadata)', {
        role: 'request',
        family: 'mainframe',
        actionCategory: 'integration',
        connector: 'imsProgramCall',
    }),
    data('SAPInput', 'custom', 'SAP built-in trigger (IDoc/RFC)', {
        role: 'input',
        family: 'erp',
        trigger: { type: 'custom', category: 'event' },
        actionCategory: 'integration',
        connector: 'sap',
    }),
    data('SAPRequest', 'sap-call', 'SAP built-in: Call BAPI/RFC', {
        role: 'request',
        family: 'erp',
        actionCategory: 'integration',
        connector: 'sap',
    }),
    data('SAPReply', 'custom', 'SAP built-in: Respond to SAP', {
        role: 'reply',
        family: 'erp',
        actionCategory: 'integration',
        connector: 'sap',
    }),
    ...[
        'SiebelInput',
        'SiebelRequest',
        'PeopleSoftInput',
        'PeopleSoftRequest',
        'JDEdwardsInput',
        'JDEdwardsRequest',
    ].map((name) =>
        data(name, 'custom', 'Vendor REST API via HTTP / custom connector', {
            role: name.endsWith('Input') ? 'input' : 'request',
            family: 'erp',
            trigger: name.endsWith('Input') ? { type: 'custom', category: 'event' } : undefined,
            actionCategory: 'integration',
            gap: true,
            gapCategory: 'unsupported-adapter',
            gapSeverity: 'high',
            notes: 'WebSphere Adapter node with no Logic Apps connector. Use the vendor REST/SOAP API through HTTP or a custom connector (Siebel REST API, PeopleSoft Integration Broker REST/SOAP, JD Edwards AIS/Orchestrator REST). Inbound events become a webhook to a Request trigger or polling with Recurrence.',
        })
    ),
    data('CORBARequest', 'custom', 'Bridge service (REST/SOAP facade over IIOP)', {
        role: 'request',
        family: 'erp',
        actionCategory: 'integration',
        gap: true,
        gapCategory: 'unsupported-adapter',
        gapSeverity: 'high',
        notes: 'No IIOP support in Logic Apps. Expose the CORBA operation through a REST/SOAP facade (for example a Java service) and call it with HTTP.',
    }),

    // ---------------------------------------------------------------------
    // Decision services and Salesforce
    // ---------------------------------------------------------------------
    data(
        'ODMRules',
        'custom',
        'HTTP action to ODM Rule Execution Server (REST), or Azure Logic Apps Rules Engine',
        {
            role: 'transform',
            family: 'rules',
            actionCategory: 'integration',
            gap: true,
            gapCategory: 'rules',
            gapSeverity: 'medium',
            notes: 'Runs an IBM ODM ruleset with XML parameters. Keep ODM and call the ruleset REST endpoint (HTDS) with HTTP, or re-author the rules for the Azure Logic Apps Rules Engine (Microsoft Rules Composer) and call them from a local function.',
        }
    ),
    data(
        'DecisionService',
        'custom',
        'HTTP action to ODM Rule Execution Server (REST), or Azure Logic Apps Rules Engine',
        {
            role: 'transform',
            family: 'rules',
            actionCategory: 'integration',
            gap: true,
            gapCategory: 'rules',
            gapSeverity: 'high',
            notes: 'IIB 9/10 business-rules node, removed in ACE 12. Export the rules (ruleset in the BAR) and either deploy them to ODM and call over REST, or re-author them for the Azure Logic Apps Rules Engine.',
        }
    ),
    data('SalesforceRequest', 'salesforce-operation', 'Salesforce connector', {
        role: 'request',
        aliases: ['com_ibm_connector_salesforce_ComIbmRequest'],
        family: 'saas',
        actionCategory: 'integration',
        connector: 'salesforce',
        notes: 'SalesforceRequest (no discovery). Map operation and object (create, retrieve, update, upsert, delete) to the Salesforce connector actions; move the OAuth credentials to the connection.',
    }),

    // ---------------------------------------------------------------------
    // Registry / .NET input
    // ---------------------------------------------------------------------
    data('EndpointLookup', 'compose', 'Workflow parameters / app settings', {
        aliases: ['SRRetrieveITService'],
        notes: 'Service-registry lookups usually collapse to parameters.json. This is a behavioural change - confirm.',
    }),
    data('RegistryLookup', 'compose', 'Workflow parameters / app settings', {
        aliases: ['SRRetrieveEntity'],
    }),
    data('DotNetInput', 'custom', 'Equivalent Logic Apps trigger', {
        role: 'input',
        aliases: ['.NETInput', 'NETInput'],
        family: 'dotnet',
        trigger: { type: 'custom', category: 'event' },
        gap: true,
        gapCategory: 'custom-code',
        gapSeverity: 'medium',
    }),

    // ---------------------------------------------------------------------
    // Nodes removed in ACE 12, plus older removals (MQe, IIB 9 Twineball sample adapter)
    // ---------------------------------------------------------------------
    ...(
        [
            ['PHPCompute'],
            ['MQOptimizedFlow'],
            ['SCAInput'],
            ['SCAReply'],
            ['SCARequest'],
            ['SCAAsyncRequest'],
            ['SCAAsyncResponse'],
            ['RealtimeInput', 'Real-timeInput'],
            ['RealtimeOptimizedFlow', 'Real-timeOptimizedFlow'],
            ['SCADAInput'],
            ['SCADAOutput'],
            ['MQeInput'],
            ['MQeOutput'],
            ['TwineballInput'],
            ['TwineballRequest'],
        ] as const
    ).map(([name, ...aliases]) =>
        data(name, 'custom', 'Re-design required (node not supported in ACE 12+)', {
            role: name.endsWith('Input') ? 'input' : 'unknown',
            ...(aliases.length > 0 ? { aliases } : {}),
            trigger: name.endsWith('Input') ? { type: 'custom', category: 'event' } : undefined,
            gap: true,
            gapCategory: 'unsupported-feature',
            gapSeverity: 'high',
        })
    ),
];

const LOOKUP: ReadonlyMap<string, IIBNodeMapping> = (() => {
    const map = new Map<string, IIBNodeMapping>();
    for (const entry of IIB_NODE_CATALOG) {
        map.set(entry.name.toLowerCase(), entry);
        for (const alias of entry.aliases ?? []) {
            map.set(alias.toLowerCase(), entry);
        }
    }
    return map;
})();

/**
 * Normalize a raw built-in node type (`ComIbmMQInput.msgnode`) to `MQInput`.
 */
export function normalizeNodeType(rawPrefix: string): string {
    return rawPrefix.replace(/\.msgnode$/i, '').replace(/^ComIbm/, '');
}

const DISCOVERY_NOTE =
    'Discovery connector node: the account credential is in the ACE vault and the connection details are in a policy project - move them to the Logic Apps connection and Key Vault. Rebuild the operation, object, filter conditions and limits from the node properties, and the JSONata Map Inputs as workflow expressions or a Liquid map. Validate with the request/response schemas generated by connector discovery.';

const DISCOVERY_MAPPINGS = new Map<string, IIBNodeMapping>();

function discoveryMapping({ connector: c, kind }: IIBDiscoveryMatch): IIBNodeMapping {
    const cacheKey = `${kind}:${c.app}`;
    const cached = DISCOVERY_MAPPINGS.get(cacheKey);
    if (cached) {
        return cached;
    }

    const isInput = kind === 'input';
    const builtIn = c.connector?.startsWith('/serviceProviders/') ?? false;
    const target = c.connector
        ? `${c.logicApps} ${builtIn ? 'built-in' : 'managed'} connector (${c.connector})`
        : '';
    let logicAppsAction: string;
    let gapSeverity: GapSeverity | undefined;
    let reason = '';
    if (!c.connector) {
        logicAppsAction = isInput
            ? `${c.app} webhook -> Request trigger, or Recurrence + HTTP polling of the ${c.app} API`
            : `HTTP action to the ${c.app} REST API (or a custom connector)`;
        gapSeverity = 'medium';
        reason = `No Logic Apps connector for ${c.app}.`;
    } else if (isInput && !c.trigger) {
        logicAppsAction = `Recurrence trigger + ${target} query, or ${c.app} webhook -> Request trigger`;
        gapSeverity = 'medium';
        reason = `The ${c.logicApps} connector has no trigger.`;
    } else {
        logicAppsAction = `${target}: ${isInput ? 'trigger' : 'action'}`;
        if (c.preview) {
            gapSeverity = 'low';
            reason = `${c.logicApps} is a Preview or Independent Publisher connector: confirm operation coverage and support, or call the REST API with HTTP.`;
        }
    }

    const mapping: IIBNodeMapping = {
        name: `${c.app} ${isInput ? 'Input' : 'Request'}`,
        role: isInput ? 'input' : 'request',
        family: 'saas',
        trigger: isInput
            ? { type: c.triggerType ?? 'custom', category: c.triggerType ? 'event' : 'polling' }
            : undefined,
        actionType: c.actionType ?? (c.connector ? 'custom' : 'http-call'),
        actionCategory: 'integration',
        logicAppsAction,
        connector: c.connector,
        gap: gapSeverity !== undefined,
        ...(gapSeverity ? { gapCategory: 'unsupported-adapter' as const, gapSeverity } : {}),
        notes: [reason, c.notes, DISCOVERY_NOTE].filter(Boolean).join(' '),
        discovery: c,
    };
    DISCOVERY_MAPPINGS.set(cacheKey, mapping);
    return mapping;
}

/**
 * Look up the Logic Apps mapping for a normalized node type.
 * Discovery connector nodes resolve through the discovery-connector table; other
 * unknown nodes get a heuristic mapping flagged as a gap.
 */
export function lookupNodeMapping(nodeType: string): IIBNodeMapping {
    const known = LOOKUP.get(nodeType.toLowerCase());
    if (known) {
        return known;
    }

    const discovery = lookupDiscoveryConnector(nodeType);
    if (discovery) {
        return discoveryMapping(discovery);
    }

    const isInput = /Input$/i.test(nodeType);
    return {
        name: nodeType,
        role: isInput ? 'input' : 'unknown',
        family: 'custom',
        trigger: isInput ? { type: 'custom', category: 'event' } : undefined,
        actionType: 'custom',
        actionCategory: 'integration',
        logicAppsAction: 'Manual design required (unrecognized node)',
        gap: true,
        gapCategory: 'unsupported-feature',
        gapSeverity: 'medium',
        notes: 'Node type not in the IIB/ACE catalog (user-defined or plug-in node). Inspect the node implementation.',
    };
}

/**
 * Whether the node type is known to the catalog (including discovery connector nodes).
 */
export function isKnownNodeType(nodeType: string): boolean {
    return LOOKUP.has(nodeType.toLowerCase()) || lookupDiscoveryConnector(nodeType) !== undefined;
}
