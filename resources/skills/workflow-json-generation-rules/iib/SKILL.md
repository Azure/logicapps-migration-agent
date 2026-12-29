---
name: workflow-json-generation-rules
description: Rules for generating workflow.json files for Logic Apps Standard. Covers connector selection, splitOn preference, file trigger semantics, runAfter structure, and mandatory reference lookup before writing.
---

# Skill: Workflow JSON Generation Rules

> **Purpose**: Authoritative rules for generating `workflow.json` files. Follow exactly.

---

## 1. Mandatory Reference Lookup

BEFORE writing ANY `workflow.json`:

1. Read the skill `source-to-logic-apps-mapping` to get the Logic Apps equivalent connector, service provider ID, and operation names for each source component.
2. Use those operation names to call `migration_searchReferenceWorkflows` and `migration_readReferenceWorkflow` to get exact `operationId` and `serviceProviderConfiguration` for each trigger/action.
3. If the first search returns no relevant results, RETRY 2-4 more times with different word combinations.
4. Also call `migration_readReferenceDoc` with `action="search"` then `action="read"` to verify connector capabilities.
5. Do NOT invent `operationId` values, `serviceProviderConfiguration` structures, or connection formats — ALWAYS copy from references.

---

## 2. Workflow Definition Structure

Each `workflow.json` must contain a `definition` key with:

- `$schema` — MUST be exactly `"https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#"`
- `contentVersion` — use `"1.0.0.0"`
- `triggers` — at least one trigger
- `actions` — with `runAfter` (object mapping predecessor action names to status arrays) and `type` for each action
- `metadata` — MUST include a `MigrationMetadata` object (see below)

### Definition Metadata

Every `workflow.json` `definition` MUST include a `metadata.MigrationMetadata` object with the following fields:

- Place `metadata` at the top level of `definition`.
- `MigrationMetadata` is an object nested under `metadata`.
- `MigrationCorrelationId` — a unique GUID identifying the migration run.
- `MigrationDate` — the current timestamp captured at migration time, in ISO 8601 format (`yyyy-MM-ddTHH:mm:ss`).

Example (replace placeholders with generated values):

```json
"metadata": {
  "MigrationMetadata": {
    "MigrationCorrelationId": "<GENERATED-GUID>",
    "MigrationDate": "<CURRENT-TIMESTAMP-ISO-8601>"
  }
}
```

### Action Types

- `Switch` — must have `cases`
- `If` / `Condition` — must have `actions` (true branch) and optionally `else.actions` (false branch)
- `Foreach` / `Until` — nest `actions` inside
- `ServiceProvider` — with `serviceProviderConfiguration`
- `ApiConnection` — only when no built-in ServiceProvider equivalent exists
- `InvokeFunction` — for .NET local functions
- `Workflow` / `InvokeWorkflow` — for calling child workflows

### Preference: ServiceProvider over ApiConnection

Prefer `ServiceProvider` type with `serviceProviderConfiguration` over `ApiConnection` (managed connector) whenever a built-in equivalent exists. Built-in connectors run in-process with lower latency and no connection overhead.

### Parameterization (keep it simple)

- For Logic Apps Standard, prefer `parameters.json` for cross-environment values.
- In `workflow.json`, reference values with `@parameters('name')`.
- In `parameters.json`, `@appsetting('name')` is the only valid expression type.
- In `connections.json`, only `@parameters(...)` and `@appsetting(...)` are valid.
- For more details, fetch Microsoft Learn docs about Standard parameters and app settings (`create-parameters-workflows`, `edit-app-settings-host-settings`).

---

## 3. SplitOn over ForEach

When a trigger returns an array (batch of messages), ALWAYS use `splitOn` on the trigger instead of wrapping actions in a `For_each` loop:

```json
"triggers": {
  "myTrigger": {
    "splitOn": "@triggerOutputs()?['body']",
    ...
  }
}
```

SplitOn debatches the array so each item fires a separate workflow run. Only use `For_each` if splitOn is not supported by that trigger type.

> **IIB exception:** `splitOn` applies to arrays returned by a TRIGGER. A Compute node that `PROPAGATE`s once per item inside ONE message's processing (splitter loops, per-record SOAP calls, one email per recipient) is a sequential loop INSIDE the run — see §10.1. Never turn it into `splitOn` or parallel branches: the source runs the items in order and shares Environment state across them.

---

## 4. File System Trigger Semantics

