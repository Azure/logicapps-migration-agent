# IBM IIB / App Connect Enterprise → Logic Apps: Change Report

This report covers the IBM Integration Bus (IIB) / App Connect Enterprise (ACE) source platform
added to the Logic Apps Migration Agent. It lists what changed, why it changed, and how we checked
that the BizTalk parsers and migration path still behave the same.

| Item                   | Value                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| New platform ID        | `iib` (same short-name style as `biztalk`, `mulesoft`, and `tibco`)                         |
| Supported sources      | IIB 9/10, ACE 11/12/13 applications, libraries, REST APIs, services, and policy projects    |
| Artifacts parsed       | `.msgflow`, `.subflow`, `.esql`, `.map` (IBM MSL), `.policyxml`, `*.descriptor`, folders    |
| Knowledge source       | `github-skills-vinay06/plugins/iib-to-springboot-modernization` (skills, node catalog, samples) |
| BizTalk impact         | None. BizTalk-owned files have no diff. BizTalk scan output, agent tool output, and provisioned skills are byte-for-byte identical (sections 6 and 9) |

---

## 1. Summary

The extension already had a pluggable 5-stage pipeline (Discovery → Planning → Conversion → Validation → Deployment).
Each platform provides two things: TypeScript **parsers** that turn source artifacts into IR, and LLM **skills**
(`resources/skills/<skill>/<platform>/SKILL.md`) that guide the Copilot agent at each stage.
IIB support adds both, following the TIBCO and MuleSoft integration pattern:

1. **Platform wiring**: `iib` is added to the platform types, detector, source-folder patterns, display names, skill provisioning, activation events, and UI labels.
2. **IIB parsers** (`src/parsers/iib/`): a node-graph parser for message flows and subflows, and parsers for ESQL, graphical maps, projects, and policies. A cross-artifact post-enrichment step resolves references between them.
3. **Node catalog**: 138 IIB/ACE node types (177 type names including the XMI aliases used in `.msgflow` files), covering every node on the IBM ACE 13 palette plus the IIB 9/10 and WMB nodes removed since, and 146 discovery-connector applications (section 10). Each is mapped to a Logic Apps Standard trigger or action, or marked as a gap with a category and severity.
4. **IIB agent skills**: an `iib` variant of all 13 platform-specific skills, written from the IIB plugin knowledge and checked against Microsoft Learn connector references.
5. **Tests**: a synthetic IIB fixture, an IBM node-palette fixture, 24 new unit tests, and an IIB stage-handoff integration test, including tests that check other platforms are unaffected.
6. **Docs**: updates to README and IR docs, plus this report.
7. **Agent tool output**: for IIB artifacts only, `migration_getArtifactDetails` returns an extra `iib` block (node graph, entry points, ESQL files, gaps).

---

## 2. How the IIB plugin knowledge was used

| IIB plugin source (`iib-to-springboot-modernization`)                     | Used for                                                                                     |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `skills/iib-message-flow-to-spring-boot/node-mappings.md` (node toolbox)  | The full node inventory in `IIBNodeCatalog.ts`: role, family, which nodes are entry points, gap categories, and parity notes. The Spring Boot targets were swapped for Logic Apps targets. |
| `skills/iib-message-flow-to-spring-boot/SKILL.md` (required inputs: node graph, terminals, promoted properties, subflow graph, broker schema) | What the flow parser extracts: nodes, terminal wires (`source.terminal → target.terminal`), promoted properties, subflow references, and broker schema |
| `skills/iib-esql-to-spring-boot`, `iib-parsers-to-spring-boot`            | ESQL analysis (modules, EXTERNAL/SHARED variables, PASSTHRU, PROPAGATE, PARSE/ASBITSTREAM), the ESQL → expression table, and message domain mapping (XMLNSC/JSON/BLOB/DFDL/MRM) |
| `skills/iib-aggregation-node-to-spring-boot`, `iib-soap-nodes-to-spring-boot`, `iib-file-nodes-to-spring-boot`, `iib-listener-flow-to-spring-boot` | Parity rules for aggregation (folder names, timeouts, terminals), SOAP (WSDL, faults, async correlation), files (record detection), and listener transactionality and backout |
| `skills/modernization-assessment`, `discovery-checklist.md`, `sub-skill-input-matrix.md` | Dependency discovery rules: shared libraries, BAR files, policies, ODBC DSNs, and the fail-closed missing-dependency logic in the `dependency-and-decompilation-analysis` skill |
| `IIB-IBM-Samples/5-ace-customer-api-logicapps` (`decisions.md`, `traceability.md`), a hand-migrated IIB → Logic Apps sample | Planning rules that were proven in practice. A Request trigger takes one method, so RouteToLabel HTTP dispatch becomes one workflow per operation behind APIM. Also: Trace → `trackedProperties`, BAR overrides → `parameters.json`, ODBC → JDBC built-in, one SQL statement per action (no XA), and `retryPolicy: none` on writes that aren't idempotent |
| `IIB-IBM-Samples/1..5` (real IBM sample projects)                         | A read-only smoke test of the parsers against real XMI (results in section 7). They are **not** copied into the repo, which requires original test fixtures. |

Connector service-provider IDs and operation IDs in the skills (IBM MQ, JDBC, DB2, SQL, File System, SFTP, SMTP,
Confluent Kafka, Event Hubs, SAP, CICS/IMS Program Call, Service Bus) come from the Microsoft Learn built-in connector
reference and the extension's own `resources/referenceWorkflowsAndConnections` catalog. For example, the IDs are
case-sensitive: `/serviceProviders/mq`, `/serviceProviders/Jdbc`, `/serviceProviders/DB2`, and `/serviceProviders/cicsProgramCall`.

---

## 3. What changed and why

### 3.1 New files: IIB parsers (`src/parsers/iib/`)

