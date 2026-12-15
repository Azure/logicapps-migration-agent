---
name: source-to-logic-apps-mapping
description: One-to-one mapping of every IBM App Connect Enterprise (ACE) / IBM Integration Bus (IIB) message flow node, ESQL construct, message domain, policy and platform feature to its Azure Logic Apps Standard equivalent. Includes service provider IDs, operation names, connection parameters, terminal semantics, and documented gaps.
---

# IBM ACE / IIB to Azure Logic Apps Standard — Component Migration Reference

> **One-to-one mapping of every IBM ACE / IIB component to its Azure Logic Apps Standard equivalent.**

---

## Table of Contents

- <a href="#overview">Overview</a>
- <a href="#connector-mappings">Connector Mappings</a>
- <a href="#node-mappings">Node Mappings</a>
    - <a href="#transport-nodes">Transport Nodes</a>
    - <a href="#transformation-nodes">Transformation Nodes</a>
    - <a href="#routing-nodes">Routing Nodes</a>
    - <a href="#aggregation-and-correlation-nodes">Aggregation and Correlation Nodes</a>
    - <a href="#error-handling-and-timer-nodes">Error Handling and Timer Nodes</a>
    - <a href="#flow-composition-nodes">Flow Composition Nodes</a>
    - <a href="#adapter-and-enterprise-nodes">Adapter and Enterprise Nodes</a>
- <a href="#nodes-not-mapped-gaps">Nodes Not Mapped (Gaps)</a>
- <a href="#terminal-semantics">Terminal Semantics</a>
- <a href="#esql-to-logic-apps">ESQL → Logic Apps</a>
- <a href="#message-domains">Message Domains</a>
- <a href="#policies-and-configuration">Policies and Configuration</a>
- <a href="#custom-code-migration">Custom Code Migration</a>
- <a href="#platform-feature-mappings">Platform Feature Mappings</a>
- <a href="#quick-lookup">Quick Lookup: ACE Node → Logic Apps</a>

---

## Overview

Azure Logic Apps Standard provides built-in **service provider connectors** that run in-process within the runtime, replacing IBM ACE transport nodes, compute nodes and integration server features.

### Key Concepts

| Concept           | IBM ACE / IIB                                      | Logic Apps Standard                                   |
| ----------------- | -------------------------------------------------- | ----------------------------------------------------- |
| Deployable unit   | Application / Integration Service / REST API (BAR) | Logic App (Standard) project                          |
| Flow              | Message flow (`.msgflow`, XMI)                     | Workflow definition (`workflow.json`)                 |
| Reusable fragment | Subflow (`.subflow`) / callable flow               | Child workflow (via `InvokeWorkflow`)                 |
| Shared code       | Shared library / static library                    | Shared .NET local functions / shared child workflows  |
| Transport         | Input / Output / Request nodes                     | Service provider triggers and actions                 |
| Message tree      | `Root` (Properties, MQMD, headers, body domain)    | Trigger outputs (`headers`, `body`, `properties`)     |
| Local environment | `LocalEnvironment` / `Environment` trees           | Workflow variables / `Compose` outputs                |
| Wiring            | Terminal → node connections                        | `runAfter` (Succeeded / Failed / Skipped / TimedOut)  |
| Transformation    | ESQL, graphical map, XSLT, JavaCompute             | .NET local function, Data Mapper, XSLT, Liquid        |
| Error handling    | `failure` / `catch` terminals, TryCatch, Throw     | Scope + runAfter Failed, Terminate                    |
| Configuration     | Policies (`.policyxml`), UDPs, `server.conf.yaml`  | `connections.json`, app settings, workflow parameters |
| Credentials       | `mqsisetdbparms` / vault                           | App settings with Key Vault references                |

### When to Use Integration Account

Use an Integration Account only when the target design requires Integration Account-specific capabilities (X12, EDIFACT, AS2, trading partners, agreements, or centrally managed shared B2B artifacts). ACE XSDs, DFDL-converted flat file schemas, XSLT and Liquid templates normally belong in the Logic App `Artifacts/Schemas` and `Artifacts/Maps` folders.