- Do NOT add delete/remove/cleanup actions that remove the trigger input file by default.
- The runtime does not re-trigger on the same unchanged file, so deleting is unnecessary unless the user explicitly requests archival/deletion behavior.

---

## 5. Trigger Output Verification (MANDATORY)

> **⚠️ NEVER assume a trigger returns file/message content directly. ALWAYS verify what the trigger actually returns.**

Many triggers return **metadata** (file path, message ID, blob URI) rather than the actual content. You MUST check the trigger's return type from the reference workflow before building downstream actions.

### 5.1 Procedure

1. After selecting a trigger via reference lookup (§1), read the reference workflow AND the reference docs to see what `triggerOutputs()` or `triggerBody()` actually contains.
2. Call `migration_readReferenceDoc` with `action="search"` for the trigger's connector name to find documentation on its output schema and return type.
3. Call `migration_readReferenceDoc` with `action="read"` on the top result to confirm the exact trigger output fields.
4. If the trigger returns a **file path** (e.g. File System `whenFilesAreAdded` returns `path` and `name`), you MUST add a separate **read content** action (e.g. `getFileContent`) before any parsing/processing.
5. If the trigger returns **message content directly** (e.g. HTTP Request trigger, Service Bus `receiveQueueMessage`), you can use `triggerBody()` directly.

### 5.2 Common Trigger Return Types

| Trigger                                   | Returns                          | Content Available Via                     |
| ----------------------------------------- | -------------------------------- | ----------------------------------------- |
| File System `whenFilesAreAdded`           | File metadata (path, name, size) | Add `getFileContent` action with the path |
| File System `whenFilesAreAddedOrModified` | File metadata (path, name, size) | Add `getFileContent` action with the path |
| Azure Blob `whenABlobIsAddedOrModified`   | Blob metadata (path, URI)        | Add `readBlob` action with the path       |
| HTTP Request                              | Full request body                | `triggerBody()` directly                  |
| Service Bus `receiveQueueMessage`         | Message content + properties     | `triggerBody()?['contentData']` directly  |
| Service Bus `peekLockQueueMessagesV2`     | Array of message metadata        | Add `completeMessage` after processing    |
| FTP/SFTP `whenFileIsAdded`                | File metadata                    | Add `getFileContent` action with the path |
| Recurrence / Timer                        | No body                          | N/A — use actions to fetch data           |

### 5.3 Rule

- **If trigger returns metadata/path**: Add a content-reading action BEFORE any XmlParse, Parse JSON, Compose, or processing action.
- **If trigger returns content directly**: Use `triggerBody()` or `triggerOutputs()?['body']` in downstream actions.
- **If unsure**: Check BOTH the reference workflow AND the reference docs. If the reference workflow has a read-content action after the trigger, or the docs show the trigger returns metadata rather than content, you need a content-reading action too.

---

## 6. 1:1 Flow to Workflow Rule

- Every message flow (including subflows with significant logic) MUST be a separate workflow.
- Use the `Workflow` action type to invoke child workflows from parent workflows.
- Do NOT convert flows to local functions.

---

## 7. Plan Adherence

When fixing any errors in workflow.json:

- Do NOT deviate from the planned design.
- Do NOT add/remove actions, change triggers, switch connectors, or alter schemas.
- Before any fix, re-read the planning results to verify compliance.
- If a fix requires changing the design, STOP and report to the user.

---

## 8. Scenario-Specific Action Overrides

These overrides are deterministic — apply them directly without asking the user.

### 8.1 XML Field Extraction

When extracting fields from an XML message body:

1. **FIRST**: Use `XmlParse` built-in action with the schema from `Artifacts/Schemas/`. This validates and extracts XML fields in one step. Access fields via: `body('Parse_XML')?['Root']?['fieldName']`
2. **ONLY IF** no schema exists and cannot be generated: fall back to `xpath()` expressions.

Do NOT use `xpath()` when an XSD schema is available — XmlParse is a level-1 built-in action and MUST be preferred over level-2 expressions per the Component Priority Ladder.

### 8.2 XML Schema Validation

When validating incoming XML against a schema:

- Use `XmlValidation` built-in action — do NOT write custom validation logic or skip validation.

### 8.3 XML Transformation

When transforming XML documents:

- Use `Xslt` (Transform XML) built-in action with maps from `Artifacts/Maps/` — do NOT use Compose + string manipulation.

### 8.4 Output XML Construction

When constructing XML output documents:

- **FIRST**: Use `XmlCompose` built-in action (XML Operations) to compose XML from structured data. This assembles XML output from structured fields.
- `XmlCompose` can reference schemas from **either** the local `Artifacts/Schemas/` folder **or** an **Integration Account** — select the source via the `Source` parameter (`LogicApp` or `IntegrationAccount`). If the flow uses the Integration Account model, use `IntegrationAccount` as the source.
- If the source uses .NET code to build XML (e.g. `XmlDocument`, `XElement`) with complex business logic, use a **.NET local function**.
- If the output is a simple static template with field substitution, `Compose` is acceptable.
- Do NOT approximate XML construction with `Compose` + `concat()` when `XmlCompose` or a local function is more appropriate.

### 8.5 EDI Decode Output Handling

> **⚠️ CRITICAL**: The EDIFACT `EdifactDecode` and X12 `X12Decode` built-in actions return **JSON**, not XML. If a downstream action or function expects XML (e.g. `XmlDocument.LoadXml()`), you MUST add an `XmlCompose` action after the decode action to convert the JSON back to XML using the appropriate message schema.

Pattern:
```
Decode_EDIFACT (EdifactDecode) → JSON output
  → Compose_EDIFACT_XML (XmlCompose, Source: IntegrationAccount, Schema: message schema) → XML output
    → downstream action expecting XML
```

Do NOT pass the JSON decode output directly to XML-expecting code. Do NOT try to parse the JSON as XML — it will fail with "Data at the root level is invalid".

### 8.6 JSON Parsing

When parsing JSON payloads:

- Use `Parse JSON` built-in action — do NOT use `json()` expression for structured access.

---

## 9. Pre-Finalize Validation Checklist

Before storing workflow definitions, cross-check EVERY action against this table. If ANY row in the "DON'T" column matches your output, fix it before proceeding.

| Scenario                    | DO (correct)                                         | DON'T (wrong — fix before storing)                     |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| Trigger output assumption   | Verify trigger return type from ref                  | Assume trigger returns file/message content directly   |
| File/Blob/FTP trigger       | Add `getFileContent`/`readBlob` action after trigger | Use `triggerBody()` for content (it only has metadata) |
| XML field extraction        | `XmlParse` action + schema                           | `xpath()` expression when schema exists                |
| XML validation              | `XmlValidation` action                               | Skip validation or custom code                         |
| XML transformation          | `Xslt` action + map file                             | `Compose` + string concat                              |
| XML output assembly         | `XmlCompose` action (Source: LogicApp or IntegrationAccount) | `Compose` + `concat()` for XML                         |
| EDI decode → XML needed     | Add `XmlCompose` after EdifactDecode/X12Decode       | Pass JSON decode output directly to XML-expecting code |
| Complex XML with .NET logic | .NET local function                                  | `Compose` + `concat()` approximation                   |
| JSON parsing                | `Parse JSON` action                                  | `json()` expression for structured access              |
| Array trigger debatching    | `splitOn` on trigger                                 | `For_each` loop wrapping all actions                   |
| File trigger cleanup        | Do nothing (no delete)                               | Delete/archive trigger input file                      |
| Subflow (subflow node)      | Separate workflow + `Workflow` action                | Merge into parent or local function                    |
| Custom source code          | .NET local function                                  | Expressions or inline approximation                    |
| IIB `PROPAGATE` loop        | Sequential `Foreach` (`repetitions: 1`) / `Until` inside the run (§10.1) | `splitOn`, parallel `Foreach`, or one send of an array |
| SOAP / HTTP call to a non-idempotent service | `retryPolicy: { "type": "none" }` unless the source retried (§10.4) | Default retry policy (re-sends on 5xx — a SOAP fault is a 500) |
| Error path that only traces in IIB | Catch scope that logs and ends Succeeded; input completed (§10.2) | `Terminate Failed`, dead-letter or retry the source did not do |
| Configuration values        | `@parameters()` holding the EFFECTIVE value (promoted / BAR) | Raw node attribute overridden by a promoted property |
| `CURRENT_TIMESTAMP` / `CURRENT_DATE` | `convertFromUtc(utcNow(), parameters('<timeZoneParam>'), ...)` (§10.6) | `utcNow()` when the source used integration-node local time |
| HTTP API error responses     | The status / body the SOURCE produced on that path, including catch-path values (§10.8) | The module's intended error code when the source never reached it (default throw on database error, on-demand parse) |
| Aggregation replies          | Correlated receive loop with the effective timeout and only the wired terminals (§10.9) | Parallel branches that change send order without a decision, or a timeout output the source discarded |

---

## 10. IBM IIB / ACE Workflow Patterns