| File                       | What it does                                                                                     | Why |
| -------------------------- | ------------------------------------------------------------------------------------------------ | --- |
| `types.ts`                 | In-memory model for flows, nodes, wires, ESQL files, and promoted properties                     | Keeps parsing separate from IR conversion |
| `IIBNodeCatalog.ts`        | 138 node types, plus 39 aliases for the XMI type names used in `.msgflow` files, such as `WSInput` = HTTPInput, `JMSClientInput` = JMSInput, and `com_ibm_connector_kafka_ComIbmEventInput` = KafkaConsumer. Each maps to a role, family, trigger or action type, Logic Apps target, connector, and gap info. Discovery connector nodes resolve through `IIBDiscoveryConnectors.ts`. Unknown and user-defined nodes are flagged as gaps. | A single source of truth for how each node maps to Logic Apps. Used by the parser and kept in step with the mapping skill (a unit test checks that the skill documents every node). |
| `IIBDiscoveryConnectors.ts` | 146 IBM discovery-connector applications (`<Application> Input` / `<Application> Request`) with their IBM tokens and the matching Logic Apps connector, trigger, and Preview status (section 10) | Discovery connector nodes are one node type per application, so they are resolved from a table rather than listed one by one in the catalog |
| `IIBMessageFlowParser.ts`  | Parses `.msgflow`/`.subflow` XMI. Input nodes become **triggers**. Other nodes become **actions**. IIB runs a node when a message arrives on *any* incoming wire, but `runAfter` means *all* listed predecessors. So each action keeps one **primary** predecessor in `runAfter`: the wire closest to a flow entry, preferring non-error terminals (`failure`/`catch` → `Failed`, `timeout` → `TimedOut`, other terminals → `Succeeded`). Other incoming wires go to `sourceMapping.iib.alternatePredecessors` with `joinMode: "any"`. Filter terminals fill `branches`, and Route/RouteToLabel terminals fill `cases`/`default` (action IDs). Label nodes run after their RouteToLabel. Input-node `catch`/`failure`/`timeout` wiring runs after the trigger with `Failed`/`TimedOut` and is recorded in `errorHandling.handlers` (Try/Catch scopes). Nodes without an incoming wire, such as async response nodes, start their own thread. Nodes that no entry reaches are listed in `unreachableNodes`. Subflow nodes become `call-workflow` actions (`config.workflowName`). Mapping nodes become `transform` actions (`config.mapReference`). Compute and JavaCompute become `azure-function` actions with the ESQL module or Java class. MQ queues, data sources, endpoints, file directories, and policies become **IR connections**. Gap nodes become **IR gaps**. The full graph is kept under `extensions.iib`. | The existing discovery and dependency services read these IR fields without platform checks. `call-workflow` and `transform` actions create subflow and map dependency edges. Shared `ir.connections[].id` values create `shared-connection` edges, so a flow that writes `SHIPMENTS.OUT` is grouped with the flow that reads it. No discovery service needed IIB-specific code. One satisfiable predecessor per action keeps `runAfter` acyclic and valid under Logic Apps semantics. The alternates, branches, and handlers keep the full wiring. |
| `IIBEsqlParser.ts`         | Finds broker schema, modules (COMPUTE/FILTER/DATABASE), functions, procedures, EXTERNAL and SHARED variables, PATH imports, and constructs that drive conversion (PASSTHRU, database statements, PROPAGATE, THROW, LANGUAGE JAVA, PARSE/ASBITSTREAM, and loop openings: `WHILE`, `REPEAT`, `LOOP`, `FOR … AS`). Comments and string literals are stripped first. It recommends either `expressions` or `dotnet-local-function`. | Tells the agent which ESQL can become workflow expressions and which needs a .NET local function. Without stripping, commented-out code would produce false signals. |
| `IIBMapParser.ts`          | Parses IBM MSL `mappingRoot` maps: inputs, outputs, declarations, and transform counts. It only claims a `.map` file if the content is an IBM mapping document. | `.map` is a generic extension (for example JavaScript source maps), so the content check prevents claiming unrelated files |
| `IIBProjectParser.ts`      | Parses project descriptors (`application`, `library`, `restapi`, `service`, `policy`), plus legacy IIB `.project`-only projects. It reports the project type, shared-library references, version hints, and artifact counts. | Inventory, dependency discovery (shared libraries), and version detection |
| `IIBPolicyParser.ts`       | Turns ACE policies into IR connections with Logic Apps connector suggestions. Credential settings are masked as `***`: names such as password, pwd, secret, token, credential, connection string, signature, or a name ending in `key`, and values that embed credentials (`;password=`, `SharedAccessKey=`, `sig=`). The IR document ID is `iib-policyfile-<file>`, and `source.application` is the policy project folder. | Policies hold the real endpoints. Connection IDs (`iib-policy-<name>`) match the flow `policyUrl` references, so a flow is linked to the policies it uses. Masking keeps secrets out of the IR, the cache, and LLM prompts. The document ID differs from the connection IDs, so every ID in the IR stays unique. |
| `IIBPostEnrichment.ts`     | Runs after all files are parsed. It resolves ESQL module references to the `.esql` file that declares them (`config.esqlFile`, `dependencies.customCode[].assemblyRef`). Subflows, ESQL modules, and maps that are referenced but missing from source get `gap-iib-missing-*` gaps. | Gives the dependency graph flow → ESQL file edges. Points out missing shared-library code before conversion, so the agent doesn't generate stubs. |
| `index.ts`                 | Module exports                                                                                   | |

### 3.2 Modified files: platform wiring (additive only)

