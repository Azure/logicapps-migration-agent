---
name: detect-logical-groups
description: Rules for detecting and grouping IBM App Connect Enterprise (ACE) / IBM Integration Bus (IIB) artifacts into logical flow groups. Covers application/library boundaries, subflow and callable-flow chains, shared queues and policies, fallback grouping, and required output fields.
---

# Skill: Detecting Flow Groups

> **Purpose**: Authoritative rules for how an AI agent should group discovered IBM ACE / IIB integration artifacts into logical flow groups. The agent MUST follow these rules exactly.

---

## 1. IBM ACE Artifact Model (read first)

| Artifact                         | Extension / file                      | Role in grouping                                                                                            |
| -------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Message flow                     | `.msgflow`                            | Deployable flow. Has an input node (MQInput, HTTPInput, FileInput, TimeoutNotification, …) — an entry point |
| Subflow                          | `.subflow`                            | Reusable fragment. NO entry point of its own — always embedded via a `SubflowInstance` node                 |
| ESQL module                      | `.esql`                               | Code for Compute / Filter / Database nodes, bound by `computeExpression` / `filterExpression`               |
| Graphical map                    | `.map`                                | Mapping node transformation                                                                                 |
| Policy                           | `.policyxml` (in a policy project)    | Shared connection/config (MQEndpoint, JDBCProviders, HTTPConnector, SMTP, …)                                |
| Application / REST API / Service | `.project` + `application.descriptor` | Deployment boundary. Flows in one application are deployed together                                         |
| Shared / static library          | `.project` + `library.descriptor`     | Reusable ESQL, subflows, maps and schemas referenced by applications                                        |
| Message model                    | `.xsd`, `.mxsd`, DFDL `.xsd`, `.wsdl` | Schemas used by parsers, SOAP nodes and maps                                                                |
| Java                             | `.java`, `.jar`                       | JavaCompute node classes and ESQL `LANGUAGE JAVA` procedures                                                |

The IBM ACE parser already:

- Expands every `SubflowInstance` into its subflow's nodes and records a `call-workflow` edge to the subflow.
- Resolves `esql://routine/<schema>#<Module>.Main` references to the ESQL module.
- Records application → library references from `application.descriptor` and `.project` `<projects>`.

---

## 2. Grouping Strategy

Apply these rules in priority order:

1. **Shared subflow / callable flow (HIGHEST PRIORITY)** — if multiple message flows embed the SAME subflow (directly or transitively) or call the SAME callable flow (`CallableFlowInvoke` / `CallableFlowAsyncInvoke` → `CallableInput`), they MUST be in the SAME group.
2. **Call-workflow edges** — the `connectionGraph` includes `call-workflow` edges for `SubflowInstance` and callable-flow invocations. Flows linked by these edges (directly or transitively) MUST be in the SAME group. Example: if `OrderFlow.msgflow` embeds `Validate.subflow` and `Validate.subflow` embeds `ErrorHandler.subflow`, all three belong in ONE group.
3. **Queue hand-off chains** — if Flow A writes to a queue (`MQOutput` / `JMSOutput` / `MQReply`) that Flow B reads (`MQInput` / `JMSInput` with the same queue name and queue manager), the two flows form one business process and SHOULD be in the same group. Read both flow sources to confirm the queue names match.
4. **Request/reply pairs** — `HTTPAsyncRequest` ↔ `HTTPAsyncResponse`, `SOAPAsyncRequest` ↔ `SOAPAsyncResponse`, and `AggregateControl`/`AggregateRequest` ↔ `AggregateReply` flows that share a correlation identifier or aggregate name MUST be in the SAME group.
5. **Shared-connection edges** — the `connectionGraph` includes `shared-connection` edges when multiple flows use the same policy (e.g. the same `MQEndpoint` or `JDBCProviders` policy). Flows sharing policies SHOULD be in the same group unless they are clearly independent business processes.
6. **Application boundary** — flows from different applications MAY be grouped together only when rules 1–4 link them. Do NOT split one application's flows across groups when they are linked by any rule above.

Additional rules:

- **Libraries, policies, ESQL and maps are supporting artifacts.** Attach each to EVERY group whose flows reference it. Shared ESQL modules, subflows and maps referenced by more than one group MUST appear in each group's `artifactIds`.
- **Subflows are never their own group** unless no message flow references them (then they are orphaned — see §3).
- Name each group by business purpose (derived from flow names, HTTP `URLSpecifier` paths, queue names, and application names).

---

## 3. Fallback Rules (When no explicit edges exist)

Do NOT return empty groups. Use this fallback order:

1. **Application grouping** — one group per ACE application / REST API / integration service, containing its message flows plus the libraries, ESQL, maps and policies it uses.
2. **Input-node grouping** — one group per message flow that has an input node (`MQInput`, `HTTPInput`, `SOAPInput`, `FileInput`, `JMSInput`, `TimeoutNotification`, `DatabaseInput`, `KafkaConsumer`, `CallableInput`, …).
3. **Connected-component grouping** — from graph edges (`call-workflow`, `shared-connection`) and any remaining connections.

Only leave artifacts in `ungroupedArtifactIds` if they are truly isolated with no meaningful edges or entry semantics (e.g. an unreferenced subflow, an unused policy, or a library that no application depends on).

For fallback groups, set `entryPoint` to the input node (type, node label, queue/URL), not a receive location.

---

## 4. Required Output Fields

Each group MUST have:

| Field         | Type     | Description                                                                                       |
| ------------- | -------- | ------------------------------------------------------------------------------------------------- |
| `id`          | string   | Unique group ID (e.g. `flow-1-order-processing`)                                                  |
| `name`        | string   | Human-readable name by business purpose                                                           |
| `description` | string   | What this flow group does                                                                         |
| `category`    | string   | e.g. `message-flow`, `rest-api`, `shared-infrastructure`                                          |
| `artifactIds` | string[] | MUST NOT be empty                                                                                 |
| `entryPoint`  | object   | Entry point (type = input node type, name = node label, messageType = queue / URL / file pattern) |
| `exitPoints`  | array    | Exit points (output/reply nodes, with queue / URL / file targets)                                 |

---

## 5. Procedure

1. Call `migration_detectFlowGroups` to get the artifact connection graph and summaries.
2. **If the connectionGraph has few or no `call-workflow` or `shared-connection` edges**, the reference data may be incomplete. In that case:
   a. Call `migration_listArtifacts` with `category="flow"`, `category="esql"`, `category="policy"` and `category="custom-code"`.
   b. Read flow sources (`migration_readSourceFile`) to find `SubflowInstance` types, callable-flow targets, `queueName` / `queueManagerName` values, and policy references (`{PolicyProject}:PolicyName`).
   c. Use the discovered chains to merge groups that should be together.
3. Determine logical flow groups using §2, incorporating both graph edges AND chains discovered in step 2.
4. Call `migration_discovery_storeFlowGroups` with the groups array, `ungroupedArtifactIds`, and explanation.

---

## 6. What NOT to Do

- Do NOT create empty `artifactIds` arrays.
- Do NOT create a group for a subflow on its own when a message flow embeds it.
- Do NOT split flows linked by subflow, callable-flow, queue hand-off or async request/reply chains into separate groups.
- Do NOT omit shared ESQL modules, libraries or policies from a group whose flows use them.
- Do NOT skip source reading when the connectionGraph has missing edges — incomplete grouping causes downstream analysis failures.
