---
name: dependency-and-decompilation-analysis
description: Rules for discovering, analysing, and classifying missing dependencies during IBM App Connect Enterprise (ACE) / IBM Integration Bus (IIB) flow analysis. Covers shared libraries, subflows, ESQL modules and PATH resolution, JavaCompute JAR decompilation, message models, policies, user-defined nodes, and what blocks migration.
---

# Skill: Dependency and Decompilation Analysis

> **Purpose**: Authoritative rules for discovering and classifying dependencies during IBM ACE / IIB flow analysis. Follow exactly.

---

## 1. Dependency Discovery

Call `migration_listArtifacts` to build the inventory. Include `flow` (`.msgflow`, `.subflow`), `esql`, `map`, `policy`, `schema` (`.xsd`, `.wsdl`), `custom-code` (`.java`, `.jar`), `config` and `other` (descriptors, `.mqsc` and archives).

Use the native Toolkit projects as the source, not a paired `*-springboot` example or the `testdata` directory. Scan shared projects alongside their consumers. If a folder includes both source and replacement implementations, narrow the discovery scope to the IBM projects so replacement Java classes and configuration are not mistaken for source dependencies.

Then examine, for every flow in the group:

| Source                                                                             | What to resolve                                                                                                          |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `application.descriptor` / `library.descriptor`                                    | `<libraryName>` / shared-library references — each referenced library MUST be present as a project in the source folder  |
| `.project` `<projects>`                                                            | Referenced Toolkit projects (libraries, Java projects, policy projects)                                                  |
| `SubflowInstance` nodes                                                            | The `.subflow` file (or legacy `.msgflow` used as a subflow) named by the node's XMI type                                |
| `computeExpression` / `filterExpression`                                           | `esql://routine/<schema>#<Module>.Main` → the ESQL module in that broker schema                                          |
| ESQL `PATH` and `CALL` statements                                                  | Functions/procedures resolved via `BROKER SCHEMA` + `PATH` — possibly in another library                                 |
| ESQL `LANGUAGE JAVA EXTERNAL NAME "pkg.Class.method"`                              | The Java class (source or JAR)                                                                                           |
| `JavaCompute` node `javaClass` property                                            | The Java class and every JAR it imports                                                                                  |
| `Mapping` node `mappingExpression`                                                 | The `.map` file and any submaps, plus custom ESQL/Java/XPath functions it calls                                          |
| Parser/domain properties (`messageSetProperty`, `messageTypeProperty`, DFDL `xsd`) | Message model schemas (XSD / DFDL / legacy MRM message sets)                                                             |
| Policy references (`{PolicyProject}:Policy`)                                       | The `.policyxml` file in the named project, including TCP/IP policies referenced by `connectionDetails`                  |
| Unknown node XMI classes                                                           | User-defined node plug-in (`.jar` + `.msgnode` / Java plug-in project)                                                   |
| SOAP nodes `wsdlFileName` and `service.descriptor`                                 | WSDL/XSD imports, and each operation's port type, binding and generated flow or subflow                                  |
| MQ setup (`.mqsc`)                                                                 | Read queue and queue-manager definitions as dependency evidence; do not execute the source setup script during discovery |

### 1.1 Mandatory Coverage Guardrails [**NO FALSE NEGATIVES**]

1. Build the dependency candidate list from **flow node properties, ESQL references and descriptors**, not from a folder file loop.
2. Do NOT assume "all `.jar` files were decompiled" means dependency analysis is complete.
3. Treat any subflow, ESQL routine, library, schema, policy or Java class referenced by a flow in the group as a dependency candidate until explicitly resolved.
4. If a referenced item cannot be located in scanned source artifacts, mark it missing (fail-closed).
5. Every parser-reported `unresolved subflow`, `unresolved ESQL module` or `UNINVENTORIED_NODE` gap is a dependency candidate — resolve it or record it as missing.
6. `.msgflow`, `.subflow`, `.esql`, IBM graphical `.map`, `.policyxml`, and Toolkit `.project` files have ACE-specific parsers. Check raw descriptors, WSDL imports and their schemas when the ACE IR does not summarize them; presence in the inventory is not dependency closure. `.bar` and `.zip` files are inventoried, not unpacked by the discovery parser. If an archive is the only copy, request exported Toolkit source or scan a separately extracted source project; compiled BAR content alone does not replace missing editable source.