If Integration Account is chosen, use it consistently for the flow's deployable artifacts, plan the app settings `WORKFLOWS_INTEGRATION_ACCOUNT_ID` and `WORKFLOW_INTEGRATION_ACCOUNT_CALLBACK_URL`, deploy it first, and add a follow-on artifact upload task.

---

## Connector Mappings

#### IBM MQ (default for MQ nodes)

|                      | IBM ACE                           | Logic Apps Standard    |
| -------------------- | --------------------------------- | ---------------------- |
| **Nodes**            | MQInput, MQOutput, MQReply, MQGet | **IBM MQ** (built-in)  |
| **Service Provider** | —                                 | `/serviceProviders/mq` |
| **Deployment Scope** | —                                 | Any                    |

| Type    | Operation                      | ACE equivalent                          |
| ------- | ------------------------------ | --------------------------------------- |
| Trigger | `receiveMessage` _(default)_   | MQInput                                 |
| Trigger | `pollMessages`                 | MQInput (batch)                         |
| Trigger | `pollBrowseMessages`           | MQInput with browse                     |
| Action  | `sendMessage` _(default)_      | MQOutput / MQReply (queue = `ReplyToQ`) |
| Action  | `receiveMessage`               | MQGet (destructive)                     |
| Action  | `browseMessage`                | MQGet (browse)                          |
| Action  | `completeMessage`              | Commit of a peek-locked message         |
| Action  | `receiveBatch` / `browseBatch` | MQGet in a loop                         |
| Action  | `moveMessageToDeadLetterQueue` | Backout queue / DLQ behaviour           |

**Connection Parameters:** `QueueManager`, `HostName`, `Port`, `Channel` (required); `UserName`, `Password` (optional). Source: MQEndpoint policy or node `queueManagerName` / `connection` properties.

#### Azure Service Bus (JMS, publication, or MQ re-platform)

| Type    | Operation                               | ACE equivalent                          |
| ------- | --------------------------------------- | --------------------------------------- |
| Trigger | `receiveQueueMessages` _(default)_      | JMSInput (queue), MQInput (re-platform) |
| Trigger | `receiveTopicMessages`                  | JMSInput (topic subscriber)             |
| Action  | `sendMessage` _(default)_               | JMSOutput, JMSReply, Publication        |
| Action  | `sendMessages`                          | JMSOutput in a loop                     |
| Action  | `completeMessage` / `deadLetterMessage` | Commit / backout                        |

**Service Provider:** `/serviceProviders/serviceBus` · **Connection:** `connectionString` or managed identity (`fullyQualifiedNamespace`).

#### File System / FTP / SFTP

| ACE node                             | Logic Apps             | Service provider / operation                               |
| ------------------------------------ | ---------------------- | ---------------------------------------------------------- |
| FileInput (local dir)                | File System trigger    | `/serviceProviders/fileSystem` · `whenFilesAreAdded`       |
| FileInput (`remoteTransferType=FTP`) | FTP trigger            | `/serviceProviders/ftp` · `whenFtpFilesAreAddedOrModified` |
| FileInput (`SFTP`)                   | SFTP trigger           | `/serviceProviders/sftp` · `whenFilesAreAddedOrModified`   |
| FileOutput                           | Create file            | `createFile` (fileSystem / ftp / sftp)                     |
| FileRead                             | Get file content       | `getFileContent`                                           |
| FileExists                           | Get file metadata      | `getFileMetadata`                                          |
| FileIterator                         | List folder + For each | `listFolder`                                               |

**Connection Parameters:** File System — `RootFolder`, `Username`, `Password`; FTP/SFTP — `ServerAddress`, `UserName`, `Password` / `SshPrivateKey`, `PortNumber`. Source: FtpServer policy.

> `FileOutput` "Finish File" terminal semantics (append records until `Finish File`) → accumulate in an array variable, then one `createFile`. Record as a pattern.

#### Database

