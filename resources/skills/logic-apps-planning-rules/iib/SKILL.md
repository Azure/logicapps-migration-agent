---
name: logic-apps-planning-rules
description: Rules for planning the migration of an IBM Integration Bus (IIB) / App Connect Enterprise (ACE) flow group to Azure Logic Apps Standard. Covers workflow split policy (message flows, subflows, RouteToLabel/REST operations), stateful vs stateless, MQ transactionality and backout, ESQL and map conversion, BAR overrides and policies, source coverage requirements, the planning artifact store sequence, and design constraints.
---

# Skill: Logic Apps Planning Rules (IBM IIB / ACE)

> **Purpose**: Authoritative rules for how an AI agent should plan the target Logic Apps Standard architecture for an IIB/ACE migration. Follow exactly.

> **⚠️ DEPENDENCY PREREQUISITE**: Whenever source behavior required to fully implement the workflows exists only in ESQL modules, JavaCompute classes, shared libraries, or compiled JARs/BAR files, you MUST follow skill `dependency-and-decompilation-analysis` BEFORE designing the target architecture. This applies to flows and any workflow-critical logic — ESQL Compute/Filter/Database modules, JavaCompute nodes, graphical maps with custom functions, and shared-library subflows. Do NOT proceed with planning until all relevant dependencies are analysed and their logic is understood.

---

## 1. Workflow Split Policy

- **Every message flow** (`.msgflow`) MUST map to its own Logic Apps workflow.
- **Subflows** (`.subflow`) embedded by more than one flow, or with significant logic, MUST map to a child workflow invoked with the Workflow action (`InvokeWorkflow`). A subflow used by exactly one parent with 2–3 nodes and no branching MAY be inlined as a Scope — document this explicitly.
- **RouteToLabel over HTTP method/path** (one wildcard HTTP Input dispatching to Label nodes): a Request trigger accepts ONE `method` with a `relativePath`, so plan **one workflow per operation** (Request trigger with `method` + `relativePath`) and an Azure API Management API that restores the single base path and the no-route (404/405) behaviour. Use a Switch instead only when the routing key is message content.
- **REST API projects** (operation subflows + Swagger/OpenAPI): one workflow per operation, imported into APIM from the same OpenAPI document.
- **SOAP services** (SOAP Input + generated `<operation>_Request_Response` subflows): one workflow per operation or a dispatcher workflow on SOAPAction/body QName — preserve the WSDL contract and faults; generated Catch/Failure/Timeout handler subflows become the Catch scope of each workflow.
- **Aggregation / request-reply across flows** (AggregateControl/Request/Reply, MQ request/reply between flows): keep fan-out, backend, and fan-in logic as separate workflows connected by queues, or collapse an in-process fan-out into Parallel branches of ONE stateful workflow — document the choice and the correlation/timeout handling.
- You MUST enumerate ALL discovered flows, subflows, and scenarios (happy path + every wired `failure`/`catch`/`timeout`/`default` path) before deciding the workflow split.

---

## 2. Source Coverage Requirement

Build a one-to-one source coverage map: every discovered message flow, subflow, **node** (including nodes inside expanded subflows), ESQL module, and map MUST appear in:

- workflow definitions, OR
- action mappings, OR
- an explicit gap entry.

Unwired `failure`/`catch` terminals must be accounted for (their consequence — rollback/backout/propagation — must be reproduced or documented). Nothing from the source may be silently dropped.
Unreachable nodes (`iib.unreachableNodes`), artifacts referenced only by them, orphan artifacts and commented-out code are NOT converted: list them once in a `DEAD_CODE` gap (they are excluded from the coverage map, but never silently). Flows marked obsolete in comments stay in the plan until the owner confirms retirement.
Give every in-scope construct (node, terminal path, ESQL statement and function use, map transform, JavaCompute path, parser use) a status of `mapped`, `partial` or `unsupported`. The plan is not complete while any construct is unclassified. Each `partial` or `unsupported` construct needs a mitigation and a test in the conversion task plan. Use the coverage checklists in `source-to-logic-apps-mapping` (ESQL construct coverage, parser decisions, JavaCompute and Mapping tables, Parity Rules by Node Family).

