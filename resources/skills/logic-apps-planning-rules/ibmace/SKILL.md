---
name: logic-apps-planning-rules
description: Rules for planning the migration of an IBM App Connect Enterprise (ACE) / IBM Integration Bus (IIB) message flow to Azure Logic Apps Standard. Covers workflow split policy (message flow, subflow, callable flow), terminal-to-runAfter error design, transaction and MQ semantics, ESQL/map disposition, source coverage, design constraints, and the planning artifact store sequence.
---

# Skill: Logic Apps Planning Rules

> **Purpose**: Authoritative rules for how an AI agent should plan the target Logic Apps Standard architecture for an IBM ACE / IIB migration. Follow exactly.

> **⚠️ DEPENDENCY PREREQUISITE**: Whenever source behaviour required to fully implement the workflows exists only in ESQL modules, JavaCompute classes, map custom functions, user-defined nodes, shared libraries, or compiled JARs, you MUST follow skill `dependency-and-decompilation-analysis` to analyse dependencies BEFORE designing the target architecture. Do NOT proceed with planning until all relevant dependencies are analysed and their logic is understood.

---

## 1. Workflow Split Policy

- **Every message flow** (`.msgflow`) MUST map to its own Logic Apps workflow.
- **Subflows** (`.subflow`, embedded via `SubflowInstance`):
    - Subflows with significant logic, or used by more than one flow → their own child workflow, invoked with the Workflow action type (`InvokeWorkflow`). The child uses a `Request` trigger whose schema matches the subflow's `Input` node(s) and a `Response` action per `Output` node.
    - Small subflows (≤3 nodes, no branching, no error terminals, used once) MAY be inlined into the parent — document this explicitly in action mappings.
    - Error-handler subflows wired to `catch` / `failure` terminals → inline as a `Scope` that runs after the main scope `Failed` / `TimedOut` (see §3.3), or a shared child workflow if reused across flows.
- **Callable flows** (`CallableInput` / `CallableReply` ↔ `CallableFlowInvoke`) → a separate workflow with a `Request` trigger, called via `InvokeWorkflow`. `CallableFlowAsyncInvoke` / `CallableFlowAsyncResponse` → Service Bus hand-off or the HTTP async pattern.
- **Queue hand-off chains** (Flow A `MQOutput` → queue → Flow B `MQInput`) → keep as separate workflows connected through the same queue. Do NOT collapse them into one workflow.
- You MUST enumerate ALL discovered flows and scenarios (happy path + `failure` / `catch` / `timeout` / Filter `false` / `noMatch` branches) before deciding the workflow split.

---

## 2. Source Coverage Requirement

Build a one-to-one source coverage map: every discovered message flow, subflow, node, ESQL module/routine, map and policy MUST appear in:

- workflow definitions, OR
- action mappings, OR
- an explicit gap entry.

Every node **terminal** with a connection MUST be represented by a `runAfter` edge, a branch, or a gap. Nothing from the source may be silently dropped — including unwired-terminal behaviour (e.g. MQ backout) that the target must reproduce.

---

## 3. Design Constraints

### 3.00 Integration Account Decision Rule

- Explicitly decide during planning whether this flow needs an Integration Account.
- Use an Integration Account only for Integration Account-specific capabilities, especially B2B/EDI scenarios such as X12, EDIFACT, AS2, trading partners, agreements, or centrally managed shared B2B artifacts.
- Do NOT choose Integration Account when Logic Apps Standard artifact folders are sufficient for schemas, maps, templates, and other workflow-local artifacts. ACE XSDs, converted XSLT maps and Liquid templates normally belong in the Logic App `Artifacts/` folders.
- If Integration Account is used, use it consistently for the flow's deployable artifacts. Do NOT split artifacts between Integration Account and Logic App artifact folders for the same flow.
- If Integration Account is used, the plan MUST include a provisioning task that deploys the Integration Account first, then captures the deployed resource ID and callback URL into `local.settings.json` as `WORKFLOWS_INTEGRATION_ACCOUNT_ID` and `WORKFLOW_INTEGRATION_ACCOUNT_CALLBACK_URL`.
- If Integration Account is used, the plan MUST include a follow-on artifact upload task that uploads the required Integration Account artifacts after provisioning succeeds.

### 3.0 Preserve Source Design

> **⚠️ MANDATORY DESIGN PRESERVATION RULE:** Do NOT independently simplify, optimize, refactor, merge, reorder, or redesign the source flow. The target plan MUST preserve the **same source design and execution intent** unless there is a documented platform gap or the user explicitly asks for a redesign.

- Preserve message flow boundaries, subflow call structure, Filter/Route/RouteToLabel branching, FlowOrder sequencing, aggregation fan-out/fan-in, and error-terminal wiring as closely as Logic Apps permits.
- One source node → one target action (or one scope for compound nodes) by default. Use the node's `translation` label, sanitised, as the action name so source and target stay traceable.
- Do NOT remove Trace, Passthrough, MQHeader, or ResetContentDescriptor steps unless they are proven to have no runtime effect — Trace becomes tracked properties/Compose; ResetContentDescriptor becomes a parse/compose step.
- If any deviation is unavoidable, document it explicitly in action mappings and gaps with the exact reason.