| ACE target database | Logic Apps connector  | Service provider             | Operations                                                                                                                                         |
| ------------------- | --------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL Server          | SQL Server (built-in) | `/serviceProviders/sql`      | `executeQuery`, `executeStoredProcedure`, `getRows`, `insertRow`, `updateRows`, `deleteRows`; triggers `whenARowIsInserted` / `whenARowIsModified` |
| Db2                 | IBM Db2 (built-in)    | `/serviceProviders/db2`      | `executeQuery`, `executeStoredProcedure`, `getRow`, `insertRow`, `updateRow`, `deleteRow` (no triggers)                                            |
| Oracle              | Oracle Database       | `/serviceProviders/oracledb` | `executeQuery`, `executeStoredProcedure`                                                                                                           |

Datasource name comes from the node `dataSource` property / JDBCProviders or ODBC policy. Credentials from `mqsisetdbparms` → Key Vault-backed app settings.

#### HTTP / REST / SOAP

| ACE node                          | Logic Apps                                           | Notes                                                                             |
| --------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| HTTPInput / REST API operation    | `Request` trigger (`manual`)                         | `relativePath` + `method` from URL specifier / OpenAPI operation                  |
| HTTPReply                         | `Response` action                                    | Status code from `LocalEnvironment.Destination.HTTP.ReplyStatusCode`              |
| HTTPRequest / RESTRequest         | `Http` action                                        | URL from node property or `LocalEnvironment.Destination.HTTP.RequestURL` override |
| SOAPInput                         | `Request` trigger + XML parse of envelope            | Keep WSDL in `Artifacts`; front with APIM for WSDL publishing                     |
| SOAPReply                         | `Response` (`text/xml`, SOAP envelope)               | SOAP faults → `Response` 500 with fault body                                      |
| SOAPRequest                       | `Http` action with SOAP envelope / SOAPAction header | Or SOAP built-in connector (see skill `soap-built-in-connector`)                  |
| SOAPExtract / SOAPEnvelope        | `Compose` with `xpath()` / envelope template         |                                                                                   |
| HTTPHeader / MQHeader / JMSHeader | `Compose` of headers/properties                      | Feed into the next send action                                                    |

#### Email, Kafka, MQTT, SAP

| ACE node                         | Logic Apps                                                                  | Service provider                                                  |
| -------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| EmailOutput                      | SMTP `sendEmail`                                                            | `/serviceProviders/Smtp`                                          |
| EmailInput                       | Office 365 Outlook / IMAP managed connector                                 | managed API                                                       |
| KafkaConsumer                    | Confluent Kafka `ReceiveMessage` trigger (keep Kafka) or Event Hubs trigger | `/serviceProviders/confluentKafka` / `/serviceProviders/eventHub` |
| KafkaProducer                    | Confluent Kafka `SendMessage` or Event Hubs `sendEvent`                     | same as above                                                     |
| MQTTSubscribe / MQTTPublish      | Event Grid (MQTT broker) / Event Grid publish                               | managed / built-in Event Grid                                     |
| SAPInput / SAPRequest / SAPReply | SAP built-in (`callRfc`, `callBapi`, `sendIdoc`, SAP trigger)               | `/serviceProviders/sap`                                           |
| CICSRequest / IMSRequest         | IBM CICS / IBM IMS built-in                                                 | `/serviceProviders/cics` / `/serviceProviders/ims`                |

---

## Node Mappings

### Transport Nodes