| File | Change | Why |
| ---- | ------ | --- |
| `src/types/platforms.ts` | Added `'iib'` to `SourcePlatform` and an entry in `SUPPORTED_PLATFORMS` | Single source of truth for supported platforms |
| `src/ir/types/common.ts` | Added `'iib'` to `SourcePlatformType`, and `'esql'` and `'policy'` to `SourceFileType` | The IR platform union. A parser's `fileTypes[0]` sets the artifact category, and the `esql` and `policy` categories already existed in discovery. |
| `src/parsers/index.ts` | Registered the 5 IIB parsers **after** BizTalk, MuleSoft, and TIBCO, and before the generic stub | `findForPath` checks parsers in registration order. With IIB registered last and using strict `canParse`, BizTalk parsers always get first claim. |
| `src/stages/discovery/PlatformDetector.ts` | New `IIBDetector`: flows +50, descriptors +35, ESQL +25, ACE policy or `server.conf.yaml` +10 (sets version `ACE 11+`), `.bar` +10. Scan depth is 4 because broker-schema folders nest. It returns `null` unless flows, descriptors, or ESQL are present. Also added to the manual-pick list and display-name maps. | Automatic detection. It only fires on IIB-specific evidence, so it never competes with BizTalk folders. |
| `src/stages/discovery/SourceFolderService.ts` | Added `iib` file patterns | The `Record<SourcePlatformType, …>` type requires an entry, and the patterns feed the quick scan |
| `src/parsers/ParserFactory.ts` | Added `iib` indicator patterns (checked last) | Keeps the legacy detection helper consistent |
| `src/services/ProjectAutoDetection.ts` | Added the display name | Detection notification text |
| `src/services/AgentFileProvisioner.ts` | `platformFolder` now includes `'iib'` | Without this, IIB projects would be given the **BizTalk** skills. `SKILLS_VERSION` is **unchanged**, so BizTalk workspaces aren't re-provisioned. |
| `src/stages/discovery/InventoryService.ts` | Added `.subflow` → `flow` and `.policyxml` → `policy` for parse-error inventory rows | Correct categories when an IIB file fails to parse. Neither extension appears in BizTalk projects. |
| `src/ui/sidebar/ArtifactTreeItem.ts`, `MigrationTreeProvider.ts` | Added `esql` and `policy` group types and labels, and tagged `flow`/`subflow` with `iib` | Sidebar grouping. `ARTIFACT_TYPE_INFO[...]` is indexed directly, so the new categories need entries. |
| `src/views/discovery/SourceFlowVisualizer.ts` | Added the `getPlatformShortName()` helper, which replaces 4 identical inline ternaries (BizTalk output unchanged). Also added an IIB banner label, an IIB component glossary (a separate constant chosen only when `sourcePlatform === 'iib'`), an IIB "Learn" tab, and IIB wording in the fallback pattern descriptions. | Without this, IIB users would see BizTalk wording ("Receive Location", "Message Box"). The BizTalk glossary expression was left textually untouched. |
| `src/extension.ts`, `package.json` | Activation on `**/*.msgflow` and `**/*.subflow`, and updated keywords and description | The extension activates when an IIB workspace opens |
| `src/services/LLMFlowGenerator.ts` | One comment line documenting IIB dependency types | Documentation |
| `src/copilot/MigrationLMTools.ts` | `buildCompactSummary` takes an opt-in `includeIibDetails` flag, used only by `migration_getArtifactDetails`. When an artifact has `extensions.iib`, which only IIB parsers write, the summary gets an `iib` block. The block holds the extension data (nodes, wires, ESQL routines, references, `unresolved*`, `unreachableNodes`), `entryPoints`, `esqlFiles` (module → `.esql` file), and `gaps`. Arrays are capped at 200, and capped keys are listed in `truncated`. The function is exported for unit tests. | The agent sees the IR only through the LM tools, and the compact summary dropped all the data the IIB skills rely on. Other platforms never have `extensions.iib`, so their tool output is unchanged (verified byte-for-byte in section 9). `migration_searchArtifacts` still returns the compact summary. |

### 3.3 New files: IIB agent skills (`resources/skills/<skill>/iib/SKILL.md`)

| Skill | Content | Why |
| ----- | ------- | --- |
| `source-to-logic-apps-mapping` | Full IIB → Logic Apps reference: IBM MQ built-in (triggers `pollAvailable`/`pollMessages`/`pollBrowseMessages`, actions `sendMessage`, `browseMessage`/`completeMessage`, `moveMessageToDeadLetterQueue`, connection keys), JMS, HTTP/REST/SOAP, File/SFTP/FTP/MFT, databases (SQL/DB2/Oracle/JDBC), Kafka, SMTP, CICS/IMS, SAP, gaps, every node family, terminals → `runAfter`, message domains and headers, an ESQL → expressions table, custom code, platform features, quick lookup | The core reference the agent reads before classifying, planning, or writing workflow JSON |
| `analyse-source-design` | Reading depth (terminals, BAR overrides, unwired failure/catch), Mermaid rules for node graphs with mandatory subflow expansion, a priority ladder for ESQL and JavaCompute, and the store sequence | IIB behaviour is in the **terminal wiring**, and subflows hide nodes. Both caused defects in the IIB plugin's assessments. |
| `detect-logical-groups` | Grouping by subflow chains, MQ request/reply or aggregation queue chains, shared DSNs and policies, and REST/SOAP generated subflows | Grouping is how the agent splits work. IIB flows connect through queues and subflows, not MuleSoft flow-refs. |
| `dependency-and-decompilation-analysis` | Shared libraries, ESQL PATH and `LANGUAGE JAVA`, JavaCompute JARs, BAR extraction, DFDL/message sets, policies, and verification gates that fail closed. Uses only valid `origin` enum values. | Avoids missing logic from shared libraries |
| `logic-apps-planning-rules` | Workflow split (msgflow → workflow, subflow → child workflow or Scope, RouteToLabel HTTP → one workflow per operation behind APIM, SOAP and REST projects, aggregation), stateful vs stateless, no XA transactions / MQ backout / ordering, BAR overrides → parameters, and the artifact dispositions store sequence | Planning rules proven in the hand-migrated CustomerAPI sample |
| `connections-json-generation-rules` | Generic rules plus a new section 6: ACE policies, node properties, and ODBC DSNs → `connections.json` and app settings, the MQ connection template, database engine resolution, and secrets in Key Vault | IIB keeps connection details outside the flows |
| `conversion-task-plan-rules`, `dotnet-local-functions-logic-apps`, `no-stubs-code-generation`, `runtime-validation-and-testing`, `scaffold-logic-apps-project`, `workflow-json-generation-rules`, `cloud-deployment-and-testing` | Platform-neutral content from the MuleSoft variant, with each MuleSoft reference (DataWeave, flow-ref, Mule modules) replaced by its IIB equivalent (ESQL, subflows, JavaCompute) | Same approach used for the TIBCO skills. The provisioner needs every platform folder to exist, or the skill falls back to a one-line stub. |

