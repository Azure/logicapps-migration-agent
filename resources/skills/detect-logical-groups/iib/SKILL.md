---
name: detect-logical-groups
description: Rules for detecting and grouping IBM Integration Bus (IIB) / App Connect Enterprise (ACE) artifacts into logical flow groups. Covers subflow call chains, MQ queue request/reply chains, shared data sources and policies, REST API and SOAP generated subflows, fallback grouping, and required output fields.
---

# Skill: Detecting Flow Groups (IBM IIB / ACE)

> **Purpose**: Authoritative rules for how an AI agent should group discovered IIB/ACE artifacts (message flows, subflows, ESQL, maps, schemas, policies, projects) into logical flow groups. The agent MUST follow these rules exactly.

---

## 1. Grouping Strategy (Subflow + Queue Chains)

- **HIGHEST PRIORITY — subflow chains**: If multiple message flows embed the SAME subflow (directly or transitively), they MUST be in the SAME group — the shared subflow is the unifying element.
- **Call-workflow edges**: The `connectionGraph` includes `call-workflow` edges when a message flow or subflow contains a subflow node (or a `CallableFlowInvoke`). Flows linked by these edges (directly or transitively) MUST be in the SAME group. Example: `CustomerAPI.msgflow` → `getCustomers.subflow` → `Audit.subflow` all belong in ONE group.
- **Queue request/reply chains**: The `connectionGraph` includes `shared-connection` edges for MQ queues (`iib-mq-queue-<QUEUE>`). When one flow writes a queue (MQOutput) that another flow reads (MQInput), and both belong to one business transaction (fan-out/fan-in aggregation, request/reply, backend simulation), they MUST be in the SAME group. Example: `AggregationMQ_FanOut` → `BACKEND1`/`BACKEND2` → `Backend1`/`Backend2` → `BACKEND.REPLY` → `AggregationMQ_FanIn` is ONE group.
- **Shared data sources and policies**: `shared-connection` edges for ODBC data sources (`iib-datasource-<DSN>`) and ACE policies (`iib-policy-<name>`) SHOULD keep flows together unless they are clearly independent business capabilities.
- **Callable flows**: a `CallableFlowInvoke` / `CallableFlowAsyncInvoke` caller and the flow with the matching `CallableInput` share an `iib-callable-<endpoint>` connection. They MUST be in the SAME group.
- **Topic and destination chains**: `shared-connection` edges for JMS destinations (`iib-jms-<destination>`), Kafka topics (`iib-kafka-<topic>`), MQTT topics (`iib-mqtt-<topic>`) and AMQP addresses (`iib-amqp-<address>`) link producers to consumers. Group them when they form one business transaction (request/reply, event processing chain); leave broadcast topics with many independent consumers separate.
- **Asynchronous pairs**: SOAPAsyncRequest / SOAPAsyncResponse, HTTPAsyncRequest / HTTPAsyncResponse, RESTAsyncRequest / RESTAsyncResponse, CallableFlowAsyncInvoke / CallableFlowAsyncResponse, and aggregation control / reply flows (AggregateControl ... AggregateReply with the same aggregate name) MUST be in the SAME group, because they share correlation state.
- **Discovery connector applications**: flows that call the same SaaS application share an `iib-saas-<token>` connection. Like shared policies, this alone does NOT force a group: group them only when another signal links them.
- **Timer pairs**: a flow with TimeoutControl and the flow with the matching TimeoutNotification (same `uniqueIdentifier`, max 12 characters) belong together, even when they are separate flows — IBM pairs them only when both are deployed to the same integration server. The flow that sends the TimeoutRequest message to the TimeoutControl flow's queue belongs to the same group.
- **Effective names first**: match producers and consumers on EFFECTIVE values — promoted properties (`attributeLinks`), subflow-instance attributes and BAR overrides (see `analyse-source-design` §1.2) — never on raw node attributes. A raw `queueName` can be a stale test queue while the promoted property names the real queue that links two flows; the parser's `iib-mq-queue-<QUEUE>` edges are built from raw attributes, so verify them against the effective values and add or remove edges accordingly.
- **File hand-offs**: a flow whose FileOutput writes into a directory (effective `outputDirectory`, or `LocalEnvironment.Destination.File.Directory`) with a name (effective `outputFilename`, a `LocalEnvironment.Destination.File.Name` computed in ESQL such as `'ORDERS_' || <timestamp> || '.xml'`, or `*` replaced by `LocalEnvironment.Wildcard.WildcardMatch`) that matches another flow's FileInput `inputDirectory` + `filenamePattern` (`*` and `?` wildcards, or a regular expression in parentheses) hands work to that flow. Group them like a queue chain.
- **Cross-application chains**: the producer and consumer of a queue, file or timer hand-off belong to one business process even when they live in different applications (different `application.descriptor` folders). Group by business transaction, not by project.
- **Aggregation backends**: in an MQ aggregation, the backend flows that read the request queues (for example `BACKEND1`, `BACKEND2`) and write the shared reply queue read by the AggregateReply flow belong to the aggregation's group, even in other applications: the aggregation is incomplete without them.
- **HTTP / SOAP calls between flows**: an HTTPRequest, SOAPRequest or SOAPAsyncRequest whose effective URL path (`webServiceURL`, or `LocalEnvironment.Destination.*.WebServiceURL`) equals another flow's HTTPInput `URLSpecifier` or SOAPInput `urlSelector` on the same integration server (`localhost:<listener port>`) calls that flow. Link them; group them when they form one business transaction (aggregator and its backends).
- **TCP/IP pairs**: a TCPIPServerOutput / TCPIPServerInput flow and the TCPIPClientInput / TCPIPClientOutput flow whose policies use the same port (client host = the server's host) exchange data over the socket — same group.
- **Dead nodes create no links**: unreachable nodes (`iib.unreachableNodes`, plus dead chains that start at a non-entry node with no incoming wire — see `analyse-source-design` §1.4) never run, so their queues, files and data sources do not link flows.
- **REST API / generated SOAP projects**: Operation subflows of a REST API project and the generated `*InputCatchHandler`, `*InputFailureHandler`, `*InputHTTPTimeoutHandler`, and `<operation>_Request_Response` subflows of a SOAP service belong to the SAME group as their parent `.msgflow`.
- **ESQL, maps, schemas**: Put each `.esql` file, `.map`, XSD/WSDL, and policy in the group of the flow(s) that reference it. If shared by several groups, leave it in `ungroupedArtifactIds` (it becomes shared infrastructure).
- Only create separate groups for flows with NO subflow, queue, data-source, or policy link.
- Name each group by business purpose (derived from flow names, HTTP URL specifiers, SOAP operation names, and queue names).

---

## 2. Fallback Rules (When the graph has few edges)

Do NOT return empty groups. Use this fallback order:

1. **Flow-root grouping** — one group per CONNECTED message-flow cluster. Follow `call-workflow` and queue `shared-connection` edges to find clusters. Do NOT create one group per individual subflow when a parent flow embeds it.
2. **Trigger-capability grouping** — message flows with input nodes (MQ Input, HTTP Input, SOAP Input, File Input, JMS Input, Kafka Consumer, TCP/IP Input, Timeout Notification) as entry points. Also count Scheduler, DatabaseInput, Change Data Capture, EmailInput, MQTTSubscribe, AMQP Consumer, CallableInput, SAP / Siebel / PeopleSoft / JD Edwards Input, FTE / CD Input, .NETInput and discovery connector `<Application> Input` nodes as entry points. `receiveLocationCount` includes all input nodes.
3. **Project grouping** — artifacts in the same IIB/ACE application or REST API project (same `application.descriptor` / `restapi.descriptor` folder) when no better signal exists.
4. **Connected-component grouping** — from any remaining graph edges.

Only leave artifacts in `ungroupedArtifactIds` if they are truly isolated or shared by several groups (shared libraries, common ESQL, common schemas, policy projects).

For fallback groups, set `entryPoint` to the input node of the root message flow (type = node type, e.g. `MQInput`, `HTTPInput`).

---

## 3. Required Output Fields

Each group MUST have:

| Field         | Type     | Description                                                                          |
| ------------- | -------- | ------------------------------------------------------------------------------------ |
| `id`          | string   | Unique group ID (e.g. `flow-1-customer-api`)                                         |
| `name`        | string   | Human-readable name by business purpose                                              |
| `description` | string   | What this flow does                                                                  |
| `category`    | string   | e.g. `message-flow`, `request-reply`, `shared-infrastructure`                        |
| `artifactIds` | string[] | MUST NOT be empty                                                                    |
| `entryPoint`  | object   | Entry point (type = input node type, name = queue/URL, messageType = message domain) |
| `exitPoints`  | array    | Exit points (reply nodes, output queues, HTTP/SOAP requests, files)                  |

---

## 4. Procedure

1. Call `migration_detectFlowGroups` to get the artifact connection graph and summaries.
2. Read every `.msgflow` / `.subflow` with `migration_readSourceFile` and resolve `attributeLinks` (promoted properties) so queue names, directories and file patterns are the effective values. Correct the graph's queue edges where a promoted value differs from the raw attribute.
3. **If the connectionGraph has few or no `call-workflow` or `shared-connection` edges**, the subflow/queue data may be incomplete (for example, subflows from a shared library that was not scanned). In that case:
   a. Call `migration_listArtifacts` with `category="flow"` and `category="esql"`.
   b. Read `.msgflow` / `.subflow` source files (`migration_readSourceFile`) and look for subflow node types (`xmi:type="<name>.subflow:FCMComposite_1"`), `queueName`, `URLSpecifier`, `dataSource`, `policyUrl`, `CallableFlowInvoke` targets, FileOutput / FileInput directories and patterns, and Timeout `uniqueIdentifier` values.
   c. Use the discovered chains to merge groups that should be together.
4. Determine logical flow groups using the strategy above.
5. Call `migration_discovery_storeFlowGroups` with the groups array, `ungroupedArtifactIds`, and explanation. Mention in `description` every queue, file and timer hand-off that links the group's flows, and any flow whose comments mark it as obsolete (still grouped; retirement needs owner confirmation).

---

## 5. What NOT to Do

- Do NOT create empty `artifactIds` arrays.
- Do NOT split a message flow from the subflows it embeds.
- Do NOT split the producer and consumer flows of the same MQ request/reply or aggregation transaction.
- Do NOT treat generated SOAP handler subflows as independent business flows.
- Do NOT skip source reading when the connectionGraph has missing subflow or queue edges — incomplete grouping causes downstream analysis failures.
- Do NOT link or split flows on raw node attributes that a promoted property overrides, and do NOT let unreachable nodes create links.
- Do NOT drop a flow because a comment calls it obsolete; group it and flag it for owner confirmation.
- Do NOT treat Eclipse `.metadata/` content (`.esqlobj` build caches, `WBIMB_ESQL_SYS_LIB_*` routines) as artifacts to group; it is Toolkit workspace state.