---

## 3. Design Constraints

### 3.00 Integration Account Decision Rule

- Explicitly decide during planning whether this flow needs an Integration Account.
- Use an Integration Account only for Integration Account-specific capabilities, especially B2B/EDI scenarios such as X12, EDIFACT, AS2, trading partners, agreements, or centrally managed shared B2B artifacts.
- Do NOT choose Integration Account when Logic Apps Standard artifact folders are sufficient for schemas (XSD), maps (XSLT), and Liquid templates.
- If Integration Account is used, use it consistently for the flow's deployable artifacts. Do NOT split artifacts between Integration Account and Logic App artifact folders for the same flow.
- If Integration Account is used, the plan MUST include a provisioning task that deploys the Integration Account first, then captures the deployed resource ID and callback URL into `local.settings.json` as `WORKFLOWS_INTEGRATION_ACCOUNT_ID` and `WORKFLOW_INTEGRATION_ACCOUNT_CALLBACK_URL`.
- If Integration Account is used, the plan MUST include a follow-on artifact upload task that uploads the required Integration Account artifacts after provisioning succeeds.

### 3.0 Preserve Source Design

> **⚠️ MANDATORY DESIGN PRESERVATION RULE:** Do NOT independently simplify, optimize, refactor, merge, reorder, or redesign the source flow. The target plan MUST preserve the **same source design and execution intent** unless there is a documented platform gap or the user explicitly asks for a redesign.

- Preserve flow boundaries, subflow structure, Route/Filter/RouteToLabel branching (including order and default), FlowOrder sequencing, aggregation fan-out/fan-in, TryCatch decomposition, and terminal wiring as closely as Logic Apps permits.
- Do NOT combine separate nodes into one target step unless the source treated them as one logical unit or a platform limitation requires it.
- Do NOT drop Trace nodes silently — map them to `trackedProperties` (without payloads unless the source logged payloads and policy allows it).
- If any deviation from source design is unavoidable, document it explicitly in action mappings and gaps with the exact reason.

### 3.1 Stateful vs Stateless

- Use **stateful** workflows when the source aggregates, correlates, waits (AggregateReply, Collector, Resequence, TimeoutControl, MQGet by correlation id), or must preserve run history for audit.
- Stateless is acceptable for short synchronous request/response flows with no waits; document the latency evidence.

### 3.2 Transactions, Ordering, and Backout

- IIB MQ input nodes commonly run under syncpoint with coordinated database updates (`transactionMode`, `coordinatedTransaction`, commit count). Logic Apps has **no distributed (XA) transactions**. Plan explicitly: idempotent consumers, single-statement atomic SQL (e.g. `INSERT ... RETURNING`, `MERGE`), or compensation. Record a gap for every coordinated transaction.
- MQ backout (`backoutThreshold`, backout queue): use the IBM MQ built-in `browseMessage` + `completeMessage` pattern (or `moveMessageToDeadLetterQueue`) so failures do not lose messages; do NOT rely on default retry alone.
- Preserve message ordering (`orderMode`) by limiting trigger concurrency (`runtimeConfiguration.concurrency.runs = 1`) or using Service Bus sessions.
- Set `retryPolicy: none` on non-idempotent database writes when the source had no retry.
- File flows: reproduce record detection, End-of-Data handling, archive / backout / failure dispositions and FileOutput staging (Finish File) exactly as the "File, FTP/SFTP and Managed File Transfer" rules of `source-to-logic-apps-mapping` describe; write one action mapping per terminal.

### 3.2b Database Unit of Work (Compute `transaction`)