Anti-pattern to avoid:

- Listing only `.jar` files at the workspace root and concluding dependency closure from that result.

---

## 2. ESQL Resolution Procedure

1. For each `esql://routine/<schema>#<Module>.Main` reference, locate an `.esql` file whose `BROKER SCHEMA` equals `<schema>` and which contains `CREATE COMPUTE|FILTER|DATABASE MODULE <Module>`.
2. For each `CALL <routine>(…)` or function call inside that module, resolve the routine in this order: same module → same broker schema → every schema listed in `PATH` → referenced shared libraries.
3. For `LANGUAGE JAVA` procedures, resolve the `EXTERNAL NAME` class per §3.
4. For `LANGUAGE DATABASE` procedures, record the stored procedure name and data source — the stored procedure itself is a database-side dependency (`origin="third-party"` or `"custom"`, `severity="warning"` unless its logic must be ported).
5. Record `EXTERNAL` (user-defined property) variables — each needs a target app setting.

---

## 3. Java Class / JAR Analysis Procedure

### 3.1 When to Decompile

Do NOT blindly decompile every `.jar`. Decompile **on demand** when a reference is encountered:

- A `JavaCompute` node's class is not present as `.java` source.
- An ESQL `LANGUAGE JAVA` procedure's class is not present as `.java` source.
- A map custom Java function's class is not present as `.java` source.
- A user-defined node plug-in is referenced by a flow.
- A class is imported by flow-used Java code but its source is not in the workspace.

### 3.2 How to Decompile

1. If `.java` files exist (Java project `src/` folders), read them directly — no decompilation needed.
2. For JAR files without source, attempt decompilation:
    - Run `cfr <JarPath> --outputdir out/__decompiled__/<JarName>/` in the terminal.
    - Alternatively, use `jar xf <JarPath>` to extract and then decompile `.class` files.
3. ALWAYS write decompilation output to `out/__decompiled__/` in the **current migration workspace directory**. NEVER write to the source folder or any other external location.
4. Read the decompiled `.java` files to understand classes, methods, and business rules.
5. If decompilation fails (obfuscated, native), mark it as a critical missing dependency.

### 3.3 Recursive Dependency Tree Resolution [**IMPORTANT**]

After reading a Java class, walk its dependency tree:

1. Read `import` statements, type references and method calls.
2. For each referenced library, check whether it exists in the source folder (`.jar`, `.java`).
3. If it is a `.jar` in the source folder but not yet decompiled — decompile it too (repeat §3.2).
4. Continue recursively.
5. **Stop recursion** when a dependency is:
    - Already analysed, OR
    - A standard IBM ACE runtime API (`com.ibm.broker.plugin.*`, `com.ibm.broker.javacompute.*`, `com.ibm.broker.config.*`) or Java runtime library (`java.*`, `javax.*`) — record ACE API usage so conversion can replace it, OR
    - Not found in the source folder → mark as missing dependency.

### 3.4 Decompilation Checklist

Before moving to classification, confirm:

- [ ] Every JavaCompute class, ESQL Java procedure class and map Java function used by the group has source or decompiled code
- [ ] Every child JAR discovered inside that code has also been traced recursively
- [ ] Usage of `MbMessage`, `MbElement`, `MbMessageAssembly`, `MbOutputTerminal.propagate`, `MbSQLStatement` is catalogued (these map to workflow inputs/outputs, not .NET libraries)
- [ ] Shared utility classes referenced by multiple flows are catalogued

### 3.5 Verification Gates Before "No Missing Dependencies"

You MUST pass all gates below before storing an empty `missingDependencies` array:

1. **Reference-to-artifact gate**: every subflow, ESQL routine, map, schema, policy, library and Java type referenced by the group maps to one of: source present, decompiled JAR present, or an explicit missing-dependency entry.
2. **Instantiation/call-site gate**: if Java code constructs or casts to external types (e.g. `new CustomService()`), the implementing library is mandatory.
3. **Import/type gate**: an import of a custom package with no resolvable artifact is NOT ignored; it must be justified as unused by symbol-level evidence or marked missing.
4. **Flow relevance gate**: unresolved dependencies in code paths executed by the analysed flow are `migrationRelevant=true`; if they block non-stub implementation, set `severity=critical` and `blocksMigration=true`.