The `edmx-to-efcore-functions` skill exists only for BizTalk, so IIB gets the same stub fallback as MuleSoft and TIBCO.

The `analyse-source-design`, `dependency-and-decompilation-analysis`, and `source-to-logic-apps-mapping` IIB skills point to the `iib` block that `migration_getArtifactDetails` returns, for example `iib.esqlFiles`, `iib.unresolvedSubflows`, `iib.nodes[].logicApps`, and `iib.gaps`. They don't refer to raw IR fields, because the agent sees the IR only through the tools.

### 3.4 Tests and fixtures

| File | Content |
| ---- | ------- |
| `src/test/fixtures/iib/workspace/**` | A **synthetic** ACE workspace written for this repo (the repo requires original fixtures, not vendor samples). `OrderService` contains `OrderIntake.msgflow` (MQInput → ESQL Compute → Filter → Mapping → MQOutput, with the false branch and Compute failure going to the `AuditReject.subflow`, and the input catch going to a **deliberately missing** shared-library subflow), `ShipmentDispatch.msgflow` (MQInput on the shared `SHIPMENTS.OUT` queue → JavaCompute → HTTPRequest), ESQL with traps in comments and strings, an MSL map, and an application descriptor that references a shared library. `OrderPolicies` contains an `MQEndpoint` policy with a password value and a policy descriptor. |
| `src/test/fixtures/iib/ibm-node-palette.json` | IBM node lists used to check the catalog: the ACE 12 built-in nodes, the ACE 13 additions, IIB 9/10 and WMB nodes removed since, the verified `.msgflow` XMI type names, the ACE 12 discovery tokens, and the 200 ACE 13 discovery nodes, with their IBM source URLs |
| `src/test/unit/iib-discovery.test.ts` | 24 tests. **Node catalog** (section 10): IBM palette coverage, mapping-skill coverage, XMI types, discovery connector resolution, built-in connector IDs, a parse of real XMI types, and callable / MQTT / Scheduler linkage. **IIB:** detection (platform, version, confidence), full-file discovery with categories and no errors, trigger/action/gap conversion, ESQL file resolution, missing-subflow gap, shared-queue linkage, and subflow semantics. **Wiring:** fan-in, Filter branches, the input-node catch handler, RouteToLabel → Label, async response entry points, loops, and unreachable nodes. **Other:** the `migration_getArtifactDetails` IIB block, ESQL comment and string stripping, ESQL loop counting, map parsing, credential masking (MQ and user-defined policies), project references and versions, `#/actions` pointers, the discovery → planning handoff, and a malformed-XML failure. **Non-interference:** IIB parsers never claim `.xml`/`.xsd`/`.btm`/`.odx`/`.btproj`/`.json`/`.wsdl` or JS `.map` files. BizTalk detection, parser selection, and the `migration_getArtifactDetails` summary of every BizTalk artifact are unchanged. Every platform-specific skill has an IIB variant. |
| `src/test/integration/iib-migration.test.ts` | Stage handoff with fixed agent responses: detection → discovery → planning cache → conversion task plan, with disk reloads. The message-flow artifact ID is preserved at every step. Mirrors `tibco-migration.test.ts`. |

### 3.5 Documentation

| File | Change |
| ---- | ------ |
| `README.md` | Added IIB to the supported-platforms table, features, getting started, the architecture diagram, migration tests, and the project structure |
| `docs/IRExamples_IBMIIB.md` | Added a status note that the platform is now built in. The identifier changed from `ibm-iib` to `iib`. Outdated mappings were fixed: MQ → IBM MQ built-in (not Service Bus only), Compute → expressions or local functions (not Azure Functions), Aggregation → stateful workflow (not Durable Functions). |
| `docs/IRSchema.md`, `docs/UserFlow.md` | The placeholder identifier `ibm-iib` is now `iib`, which matches the implementation |
| `docs/IIB-Migration-Support-Change-Report.md` | This report |

---

## 4. How an IIB project moves through the stages

1. **Activation and detection**: opening a folder with `*.msgflow` activates the extension. `IIBDetector` reports `iib`, and the agent is given the `iib` skills.
2. **Discovery**: `ArtifactScanner` runs the IIB parsers. Then `IIBPostEnrichment` links ESQL files and flags missing library artifacts. `DependencyGraphService` and `LLMFlowGenerator` build `call-workflow` (subflow), `uses` (map), `references` (ESQL), and `shared-connection` (queue, DSN, policy) edges from standard IR fields. The agent then groups and analyses flows using the IIB skills.
3. **Planning**: the agent applies `logic-apps-planning-rules/iib` and `source-to-logic-apps-mapping/iib`. The `iib` block from `migration_getArtifactDetails` gives it a starting point: each node's Logic Apps target (`iib.nodes[].logicApps`) and `iib.gaps`.
4. **Conversion, validation, and deployment**: the shared skills (scaffold, workflow JSON, connections, local functions, no-stubs, runtime and cloud testing) use their IIB variants.

---

## 5. Design measures that protect BizTalk

| Risk | Measure |
| ---- | ------- |
| `findForPath` falls back across platforms, so an IIB parser could claim BizTalk files | IIB parsers only claim IIB-specific extensions (`.msgflow`, `.subflow`, `.esql`, `.policyxml`, `.descriptor`). `.map` files are only claimed after a content check. IIB parsers are registered **after** every BizTalk parser. |
| Detection could misclassify a BizTalk folder | `IIBDetector` returns `null` unless it finds `.msgflow`/`.subflow`, descriptors, or `.esql`. None of these exist in BizTalk projects. |
| Skill provisioning changes for BizTalk users | `SKILLS_VERSION` is unchanged, and the BizTalk skill folders are untouched |
| UI wording regressions | BizTalk strings and the glossary expression are textually unchanged. The new helper returns `'BizTalk'` by default, as the old ternaries did. |
| Shared enums | Only additive union members, so no existing value changed |
| Output of the shared `migration_getArtifactDetails` tool | The `iib` block is added only when `extensions.iib` exists, which only IIB parsers write. All other summary fields are built by the same code as before. A unit test checks that every BizTalk artifact's summary is unchanged, and the differential run compares the tool output byte-for-byte. |