- Resolve `transaction` on every Compute / Database / Mapping node (omitted = `Automatic`). `Automatic` work commits with the whole flow instance and is rolled back by any later failure; `commit` work is committed when the node completes (unless an exception thrown downstream of its `PROPAGATE` stops it first).
- Plan the target unit of work explicitly: `commit` nodes → one SQL action per statement in source order. `Automatic` statements that must commit or roll back together (for example status resets in one node followed by inserts in a later node, ending with a file write) → one stored procedure, or one local function using `SqlTransaction` across those statements, placed so that a failure of the later steps still rolls them back — or record `TRANSACTION_DIVERGENCE` with a compensation design. Never assume "each SQL action commits" is equivalent.
- ESQL (ODBC DSN) and graphical maps / JavaCompute (JDBC provider) use separate connections; keep their relative order so uncommitted changes are not expected to be visible across them.

### 3.2c PROPAGATE Loops and Shared Environment

- Every `PROPAGATE` inside a loop is a sequential per-item execution of the downstream path. Plan it as `Until` / `Foreach` with `runtimeConfiguration.concurrency.repetitions = 1`; never parallelise it, never replace it with `splitOn` on the trigger (the propagating module runs once per input message, not once per item).
- Put the downstream path's actions inside the loop body, or call a child workflow whose Response returns every Environment value the caller reads after the loop (fault flags, counters, last status) — a child workflow cannot change the caller's variables.
- Record for each loop: the per-iteration message (including what the default `DELETE` removed), the terminal, the stop condition (`LEAVE` on a flag), and the post-loop logic that depends on Environment values set downstream.
- Model `Environment` as workflow variables shared by the whole run, including both FlowOrder scopes and the Catch scopes.

### 3.2d Error Paths That Handle Errors

- A `failure` / `catch` / `timeout` path that only traces or logs and ends HANDLES the error. Plan its Catch scope to log and finish Succeeded, consuming the input (MQ / Service Bus complete, file archived). Do NOT plan `Terminate Failed`, dead-lettering or retries the source did not have.
- For SOAP / HTTP inputs, a handled-error path without a reply node leaves the client waiting until the SOAPInput / HTTPInput timeout. Plan an explicit Response with the same fault (or the platform timeout behaviour) and record the decision.
- FlowOrder → two sequential Scopes over the ORIGINAL input message; the second runs only after the first Succeeded (errors handled inside the first scope count as success).

### 3.2e Timers, Collectors and File Hand-offs

- Controlled TimeoutNotification flows: plan from the production TimeoutRequest message (ask for it). Fixed request → Recurrence trigger with the same start, interval, count and integration-node time zone, and a decision to retire the TimeoutControl flow; dynamic SET / CANCEL → Service Bus scheduled messages with a stored sequence number per identifier.
- Collector: compute the effective batching from per-terminal `quantity` (default 1) and `timeout`. One message per collection → no batching (single-message path). Real batching → Service Bus batch receive on a Recurrence or sessions with a stateful aggregator; plan the `expire` path.
- File hand-offs between flows (one flow writes a directory that another polls) are contracts: keep the same file names, formats and directories (Azure Files / SFTP) unless the user decides to replace the hand-off with a queue. Plan both sides together.

### 3.2f Aggregation, Asynchronous Calls and Socket Hand-offs

