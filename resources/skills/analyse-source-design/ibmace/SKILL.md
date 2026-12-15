---
name: analyse-source-design
description: Rules for analysing a single IBM App Connect Enterprise (ACE) / IBM Integration Bus (IIB) flow group's architecture. Covers message flow, subflow, ESQL and map reading depth, node terminal and error-handling semantics, Mermaid diagram rules, node mapping priority ladder, and the required multi-step store tool sequence.
---

# Skill: Analysing Flow Architecture

> **Purpose**: Authoritative rules for how an AI agent should analyse a single IBM ACE / IIB flow group, generate an architecture visualization, and store the discovery results. Follow exactly.

---

## 1. Source Reading Depth

- Call `migration_getArtifactDetails` AND `migration_readSourceFile` for EVERY artifact in the group — message flows, subflows, ESQL modules, maps, policies, schemas, Java.
- From each **message flow / subflow** (`.msgflow` / `.subflow` XMI) extract:
    - Every node: XMI class (e.g. `ComIbmMQInput.msgnode:FCMComposite_1`), node type, `translation` label, and all node properties (queue names, `URLSpecifier`, `computeExpression`, `filterExpression`, `dataSource`, `transactionMode`, `messageDomainProperty`, `validateMaster`, parser options).
    - Every connection: source node + `sourceTerminalName` → target node + `targetTerminalName` (`out`, `out1`…, `failure`, `catch`, `timeout`, `true`, `false`, `unknown`, `noMatch`, named Label/RouteToLabel terminals).
    - Every promoted flow property (`<propertyDescriptor>` / `configurableProperty`) and its default value.
    - Every `SubflowInstance` and the subflow file it references.
- From each **ESQL module** extract: `BROKER SCHEMA`, `PATH`, module type (COMPUTE / FILTER / DATABASE), every `FUNCTION` / `PROCEDURE`, `EXTERNAL` and `SHARED` declarations, `DECLARE … HANDLER` blocks, `THROW` / `RESIGNAL`, `PROPAGATE TO TERMINAL` / `PROPAGATE TO LABEL`, database statements (`SELECT`, `INSERT`, `UPDATE`, `DELETE`, `PASSTHRU`, `CALL` to stored procedures), `LANGUAGE JAVA` procedures, `EVAL`, and Environment / LocalEnvironment usage (including `Destination` overrides).
- From each **graphical map** (`.map`) extract: inputs, outputs, `move`, `assign`, `foreach`, `if`/`else`, `join`, `group`, `submap`, `customFunction` (ESQL / Java / XPath), and database lookups. Read XPath `<expression>` / `<code lang="xpath">` bodies, casts, standard `<function ref="fn:…">` calls and their parameters. A transform count is not an implementation. Preserve namespace bindings, numeric types and rounding, repeated records, and header/body mappings. The map's `generation` engine (for example `xquery`) does not imply the source contains a standalone XQuery script or custom Java.
- From each **policy** (`.policyxml`) extract: policy type (MQEndpoint, JDBCProviders, HTTPConnector, SMTP, SFTP, Kafka, JMSProviders, UserDefined, …) and connection properties. Record credential **references** (security identities / vault keys) — NEVER copy credential values.
- ZERO HALLUCINATION — every value in the architecture diagram MUST come from source files.

### 1.1 Patterns to check in generated SOAP, MQ, and TCP/IP flows

- **Generated SOAP services:** Inspect `service.descriptor`, the WSDL, and flows and subflows under `gen/`. Match each operation to its `RouteToLabel`/`Label` branch and request/response subflow. These label transfers can be implicit in XMI; a parser-generated `runAfter` is not a complete routing model. Preserve named `Input`/`Output` terminals and distinguish alternative branches that share a `SOAPReply` from branches that must all finish. Check which catch, failure and timeout handlers are actually wired; the presence of a generated handler file alone does not establish a path.
- **Asynchronous SOAP and MQ aggregation:** Trace fan-out and fan-in as a pair even when the reply enters through a separate SOAP async response node or MQ input and has no direct wire from the request. Record SOAP request/response correlators, the MQ message/correlation IDs and queue hand-offs, the actual `aggregateName`, reply folder names, timeout and unsolicited reply settings, and any ESQL that reads an aggregate reply tree. Do not model independently arriving replies as a single in-run parallel join without evidence.
- **TCP/IP client and server:** Resolve `connectionDetails` before choosing a target. `{PolicyProject}:PolicyName` is a policy reference, not a network address. Preserve client/server roles (a flow can start with `HTTPInput` and still write to a TCP/IP server connection), delimiter or record framing, applicable connection-pool settings, encoding, and failure paths. A raw socket transport still needs an explicit integration gap and a relay design.