---

## 6. Evidence that BizTalk is unaffected

| Check | Result |
| ----- | ------ |
| `git diff` on BizTalk-owned paths (`src/parsers/biztalk/**`, `resources/skills/*/biztalk/**`, `BizTalkDiscoveryReport.ts`, BizTalk fixtures and tests) | **Empty**. The same holds for MuleSoft and TIBCO parsers and skills. |
| **Differential run**: the original commit (`997d61d`, built in a temporary git worktree) and the modified build each scanned and detected the repo's BizTalk and TIBCO fixtures. The full output was compared, including every artifact's path, category, parser, platform, and complete IR. | **Byte-for-byte identical** (24,728 bytes each). BizTalk: 9 artifacts, detected `biztalk`, no alternative platforms. Repeated on the final code with a wider comparison that also covers agent tool output and provisioned skills, and the output was identical again (sections 9 and 10). |
| Existing suite (`npm test` = `tsc` + unit + integration) | Baseline was 70 unit + 2 integration passing. After the change: **94 unit (70 + 24 new) + 3 integration (2 + 1 new) passing**. |
| New non-interference tests | IIB parsers reject BizTalk and generic files. BizTalk detection has no `iib` alternative. No BizTalk-scan artifact uses the IIB parser. The `migration_getArtifactDetails` summary of every BizTalk artifact is unchanged. |
| Lint (`eslint src`, a CI gate) | Clean |
| Prettier | No new issues. The same 23 files were flagged before and after the change, and all new and edited files are Prettier-clean. |
| Production bundle (`node esbuild.js --production`) | Builds |

---

## 7. Validation against real IBM samples (read-only smoke test)

Each sample under `github-skills-vinay06/IIB-IBM-Samples` was scanned with platform `iib`:

| Sample | Detection | Files / parse errors | Highlights |
| ------ | --------- | -------------------- | ---------- |
| 1 TCP/IP | `iib`, 100%, ACE 11+ | 21 / 0 | TCPIPClientInput trigger flagged as a gap (no TCP connector), policies parsed |
| 2 Aggregation MQ | `iib`, 100%, ACE 11+ | 24 / 0 | FanOut → `BACKEND1`/`BACKEND2` → Backend flows → `BACKEND.REPLY` → FanIn, all linked by shared queue connections. Aggregate nodes flagged as gaps. |
| 3 SOAP temperature converter | `iib`, 95% | 24 / 0 | SOAPInput trigger, 4 generated subflows resolved via namespace URIs (`gen/...`) |
| 4 SOAP aggregation async | `iib`, 100% | 61 / 0 | 15 flows. SOAPAsyncRequest/Response flagged as correlation gaps. |
| 5 ACE CustomerAPI | `iib`, 100%, ACE 11+ | 25 / 0 | RouteToLabel → Switch with 6 label cases, 5 operation subflows as `call-workflow`, ESQL modules resolved to `CustomerRouter.esql`/`CustomerService.esql`, shared `CUSTDB` data source |

After the validation fixes (section 9), all 36 flows in the fixture and samples (103 actions) were re-checked:

- No `runAfter` cycles, no IR validation errors in flow documents, and no unreachable-action warnings.
- 15 input-node error handlers and 8 any-joins were recorded.
- The asynchronous SOAP response threads in sample 4 are entry points with intact `runAfter` chains.
- Dependency-graph edge counts are unchanged: fixture 3, aggregation 9, CustomerAPI 11.

---

## 8. Known limitations and suggested follow-ups

1. **The parser does not unzip `.bar` files.** They are detected (as an indicator) and the dependency skill tells the agent to extract them when needed.
2. **DFDL and MRM message models** are discovered as schemas. Converting them to flat-file XSD is an agent-guided gap, not automated.
3. **`runAfter` holds one predecessor per action.** IIB fan-in (`joinMode: "any"`) and loops have no direct `runAfter` form. The other wires are in `alternatePredecessors`, and the full wiring is in `iib.wires`. The agent restructures them in Logic Apps, for example by repeating a shared tail in each branch or by using Try/Catch scopes.
4. **Cross-platform fallback for generic files (existing behavior, unchanged).** In any non-BizTalk scan, a file that no platform parser claims can be claimed by another platform's parser:
   - `.xsd` files go to the BizTalk schema parser. Their IR says `biztalk` and carries that parser's duplicate-ID validator error (`STRUCT_041`).
   - `swagger.json` and `server.conf.yaml` go to the MuleSoft API-spec stub.

   The same happens today for TIBCO and MuleSoft. Only the BizTalk discovery report reads the per-artifact platform label, and it is used only for BizTalk projects, so the effect on IIB is cosmetic. It was left alone on purpose, because changing it would affect BizTalk parser selection.
5. **`migration_readReferenceDoc` has no IIB documentation corpus.** It only has BizTalk and Logic Apps docs. The IIB skills fill this gap. An IIB doc corpus could be added later.
6. **Extra tests could be added:** parser unit tests for every node family.
7. **Accepted IR validator warning:** IIB maps reference schemas by file name (`schemaRef: "OrderSchema.xsd"`), so the per-document validator reports `SEM_032`. `DependencyGraphService` resolves these names across artifacts to build map → schema edges, so the references are kept as they are.
8. **Skill re-provisioning:** `SKILLS_VERSION` is unchanged, so BizTalk workspaces are not rewritten. A workspace already provisioned for another platform at the same skills version keeps those skills if it is reused for IIB (existing behavior for every platform). Use a fresh workspace for IIB, or delete `.github/skills` first.

---

## 9. Validation run

After implementation, the agent was validated end to end. The run covered static gates, agent tool contracts, IR quality, discovery graphs, skill provisioning, the stage handoff, packaging, BizTalk non-interference, and an independent code review.