- Aggregation: plan from the EFFECTIVE timeout (message `timeoutLocation` → Aggregation policy → node; 0 = wait forever) and the wired AggregateReply terminals. Asynchronous MQ replies → one stateful workflow: send the requests in source order (record each message id), `Until` all replies are received or the timeout expires (correlate on `CorrelId` = request `MsgId`), then build the compound result exactly as the fan-in Compute does (including which reply's `Properties` / `MQMD` it copies). Plan timeout output only if the source wired `timeout`; unwired → no output on timeout and late replies are dropped (record it). Backend flows are part of the plan.
- SOAPAsyncRequest / SOAPAsyncResponse to a backend that answers synchronously → plain HTTP / SOAP calls in the same run (parallel only when the backends are independent — record the decision); an unwired response `fault` terminal means a backend fault never completes the aggregation → with timeout 0 the caller gets the listener's timeout fault. Reproduce it or record the explicit fault decision.
- TCP/IP sockets: plan the bridge-or-queue decision for both ends of the socket together (framing, connection pool, send timeout, at-most-once delivery).

### 3.2g HTTP APIs, Integration Services and Error Contracts

- Router flows (wildcard `URLSpecifier` + RouteToLabel): plan one workflow per operation behind API Management, or one routing workflow, and list every response the source produces per operation: success status and headers (`Location`, `X-Correlation-Id`), router errors (400 / 404 / 405 with `Allow`), module errors, and the catch-path response. Use the OpenAPI document when present.
- Plan error responses from the EFFECTIVE source behaviour, not from the module's intent: with the default `throwExceptionOnDatabaseError`, database failures take the catch path (its response, not the module's `SQLCODE` branch); a malformed body parsed with `CREATE ... PARSE` (on demand) fails during navigation and also takes the catch path; values the catch path reads from LocalEnvironment set downstream are empty. Unhandled exceptions without a catch path reach the client as the listener's timeout fault after `Maximum client wait time`. Each deliberate change (for example an immediate 500, a 400 for invalid JSON, a populated correlation id) is a recorded decision with a test.
- Integration services: one target per WSDL (Request trigger + Switch on the operation, or one workflow per operation behind APIM), WSDL validation (SOAPInput validates by default), and the generated handlers' fault bodies; empty handlers mean "no reply → timeout fault".
- Database statements: return generated keys from the INSERT itself (`RETURNING` / `OUTPUT INSERTED`), pass ESQL `CURRENT_TIMESTAMP` values as node-local parameters, and omit null JSON properties where the source omitted them.

### 3.2a Connector Decisions for Enterprise Node Families

- **Discovery connector nodes** (`<Application> Input` / `<Application> Request`): use the Logic Apps managed connector from the "Discovery Connector Nodes" table of `source-to-logic-apps-mapping`, mapped operation by operation (object + action). Plan a managed API connection in `connections.json` for each application. Input nodes need a connector trigger; when the connector has none, plan Recurrence + query, or a vendor webhook into a Request trigger. Applications whose target is a built-in connector (Microsoft Azure Service Bus, Event Hubs, Blob Storage, Cosmos DB, Azure OpenAI, SAP S/4HANA) use service provider connections instead. A Preview or Independent Publisher connector needs an explicit user decision (connector or HTTP). Applications with no connector use HTTP against the REST API; AWS services need SigV4 signing, so plan a local function with the AWS SDK.
- **SalesforceRequest, SAP, Siebel, PeopleSoft, JD Edwards**: Salesforce and SAP have connectors; Siebel, PeopleSoft and JD Edwards use their REST / SOAP APIs through HTTP or a custom connector (gap).
- **ODMRules / DecisionService**: record the decision with the user: keep IBM ODM and call the ruleset over REST, or re-author the rules for the Azure Logic Apps Rules Engine.
- **Change Data Capture / DatabaseInput**: SQL Server change tracking with the SQL built-in trigger; Db2 / Oracle need a CDC stream to Event Hubs or Kafka. Record the choice and the ordering guarantees.
- **LoopBackRequest**: pick the data-store connector that matches the LoopBack data source.
- **Scheduler / TimeoutNotification**: Recurrence trigger with the same interval, start time and time zone (automatic mode). Controlled mode (paired TimeoutControl) → §3.2e.
- **Log / Log4j / Trace**: `trackedProperties` / Application Insights; never drop silently.
- **Kafka, MQTT, JMS, AMQP**: Confluent Kafka or Event Hubs built-in, Event Grid MQTT broker, Service Bus (or IBM MQ for MQ-based JMS), Service Bus for AMQP 1.0 (the RabbitMQ built-in trigger when a RabbitMQ broker stays; it cannot send). KafkaRead (read by offset) → local function. Keep consumer groups, offsets, durable subscriptions and selectors.
- **If, Terminate, JSONata Mapping (ACE 13)**: If → Switch / Condition with Else as the default case. Terminate → the matching Response first in request-reply flows (HTTP 204 on commit, fault on rollback), then Terminate (`Succeeded` for Commit, `Failed` for Rollback). JSONata → Liquid or workflow expressions; complex JSONata → local function.
- **Removed or unsupported nodes** (Real-time, SCADA, SCA, PHPCompute, MQOptimizedFlow, MQe, CORBA, TCP/IP): an explicit redesign decision with the user, recorded as a gap.