---

## 2. Reference Lookup (MANDATORY)

Before classifying any node's Azure equivalent:

1. Read the skill `source-to-logic-apps-mapping` to look up the exact Logic Apps Standard equivalent for the node type.
2. For EACH node type / transport / technology, use the connector name and operation names from that skill as search terms:
    - Call `migration_readReferenceDoc` with `action="search"` and a TARGETED query (e.g. `"IBM MQ built-in connector receive message"`).
    - Call `migration_readReferenceDoc` with `action="read"` for the TOP result.
3. Do NOT combine all node types into one generic search.
4. Do NOT assume any node lacks native support without checking the skill and docs first. In particular, IBM MQ has a **built-in** Logic Apps Standard connector — do not default MQ to Service Bus unless the plan explicitly re-platforms messaging.

---

## 3. Terminal and Error-Handling Semantics (MANDATORY)

IBM ACE error handling is defined by **terminal wiring**, not by explicit try/catch blocks. You MUST state the runtime consequence of each wired AND unwired terminal on input nodes and on any node with a Failure terminal.

### 3.1 Nodes without a Failure terminal

`AggregateControl`, `AggregateRequest`, `Input`, `Label`, `Output`, `Passthrough`, `Publication`, `Trace`, `TryCatch`.

### 3.2 Nodes with a Catch terminal

Input nodes: `FileInput`, `HTTPInput`, `JMSInput`, `MQInput`, `PeopleSoftInput`, `SAPInput`, `SCAInput`, `SiebelInput`, `SOAPInput`, `TCPIPClientInput`, `TCPIPServerInput`. Response nodes: `SCAAsyncResponse`, `SOAPAsyncResponse`. Routing nodes: `AggregateReply`, `Collector`, `Resequence`. Construction: `TryCatch`. Timer: `TimeoutNotification`.

### 3.3 Behaviour of wired / unwired terminals