Copy operation IDs and connection shapes from the reference workflows (§1); the snippets below fix only the control-flow shape that reproduces IIB semantics.

### 10.1 `PROPAGATE` loop (sequential, shared state)

```json
"For_each_record": {
  "type": "Foreach",
  "foreach": "@variables('records')",
  "runtimeConfiguration": { "concurrency": { "repetitions": 1 } },
  "actions": {
    "Build_request": { "type": "InvokeFunction", "inputs": { "functionName": "BuildRequest", "parameters": { "record": "@items('For_each_record')" } }, "runAfter": {} },
    "Call_service": { "type": "Http", "inputs": { "method": "POST", "uri": "@parameters('ServiceUrl')", "body": "@body('Build_request')?['Envelope']" }, "runAfter": { "Build_request": ["Succeeded"] } }
  },
  "runAfter": { "Get_records": ["Succeeded"] }
}
```

- Order and Environment-like state (`Set variable` inside the body) need `repetitions: 1`.
- A source loop that stops on a flag (`IF Environment.Variables.FaultFlag THEN LEAVE X;`) → `Until` with `"expression": "@or(greaterOrEquals(variables('index'), length(variables('records'))), variables('faultFlag'))"`, an index increment in the body, a `limit.count` larger than the maximum record count (default 60 is too small) and a preceding Condition for the empty list (Until always runs once).
- Post-loop logic that reads flags set by the propagated path runs `runAfter` the loop and reads the same variables.

### 10.2 Handled error path (IIB catch / failure → Trace only)

```json
"Try": { "type": "Scope", "actions": { }, "runAfter": {} },
"Catch_log": {
  "type": "Scope",
  "runAfter": { "Try": ["Failed", "TimedOut"] },
  "actions": {
    "Log_failure": {
      "type": "Compose",
      "inputs": { "error": "@result('Try')", "trace": "<same fields as the Trace node pattern>" },
      "trackedProperties": { "flow": "@{workflow()?['name']}" },
      "runAfter": {}
    }
  }
}
```

The run ends Succeeded when the Catch scope succeeds — that matches IIB, where the handled error consumes the message. Complete the MQ / Service Bus message in both paths. Use `Terminate` (Failed) only where the source re-threw (Throw node, unwired terminal, `THROW` without a handler).

### 10.3 FlowOrder

Two sequential Scopes; the second has `"runAfter": { "FlowOrder_first": ["Succeeded"] }` and reads the ORIGINAL trigger message, not outputs of the first scope (only variables carry over, like Environment).

### 10.4 SOAP request (SOAPRequest node)

```json
"Call_payment_service": {
  "type": "Http",
  "inputs": {
    "method": "POST",
    "uri": "@parameters('PaymentServiceUrl')",
    "headers": {
      "Content-Type": "application/soap+xml; charset=utf-8",
      "Ocp-Apim-Subscription-Key": "@parameters('PaymentServiceSubscriptionKey')"
    },
    "body": "@body('Build_envelope')?['Envelope']"
  },
  "limit": { "timeout": "PT120S" },
  "retryPolicy": { "type": "none" },
  "runAfter": { "Build_envelope": ["Succeeded"] }
}
```

- SOAP 1.2 (binding `...Soap12Binding`): `application/soap+xml` (add `; action="<soapAction>"` when the WSDL defines one). SOAP 1.1: `text/xml; charset=utf-8` plus a `SOAPAction` header.
- `limit.timeout` = the effective `requestTimeout` (default 120 s).
- Branches: `Succeeded` → the `out` path (parse the body after removing the envelope); `Failed` with status 500 and a `Fault` element in the body → the `fault` path; other failures and `TimedOut` → the `failure` path. When the source wires `fault` and `failure` to the same node, one Catch branch is enough.
- Subscription keys and credentials come from Key Vault-backed parameters, never literals.

### 10.5 SOAP service (SOAPInput → SOAPReply → further work)

- Request trigger `"inputs": { "method": "POST", "relativePath": "<urlSelector without the leading slash>" }`; API Management restores the original path, `?wsdl` and the SOAP version's content type.
- The Response (`statusCode` 200, `Content-Type` `text/xml; charset=utf-8` for SOAP 1.1 or `application/soap+xml; charset=utf-8` for 1.2, the reply envelope as body) runs at the same point where the source propagated to SOAPReply; actions the source ran after the reply (an MQ put on another terminal) run `runAfter` the Response.
- Handled-error paths that sent no reply in the source: add an explicit Response with a SOAP fault (record the decision) so the client does not wait for the platform timeout.