### 3.3 SplitOn over ForEach

When a trigger returns an array (e.g. IBM MQ `pollMessages`, Service Bus batch), use `splitOn` on the trigger instead of wrapping actions in a `For_each` loop. Only use `For_each` if splitOn is not supported.

### 3.4 File System Trigger Semantics

Do NOT add delete/remove/cleanup actions that remove the trigger input file by default, unless the source FileInput explicitly archived/deleted files AND the user confirms that behaviour must be reproduced.

### 3.5 Configuration (BAR Overrides, UDPs, Policies)

- ESQL `EXTERNAL` variables, flow promoted/user-defined properties, and BAR override values → `parameters.json` (workflow parameters) or app settings. The **deployed** value (BAR override) is the contract, not the design-time default — mark unknown deployed values as open items.
- Build an **effective configuration manifest** per flow before designing actions: every promoted property with the node attribute it overrides (`attributeLinks`), every user-defined property (mandatory when `lowerBound="1"`; secret when its default is empty), every data source, queue, directory, URL, SMTP server and timeout with its effective value and source (see `analyse-source-design` §1.2). Plan one app setting per value per environment; secrets (API keys such as `Ocp-Apim-Subscription-Key`, passwords, credential names) → Key Vault references. Never plan a raw node attribute that a promoted property overrides.
- Record the integration node's time zone: ESQL `CURRENT_*` values and TimeoutRequest start times are local time. Plan `convertFromUtc(..., '<zone>')` with a time zone app setting; unknown → open item.
- ACE policies → `connections.json` + app settings (see skill `connections-json-generation-rules` §6). Secrets → Key Vault references.

### 3.5a Parity Policy

- Apply the latent-defect rule of `source-to-logic-apps-mapping` ("Parity policy for latent defects"): reproduce observable behaviour of reachable code — including defects production depends on — and list each defect as a decision (`SEMANTIC_DIVERGENCE` / `CONTRACT_GAP`) with evidence and a proposed fix. Security fixes are applied and recorded as `SECURITY_FINDING`.
- Store every decision the user must take (retire an obsolete flow, keep or fix a defect, re-platform MQ, replace a file hand-off, fixed vs dynamic timer) as a gap with options and a recommendation, so conversion never guesses.

### 3.6 Component Priority Ladder

> **⚠️ MANDATORY OVERRIDE — READ THIS FIRST:**
> JavaCompute classes, .NET Compute assemblies, and complex ESQL (PASSTHRU, loops over the message tree, CREATE/PARSE/ASBITSTREAM, LANGUAGE JAVA routines, large modules) MUST **ALWAYS** map to **.NET local functions**. Translate the real logic from source — never approximate with expressions.

For all **other** components:

1. Built-in actions/connectors (Request/Response, HTTP, IBM MQ built-in, Service Bus, SQL/DB2/JDBC/Oracle built-in, File System/SFTP/FTP/Blob, SMTP, CICS/IMS Program Call, SAP, Compose, Parse JSON, Transform XML/Xslt, XmlParse, XmlCompose, XmlValidation, Flat File Decode/Encode, Condition, Switch, Scope, Terminate, Workflow) → 2. Expressions (small ESQL) → 3. XSLT / Liquid / Data Mapper (graphical maps) → 4. Inline Code → 5. .NET local functions → 6. Azure Functions / container bridges (last resort, e.g. raw TCP/IP).

> **AUTO-APPLY RULE**: Always choose the HIGHEST applicable level without asking the user.

