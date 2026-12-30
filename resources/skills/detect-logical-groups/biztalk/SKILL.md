---
name: detect-logical-groups
description: Rules for detecting and grouping BizTalk artifacts into logical flow groups. Start from the deterministic proposal; every entry orchestration defines a flow, and shared artifacts (common orchestrations and schemas, binding files, code) are listed in every flow that uses them instead of merging flows. Covers fallback grouping and required output fields.
---

# Skill: Detecting Flow Groups

> **Purpose**: Authoritative rules for how an AI agent should group discovered integration artifacts into logical flow groups. The agent MUST follow these rules exactly.

> The extension groups BizTalk sources deterministically by default (setting `logicAppsMigrationAgent.discovery.groupingMode`). This skill applies when Copilot stores the groups.

---

## 1. Grouping Strategy

- **Start from `proposedGroups`** returned by `migration_detectFlowGroups`. They are computed from orchestration calls, map and message-type references, port bindings and subscription filters, so the same source always yields the same groups. Keep each proposed `id`, `artifactIds`, `endpointNames`, `entryPoint` and `exitPoints`; improve only `name` and `description`.
- **Every entry orchestration defines a flow**: an orchestration that no other one calls forms one group with all orchestrations it calls, directly or transitively. An `orchestration-calls` edge is a Call or Start Orchestration, or a port bound directly to the other orchestration. An orchestration that several groups call is shared: list it in each of them.
- **Receive locations that feed the same orchestration** belong to that orchestration's group. Do NOT create one group per receive location.
- **Messaging-only routes**: a receive port routed to send ports by a subscription filter (`BTS.ReceivePortName == …` or `BTS.MessageType == …`) without an orchestration is its own group. The same port in several binding files, for example one per environment, is one route.
- **Shared artifacts do not merge flows**: artifacts used by more than one flow — common orchestrations and schemas, common pipelines or helper code, and binding files that hold the ports of several flows — go in `sharedArtifactIds` AND in the `artifactIds` of every group that uses them.
- **Scope binding files**: set each group's `endpointNames` to its receive locations/ports and send ports. Ports of other flows in a shared binding file are not part of the group.
- **Unlinked ports**: `unlinkedPorts` are ports that no proposed group uses. Add one to a group, or give a receive port its own group, only when the source shows where its messages go, for example through a promoted property that a schema sets.
- Name each group after its main orchestration or business purpose so users can map it back to the source.

---

## 2. Fallback Rules (When receiveLocationCount = 0 or proposedGroups is empty)

Do NOT return empty groups. Use this fallback order:

1. **Orchestration-root grouping** — one group per entry orchestration with the orchestrations it calls (`orchestration-calls` edges). Do NOT create a separate group for an orchestration that another one calls.
2. **Trigger-capability grouping** — file/queue/http/timer/db-poller entry-capable artifacts.
3. **Connected-component grouping** — from the graph edges, ignoring edges into shared artifacts.

Only leave artifacts in `ungroupedArtifactIds` if no group references them.

For fallback groups, set `entryPoint` to orchestration/trigger/internal-entry (not receive-location).

---

## 3. Required Output Fields

Each group MUST have:

| Field           | Type     | Description                                                          |
| --------------- | -------- | -------------------------------------------------------------------- |
| `id`            | string   | Unique group ID — keep the proposed ID (e.g. `flow-ordernotification`) |
| `name`          | string   | Human-readable name by main orchestration or business purpose       |
| `description`   | string   | What this flow does                                                  |
| `category`      | string   | e.g. `message-flow`, `business-process`                              |
| `artifactIds`   | string[] | MUST NOT be empty; includes the shared artifacts the flow uses       |
| `entryPoint`    | object   | Entry point (type, name, messageType)                                |
| `exitPoints`    | array    | Exit points (type, name, messageType)                                |
| `endpointNames` | string[] | Receive locations/ports and send ports of this flow                  |

Also pass `sharedArtifactIds` and `ungroupedArtifactIds` at the top level.

---

## 4. Procedure

1. Call `migration_detectFlowGroups` to get `proposedGroups`, `proposedSharedArtifactIds`, `proposedUngroupedArtifactIds`, `unlinkedPorts`, `missingProjects`, the artifact summaries and the connection graph.
2. **Only if `proposedGroups` is empty** or orchestrations exist solely in compiled assemblies (no `.odx` artifacts):
   a. Call `migration_listArtifacts` with `category="custom-code"` to find DLLs.
   b. Decompile relevant DLLs per skill `dependency-and-decompilation-analysis` §2 to discover orchestration call relationships.
   c. Apply the rules of §1 to those calls and state the evidence in `explanation`.
3. Otherwise keep `proposedGroups` as they are and improve names and descriptions only. Do NOT read or decompile sources to re-derive groups.
4. Call `migration_discovery_storeFlowGroups` with `groups`, `sharedArtifactIds`, `ungroupedArtifactIds`, and `explanation`. If `missingProjects` is not empty, say in `explanation` that those projects must be added to the source folder.

---

## 5. What NOT to Do

- Do NOT create empty `artifactIds` arrays.
- Do NOT create a separate group for an orchestration that another one calls, and do NOT split a proposed group.
- Do NOT merge flows only because they use the same orchestration, schema, pipeline, helper library or binding file — mark those artifacts shared.
- Do NOT create a group per receive location or expect at least one group per receive location.