| ACE node                                                      | Logic Apps                                                       | Notes                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| MQInput                                                       | IBM MQ `receiveMessage` trigger                                  | `messageDomainProperty` drives the parse step after trigger |
| MQOutput                                                      | IBM MQ `sendMessage`                                             | Destination mode `Destination List` → For each over list    |
| MQReply                                                       | IBM MQ `sendMessage` to `ReplyToQ`, `CorrelId` = request `MsgId` |                                                             |
| MQGet                                                         | IBM MQ `receiveMessage` / `browseMessage` action                 | `noMessage` terminal → condition on empty result            |
| JMSInput / JMSReceive                                         | Service Bus trigger / receive                                    |                                                             |
| JMSOutput / JMSReply                                          | Service Bus `sendMessage`                                        | JMSReplyTo → `ReplyTo`                                      |
| MQJMSTransform / JMSMQTransform                               | `Compose` (header remapping)                                     |                                                             |
| HTTPInput / HTTPReply / HTTPRequest                           | Request / Response / Http                                        | See HTTP section                                            |
| FileInput / FileOutput / FileRead / FileExists / FileIterator | File System / FTP / SFTP                                         | See File section                                            |
| DatabaseInput                                                 | SQL `whenARowIsInserted` / `whenARowIsModified` trigger          | Event-table polling pattern → row trigger                   |
| Database / DatabaseRetrieve / DatabaseRoute                   | SQL / Db2 `executeQuery` (+ `Switch` for DatabaseRoute)          | ESQL in Database node → .NET local function                 |
| Publication / MQPublication                                   | Service Bus `sendMessage` to topic                               | Topic string → topic + subscription filters                 |
| Scheduler / TimeoutNotification (automatic)                   | `Recurrence` trigger                                             |                                                             |

### Transformation Nodes