| Area | How it was checked | Result |
| ---- | ------------------ | ------ |
| Build, lint, tests | `tsc` (also with the `noUnused*` flags), `eslint src`, `npm test`, Prettier, `node esbuild.js --production` | All pass: 87 unit and 3 integration tests at the time of this run (section 10 has the current totals). The Prettier dirty set equals the 23-file baseline. |
| Skill contracts | Script check of every `migration_*` tool name, `category` value, `/serviceProviders/*` ID, and skill cross-reference in the 13 IIB skills | All exist. The only unknown name, `migration_discovery_storeAnalysis`, appears in a "Do NOT call" line copied from the BizTalk/MuleSoft skills. |
| Agent tools | The real LM tools registered against a mocked VS Code, then `migration_listArtifacts` and `migration_getArtifactDetails` called on the BizTalk, TIBCO, and IIB fixtures | Category filters work for `flow`, `esql`, `map`, and `policy`. `migration_getArtifactDetails` exposed none of the IIB data the skills rely on. Fixed (finding 1). |
| IR quality | The repo's `IRValidator` over the BizTalk, TIBCO, and IIB fixtures and the 5 IBM samples | IIB fixture: 0 invalid documents after fixes 2 and 3. The remaining sample errors are the BizTalk schema parser's existing `STRUCT_041` on `.xsd` files (limitation 4). |
| Discovery graphs | `LLMFlowGenerator.buildArtifactConnectionGraph` and `DependencyGraphService` on the fixture and samples 2 and 5 | Subflow `calls`, map `uses`, ESQL `references`, map → schema, and `shared-connection` (queue, DSN) edges all resolve |
| Skill provisioning | `AgentFileProvisioner` run for `iib`, `biztalk`, `mulesoft`, and `tibco` | IIB gets its 13 variants. The generic and stub skills match the other non-BizTalk platforms. |
| Stage handoff | New integration test `iib-migration.test.ts` | Passes, with no warning or error logs |
| Packaging | `vsce ls`, and `vsce package --no-dependencies` (the CI command) | All 13 IIB skills packaged, with no `src/` or `docs/` files. The `prepublish` step changed only the `generatedAt` timestamp in `catalog.json`, which was reverted. |
| BizTalk non-interference | HEAD `997d61d`, built in a temporary worktree, compared with the final build. Compared: BizTalk and TIBCO detection, scan and full IR, the flow-group connection graph, output of `migration_listArtifacts` / `migration_getArtifactDetails` / `migration_searchArtifacts`, and the skills provisioned for BizTalk, MuleSoft, and TIBCO. | **Byte-for-byte identical** (948,905 bytes each). The baseline dump was also confirmed to be deterministic. |

### Findings fixed during validation

| # | Finding (source) | Fix |
| - | ---------------- | --- |
| 1 | `migration_getArtifactDetails` did not return the node graph, ESQL resolution, or gaps that the IIB skills tell the agent to use (validation) | Added the IIB-only `iib` block (section 3.2) and pointed the skills at it |
| 2 | The policy IR document ID collided with its connection ID (`STRUCT_041`) (validation) | The document ID is now `iib-policyfile-<file>` |
| 3 | Gap `affectedElements` and custom-code `usedBy` used `/actions/<id>` instead of the IR pointer form `#/actions/<id>` (validation) | Fixed |
| 4 | `runAfter` had four problems (code review):<br>• It merged every incoming wire into an AND-join that could never be satisfied.<br>• Input-node `catch` handlers ran alongside the main path for every message.<br>• Label nodes (RouteToLabel targets) ran unconditionally at the start of every run.<br>• Filter branches were lost. | New wiring model (section 3.1): one primary predecessor, `alternatePredecessors` / `joinMode`, `branches` / `cases`, RouteToLabel → Label, input-node error handlers, async-response entry points, and `unreachableNodes`. Validation also found that async-response nodes were not entry points; this was fixed before the final run. |
| 5 | The ESQL loop count included `END WHILE` / `END REPEAT`. Two loops counted as four, which crossed the "needs a local function" threshold (code review) | Only loop openings are counted: `WHILE`, `REPEAT`, `LOOP`, `FOR … AS` |
| 6 | Policy masking missed common credential names such as `apiKey`, `pwd`, `accessToken`, and `connectionString` (code review) | A wider name pattern, plus a value check for embedded credentials |
| 7 | The policy IR had an empty `source.application` (validation) | Set to the policy project folder |

The code review found no BizTalk, MuleSoft, or TIBCO regressions.

---

## 10. Enterprise node coverage expansion (IBM documentation)

**Request:** make the IIB support comprehensive by using IBM documentation to cover almost every node an enterprise uses, and make the IIB skills cover everything that the IIB modernization plugin's skills cover. The plugin stays read-only; its knowledge is adapted to Logic Apps in this repo's `iib` skills.

### 10.1 Sources

| Source | Used for |
| ------ | -------- |
| IBM Documentation "Built-in nodes" for <a href="https://www.ibm.com/docs/en/app-connect/13.0.x?topic=development-built-in-nodes">ACE 13.0.x</a>, <a href="https://www.ibm.com/docs/en/app-connect/12.0.x?topic=development-built-in-nodes">ACE 12.0.x</a>, <a href="https://www.ibm.com/docs/en/integration-bus/10.0.0?topic=development-built-in-nodes">IIB 10.0.0</a> and <a href="https://www.ibm.com/docs/en/integration-bus/9.0.0?topic=development-built-in-nodes">IIB 9.0.0</a> | The node list: every Toolbox and Connector node, the discovery connector nodes, and the "not supported" notes |
| IBM pages for the ACE 13 nodes (If, Terminate, Log4j, JSONata Mapping, AMQP Consumer / Producer), "Discovery connector request nodes", "Changes to nodes in IIB 9.0", the legacy-resources page, and the IIB 10.1 behavioural changes | Node behaviour (terminals, commit / rollback replies, JSONata, AMQP 1.0) and which nodes were removed in which version |
| IBM `ot4i` tutorial flows and other public `.msgflow` files | The XMI type names used in real flows (for example `ComIbmApplicationConnectorRequest_servicenow`, `com_ibm_connector_kafka_ComIbmEventInput`, `ComIbmJMSClientInput`, `ComIbmCICSIPICRequest`) and the ACE 12 discovery tokens |
| Microsoft Learn: connector reference, Logic Apps built-in connector reference, IBM MQ built-in reference, SAP connector setup, workflow expression functions reference | Which application has a Logic Apps connector (API name or service provider ID, triggers, Preview / Independent Publisher status). It also confirmed the MQ operation IDs and browse-lock semantics, the SAP NCo folder `lib/builtinOperationSdks/net472`, and the expression functions that the skills cite. |
| `resources/referenceWorkflowsAndConnections` | Built-in service provider IDs and their casing (`AzureBlob`, `AzureCosmosDB`, `OpenAI`, `rabbitmq`, `serviceBus`, `eventHub`, `sap`) and the RabbitMQ operations |