| Situation                                   | Runtime behaviour to document                                                                                                      |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Failure` not connected                     | Exception is thrown back up the flow; in-flight message changes are reversed; the transaction may roll back                        |
| `Catch` connected on the input node         | The catch flow owns ALL downstream exceptions. No rollback unless the catch flow itself throws — rollback must be coded explicitly |
| `Catch` not connected, `Failure` connected  | The failure flow starts immediately when the exception occurs                                                                      |
| `MQInput` with no `Failure` path            | Message is backed out to the input queue's backout queue (`BOTHRESH`/`BOQNAME`), else the queue manager dead-letter queue          |
| `HTTPInput` with `Catch` unconnected        | Does NOT propagate downstream exceptions to `Failure`; an HTTP error reply is returned                                             |
| Parsing exception                           | Goes straight to `Failure`. If unconnected, the message is backed out until the backout threshold is exceeded                      |
| Security exception (input node/SecurityPEP) | Message is NOT propagated; it is backed out or an error is returned                                                                |

When a message reaches `Failure` or `Catch`, ACE builds a new **ExceptionList** tree. Record which nodes read `InputExceptionList` (typically ESQL in an error-handler subflow).

### 3.4 Transaction properties to capture

| Property                                       | Why it matters                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `transactionMode` on MQInput / JMSInput        | Determines at-least-once vs at-most-once and backout behaviour                      |
| `Transaction` (Automatic / Commit) on DB nodes | Automatic commits/rolls back with the flow; Commit commits when the node terminates |
| `Treat warnings as errors`                     | Changes which database conditions raise exceptions                                  |
| `Throw exception on database error`            | Changes whether the flow fails or continues                                         |
| Coordinated transaction (flow-level)           | The whole flow runs in one XA transaction started by the input node                 |

A Database / Compute node recorded without its transaction setting is incomplete.

---

## 4. Mermaid Architecture Diagram Rules

Generate a `flowchart TB` with subgraphs for: **INPUT NODES (TRIGGERS)**, **POLICIES / SHARED CONFIG**, **MESSAGE FLOWS**, **SUBFLOWS**, **ESQL / MAPS**, **OUTBOUND ENDPOINTS**.

### 4.1 Input Node Rules

- Each message flow's input node (MQInput, HTTPInput, SOAPInput, FileInput, JMSInput, TimeoutNotification, KafkaConsumer, DatabaseInput, CallableInput, …) gets an entry point node in the INPUT NODES subgraph with its queue / URL / directory.
- Pattern: Input → Flow nodes → Output/Reply nodes → External endpoints.
- Use cylinder shape `[("..")]` for queues, topics and databases.

### 4.2 Flow Internal Detail (MANDATORY)

Do NOT draw a message flow as a single box. Each flow MUST be a subgraph containing every node as a separate Mermaid node:

- Label each node with: `translation` label, node type, and key properties (queue, URL, ESQL module, map name, data source).
- Draw every connection. **Label every arrow with its terminal name** (`out`, `failure`, `catch`, `true`, `false`, `timeout`, `noMatch`, label name, `out1`…).
- Use dashed arrows `-.->` for `failure` and `catch` paths so error routing is visually distinct.
- For `Filter` nodes, show the `true` / `false` / `unknown` / `failure` branches.
- For `RouteToLabel` / `Label` and `Route` nodes, show every label/filter-table branch.
- For `FlowOrder`, show `first` and `second` branches in order.
- For `AggregateControl` → `AggregateRequest` → `AggregateReply`, show fan-out and the fan-in.
- For a Compute node that uses `PROPAGATE TO TERMINAL`, show each terminal it propagates to.

### 4.3 Subflow Expansion (MANDATORY)

If any flow contains a `SubflowInstance`:

1. **Each subflow MUST be expanded** as its own subgraph with all internal nodes — exactly like the parent flow (§4.2). Do NOT render subflows as collapsed leaf nodes.
2. **Read the subflow source file** using `migration_readSourceFile`.
3. **Connect parent → subflow** via the subflow's `Input` / `Output` nodes, with the arrow labeled `"subflow: {SubflowName}"`. Map parent terminals to the subflow's named `Input`/`Output` nodes.
4. **Recurse**: if the subflow itself contains further `SubflowInstance` nodes, expand those too.

### 4.4 No Collapsed Invocation Targets

Leaf nodes like `SubflowInstance_1` or `CallableFlowInvoke_1` are NOT acceptable final output. Every embedded subflow and every callable flow in the group must be expanded unless the target is NOT in the flow group's artifact list — then label it `"External: {name} (not in group)"`.

### 4.5 Overflow Handling

When the diagram becomes too large (more than ~30 flow/subflow subgraphs or ~200 node boxes):

- Split into a parent diagram + child detail diagrams.
- The parent diagram shows flow-level boxes with subflow / callable / queue hand-off relationships.
- Each child detail diagram shows the full internal nodes for one flow.
- Store the parent diagram via `storeArchitecture`; reference child details in `storeComponents`.

### 4.6 Pre-Store Validation Gates

Before calling `migration_discovery_storeArchitecture` or `migration_discovery_finalize`, verify:

- [ ] ALL subflows used in the group are expanded as subgraphs with internal nodes
- [ ] ALL nodes are labeled with label, type and key properties
- [ ] ALL connections are drawn and labeled with their terminal names
- [ ] ALL `failure` / `catch` paths are drawn (and unwired ones documented in components/gaps)
- [ ] NO collapsed invocation targets remain

**If any gate fails, do NOT call storeArchitecture or finalize.** Fix the diagram first.

---

## 5. Component Mapping Priority Ladder

> **⚠️ MANDATORY OVERRIDE — READ THIS FIRST:**
> Source custom code — **ESQL** in Compute / Filter / Database nodes, **JavaCompute** classes, ESQL `LANGUAGE JAVA` procedures, graphical map **custom functions**, **user-defined nodes**, and **.NET Compute** assemblies — MUST **ALWAYS** map to **.NET local functions** (level 5) when it contains business logic. Do NOT simplify custom code to expressions, inline code, or any other level. If source code exists, the conversion agent MUST translate the real business logic into a .NET local function — never a stub, never an expression approximation.
>
> **Narrow exception**: a Compute node whose ESQL is ONLY a straight copy (`SET OutputRoot = InputRoot;` plus static header/property sets) MAY map to `Compose`. A Filter node whose ESQL is a single boolean expression on message fields MAY map to a `Condition`. Document every use of this exception in the component's description.

For all **other** (non-custom-code) nodes, follow this priority for `azureEquivalent`:

1. **Built-in actions** — IBM MQ (built-in), HTTP trigger/action, Response, Compose, Parse JSON, Select, Transform XML (Xslt), XML Parse (XmlParse), XML Compose (XmlCompose), Validate XML (XmlValidation), Flat File Decode/Encode, Service Bus, SQL Server, DB2, File System, FTP/SFTP, SMTP, SAP, Kafka.
2. **Workflow expressions** — `@concat()`, `@if()`, `@body()`, `@items()` — ONLY when no built-in action exists.
3. **Data Mapper / Liquid / XSLT** — for graphical maps (`.map`) and XSLTransform nodes without custom functions.
4. **Inline Code** — for moderate logic that can be expressed in a small JavaScript snippet.
5. **.NET local functions** — for ESQL, JavaCompute, map custom functions, and DFDL/MRM parsing that cannot use Flat File Decode.
6. **Azure Functions** — ONLY for truly external services (last resort).

> **AUTO-APPLY RULE**: Always choose the HIGHEST applicable level without asking. If a built-in action exists (e.g. IBM MQ built-in for MQOutput, SQL connector for a Database node's simple `INSERT`, HTTP action for HTTPRequest), use it — do NOT fall back to expressions or ask the user.

> **ESQL / MAP PROCESSING RULE**: Always flag ESQL modules, JavaCompute classes, and maps with custom functions as gaps requiring review. Flag `PASSTHRU`, `EVAL`, `SHARED` variables, `PROPAGATE` to multiple terminals, `LANGUAGE JAVA` procedures, and `Environment` / `LocalEnvironment.Destination` overrides explicitly — each has no one-to-one Logic Apps construct.

### Additional Rules

- Every message flow MUST have `azureEquivalent='Logic Apps Standard workflow'` — NEVER `'local function'`.
- Subflows → child workflows invoked via the Workflow action type, OR inlined into the parent workflow if simple enough (≤3 nodes, no branching, no error terminals). Error-handler subflows wired to `catch` / `failure` terminals → a `Scope` + `runAfter: Failed/TimedOut` block.
- Policies → `connections.json` service-provider connections + app settings; never hard-coded values.
- .NET local function = NATIVE (`isLogicAppsNative=true`); custom built-in connector = NOT native (`isLogicAppsNative=false`).
- Nodes withdrawn in ACE 11/12 (SCA*, Real-time*, SCADA*, MQOptimizedFlow) and nodes with no Logic Apps equivalent (TCPIP*, CICS, IMS, PeopleSoft/Siebel/JDEdwards adapters) MUST be recorded as gaps with `severity="high"` or `"critical"` — never silently mapped.

---

## 6. Required Store Tool Sequence

Store discovery results in THIS order:

1. `migration_discovery_storeMeta` — explanation, summary (with messageFlows, subflows, esqlModules, maps, policies, inputNodes, outputNodes, errorHandlers arrays), title.
2. `migration_discovery_storeArchitecture` — complete Mermaid diagram string.
3. `migration_discovery_storeComponents` — componentDetails array (id, name, type, description, purpose, connectedTo, properties, azureEquivalent, isLogicAppsNative). Include terminal wiring and transaction settings in `properties`.
4. `migration_discovery_storeMessageFlow` — messageFlow array (step, component, componentType, action, messageType, description, pipelineComponents, properties, subscriptionFilter, additionalDetails). `additionalDetails` is MANDATORY and MUST be an object of named fields, never a raw string. If there is only one free-text note, put it in `description` or use `additionalDetails: { note: "..." }`. If there are no extra structured details, send `additionalDetails: {}`. Use `messageType` for the message domain/parser (XMLNSC, JSON, DFDL, MRM, BLOB).
5. `migration_discovery_storeGaps` — gapAnalysis array (component, componentType, gap, severity, options, recommendation). Include every parser-reported gap (UNINVENTORIED_NODE, unresolved subflow/ESQL, blockers, credential findings) plus your own.
6. `migration_discovery_storePatterns` — migrationPatterns array (pattern, description, complexity, biztalkApproach, logicAppsApproach, components). The tool schema names the source-side field `biztalkApproach` for every platform — put the **IBM ACE** implementation description in it. Typical ACE patterns: MQ request/reply, HTTP-fronted service, aggregation fan-out/fan-in, file record splitting, error-handler subflow, route-to-label dispatch.
7. `migration_discovery_storeDependencies` — missingDependencies array + summary + allCriticalResolved + counts (follow skill `dependency-and-decompilation-analysis`).
8. `migration_discovery_finalize` — assemble all files and open visualization.

Do NOT call `migration_discovery_storeAnalysis` — use the individual tools above.