| ACE node                          | Logic Apps                                                 | Notes                                                                   |
| --------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| Compute (ESQL)                    | **.NET local function** (one per module)                   | Straight-copy ESQL MAY become `Compose`; document it                    |
| JavaCompute                       | **.NET local function** (port Java → C#)                   | Azure Function only if the code needs an unavailable runtime            |
| .NETCompute                       | .NET local function (reuse C#)                             |                                                                         |
| Mapping (graphical `.map`)        | XSLT (`Xslt` action) / Data Mapper                         | Custom ESQL/Java functions inside the map → local function              |
| XSLTransform                      | `Xslt` (Transform XML) with the `.xsl` in `Artifacts/Maps` | Stylesheet selection via LocalEnvironment → dynamic map name expression |
| ResetContentDescriptor            | Parse step: `Parse JSON`, `xml()`, `Flat File Decode`      |                                                                         |
| Validate / Check                  | `XML Validation` / `Parse JSON` with schema                | `failure` terminal → runAfter Failed                                    |
| MQHeader / HTTPHeader / JMSHeader | `Compose`                                                  |                                                                         |
| Passthrough                       | Omit or `Compose` (keep only if it marks a label target)   |                                                                         |

### Routing Nodes

| ACE node                        | Logic Apps                                                          | Notes                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Filter                          | `If` (Condition) on local-function `Result`, or a simple expression | `true` / `false` / `unknown` terminals → true branch / false branch / `Result == null` check          |
| Route                           | `Switch` / chained `If` with `xpath()` tests                        | Distribution mode `First` → Switch; `All` → parallel Ifs                                              |
| RouteToLabel + Label            | `Switch` on the label name                                          | Label set in ESQL `LocalEnvironment.Destination.RouteData` → local-function `Terminal`/label property |
| FlowOrder                       | Sequential actions (`runAfter` first → second)                      | Second branch runs after first even if first fails only if wired so                                   |
| DatabaseRoute                   | `executeQuery` + `Switch`                                           |                                                                                                       |
| EndpointLookup / RegistryLookup | App settings / APIM named values                                    | Gap — WSRR not available                                                                              |

### Aggregation and Correlation Nodes

| ACE node                                   | Logic Apps                                                     | Notes                                                              |
| ------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------ |
| AggregateControl + AggregateRequest        | Parallel branches (or `For_each` with concurrency)             | Same-run fan-out                                                   |
| AggregateReply                             | Join after branches + `Compose` combined result                | Cross-run replies → Service Bus sessions + stateful workflow (gap) |
| GroupScatter / GroupGather / GroupComplete | `For_each` (parallel) + `Append to array variable` + `Compose` | Gap: verify timeout semantics                                      |
| Collector                                  | Service Bus sessions + `Until` loop in a stateful workflow     | Gap — collection expiry and quantity rules                         |
| Sequence                                   | Increment variable / Service Bus sequence number               |                                                                    |
| Resequence                                 | Service Bus sessions (in-order delivery)                       | Gap                                                                |

### Error Handling and Timer Nodes

| ACE node            | Logic Apps                                                          | Notes                                               |
| ------------------- | ------------------------------------------------------------------- | --------------------------------------------------- |
| TryCatch            | `Scope` (try) + `Scope` with runAfter Failed/TimedOut (catch)       |                                                     |
| Throw               | `Terminate` (status `Failed`, code/message)                         |                                                     |
| Trace               | Tracked properties / `Compose`                                      | File/user trace destinations → Application Insights |
| TimeoutControl      | `Delay` / `Delay until` / Service Bus scheduled message             | Repeating timeouts → `Recurrence`                   |
| TimeoutNotification | `Recurrence` trigger (automatic mode) or scheduled message consumer | Gap when controlled by TimeoutControl               |

### Flow Composition Nodes

| ACE construct                           | Logic Apps                                                           |
| --------------------------------------- | -------------------------------------------------------------------- |
| SubflowInstance (`.subflow`)            | `Workflow` action (InvokeWorkflow) or inline Scope                   |
| Input / Output (subflow)                | Child `Request` trigger / `Response` action                          |
| CallableInput / CallableReply           | `Request` trigger / `Response` in a separate workflow                |
| CallableFlowInvoke                      | `Workflow` action (InvokeWorkflow)                                   |
| CallableFlowAsyncInvoke / AsyncResponse | Service Bus hand-off or HTTP async pattern (gap)                     |
| Integration Service (WSDL)              | Request trigger per operation, fronted by APIM                       |
| REST API application (OpenAPI)          | One workflow per operation with Request trigger, or APIM + workflows |

### Adapter and Enterprise Nodes

| ACE node                                             | Logic Apps                        | Notes                               |
| ---------------------------------------------------- | --------------------------------- | ----------------------------------- |
| SAPInput / SAPRequest / SAPReply                     | SAP built-in connector            | Requires on-prem data gateway / NCo |
| CICSRequest / IMSRequest                             | IBM CICS / IBM IMS built-in       | Host Integration Server metadata    |
| SalesforceRequest                                    | Salesforce managed connector      |                                     |
| LoopBackRequest                                      | HTTP / matching managed connector |                                     |
| SiebelRequest / PeopleSoftRequest / JDEdwardsRequest | HTTP / custom connector           | Gap                                 |
| SecurityPEP                                          | Easy Auth / APIM policy           | Gap                                 |

---

## Nodes Not Mapped (Gaps)

Always record these with `migration_planning_storeGaps` / `migration_discovery_storeGaps`:

| ACE node / feature                                         | Reason                                        | Suggested approach                                         |
| ---------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------- |
| TCPIPServer* / TCPIPClient* nodes                          | No raw socket support                         | Azure Relay / custom socket host in a container            |
| FTEInput / FTEOutput, CDInput / CDOutput                   | IBM MQ Managed File Transfer / Connect:Direct | SFTP / Blob landing zone + file trigger                    |
| SCAInput / SCARequest / SCAReply / SCAAsync\*              | SCA withdrawn                                 | HTTP / Service Bus                                         |
| SCADAInput / SCADAOutput, MQOptimizedFlow, real-time nodes | Withdrawn / no equivalent                     | Event Grid MQTT broker / IBM MQ connector                  |
| ChangeDataCapture                                          | No equivalent                                 | SQL CDC + SQL trigger / Event Hubs                         |
| DecisionService / ODMRules                                 | Rules engine                                  | Logic Apps Rules Engine / Azure Function                   |
| CORBARequest                                               | CORBA                                         | Custom bridge                                              |
| HTTPAsyncRequest / Response, SOAPAsync*, RESTAsync*        | Async node pairs                              | HTTP async pattern / HTTP Webhook                          |
| Aggregation / Collector / Resequence across runs           | Cross-run correlation                         | Stateful workflow + Service Bus sessions                   |
| ESQL `SHARED` variables, `PASSTHRU`, `EVAL`                | Runtime caches / dynamic SQL / dynamic code   | Redis / Table Storage; parameterised SQL in local function |
| Unknown / user-defined nodes (`*.msgnode`, custom plugins) | No catalog entry                              | Decompile and port to .NET local function                  |

---

## Terminal Semantics

| Terminal                              | Logic Apps `runAfter` / construct                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `out`                                 | `Succeeded`                                                                                                       |
| `failure`                             | `Failed` (on the node's action)                                                                                   |
| `catch` (input node / TryCatch)       | Scope runAfter `Failed`, `TimedOut`                                                                               |
| `true` / `false` / `unknown` (Filter) | If true branch / else branch / null check                                                                         |
| `noMatch` (Route, DatabaseRoute)      | Switch `default`                                                                                                  |
| `noMessage` (MQGet)                   | Condition on empty receive result                                                                                 |
| `timeout` (HTTPRequest, Aggregate)    | runAfter `TimedOut` / action timeout setting                                                                      |
| `first` / `second` (FlowOrder)        | Sequential actions                                                                                                |
| `out1…outN` / labels                  | Switch cases                                                                                                      |
| Unwired `failure`                     | Exception propagates to the previous catch point → enclosing Scope                                                |
| Unwired `catch` on MQInput            | Backout: retry up to `BackoutThreshold`, then `BOQNAME` → `moveMessageToDeadLetterQueue` or send to backout queue |

---

## ESQL → Logic Apps

ESQL modules MUST be ported to **.NET local functions** (see skill `dotnet-local-functions-logic-apps`). The table below shows how ESQL concepts surface in the function and the workflow.

| ESQL construct                                                                             | Target                                                                                            |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `SET OutputRoot = InputRoot;`                                                              | Start from the input object (or `Compose` for straight copy)                                      |
| `SET OutputRoot.XMLNSC.a.b = …` / `CREATE FIELD`                                           | Build the output object/XML (`XDocument`, POCO, `JsonObject`)                                     |
| `DECLARE x TYPE …` / `SET`                                                                 | C# local variables                                                                                |
| `DECLARE … EXTERNAL` (UDP)                                                                 | App setting → workflow parameter → passed into the function                                       |
| `DECLARE … SHARED`                                                                         | Static/cached config, or Redis / Table Storage (gap)                                              |
| `IF / ELSEIF / CASE / WHILE / LOOP / FOR`                                                  | C# control flow                                                                                   |
| `PROPAGATE TO TERMINAL 'out1'` / `TO LABEL`                                                | Return `Terminal`/`Label` property → workflow `Switch`                                            |
| `PROPAGATE` in a loop (splitting)                                                          | Return an array → workflow `For_each` + send action                                               |
| `RETURN TRUE/FALSE/UNKNOWN` (Filter)                                                       | `{ Result: bool? }` → workflow `If`                                                               |
| `THROW USER EXCEPTION`                                                                     | Throw a C# exception (fails the action) or return error contract → `Terminate`                    |
| `DECLARE … HANDLER FOR SQLSTATE`                                                           | C# `try/catch`                                                                                    |
| `SELECT … FROM Database.schema.table`                                                      | Prefer SQL / Db2 built-in action before/after the function; else ADO.NET in function              |
| `INSERT / UPDATE / DELETE FROM Database.…`                                                 | SQL / Db2 `executeQuery` / `insertRow` / `updateRows`                                             |
| `PASSTHRU(…)` / `EVAL(…)`                                                                  | Parameterised SQL in function — gap (severity high)                                               |
| `CALL proc() EXTERNAL NAME` (stored procedure)                                             | `executeStoredProcedure`                                                                          |
| `CREATE PROCEDURE … LANGUAGE JAVA`                                                         | Port the Java method to C# in the same function project                                           |
| `SELECT … FROM InputRoot.….item[] AS i`                                                    | LINQ over the parsed collection                                                                   |
| `CARDINALITY(…)`                                                                           | `.Count` / `length()`                                                                             |
| `FIELDNAME / FIELDVALUE / FIELDTYPE`                                                       | XML/JSON node APIs                                                                                |
| String functions (`SUBSTRING`, `POSITION`, `TRIM`, `UPPER`, `LOWER`, `REPLACE`, `OVERLAY`) | C# string methods (`substring()`, `indexOf()`, `trim()`, `toUpper()`, `replace()` in expressions) |
| Date/time (`CURRENT_TIMESTAMP`, `CAST(… AS DATE FORMAT …)`, intervals)                     | `DateTime` / `DateTimeOffset`; `utcNow()`, `formatDateTime()` in expressions                      |
| `CAST(… AS INTEGER/DECIMAL/CHARACTER CCSID …)`                                             | `int.Parse` / `decimal.Parse` / `Encoding.GetEncoding(ccsid)`                                     |
| `ASBITSTREAM` / `CREATE … PARSE`                                                           | Serialize / parse with the target domain library                                                  |
| `UUIDASCHAR`                                                                               | `Guid.NewGuid()` / `guid()`                                                                       |
| `COALESCE`                                                                                 | `??` / `coalesce()`                                                                               |
| `Environment.*` / `LocalEnvironment.*`                                                     | Function input/output properties; workflow variables                                              |
| `InputExceptionList`                                                                       | Catch scope: `result('Scope_Main')` error details                                                 |

---

## Message Domains

| ACE domain / parser         | Logic Apps handling                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| XMLNSC / XMLNS / XML        | `xml()` + `xpath()`, `XML Validation`, `Xslt`; XSD in `Artifacts/Schemas`                      |
| JSON                        | `Parse JSON` with schema                                                                       |
| DFDL (fixed / delimited)    | Flat File schema + `Flat File Decode` / `Flat File Encode`; complex DFDL → .NET local function |
| MRM (CWF / TDS / XML)       | Flat File schema conversion or .NET local function — gap (review)                              |
| BLOB                        | Raw `body` / `base64()` / `base64ToString()`                                                   |
| SOAP                        | XML handling of the envelope                                                                   |
| MIME                        | `Http` multipart / local function                                                              |
| DataObject (adapter nodes)  | Connector-native JSON                                                                          |
| IDOC                        | SAP connector IDoc handling                                                                    |
| CCSID / encoding conversion | Local function (`Encoding.GetEncoding`) or connector encoding settings                         |

---

## Policies and Configuration

| ACE policy / config                        | Logic Apps                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| MQEndpoint policy                          | `connections.json` → IBM MQ service provider connection + app settings |
| JDBCProviders / ODBC policy                | SQL / Db2 / Oracle connection + Key Vault-backed connection string     |
| FtpServer / SFTP policy                    | FTP / SFTP connection                                                  |
| HTTPConnector / HTTPSConnector, SSL policy | Request trigger + Easy Auth / APIM; client certs in Key Vault          |
| JMSProviders policy                        | Service Bus connection                                                 |
| SAPConnection policy                       | SAP connection                                                         |
| SMTP / Email policy                        | SMTP connection                                                        |
| UserDefined policy                         | App settings / workflow parameters                                     |
| Workload management policy                 | `host.json` concurrency / trigger `runtimeConfiguration.concurrency`   |
| Activity log / monitoring events           | Application Insights + tracked properties                              |
| `mqsisetdbparms` / vault credentials       | Key Vault references (`@Microsoft.KeyVault(...)`)                      |
| BAR override properties                    | Per-environment `local.settings.json` / app settings                   |
| Node `additionalInstances`                 | Trigger concurrency settings                                           |

---

## Custom Code Migration

| ACE source                                 | Logic Apps target                           | Notes                                        |
| ------------------------------------------ | ------------------------------------------- | -------------------------------------------- |
| ESQL module (Compute / Filter / Database)  | .NET local function                         | One function per module; port routines too   |
| ESQL shared library schemas/routines       | Shared helper class in the function project |                                              |
| JavaCompute class                          | .NET local function                         | Port `MbMessage` tree logic to XML/JSON APIs |
| Java called from ESQL (`LANGUAGE JAVA`)    | .NET local function                         |                                              |
| .NETCompute assembly                       | .NET local function                         | Reuse C# where possible                      |
| Map with custom ESQL/Java functions        | XSLT + local function, or local function    |                                              |
| User-defined node (`.msgnode`, plugin JAR) | .NET local function                         | Decompile first                              |
| Simple string/date manipulation            | Workflow expressions                        | Only when no business logic                  |

---

## Platform Feature Mappings

| IBM ACE feature                              | Logic Apps Standard equivalent                                |
| -------------------------------------------- | ------------------------------------------------------------- |
| Integration node / integration server        | Logic App (Standard) on Workflow Standard plan / ASE / hybrid |
| ACE container (CP4I / OpenShift)             | Logic Apps Standard hybrid deployment or Azure-hosted         |
| BAR file deployment (`mqsideploy`, `ibmint`) | Zip deploy / `az logicapp deployment` / CI/CD                 |
| `server.conf.yaml`                           | `host.json` + app settings                                    |
| Web UI / ACE Dashboard                       | Azure portal run history + Application Insights               |
| Global cache (WebSphere eXtreme Scale)       | Azure Cache for Redis                                         |
| Record and replay                            | Run history resubmit                                          |
| Statistics / accounting                      | Application Insights metrics                                  |
| Integration Toolkit unit tests               | Logic Apps local testing / workflow unit tests                |
| API Connect fronting                         | Azure API Management                                          |

---

## Quick Lookup

| ACE node / construct                    | Logic Apps                            | Service provider ID                              |
| --------------------------------------- | ------------------------------------- | ------------------------------------------------ |
| MQInput                                 | IBM MQ trigger                        | `/serviceProviders/mq`                           |
| MQOutput / MQReply / MQGet              | IBM MQ action                         | `/serviceProviders/mq`                           |
| JMSInput / JMSOutput                    | Service Bus                           | `/serviceProviders/serviceBus`                   |
| HTTPInput / SOAPInput                   | Request trigger                       | (built-in)                                       |
| HTTPReply / SOAPReply                   | Response                              | (built-in)                                       |
| HTTPRequest / RESTRequest / SOAPRequest | Http                                  | (built-in)                                       |
| FileInput / FileOutput                  | File System / FTP / SFTP              | `/serviceProviders/fileSystem`, `ftp`, `sftp`    |
| Database / DatabaseRetrieve             | SQL Server / Db2                      | `/serviceProviders/sql`, `/serviceProviders/db2` |
| EmailOutput                             | SMTP                                  | `/serviceProviders/Smtp`                         |
| KafkaConsumer / KafkaProducer           | Confluent Kafka / Event Hubs          | `/serviceProviders/confluentKafka`, `eventHub`   |
| SAPRequest                              | SAP                                   | `/serviceProviders/sap`                          |
| Compute / JavaCompute                   | .NET local function                   | (InvokeFunction)                                 |
| Mapping / XSLTransform                  | Xslt / Data Mapper                    | (built-in)                                       |
| Filter                                  | If                                    | (built-in)                                       |
| Route / RouteToLabel                    | Switch                                | (built-in)                                       |
| FlowOrder                               | Sequential runAfter                   | (built-in)                                       |
| TryCatch                                | Scope + Scope (runAfter Failed)       | (built-in)                                       |
| Throw                                   | Terminate                             | (built-in)                                       |
| Trace                                   | Tracked properties / Compose          | (built-in)                                       |
| AggregateControl/Request/Reply          | Parallel branches + Compose           | (built-in)                                       |
| SubflowInstance / CallableFlowInvoke    | Workflow (InvokeWorkflow)             | (built-in)                                       |
| TimeoutNotification                     | Recurrence trigger                    | (built-in)                                       |
| Validate                                | XML Validation / Parse JSON           | (built-in)                                       |
| ResetContentDescriptor                  | Parse JSON / xml() / Flat File Decode | (built-in)                                       |

> Always confirm `serviceProviderConfiguration` and `operationId` values against reference workflows (`migration_searchReferenceWorkflows`) before using them.