If any gate fails, do NOT return zero missing dependencies.

---

## 4. Source vs Decompiled Precedence

- If the source (`.esql`, `.java`, `.map`, `.subflow`, `.xsd`) for a referenced item is PRESENT in the scanned source folder, do NOT mark it as missing.
- Only mark a dependency as missing when NEITHER source NOR understandable decompiled code is available.
- A reference alone (`PATH` entry, `import`, library name) does not resolve dependency status; resolution requires the implementation to be available.

---

## 5. What Counts as Missing

- Shared libraries named in `application.descriptor` / `.project` that are not in the source folder.
- Subflows referenced by `SubflowInstance` nodes that are not in the source folder.
- ESQL modules/routines referenced by Compute/Filter/Database nodes or `CALL` that cannot be resolved via schema + `PATH`.
- JavaCompute / ESQL Java / map Java classes with neither source nor decompilable JAR.
- User-defined node plug-ins (unknown XMI node classes) without source.
- Message models (XSD, DFDL schemas, MRM message sets) referenced by parser properties but not present.
- WSDLs/XSDs referenced by SOAP nodes but not present.
- Policies referenced by flows but not present in any policy project.
- Runtime configuration the target needs: queue manager connection details, JDBC data sources (ODBC DSNs in IIB), security identities (`mqsisetdbparms` / `mqsicredentials` aliases), keystores/truststores, server.conf.yaml overrides, and BAR override properties. Record them as `type="other"` with `severity="warning"` — they are configuration, not code.

---

## 6. Classification

Each missing dependency MUST have:

| Field               | Type    | Description                                                                                                                                                                                                  |
| ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                | string  | Unique identifier                                                                                                                                                                                            |
| `name`              | string  | Dependency name                                                                                                                                                                                              |
| `type`              | string  | `library` / `subflow` / `module` (ESQL) / `map` / `schema` / `jar` / `connector` (policy or user-defined node) / `custom-code` / `other`                                                                     |
| `origin`            | string  | `standard-platform` (IBM ACE built-in API/node) / `standard-framework` (Java runtime) / `third-party` / `custom` / `unknown`                                                                                 |
| `severity`          | string  | `critical` / `warning` / `info`                                                                                                                                                                              |
| `referencedBy`      | array   | Artifact names that reference this dependency                                                                                                                                                                |
| `reason`            | string  | Why it is needed                                                                                                                                                                                             |
| `blocksMigration`   | boolean | True if it prevents a complete non-stub implementation                                                                                                                                                       |
| `migrationRelevant` | boolean | False for build-only or design-time-only dependencies (e.g. Toolkit test projects, `.mset` editor metadata)                                                                                                  |
| `resolution`        | string  | MUST follow format: "Add the source code or binary for {name} to the migration source folder and re-run discovery." Do NOT suggest code changes or workarounds — the user must provide the missing artifact. |

Also provide: `summary` (string), `allCriticalResolved` (boolean), `counts` ({ critical, warning, info }).

### 6.1 Severity Guidance

| Missing item                                                          | Severity   | blocksMigration |
| --------------------------------------------------------------------- | ---------- | --------------- |
| ESQL module / subflow / JavaCompute class on the executed path        | `critical` | `true`          |
| User-defined node plug-in used by the flow                            | `critical` | `true`          |
| Message model needed to parse the input or build the output           | `critical` | `true`          |
| Shared library that only supplies schemas available elsewhere         | `warning`  | `false`         |
| Policy / runtime configuration (endpoints, credentials, data sources) | `warning`  | `false`         |
| Design-time-only artifacts                                            | `info`     | `false`         |

### 6.2 Fail-Closed Decision Rule

When evidence is incomplete or ambiguous, default to marking the dependency as missing with appropriate severity rather than reporting full resolution.

A "no missing dependencies" conclusion is valid only when all verification gates in §3.5 pass with explicit evidence.