### 10.2 What the research found

- **ACE 13 palette:** the ACE 12 palette plus Log4j, If, Terminate, JSONata Mapping, AMQP Consumer and AMQP Producer, for 116 Toolbox and Connector nodes (plus the subflow Input / Output terminals). IIB 10 adds Publication (renamed MQPublication), Check, the SCA nodes and DecisionService. IIB 9 adds PHPCompute and the Twineball sample adapter. Older nodes include the WMB legacy nodes (DataInsert / DataUpdate / DataDelete, Extract, Warehouse) and the nodes removed in IIB 9 (Real-time, SCADA, MQe).
- **Discovery connectors:** 97 applications in ACE 12 and 200 nodes in ACE 13 (56 Input, 144 Request), for 146 applications in total. 74 have a Logic Apps connector (6 built-in, 68 managed; 20 of them Preview or Independent Publisher) and 72 have none. 23 of the 56 applications with an IBM Input node have a connector trigger.
- **A correctness bug:** real `.msgflow` files store several connector nodes under names that differ from the palette name, and before this change they resolved to "unknown node" gaps:
  - Kafka, MQTT, LoopBack and Salesforce (no discovery) use `com_ibm_connector_<x>_ComIbm<Kind>`.
  - Discovery connectors use `ComIbmApplicationConnector(Input|Request)_<token>`.
  - The WSRR lookup nodes use `SRRetrieveITService` / `SRRetrieveEntity`.

  JMS, HTTP, CICS, XSLT, Mapping and callable-flow XMI names were already handled.

### 10.3 Code changes

| File | Change | Why |
| ---- | ------ | --- |
| `src/parsers/iib/IIBDiscoveryConnectors.ts` (new) | Table of the 146 applications: IBM `applicationConnectorType` tokens, Input availability, Logic Apps connector, trigger, Preview flag and connection category. `lookupDiscoveryConnector()` resolves `ApplicationConnector(Input\|Request)_<token>`, `com_ibm_connector_<token>_ComIbm<Kind>` and palette names (`SalesforceInput`, `Microsoft Teams Request`), including vendor-prefix variants (`msteams`, `cloudant`). | One place for the IBM application → Logic Apps connector decision, checked against Microsoft Learn |
| `IIBNodeCatalog.ts` | New nodes: Log4j, If (`JSONataIf`), Terminate, AMQP Consumer / Producer, and Twineball Input / Request. XMI aliases for Kafka, MQTT, LoopBack, Salesforce and the WSRR nodes. JSONata Mapping notes. The discovery fallback in `lookupNodeMapping()` (cached per application and node kind) and `isKnownNodeType()`; the mapping carries the `discovery` entry. CICS / IMS connector IDs now match the service providers (`cicsProgramCall`, `imsProgramCall`). ODMRules and DecisionService use the IR gap category `rules`. | Every IBM palette node and real XMI type resolves to a Logic Apps target or a classified gap |
| `IIBMessageFlowParser.ts` | New trigger and action config keys for discovery and AMQP nodes (`applicationConnectorType`, `sourceAddress`, `targetAddress`, `hostname`, `virtualHost`, ...). The If node's `Else` terminal becomes the Switch `default` (Route keeps its exact `default`). New IR connections: `iib-saas-<token>`, one per application (typed `salesforce`, `dynamics365`, `sharepoint`, `storage-blob`, `service-bus`, ..., or `rest` when there is no connector), and `iib-amqp-<address>`. `extensions.iib.nodes[].paletteName` is set when the XMI type differs from the palette name. Discovery gap titles use the application name. | Gives the agent the operation, account and connection grouping it needs, and readable names in reports |
| `index.ts` | Exports the discovery API | |

None of these files is used by the BizTalk, MuleSoft or TIBCO parsers.

### 10.4 Skill changes

| Skill (`iib` variant) | Change |
| --------------------- | ------ |
| `source-to-logic-apps-mapping` | New sections, generated from the catalog so they match the code: **Discovery Connector Nodes** (XMI forms, eight migration rules, and a table of the 146 applications with token, IBM nodes, Logic Apps connector, API name or service provider ID, and trigger) and **Complete Node Reference (IBM Palette)** (141 rows by palette drawer with `.msgflow` type, Logic Apps target and gap). Other additions: Decision Services and Salesforce; AMQP, Kafka and MQTT rows; CDC and LoopBack rows; rows for If, Terminate, Log / Log4j, JSONata Mapping, Scheduler, Check and the legacy nodes; more gap rows; Quick Lookup and Coverage Summary updates; a full table of contents; `AzureBlob` casing. Also added in this request: the complete ESQL construct catalog, body domains and header trees, JavaCompute / .NET / Mapping-node detail, and parity rules per node family (listener, file, aggregation, SOAP, timers and callable flows). |
| `analyse-source-design` | Inventory checklist per node family (now including Kafka, MQTT, AMQP, the discovery XMI token, Map Inputs and schemas, JSONata and the ACE 13 routing nodes), complexity rubric, and gap-type vocabulary |
| `dependency-and-decompilation-analysis` | Dependencies of discovery, AMQP, JSONata Mapping, Log4j, ODM, LoopBack, CDC, callable and adapter nodes |
| `detect-logical-groups` | Grouping rules for callable flows, topics and addresses, async pairs and timer pairs. Discovery applications alone do not force a group. |
| `logic-apps-planning-rules` | Connector decisions per node family: built-in vs managed discovery targets, Preview connectors, AWS SigV4, AMQP, KafkaRead and the ACE 13 routing nodes |
| `connections-json-generation-rules` | More ACE connection sources (Kafka, JMS, MQTT, AMQP, SAP, CICS / IMS, Connect:Direct / FTE, WSRR / HTTP, discovery credentials and policy projects) and managed API connections |
| `runtime-validation-and-testing` | IIB / ACE parity evidence, including If / Terminate replies, discovery connectors and messaging re-platforming |
| `dotnet-local-functions-logic-apps` | Porting rules for ESQL, JavaCompute and .NET semantics, plus JSONata, KafkaRead, AMQP publishing, vendor SDKs and LDAP |
| `cloud-deployment-and-testing` | Managed API connections: `Microsoft.Web/connections` (V2), the managed-identity access policy, runtime URL and authentication parameters, and OAuth consent |