### 3.1 SplitOn over ForEach

When a trigger returns an array (batch of messages), ALWAYS use `splitOn` on the trigger instead of wrapping actions in a `For_each` loop. Only use `For_each` if splitOn is not supported by that trigger type. ESQL loops that `PROPAGATE` once per repeating element (message splitting) map to `For_each` over the parsed array with the downstream actions inside the loop, or to a send-per-item into a queue consumed by a second workflow.

### 3.2 File and Queue Trigger Semantics

- Do NOT add delete/remove/cleanup actions that remove a File System trigger's input file by default, even though ACE `FileInput` moves processed files to `mqsiarchive` / deletes them. Record the archive behaviour as a gap only if the user needs it.
- `FileInput` record detection (`Whole file`, `Fixed length`, `Delimited`, `Parsed record sequence`) → File trigger + `Flat File Decode` / `For_each` over records. Document the record mode explicitly.
- `MQInput` with `transactionMode=yes` and a backout queue → IBM MQ built-in trigger in **peek-lock** style processing (receive, process inside a Scope, then complete; on failure, re-send to the backout queue or rely on queue manager backout). Record the backout threshold and backout queue.

### 3.3 Error Handling Design (terminals → runAfter)

| ACE construct                              | Logic Apps design                                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Input node `catch` terminal wired          | Wrap the main path in `Scope_Main`; add `Scope_Catch` with `runAfter: { Scope_Main: [Failed, TimedOut] }` |
| Node `failure` terminal wired              | Action(s) for the failure path with `runAfter: { <node>: [Failed] }`                                      |
| `TryCatch` node                            | `Scope_Try` + `Scope_Catch` (`runAfter` Failed/TimedOut)                                                  |
| `Throw` node / ESQL `THROW USER EXCEPTION` | `Terminate` (Failed) with the same message number/text, or a local-function exception inside a scope      |
| Neither terminal wired on MQInput          | Let the run fail; plan a backout/dead-letter step reproducing `BOQNAME` behaviour                         |
| HTTPInput error reply                      | `Response` action with the same status code in the catch scope                                            |
| ESQL `DECLARE … HANDLER`                   | Implemented inside the .NET local function (try/catch) — not as workflow scopes                           |
| Reading `InputExceptionList`               | `result('Scope_Main')` / `actions('<name>')?['error']` in the catch scope                                 |

### 3.4 Component Priority Ladder

> **⚠️ MANDATORY OVERRIDE — READ THIS FIRST:**
> Source custom code — ESQL in Compute / Filter / Database nodes, JavaCompute classes, ESQL `LANGUAGE JAVA` procedures, map custom functions, user-defined nodes, .NET Compute assemblies — MUST **ALWAYS** map to **.NET local functions** when it contains business logic. Translate the real business logic from source code — never approximate with expressions.
>
> **Narrow exception**: straight-copy Compute ESQL (`SET OutputRoot = InputRoot;` + static header/property sets) MAY map to `Compose`; a Filter whose ESQL is a single boolean test on message fields MAY map to a `Condition`. Document every use.

For all **other** (non-custom-code) nodes:

1. Built-in actions (IBM MQ built-in, HTTP, Response, Compose, Parse JSON, Select, SQL Server / DB2, Service Bus, File System / FTP / SFTP, SMTP, SAP, Kafka, Transform XML/Xslt, XmlParse, XmlCompose, XmlValidation, Flat File Decode/Encode) → 2. Expressions → 3. Data Mapper / Liquid / XSLT (for graphical maps and XSLTransform nodes) → 4. Inline Code → 5. .NET local functions → 6. Azure Functions (last resort).

> **AUTO-APPLY RULE**: Always choose the HIGHEST applicable level without asking the user.

> **ESQL / MAP DISPOSITION RULE**:
>
> - ESQL modules → one .NET local function per Compute/Filter/Database module (`Main` + its routines). Keep `PROPAGATE TO TERMINAL` targets as a returned discriminator property the workflow branches on.
> - ESQL `SHARED` variables (cross-message cache) → app settings for constants, Azure Cache for Redis / Table Storage for mutable shared state — record as a gap.
> - ESQL `EXTERNAL` variables (user-defined properties) → workflow parameters backed by app settings.
> - `PASSTHRU` / `EVAL` → .NET local function with parameterised SQL / explicit dispatch — record as a gap with `severity="high"`.
> - Graphical maps without custom functions → XSLT (`Xslt` action) or Data Mapper; with custom functions → .NET local function or XSLT + local function. Always flag as a gap requiring review.

### 3.5 Messaging Platform Decision

- **Default**: keep IBM MQ and use the Logic Apps Standard **IBM MQ built-in connector** (`/serviceProviders/mq`) for MQInput/MQOutput/MQGet/MQReply. This preserves queue names, MQMD semantics and request/reply behaviour.
- Re-platform to Azure Service Bus ONLY when the user or plan explicitly requires it. Then: queues → Service Bus queues, MQ topics/publication → Service Bus topics, `MsgId`/`CorrelId` → `MessageId`/`CorrelationId`, `ReplyToQ` → `ReplyTo`, request/reply → Service Bus sessions.
- JMS nodes → Service Bus (JMS 2.0 compatible) unless the JMS provider is retained.

