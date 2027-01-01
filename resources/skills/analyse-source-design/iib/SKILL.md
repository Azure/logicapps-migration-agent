---
name: analyse-source-design
description: Rules for analysing a single IBM Integration Bus (IIB) / App Connect Enterprise (ACE) flow group's architecture. Covers source reading depth (node graph, terminals, ESQL, maps, policies, BAR overrides), Mermaid diagram rules, message flow and subflow rendering, node mapping priority ladder, and the required multi-step store tool sequence.
---

# Skill: Analysing Flow Architecture (IBM IIB / ACE)

> **Purpose**: Authoritative rules for how an AI agent should analyse a single IIB/ACE flow group, generate an architecture visualization, and store the discovery results. Follow exactly.

---

## 1. Source Reading Depth

- Call `migration_getArtifactDetails` AND `migration_readSourceFile` for EVERY artifact in the group: `.msgflow`, `.subflow`, `.esql`, `.map`, `.xsd`/`.wsdl`/DFDL, `.policyxml`, descriptors, `.java` (JavaCompute), and any BAR override / `server.conf.yaml` / `odbc.ini` evidence.
- `migration_getArtifactDetails` returns an `iib` block with the parsed node graph: `nodes`, `wires` (`from.fromTerminal → to.toTerminal`), `entryPoints` (input nodes with queue/URL/directory config), `esqlRoutines` (node → module), `esqlFiles` (module → resolved `.esql` file), `subflowReferences`, `mapReferences`, `promotedProperties`, `unresolved*` lists, `unreachableNodes` (nodes no wire or label route reaches: they never run), and `gaps`. Use it, but verify against the raw XMI.
- Extract ALL configuration details: input node properties (`queueName`, `URLSpecifier`, `messageDomainProperty`, `transactionMode`, `orderMode`, `backoutQueue`/`backoutThreshold`), `computeExpression` (`esql://routine/<schema>#<Module>.Main`), `computeMode`, `dataSource`, Route filter tables, `labelName`s, aggregate names/timeouts/folders, HTTP/SOAP endpoints and timeouts, file directories/patterns, policy references (`policyUrl`), promoted properties, and EXTERNAL ESQL variables.
- **Wire the terminals, not only the nodes**: record every connection as `sourceNode.terminal → targetNode.terminal`. The `failure`, `catch`, `timeout`, `true`/`false`/`unknown`, `match`/`default`, and per-label routes are business behaviour. An **unwired** `failure` or `catch` terminal means the error propagates (rolls back / backs out) — record that consequence.
- **Expand every subflow**: a subflow node hides its nodes. Read the `.subflow` file and include its nodes in the analysis.
- ZERO HALLUCINATION — every value in the architecture diagram MUST come from source files.
- Record any value you cannot find as `unknown`, with an owner and an open item. Never omit it or infer it.

### 1.1 Inventory Checklist per Node Family (MANDATORY)

Collect these items for every artifact in the group. Each one feeds a decision in `source-to-logic-apps-mapping` (see its "Parity Rules by Node Family" section).