### 10.6 Local time and dates

ESQL `CURRENT_TIMESTAMP` / `CURRENT_DATE` / `CURRENT_TIME` are integration-node local time: `@convertFromUtc(utcNow(), parameters('NodeTimeZone'), 'yyyy-MM-dd HH:mm:ss')` with `NodeTimeZone` a Windows time zone ID in an app setting. Compute it once (Compose) per message when the source used one value per node. ICU patterns that have no `formatDateTime` letter (`YYYY` week-year, `D`/`DD` day-of-year, `I` / `IU` with offsets) are produced by a local function.

### 10.7 Effective configuration

Every queue, data source, directory, file name pattern, URL, SMTP server and timeout comes from `@parameters('<name>')` holding the effective value resolved in analysis (promoted property / BAR override). A raw node attribute that a promoted property overrides must not appear in any workflow.

### 10.8 HTTP API operation (HTTPInput router → per-operation workflow)

```json
"triggers": {
  "When_a_HTTP_request_is_received": {
    "type": "Request",
    "kind": "Http",
    "inputs": { "method": "GET", "relativePath": "customerapi/v1/customers/{customerId}" }
  }
}
```

- Path segments: `@triggerOutputs()?['relativePathParameters']?['customerId']`; query strings (`LocalEnvironment.HTTP.Input.QueryString.city`): `@triggerOutputs()?['queries']?['city']`; headers: `@triggerOutputs()?['headers']?['X-Correlation-Id']`.
- Every response the source produces is a `Response` action with the same `statusCode`, headers (`Content-Type`, `Location`, `X-Correlation-Id`, `Allow`) and body — including the router's 400 / 404 / 405 bodies and the catch-path 500. Put the catch-path Response in a Catch scope (`runAfter` Try `Failed` / `TimedOut`) and give it the values the SOURCE catch path had (for example an empty correlation id when it read LocalEnvironment), unless the plan records a change.
- JSON bodies: ESQL omits a key whose value is NULL; remove null properties before the Response (local function, or `removeProperty()` per optional field) when the source omitted them. A 204 reply has no body.
- Generated keys: one SQL action that returns the key (`INSERT ... RETURNING customer_id`), never a second action calling `LASTVAL()` / `SCOPE_IDENTITY()`.

### 10.9 MQ aggregation (fan-out, correlated replies, timeout)

```json
"Send_backend1": {
  "type": "ServiceProvider",
  "inputs": {
    "parameters": { "queueName": "@parameters('Backend1Queue')", "message": "@{body('Map_backend1')}" },
    "serviceProviderConfiguration": { "connectionName": "mq", "operationId": "sendMessage", "serviceProviderId": "/serviceProviders/mq" }
  },
  "runAfter": {}
},
"Until_replies": {
  "type": "Until",
  "expression": "@or(equals(length(variables('replies')), 2), greaterOrEquals(ticks(utcNow()), variables('deadlineTicks')))",
  "limit": { "count": 1000, "timeout": "PT1H" },
  "actions": {
    "Browse_replies": {
      "type": "ServiceProvider",
      "inputs": {
        "parameters": { "queueName": "@parameters('ReplyQueue')", "includeInfo": "Yes" },
        "serviceProviderConfiguration": { "connectionName": "mq", "operationId": "browseBatch", "serviceProviderId": "/serviceProviders/mq" }
      },
      "runAfter": {}
    }
  },
  "runAfter": { "Send_backend2": ["Succeeded"] }
}
```

- The MQ built-in operations (`sendMessage`, `browseMessage` / `browseBatch`, `receiveMessage`, `completeMessage`) have no documented correlation-id filter: browse with headers (`includeInfo` = `Yes`), keep the replies whose `CorrelId` equals a request's `MsgId` (record each sent message id from the send outputs or set it through `sendMessageOptions`, as the connector reference allows), store each under its folder name in a variable shaped like `ComIbmAggregateReplyBody`, and `completeMessage` (commit) exactly those; abort the others so other runs can take them. Check every parameter against the connector reference before use. When the reply hop can change, Service Bus sessions (session id = correlation id) are simpler.
- Send in source order. `deadlineTicks` = start + the effective aggregation timeout (section "Aggregation" in `source-to-logic-apps-mapping`); timeout 0 → no deadline. After the loop: all replies → the `out` path; deadline reached → the `timeout` path only if the source wired it, otherwise end without output (an unwired `timeout` discards).