### 3.6 Correlation and Stateful Patterns

- Aggregation (`AggregateControl` / `AggregateRequest` / `AggregateReply`), `Collector`, `Resequence`, `Sequence`, `TimeoutControl`/`TimeoutNotification` → **stateful** workflow. Use parallel branches or `For_each` + join only when all replies arrive within the same workflow run. For separately triggered replies, keep the consumer flows and correlate through durable state, or through Service Bus sessions when Service Bus is part of the target design. Record the correlation key, expected reply set, timeout, and late/duplicate reply behavior as migration requirements.
- An ACE async request/response pair can be internally asynchronous even when the external service returns an ordinary HTTP/SOAP response. Check the actual service contract before choosing the target action. Use 202 + location polling only for endpoints that implement it, and HTTP Webhook only for endpoints that provide callbacks. Preserve the source reply correlation key and how its result reaches fan-in.

### 3.7 Local-Function Result Contracts

- Before planning any local function or its consumers, read `dotnet-local-functions-logic-apps` section 10. Its signature rules apply during planning, not only code generation.
- Every local function MUST return `Task<T>` where `T` is a class with public get/set properties. Do NOT plan raw `Task<bool>`, `Task<string>`, or other scalar results.
- A converted ESQL Compute module returns an object with at least the output message body (`OutputRoot` equivalent) and, if the module propagates to more than one terminal, a `Terminal` property the workflow branches on. A converted Filter module returns `{ Result: true|false|null }` to mirror the `true` / `false` / `unknown` terminals.
- When source code returns a scalar, preserve that value in a named result property and update every consumer to select that property (e.g. `@body('Filter_Orders')?['Result']`).
- Record each function name, result class, property names/types, and consumer expressions in the relevant action-mapping notes. Reuse an existing compatible result contract when available.
- Reconcile all producer/consumer contracts before storing workflow definitions and finalizing the plan.

---

## 4. Reference Lookup (MANDATORY)

Before generating any workflow definition:

1. Read the skill `source-to-logic-apps-mapping` to look up the exact Logic Apps Standard equivalent for every IBM ACE node.
2. Call `migration_searchReferenceWorkflows` and `migration_readReferenceWorkflow` to find real reference examples.
3. Use the operation names from the mapping skill as search terms (e.g. `"IBM MQ receive message"`, `"SQL execute query"`).
4. Copy exact `serviceProviderConfiguration` and `operationId` values from references — do NOT invent these.
5. If the first search returns no relevant results, RETRY 2-4 more times with different word combinations.
6. Also call `migration_readReferenceDoc` to verify connector capabilities.

---

## 5. Required Planning Store Sequence

Store planning results in THIS order:

1. `migration_planning_storeMeta` — flowId, flowName, explanation, summary.
2. `migration_planning_storeArchitecture` — flowId and Mermaid `flowchart TB` diagram.
3. `migration_planning_storeWorkflowDefinition` — call once PER workflow. Each call MUST include `flowId`, `name`, `workflowDefinition` (with `definition.triggers`, `definition.actions` with `runAfter`, `type` for each action), and a `mermaid` field with a `flowchart TB` diagram. The mermaid field is ENFORCED and will be rejected if missing when multiple workflows exist.
4. `migration_planning_storeAzureComponents` — flowId and components array.
5. `migration_planning_storeActionMappings` — flowId and mappings array (source node → target action for each node, including the node's terminal wiring; include `workflowName` when multiple workflows exist).
6. `migration_planning_storeGaps` — flowId and gaps array (empty if none).
7. `migration_planning_storePatterns` — flowId and patterns array (each `{ name, sourceApproach, logicAppsApproach, complexity }`; empty if none).
8. `migration_planning_storeArtifactDispositions` — flowId and dispositions array. ONLY include artifacts that need conversion or upload: ESQL modules (`.esql` → .NET local function), JavaCompute / Java (`.java` → .NET local function), graphical maps (`.map` → `.xslt` / Data Mapper / local function), XSLT stylesheets (`.xsl` → `Artifacts/Maps`), XSD / DFDL schemas (`.xsd` → `Artifacts/Schemas`, DFDL → Flat File schema), WSDLs, certificates/keystores. Do NOT include `.msgflow`, `.subflow`, `.project`, descriptors, or `.policyxml` (policies become `connections.json` + app settings). Each entry needs: artifactName, artifactType, conversionRequired, uploadDestination (`integration-account` / `logic-app-artifact-folder` / `azure-function` / `not-applicable`), uploadNotes (REQUIRED). When conversionRequired=true, also include conversionFrom, conversionTo, conversionNotes. If the plan uses Integration Account, artifact dispositions must consistently use `integration-account`.
9. `migration_planning_finalize` — flowId to validate and display the plan.