**Coverage of the IIB modernization plugin skills** (`iib-to-springboot-modernization`):

| Plugin skill | Covered by (this repo's `iib` skills) |
| ------------ | ------------------------------------- |
| `iib-message-flow-to-spring-boot` | `source-to-logic-apps-mapping` (Node Mappings, Complete Node Reference, Flow Construct Mappings) and the parser node catalog |
| `iib-esql-to-spring-boot` | `source-to-logic-apps-mapping` (ESQL construct coverage) and `dotnet-local-functions-logic-apps` §10a |
| `iib-parsers-to-spring-boot` | `source-to-logic-apps-mapping` (Message Domains and Headers) |
| `iib-mapping-node-to-spring-boot` | `source-to-logic-apps-mapping` (Mapping node and graphical data maps) |
| `iib-javacompute-node-to-spring-boot` | `source-to-logic-apps-mapping` (JavaCompute nodes) and `dotnet-local-functions-logic-apps` §10a |
| `iib-file-nodes-to-spring-boot` | Parity rules: File, FTP/SFTP and Managed File Transfer |
| `iib-listener-flow-to-spring-boot` | Parity rules: Listener, Transaction and Ordering Semantics |
| `iib-aggregation-node-to-spring-boot` | Parity rules: Aggregation, Collector, Group and Sequence |
| `iib-soap-nodes-to-spring-boot` | Parity rules: SOAP Parity |
| `modernization-assessment`, `assessment-review`, `manual-migration-parity-assessment` | `analyse-source-design`, `dependency-and-decompilation-analysis`, `detect-logical-groups`, and `runtime-validation-and-testing` §2b |
| `modernization-planning`, `modernization-execution`, `modernization-review`, `modernization-reporting` | `logic-apps-planning-rules`, `conversion-task-plan-rules`, and the extension's existing planning, conversion and validation stages |
| `spring-boot-code-conventions`, `organization-convention-pack`, `java-build-validation`, `openapi-spec-generation`, `containerization`, `deployment` | Specific to the Spring Boot / Java target. The Logic Apps counterparts are the existing `scaffold-logic-apps-project`, `workflow-json-generation-rules`, `no-stubs-code-generation` and `cloud-deployment-and-testing` skills. |

### 10.5 Tests

- `src/test/fixtures/iib/ibm-node-palette.json` (new) holds the IBM lists with their source URLs (section 3.4).
- Seven new unit tests in the "IBM IIB / ACE node catalog" block:
  1. Every IBM palette node (ACE 12, ACE 13, older versions) is known, and the catalog has no node that IBM does not document.
  2. The mapping skill has a row for every IBM node and every discovery application.
  3. Every verified XMI type resolves to its palette node.
  4. Every ACE 12 token and ACE 13 discovery node resolves to its own application, with an Input node exactly where IBM ships one.
  5. Built-in connector IDs exist in the reference catalog.
  6. A parse of real XMI types. It covers the Kafka trigger, If with its Else default, and Terminate. ServiceNow resolves to a managed connector with no gap, UKG to a Preview connector with a low gap, and The Weather Company (no connector) to HTTP with a medium gap. GitHub Input, Service Bus Input and AMQP Consumer become triggers, and an unknown discovery token stays unmapped. It also checks the `iib-saas-*` / `iib-amqp-*` connections and `paletteName`.
  7. Callable flows link through `iib-callable-<endpoint>`, plus the MQTT topics and the Scheduler timer trigger.

### 10.6 Validation

| Check | Result |
| ----- | ------ |
| `tsc`, `eslint src`, Prettier (`src/**/*.ts`) | Pass. The Prettier dirty set still equals the 23-file baseline. |
| Unit and integration tests | 94 unit (70 baseline + 24 IIB) and 3 integration, all passing |
| Production bundle (`node esbuild.js --production`) | Builds |
| IBM samples 1–5 and the IIB fixture | Same as section 7: 36 flows, 103 actions, 8 any-joins, 15 error handlers, no `runAfter` cycles, no IR errors, no unmapped node types |
| BizTalk differential (HEAD `997d61d` built in a temporary worktree, compared with this build) | **Byte-for-byte identical** (948,905 characters). `git diff` on BizTalk, MuleSoft and TIBCO parser, skill and fixture paths is empty. |
| Independent code review | REVIEW_RESULT |

### 10.7 Not verified and limitations

- IBM has not published the XMI type names of AMQP Consumer / Producer and JSONata Mapping, and no public flow uses them. The catalog accepts the palette names and the likely connector-style names. `If` → `ComIbmJSONataIf` is inferred from the ACE 12.0.12 Toolkit node definitions.
- The `applicationConnectorType` tokens of the discovery nodes added in ACE 13 are not published. They resolve by palette name and by the normalized application name, which is the form most tokens take.
- Connector availability (Microsoft Learn) and the IBM node lists reflect the documentation at the time of this change. Preview and Independent Publisher connectors can change, so the skill tells the agent to confirm each operation before use.
- The parser identifies the application and its connector. The operation, object and filters of a discovery node stay in `sourceMapping.iib.properties`, and the agent maps them with the skill.