| Family | Collect |
| --- | --- |
| Every flow | Node graph, every terminal connection (and unwired terminals), promoted properties with their `attributeLinks` targets and effective values (§1.2), user-defined properties (`lowerBound`, empty defaults), BAR overrides, broker schema, subflow graph and sink names, unreachable nodes, monitoring events, additional instances, transaction / coordination settings. |
| Email (EmailOutput) | SMTP server and port (node, promoted property or `LocalEnvironment.Destination.Email.SMTPServer`), security identity, To / Cc / Bcc / From / Reply-To / Subject from node properties and `EmailOutputHeader` overrides, node message text (overrides the message body), body content type, attachments (`Destination.Email.Attachment.*`), number of `PROPAGATE` calls that reach the node (one email each). |
| Timer (TimeoutControl / TimeoutNotification / Scheduler) | `uniqueIdentifier` pairs across flows, `operationMode` (automatic / controlled), `requestLocation`, request persistence, transaction mode, the production TimeoutRequest message (Action, StartDate, StartTime in integration-node local time, Interval, Count, IgnoreMissed, AllowOverwrite) and who sends it. |
| Listener inputs (MQ, JMS, HTTP, TCP/IP, file, timer, Kafka, MQTT, AMQP) | Input node type and transport properties, resolved policy (queue manager, channel, destination; Kafka bootstrap servers, consumer group and initial offset; MQTT QoS; AMQP host, virtual host, source address and durable subscription), transaction and acknowledgement mode, persistence and expiry, backout threshold, backout requeue queue and DLQ, instances and order mode, TCP framing, poll schedule, reply destination and correlation. |
| File | Wiring, directory, name / exclusion pattern, record detection (+ length / delimiter / type / skip first record), parsing, success and failure dispositions (`mqsiarchive`, `mqsibackout`, `mqsitransit`, `mqsifailure`), polling and retry, transaction and instances, FTP / SFTP settings, FTE and Connect:Direct settings, LocalEnvironment overrides. |
| Parser / message model | Domain, model artifacts (XSD, DFDL, message set), CCSID and encoding, parser options, validation and failure action, `ASBITSTREAM` / `CREATE ... PARSE` calls, headers used, like vs unlike parser copies, null handling, sample payloads. |
| ESQL | Modules and routines (resolve `esql://routine/<schema>#<Module>.Main` by broker schema + module name across ALL `.esql` files of the schema — file names do not matter, one file can hold several modules), schema-level `DECLARE`s (NAMESPACE, CONSTANT, EXTERNAL) that other files of the same schema use without declaring them, dynamic SQL (`PASSTHRU`, `EVAL`), database schema used, error handlers, shared ESQL libraries and `PATH`, NULL semantics, bitstream casts, `SHARED` and `EXTERNAL` variables, `PROPAGATE` / `RETURN` inventory (§1.5). |
| JavaCompute / .NETCompute | Source (a missing source is a blocker), Out / Alternate / Failure routing, tree API use, instance and static state, classpath / assemblies, Java or .NET version, global cache and JDBC use. |
| Mapping (`.map`) | Map files, submaps and local maps, map overrides (`LocalEnvironment.Mapping.MappingRoutine`), bound models, database lookups / updates (`db:select` / `db:update` / `db:insert` against `msl:db-name('{<policyProject>}:<JDBCProvider>')` and a `.dbm` database model — a JDBC connection separate from ESQL's ODBC DSN), custom functions (`customFunction lang="java"` → static Java method imported with `<import kind="java">`; `lang="esql"` → ESQL function imported with `<import kind="esql" namespace="/<file>.esql">`), sort keys, nested `foreach`, `if` tests, cardinality rules, `validateMaster` on the node. |
| Aggregation / collector / sequence | Wiring of control, request and reply flows, aggregate names (and Aggregation policies they name) and folder names, effective timeout (message `timeoutLocation` → policy → node; 0 = forever), unknown-message timeout, which AggregateReply terminals are wired (unwired `timeout` / `unknown` discard), how backends set `CorrelId` = request `MsgId`, which reply's headers the fan-in module copies, expected reply count, transport metadata, compound reply samples, failure evidence. |
| SOAP | WSDL / XSD artifacts, node properties (mode, transport, operation, SOAP version, actions, MTOM, WS-Security), validation (SOAPInput validates Content and value by default), policies, async correlation (request / response unique identifiers, `UserContext`, which response terminals are wired), integration service `service.descriptor` and generated handler subflows (fault map or empty), sample envelopes and faults. |
| HTTP APIs and routers | `URLSpecifier` (a trailing `*` matches sub-paths), method / path / query dispatch in ESQL (`X-Original-HTTP-Command`, `HTTP.Input.QueryString`, `RouterList` labels), every status code, header and error body the flow produces (router 400 / 404 / 405 + `Allow`, catch-path 500, `ReplyStatusCode`), correlation ids, `ignoreTransportFailures`, OpenAPI / `swagger.json` contract, listener settings in `server.conf.yaml` (HTTP / HTTPS ports, CORS, keystores). |
| TCP/IP | Server and client policies (ports, host, connection pool sizes, record size, expiry, TLS), record detection and delimiter, connection selection (`Destination.TCPIP.Output.Id`), send timeout, which flows sit on each end of the socket. |
| Discovery connector, adapter, decision and LoopBack nodes | Application and connector name (`.msgflow` type `ComIbmApplicationConnectorRequest_<token>` / `ComIbmApplicationConnectorInput_<token>`, `applicationConnectorType`), discovered object and operation, filter conditions and limits, JSONata Map Inputs or Data location, generated request / response schemas, credentials reference (vault / policy), event type for Input nodes, SAP / Siebel / PeopleSoft / JD Edwards adapter settings, ODM ruleset path, LoopBack data source definition. |
| JSONata and ACE 13 routing (JSONata Mapping, If, Terminate, Log / Log4j) | JSONata expressions and Map Inputs, If conditions in order and the Else terminal, Terminate transaction mode (Commit / Rollback) and status code, the reply node that runs before Terminate, log level and message for Log / Log4j. |
| Cross-cutting | Product version, deployed configuration, BAR overrides, security identities, keystores and truststores, reference roots (shared libraries). |

Score complexity with evidence. Shape floors first: one downstream call → low; two or more correlated calls, complex transformation or DFDL, TCP/IP, or non-whole-file / Finish-File / remote-transfer file handling → at least medium; DFDL + financial message parsing + TCP listener + complex routing together → high. Then add points: nodes (1–5 = 1, 6–15 = 2, 16–30 = 4, > 30 = 6), each unmapped node 3, each ESQL Compute 1 (+2 if > 200 lines, +3 for PASSTHRU / dynamic SQL), each Mapping node 2 (+2 for submaps / overrides), each JavaCompute 2, each aggregation 3, DFDL flat / binary 4, custom framing 4, ResetContentDescriptor + ASBITSTREAM 3, each external dependency 1, stored procedures 2, transaction / coordination semantics 3, missing contract 3, missing samples 2, each `PROPAGATE` inside a loop 2, each cross-flow coupling (TimeoutControl ↔ TimeoutNotification pair, file hand-off, queue hand-off) 1, each Collector 3. Bands: 0–6 low, 7–14 medium, 15–25 high, > 25 very high. The final level is the higher of the floor and the band. Unreachable (dead) nodes do not score.

### 1.2 Effective Configuration Resolution (MANDATORY)

The value written on a node in the `.msgflow` XMI is often NOT the value that runs. Resolve every property that drives behaviour (queue names, data sources, directories, file names, URLs, timeouts, SMTP servers, user-defined property values) with this precedence, highest first, and record where each value came from:

1. **Deployed BAR override** (`mqsiapplybaroverride`, override `.properties` files, pipeline values). This is the contract. If it is unknown, record the value as `unknown` with an open item — never guess it.
2. **Subflow-instance attribute**: a promoted subflow property set on the subflow node inside the parent flow (for example `<nodes xmi:type="Backend_Call.subflow:FCMComposite_1" WebServiceURL="https://...">`) overrides the subflow's own default for that instance only.
3. **Flow promoted property**: `<attributeLinks promotedAttribute="Property.P" overriddenNodes="FCMComposite_1_7"><overriddenAttribute href="ComIbmMQInput.msgnode#Property.queueName"/></attributeLinks>` replaces `queueName` of node `FCMComposite_1_7` with the flow property `P` (`<eStructuralFeatures name="P" defaultValueLiteral="..."/>`). One promoted property can override several nodes (space-separated `overriddenNodes`).
4. **Node attribute** in the XMI.
5. **IBM default**: an attribute omitted from the XMI has the documented default (§1.3), never "empty".

Rules:

- `migration_getArtifactDetails` lists `iib.promotedProperties` by **name only** and returns the raw node attributes. Read the raw XMI with `migration_readSourceFile`, find every `attributeLinks` element, and replace each overridden node attribute with the promoted value BEFORE you analyse, group, plan or convert. An overridden node attribute is stale design-time data — typically a developer's test queue or a DEV data source — and MUST NOT appear anywhere in the target. Example: MQInput `queueName="DEV.TEST.QUEUE"` overridden by promoted `RequestQueue=APP.REQUEST.IN` listens on `APP.REQUEST.IN`.
- Flow properties that no `attributeLinks` entry consumes are **user-defined properties (UDPs)**. Code reads them through ESQL `DECLARE <name> EXTERNAL <type> '<default>'` (same name, any `.esql` file of the module's broker schema), JavaCompute `getUserDefinedAttribute("<name>")`, and ESQL or Java functions called from graphical maps. `lowerBound="1"` marks a mandatory UDP. A UDP without `defaultValueLiteral` gets its deployed value only from a BAR override — usually a secret (API key, `Ocp-Apim-Subscription-Key` value, password) → Key Vault.
- Ignore properties named `<name>.internal_npcompiler`: Toolkit compiler metadata, not configuration.
- Record each resolved value in the component `properties` as `{ "value": ..., "source": "bar-override" | "subflow-instance" | "promoted:<P>" | "node" | "ibm-default", "rawNodeValue": ... }`.

### 1.3 IBM Defaults for Omitted Properties

The Toolkit does not serialise a property left at its default. Use these documented defaults (IBM ACE 12/13 node reference) when the attribute is absent:

| Node | Property (XMI attribute) | Default when omitted |
| --- | --- | --- |
| Compute | `computeMode` | `Message`: propagates OutputRoot with the **input** LocalEnvironment and the **input** ExceptionList |
| Compute / Database / Mapping | `transaction` | `Automatic`: the node's database work commits or rolls back with the whole flow |
| Compute | Throw exception on database error / Treat warnings as errors | selected / cleared |
| MQInput | `transactionMode` | `Yes`: read under syncpoint; downstream nodes inherit the transaction |
| MQInput | `messageDomainProperty` | MQRFH2 `mcd` folder values win when present; otherwise BLOB |
| FileInput | `messageDomainProperty` / record detection / action on successful processing | BLOB / Whole File / Delete |
| FileOutput | record definition / action if file exists | Record is Whole File (one file per message) / Replace Existing File |
| Collector dynamic terminal row (`eventHandlerPropertyTable`) | `quantity` / `timeout` | 1 / 0 — with the default quantity a collection completes on its FIRST message |
| Collector | `collectionExpiry` | 0: incomplete collections never expire and the Expire terminal is unused |
| SOAPRequest | `requestTimeout` | 120 seconds |
| SOAPExtract | Remove envelope / `envelopeDestination` / `routeToOperation` | selected / `$LocalEnvironment/SOAP/Envelope` / cleared |
| ResetContentDescriptor | empty `messageDomain` with Reset message domain selected | BLOB |
| Throw | message catalog / message number | IBM default catalog / 3001 |
| EmailOutput | body content type / SMTP port | `text/plain` / 25 |
| TimeoutRequest message fields | `StartDate` / `StartTime` / `Interval` / `Count` / `IgnoreMissed` / `AllowOverwrite` | `TODAY` / `NOW` / 0 / 1 / `TRUE` / `TRUE` |

If a node type or property is not in this table, look up its default in the IBM node reference before stating the behaviour.

### 1.4 Reachability, Dead Code and Obsolescence

- Entry points are: input nodes (MQInput, FileInput, HTTPInput, SOAPInput, TCPIPClientInput / TCPIPServerInput, JMSInput, TimeoutNotification, Scheduler, CallableInput, Kafka / MQTT / AMQP inputs, discovery `<Application> Input`, user-defined input nodes), asynchronous RESPONSE nodes (SOAPAsyncResponse, HTTPAsyncResponse, RESTAsyncResponse, CallableFlowAsyncResponse, SCAAsyncResponse — they have no In terminal and start their own thread when the reply arrives), the subflow `Input` terminal, and Label nodes reached by RouteToLabel or `PROPAGATE TO LABEL`. Everything reachable from them runs; for example an AggregateReply fed only by SOAPAsyncResponse nodes is live.
- `iib.unreachableNodes` lists nodes that nothing reaches. The parser treats EVERY node without an incoming wire (except a Label) as a possible entry, so it never reports a dead chain whose first node is an ordinary node with no incoming wire (for example leftover Mapping nodes) — check such chain heads yourself: a node with no incoming wire that is not an entry point above is dead, and so is everything reached only from it. Record each dead node as a `DEAD_CODE` gap (severity `low`), draw it greyed out (`classDef dead`) or omit it from the diagram, and do NOT map it to a target action. Typical cause: a refactoring that replaced Mapping nodes with Compute nodes but left the old nodes on the canvas.
- A generated handler subflow whose `Input` is wired to nothing (integration services) is NOT dead code: it decides the error reply (no reply → the client's timeout fault). Record it as `UNHANDLED_TERMINAL`.
- Artifacts referenced ONLY by unreachable nodes (maps, ESQL modules, Java classes, schemas) are dead as well. Artifacts referenced by NO node — orphan ESQL modules, maps, JavaCompute classes, flows that nothing deploys or triggers — are listed in a single `DEAD_CODE` gap with their names. Neither kind is converted.
- Commented-out code is not behaviour: a routine reached only from a commented-out `CALL` is dead.
- An output terminal that is not wired discards the message silently (for example a Compute node that returns `TRUE` with `out` unwired). Record the discard; do not invent a target for it. Unwired `failure` and `catch` terminals are different: the error propagates (§1).
- Comments such as "obsolete", "not used", "deprecated" or dated notes ("we believe this code is obsolete") are retirement candidates, not facts. Keep the flow in scope, raise a `CONTRACT_GAP` asking the owner to confirm retirement, and never drop a deployed flow on your own.

### 1.5 Runtime Semantics to Capture per Node (MANDATORY)

Record these facts; each one changes the target design. The rules are in `source-to-logic-apps-mapping`, section "Runtime Semantics That Decide Parity".

- **Compute**: resolved `computeMode` and `transaction` (with defaults); every `PROPAGATE` statement (terminal or label, `DELETE NONE` or default delete, inside which loop and condition); every `RETURN TRUE` / `RETURN FALSE`; which `out`, `out1`…`out4` terminals are wired; every `Environment` path written or read (Environment is shared by the whole flow invocation, including nodes reached by `PROPAGATE` and both FlowOrder branches).
- **Subflow terminals**: an `eflow:FCMSource` / `eflow:FCMSink` node's terminal name is its `translation` `key` (`Input`, `Output`, `Output1`, `Output2`, ...). The parent wires `<subflow>.Output1` to whatever reaches the sink named `Output1`. Map every sink, including fault and failure sinks.
- **Error paths**: what each `failure` / `catch` / `timeout` path does. A path that only traces (Trace node) and ends handles the error: the input message is consumed (MQ commit, file archived) and, for SOAP/HTTP inputs, no reply is sent from that path. On an input node's or TryCatch's catch path the message and LocalEnvironment are the ones that node propagated (downstream changes are lost; Environment keeps its content) — record every catch-path read of a LocalEnvironment value set downstream.
- **Database errors**: each Compute's `throwExceptionOnDatabaseError` (default selected) and every `SQLCODE` / `SQLSTATE` check — with the default, those checks never see an error, which goes to the catch path instead.
- **Monitoring events**: every `monitorEvents` entry (event source and name, `applicationData` XPaths such as `$Root` or `$LocalEnvironment`, correlators, bitstream capture) → `trackedProperties` / Application Insights custom events.
- **Trace nodes**: `destination`, `filePath` and the `pattern` (`${Root}`, `${Environment}`, `${LocalEnvironment}`, `${ExceptionList}` and literal text).
- **Email**: node properties plus every `EmailOutputHeader` and `LocalEnvironment.Destination.Email.*` value set upstream; whether the node's message text is set (it overrides the message body).
- **Cross-flow coupling**: queue, file-directory and Timeout `uniqueIdentifier` hand-offs to other flows, using effective (§1.2) names.

---

## 2. Reference Lookup (MANDATORY)

Before classifying any component's Azure equivalent:

1. Read the skill `source-to-logic-apps-mapping` to look up the exact Logic Apps Standard equivalent for each node type.
2. For EACH connector/node family, use the connector and operation names from that skill as search terms:
    - Call `migration_readReferenceDoc` with `action="search"` and a TARGETED query (e.g. `IBM MQ built-in`, `JDBC built-in`, `Transform XML`).
    - Call `migration_readReferenceDoc` with `action="read"` for the TOP result.
3. Do NOT combine all connectors into one generic search.
4. Do NOT assume any node lacks native support without checking the skill and docs first (IBM MQ, DB2, CICS, IMS, JDBC, SAP, SFTP, SMTP, Confluent Kafka, and Service Bus for JMS / AMQP 1.0 all have Logic Apps Standard built-in connectors).
5. Discovery connector nodes (`<Application> Input` / `<Application> Request`, e.g. Salesforce, ServiceNow, Microsoft SharePoint, Amazon S3) usually have a Logic Apps managed connector: look it up in the "Discovery Connector Nodes" table of `source-to-logic-apps-mapping` before declaring a gap.

---

## 3. Mermaid Architecture Diagram Rules

Generate a `flowchart TB` with subgraphs for: **INPUT NODES (TRIGGERS)**, **POLICIES & CONNECTIONS**, **MESSAGE FLOWS**, **SUBFLOWS**, **ESQL / MAPS**, **OUTBOUND (OUTPUT / REQUEST NODES)**.

### 3.1 Input Node Rules

- Each message flow with an input node (MQ Input, HTTP Input, SOAP Input, File Input, JMS Input, Kafka Consumer, TCP/IP Input, Timeout Notification, Scheduler, Callable Input, AMQP Consumer, MQTT Subscribe, discovery connector `<Application> Input`) gets an entry node in the INPUT subgraph labelled with the queue / URL / directory.
- Pattern: Input node → message flow nodes → output / reply / request nodes.
- Use cylinder shape `[("..")]` for MQ queues, JMS destinations, Kafka and MQTT topics, and AMQP addresses.

### 3.2 Subflow Rules

- A subflow node MUST be drawn as an arrow from the calling node to the subflow subgraph, labelled `"subflow: <name>"`.
- Subflows have NO input node unless they explicitly contain one; they are entered through their `Input` terminal and leave through their `Output` terminal(s).
- REST API operation subflows are entered from the REST API's HTTP Input + routing; SOAP `<operation>_Request_Response` subflows are entered from SOAP Input + RouteToLabel.

### 3.3 Policy and Connection References

| IIB/ACE resource                     | Meaning                                             | Diagram                          |
| ------------------------------------ | --------------------------------------------------- | -------------------------------- |
| `MQEndpoint` policy / queue manager  | MQ connectivity for MQ Input/Output/Get/Reply nodes | Queue manager → queues           |
| ODBC DSN (`dataSource`) / `JDBCProviders` | Database used by Compute / Database nodes      | Flow node → Database             |
| `HTTPConnector` / `HTTPSConnector`   | Listener port / TLS for HTTP and SOAP input         | Inbound → Flow                   |
| `TCPIPClient` / `TCPIPServer`        | TCP connection pools and framing                    | Flow → TCP endpoint              |
| `SecurityProfiles`                   | Authentication / authorization / identity mapping   | Annotate the protected nodes     |
| `UserDefined` / EXTERNAL variables   | Environment configuration (BAR overrides)           | Annotate the nodes that read them |

Show policies and data sources as shared resources referenced by multiple nodes.

### 3.4 Message Flow Internal Detail (MANDATORY)

Do NOT draw a message flow as a single box. Each flow MUST be a subgraph containing its individual nodes as separate diagram nodes:

- Include for each node: node label, node type (e.g. `Compute`, `Mapping`, `RouteToLabel`), and key properties (queue, URL, ESQL module, map name, label name, data source).
- Draw every wired terminal as an arrow labelled with the terminal name (`out`, `failure`, `catch`, `true`, `false`, `match`, `default`, label names, `out1..n`).
- For Route / RouteToLabel / Filter, show every branch and the default/unknown branch.
- For AggregateControl → AggregateRequest → AggregateReply, show the fan-out branches, the aggregate name, and timeout handling.
- For TryCatch, show the `try` and `catch` paths.

### 3.5 Subflow Expansion (MANDATORY)

If any flow embeds a subflow:

1. **Each embedded subflow MUST be expanded** as its own subgraph with full internal nodes — exactly like the parent flow (§3.4). Do NOT render subflows as collapsed leaf nodes.
2. **Read the subflow's source file** using `migration_readSourceFile`.
3. **Connect parent → subflow** with an arrow labelled `"subflow: {name}"`, and subflow `Output` terminal → the parent's next node.
4. **Recurse** through nested subflows.

### 3.6 No Collapsed Invocation Targets

Every embedded subflow must be a fully expanded subgraph unless the subflow is NOT in the flow group's artifact list (shared library not scanned) — label it "External: {name} (not in source)" and record a missing dependency.

### 3.7 Overflow Handling

When the diagram becomes too large (more than ~30 flow/subflow subgraphs or ~200 nodes):
- Split into a parent diagram (flow-level boxes with subflow and queue relationships) + child detail diagrams (full nodes per flow).
- Store the parent diagram via `storeArchitecture`; reference child details in `storeComponents`.

### 3.8 Pre-Store Validation Gates

Before calling `migration_discovery_storeArchitecture` or `migration_discovery_finalize`, verify:

- [ ] ALL embedded subflows are expanded as subgraphs with internal nodes
- [ ] ALL nodes are labelled with label, node type, and key properties
- [ ] ALL wired terminals are drawn and labelled; unwired failure/catch terminals are noted
- [ ] NO collapsed subflow leaf nodes remain (except documented external subflows)
- [ ] EVERY queue, data source, directory, file name, URL and timeout shown is the EFFECTIVE value (§1.2), not a raw node attribute overridden by `attributeLinks`
- [ ] Unreachable nodes and orphan artifacts are excluded from live paths and listed in a `DEAD_CODE` gap (§1.4)

**If any gate fails, do NOT call storeArchitecture or finalize.** Fix the diagram first.

---

## 4. Component Mapping Priority Ladder

> **⚠️ MANDATORY OVERRIDE — READ THIS FIRST:**
> Source custom code — **JavaCompute** classes, **.NET Compute** assemblies, ESQL modules with `PASSTHRU`, loops over the message tree, `CREATE ... PARSE` / `ASBITSTREAM`, external `LANGUAGE JAVA` routines, or more than a few statements — MUST **ALWAYS** map to **.NET local functions** (level 5). Do NOT simplify this code to expressions. If source code exists, the conversion agent MUST translate the real business logic into a .NET local function — never a stub, never an approximation.

For all **other** components, follow this priority for `azureEquivalent`:

1. **Built-in actions / connectors** — Request trigger, Response, HTTP, IBM MQ built-in (`/serviceProviders/mq`), Service Bus, SQL / DB2 / JDBC built-in, File System / SFTP / FTP / Blob, SMTP, IBM CICS / IMS Program Call, SAP, Compose, Parse JSON, Transform XML (Xslt), XML Parse, XML Compose, XML Validation, Flat File Decode/Encode, Condition, Switch, Scope, Terminate, Workflow.
2. **Workflow expressions** — `@concat()`, `@if()`, `@xpath()`, `@coalesce()`, `@formatDateTime()` — for small ESQL Compute/Filter logic (a handful of `SET` statements, simple conditions) when no built-in action exists.
3. **Data Mapper / Liquid / XSLT** — for graphical `.map` conversions (XSLT 3.0 for XML, Liquid for JSON).
4. **Inline Code** — for moderate expression logic.
5. **.NET local functions** — for complex ESQL, JavaCompute, .NET Compute, and custom map functions.
6. **Azure Functions** — ONLY for truly external services or protocol bridges with no connector (e.g. raw TCP/IP).

> **AUTO-APPLY RULE**: Always choose the HIGHEST applicable level without asking. If a built-in connector exists (IBM MQ for MQ nodes, SQL/DB2/JDBC for database access, HTTP for HTTP Request), use it.

> **ESQL PROCESSING RULE**: For every Compute/Filter/Database node, read the referenced ESQL module (`esql://routine/<schema>#<Module>.Main`) in the resolved `.esql` file (`iib.esqlFiles[].esqlFile` from `migration_getArtifactDetails`). Classify the module: simple field assignments → Compose/expressions; database statements → SQL/DB2/JDBC connector actions; complex logic → .NET local function. Always flag ESQL conversions as gaps requiring review.

### Additional Rules

- Every message flow MUST have `azureEquivalent='Logic Apps Standard workflow'` — NEVER `'local function'`.
- Subflows → child workflows invoked via the Workflow action, OR inlined as a Scope when used by a single parent and small.
- `RouteToLabel` dispatch over HTTP method/path → one workflow per operation (Request trigger with `method` + `relativePath`) behind Azure API Management, OR a Switch when the routing key is message content.
- `failure` / `catch` terminals → Scope with `runAfter` `Failed` / `TimedOut`; MQ backout queue semantics → IBM MQ `moveMessageToDeadLetterQueue` or explicit send to the backout queue.
- .NET local function = NATIVE (`isLogicAppsNative=true`); custom built-in connector = NOT native (`isLogicAppsNative=false`).

---

## 5. Required Store Tool Sequence

Store discovery results in THIS order:

1. `migration_discovery_storeMeta` — explanation, summary (with messageFlows, subflows, esqlModules, maps, policies, queues, dataSources, errorHandling arrays), title.
2. `migration_discovery_storeArchitecture` — complete Mermaid diagram string.
3. `migration_discovery_storeComponents` — componentDetails array (id, name, type, description, purpose, connectedTo, properties, azureEquivalent, isLogicAppsNative). Use types such as `Message Flow`, `Subflow`, `Input Node`, `Node`, `ESQL Module`, `Map`, `Policy`, `Schema`.
4. `migration_discovery_storeMessageFlow` — messageFlow array (step, component, componentType, action, messageType, description, pipelineComponents, properties, subscriptionFilter, additionalDetails). `additionalDetails` is MANDATORY and MUST be an object of named fields, never a raw string (e.g. `{ terminal: "failure", esqlModule: "RouteRequest" }`). If there are no extra structured details, send `additionalDetails: {}`.
5. `migration_discovery_storeGaps` — gapAnalysis array (component, componentType, gap, severity, options, recommendation). Start from the parser gaps in each artifact's `iib.gaps` (from `migration_getArtifactDetails`) and add analysis findings. Name the gap type in the `gap` text using this vocabulary: `UNMAPPED_NODE` (no counterpart or decision), `UNHANDLED_TERMINAL` (a terminal or IBM default behaviour not reproduced), `PARTIAL_LOGIC`, `SEMANTIC_DIVERGENCE` (observable behaviour differs), `STATE_NOT_DURABLE` (state needed across messages or restarts), `TRANSACTION_DIVERGENCE` (commit scope or coordination differs), `CONTRACT_GAP` (no authoritative sample / contract), `MISSING_DEPENDENCY`, `SECURITY_FINDING`, `BLOCKER`, `DEAD_CODE` (unreachable nodes, orphan artifacts, commented-out logic — listed, not converted). Severity follows consequences (`critical`, `high`, `medium`, `low`), not effort.
6. `migration_discovery_storePatterns` — migrationPatterns array (pattern, description, complexity, biztalkApproach, logicAppsApproach, components). The `biztalkApproach` field holds the **source platform (IIB/ACE) approach** — the tool schema uses this field name for every platform.
7. `migration_discovery_storeDependencies` — missingDependencies array + summary + allCriticalResolved + counts (see skill `dependency-and-decompilation-analysis`).
8. `migration_discovery_finalize` — assemble all files and open visualization.

Do NOT call `migration_discovery_storeAnalysis` — use the individual tools above.