> **ESQL RULE**: Database statements inside ESQL (`INSERT INTO Database.*`, `SELECT ... FROM Database.*`, `PASSTHRU`) become SQL/DB2/JDBC connector actions with parameterised queries; message-tree logic becomes expressions or a local function. Always flag ESQL conversions as gaps requiring review.

---

### 3.7 Local-Function Result Contracts

- Before planning any local function or its consumers, read `dotnet-local-functions-logic-apps` section 10. Its signature rules apply during planning, not only code generation.
- Every local function MUST return `Task<T>` where `T` is a class with public get/set properties. Do NOT plan raw `Task<bool>`, `Task<string>`, or other scalar results.
- When source code returns a scalar, preserve that value in a named result property and update every consumer to select that property. For example, return `Task<RouteResult>` with `public string Label { get; set; }` and branch on `@body('Route_request')?['Label']`.
- Record each function name, result class, property names/types, and consumer expressions in the relevant action-mapping notes. Reuse an existing compatible result contract when available; do not rename properties independently in producer and consumer tasks.
- Passing the whole result body is valid only when the consumer expects the complete object. Check Boolean/string assignments, conditions, workflow outputs, and parameters passed to other functions against the planned property types.
- Reconcile all producer/consumer contracts before storing workflow definitions and finalizing the plan.

## 4. Reference Lookup (MANDATORY)

Before generating any workflow definition:

1. Read the skill `source-to-logic-apps-mapping` to look up the exact Logic Apps Standard equivalent for every IIB/ACE node.
2. Call `migration_searchReferenceWorkflows` and `migration_readReferenceWorkflow` to find real reference examples (e.g. queries `mq`, `jdbc`, `db2`, `sftp`, `xslt`, `request response`).
3. Use the operation names from the mapping skill as search terms.
4. Copy exact `serviceProviderConfiguration` and `operationId` values from references — do NOT invent these.
5. If the first search returns no relevant results, RETRY 2-4 more times with different word combinations.
6. Also call `migration_readReferenceDoc` to verify connector capabilities.

---

## 5. Required Planning Store Sequence

Store planning results in THIS order:

1. `migration_planning_storeMeta` — flowId, flowName, explanation, summary.
2. `migration_planning_storeArchitecture` — flowId and Mermaid `flowchart TB` diagram.
3. `migration_planning_storeWorkflowDefinition` — call once PER workflow. Each call MUST include `flowId`, `name`, `workflowDefinition` (with `definition.triggers`, `definition.actions` with `runAfter`, `type` for each action), and a `mermaid` field with a `flowchart TB` diagram. The mermaid field is ENFORCED and will be rejected if missing when multiple workflows exist.
4. `migration_planning_storeAzureComponents` — flowId and components array (include APIM, Key Vault, queue manager connectivity, databases as applicable).
5. `migration_planning_storeActionMappings` — flowId and mappings array (source node → target action for each node, including nodes inside subflows; include `workflowName` when multiple workflows exist).
6. `migration_planning_storeGaps` — flowId and gaps array (empty if none).
7. `migration_planning_storePatterns` — flowId and patterns array (empty if none).
8. `migration_planning_storeArtifactDispositions` — flowId and dispositions array. ONLY include artifacts that need conversion or upload: ESQL modules (`.esql` → expressions / local function), graphical maps (`.map` → XSLT/Liquid), XSD/WSDL/DFDL schemas, JavaCompute code (`.java` → local function), OpenAPI documents (→ APIM), certificates. Do NOT include `.msgflow`/`.subflow` files or descriptors. Each entry needs: artifactName, artifactType, conversionRequired, uploadDestination (integration-account / logic-app-artifact-folder / azure-function / not-applicable), uploadNotes (REQUIRED). When conversionRequired=true, also include conversionFrom, conversionTo, conversionNotes. If the plan uses Integration Account, artifact dispositions must consistently use `integration-account`.
9. `migration_planning_finalize` — flowId to validate and display the plan.
