---
name: runtime-validation-and-testing
description: Rules for runtime validation and end-to-end testing of converted Logic Apps Standard projects. Covers func start validation, local E2E test matrix, splitOn verification, retry/timeout adaptation, test reporting, and no-source-platform-infra policy.
---

# Skill: Runtime Validation and Testing

> **Purpose**: Authoritative rules for validating and testing converted Logic Apps Standard projects. Follow exactly.

---

## 1. Runtime Validation

- Run `func start --verbose` in the generated project folder.
- Check for errors in the output.
- Fix any issues found (bad connections, missing settings, schema errors).
- Re-run until the runtime starts cleanly with no errors.

---

## 2. Local E2E Test Matrix

Test ALL workflows end-to-end locally. Run EVERY scenario:

1. **Happy path** — valid input, expected successful output.
2. **Error/failure path** — invalid or malformed input, verify error handling works.
3. **Cross-workflow chain** — if workflow A triggers workflow B, test the ENTIRE chain.
4. **Timeout/retry path** — if any workflow has timeout or retry logic, test it.
5. **Resubmission path** — if the flow supports message resubmission, test it.
6. **SplitOn check** — if any trigger returns an array and uses a `For_each` loop instead of `splitOn`, refactor to use `splitOn` and re-test.

Trigger each workflow based on trigger type:

- HTTP → `curl` / `Invoke-WebRequest`
- File → place file in `mountPath`
- Service Bus → send message
- Timer → check logs

If a workflow fails, fix the issue and re-test until all scenarios pass.

---

## 2a. Output Content Validation

Workflow completion (status = Succeeded) is NOT sufficient. For every output produced during E2E testing, perform **field-level content validation**:

1. **Parse every output file/message** — read the actual XML/JSON content produced by each workflow action that writes to an external destination (file, HTTP response, queue message).
2. **Verify non-empty fields** — every element/property that should carry a value from the source message MUST be non-empty. Flag any empty elements that should contain propagated data.
3. **Verify value propagation** — trace key business fields (IDs, amounts, dates, counts) from input through every transformation to output. Confirm the correct value appears at each stage.
4. **Verify constant/static values** — check that hardcoded values (status codes, acknowledgment strings, booleans) match the expected constants from the source orchestration logic.
5. **Verify collection preservation** — if the source message contains repeating elements (arrays/lists), confirm all items survive through mass-copy/pass-through transforms (not just the first item).
6. **Compare against source behavior** — determine what the source platform (BizTalk, MuleSoft, TIBCO, IBM IIB/ACE, etc.) would produce for the same input, and verify the migrated Logic App produces semantically equivalent output.

If any field is empty, truncated, or contains the wrong value, treat it as a **test failure** even if the workflow status is Succeeded. Fix the root cause (wrong action input, incorrect XSLT XPath, missing mapping) and re-test.
### 2b. IIB / ACE Parity Evidence

Test the behaviours that IIB reproduces implicitly, not only the happy path:

- **Every wired terminal path**: `failure`, `catch`, `timeout`, Filter `true` / `false` / `unknown`, Route and RouteToLabel cases including `default`, `No match`, `End of Data`, `Finish File`, `Alternate` (JavaCompute), `Fault` (SOAPRequest), `Unknown` / `Timeout` (AggregateReply). Unwired failure / catch must show the source consequence (rollback, backout, HTTP 500).
- **Poison messages**: a message that always fails reaches the backout queue / DLQ after the backout threshold, and is not lost or retried forever.
- **Ordering and concurrency**: ordered flows keep order; duplicate deliveries are idempotent.
- **Parsers and encodings**: round-trip each body format (XML namespaces and attributes, JSON null vs missing vs empty, flat-file records, CCSID / encoding conversions, MQ `MsgId` / `CorrelId` bytes).
- **ESQL semantics**: NULL handling and field deletion, 1-based string positions, DECIMAL precision and rounding, date formats and time zones, `CARDINALITY` / repeating elements.
- **Files**: record detection boundaries (fixed length remainder, delimiter Postfix vs Infix, skip first record), empty file, archive / backout / failure folders, Finish-File staging.
- **Correlation**: aggregation timeout with partial replies, late and unknown replies, async SOAP / HTTP callbacks.
- **ACE 13 routing**: If conditions in order with the Else path; Terminate with Commit and with Rollback, including the automatic reply (HTTP 204 / fault, SOAP fault) when no reply node ran.
- **Discovery connectors and SaaS**: run each operation against a sandbox account; validate requests and responses against the schemas connector discovery generated; test the Input path (trigger, polling high-water mark, or webhook) and the Failure path.
- **Messaging re-platforming** (JMS, AMQP, Kafka, MQTT): durable subscriptions, acknowledgement mode, consumer-group offsets, QoS and redelivery.

Record each source construct with its status (`mapped`, `partial`, `unsupported`) and the test that proves it in `TEST-REPORT.md`. A construct without evidence is not complete.

### 2c. IIB / ACE Runtime-Semantics Checks (MANDATORY)

Prove each rule of "Runtime Semantics That Decide Parity" (`source-to-logic-apps-mapping`) that the flow group uses:

- **Effective configuration**: every queue, DSN, directory, URL and SMTP server used at run time equals the effective value (promoted property / BAR override), never a raw node attribute that a promoted property overrides. Grep the generated project for overridden raw values; a hit is a failure.
- **PROPAGATE**: the number of outputs per input equals the source's propagation count; the FIRST output and a LATER output match the source content (default `DELETE` leaves later messages without what the module set before its loop); per-item order is preserved; flags set on the propagated path change the post-loop behaviour exactly as in the source (fault on item 2 of 3 → expected skip / stop / status update).
- **Compute mode**: a LocalEnvironment override (`Destination.File.Name`, email destinations) takes effect only where the source's `computeMode` propagated it.
- **Handled error paths**: force each failure / catch path that only traces; the run ends Succeeded, the input is consumed once, the log entry carries the traced fields, and no reply is sent where the source sent none (or the decided explicit fault is).
- **Database**: SQL statements run in the source order; for `Automatic` units of work a failure after the database steps leaves the database unchanged (rollback) — or the recorded compensation runs; `commit` steps persist. Use a SQL Server container and inspect rows, not just action status.
- **Email**: recipients, From, subject and body per email (node message text wins over the message body); one email per propagation; HTML vs text content type.
- **Files**: output names (wildcard substitution vs `Destination.File.Name`), archive-on-exists behaviour (`mqsiarchive` + time stamp), success disposition of input files, same-name collisions within one run.
- **SOAP**: the request uses the binding's SOAP version and content type, carries the required headers (subscription key, vendor SOAP headers), is sent exactly once on a fault (no automatic retry), and routes fault / failure / timeout to the source's paths; parse both a SOAP 1.1 and a SOAP 1.2 fault when the source reads fault fields.
- **Dates**: run with a fixed clock at a year boundary (for example Sunday 2025-12-28, 2025-12-31 and 2026-01-01 local time) and at 13:00 local time to expose week-year `YYYY`, day-of-year `DD` and 12-hour `hh` patterns; assert the integration-node time zone offset in `I` / `IU` strings.
- **Timers and collectors**: the schedule fires with the production TimeoutRequest's start / interval / count (use shortened intervals per §3, then revert); a collector's batching equals the resolved quantity / timeout (one message per collection when quantity is the default 1).
- **HTTP APIs**: every route and method (including wildcard paths such as `/customers/42/orders` and `/customersXYZ`), every status code, header (`Location`, `Allow`, `X-Correlation-Id`, `Content-Type`) and error body the source produces; a database outage and a malformed JSON body return the SOURCE's catch-path response (not the module's intended code) unless a decision says otherwise; NULL columns are omitted from JSON; empty lists are `[]`; 204 has no body.
- **Integration services and SOAP errors**: correct, unknown and missing `SOAPAction`; a schema-invalid request (SOAPInput validates by default); the generated handlers' fault text; the observed result where the source handler is empty (timeout fault) or the recorded decision.
- **Aggregation**: all replies → the compound output built as the fan-in module builds it; one backend stopped → the effective timeout behaviour (partial `timeout` output only when wired; nothing when unwired; no completion at all when the timeout is 0); a late reply after the timeout is not delivered as a result; send order of the requests.
- **Maps and functions**: repeating input where the map path has an index (`Invoice[1]` → only the first instance); non-ASCII text through `fn:upper-case` (`ß`, ligatures); the exact digits of decimal divisions (`5 div 9`); generated SOAP fault text.
- **Appended files**: compare the appended bytes with an ACE-produced file: no separator, no XML declaration unless the source tree had one, the source's namespace prefixes, no BOM.
- **Dead code**: unreachable nodes and orphan artifacts produce no actions; the `DEAD_CODE` list in the report matches discovery.
- **Latent defects**: each decision recorded in planning (kept or fixed) has a test asserting the chosen behaviour.

### 2d. Golden Parity Fixtures

- Reuse sample payloads found in the source projects (sample XML / CSV messages, generated test XML, TimeoutRequest samples, WSDL examples) as test inputs; derive expected outputs from the source logic, not from the new workflow's output.
- For every fixture record: input, expected outputs per destination (queue message, file name + content, email, SOAP request, SQL rows), and the source construct each assertion proves.
- Compare XML outputs semantically (namespaces, attribute vs element, element order, repeating elements, absent vs empty), plus exact string comparison for fields consumed by downstream systems (dates, numbers with scale such as `1.00`).
- Prefer evidence from the real runtime over documentation and over expectations written by hand: output files, trace files (`Trace` node `filePath`, user trace), queue contents and captured replies left by earlier ACE runs show what the flow really does. Test READMEs and expectations can be wrong — for example a README that expects one output record per invoice while the ACE trace shows only the first invoice mapped (`Invoice[1]`). When evidence and an expectation disagree, follow the evidence and record the discrepancy for the owner.
- Records written by another implementation (a previous migration attempt writing to the same file or queue) are not source evidence: recognise them by formatting (indentation, default namespace, different prefixes) and exclude them.

---

## 3. Test Adaptation Rules

- NEVER skip tests due to long delays, timers, retry intervals, or timeouts.
- Instead, temporarily reduce these values to test-friendly durations (seconds instead of hours).
- Run all tests.
- Then REVERT to original production values after testing.
- Document all adaptations and reversions in the test report.

---

## 4. No Source Platform Infrastructure

During testing, NEVER connect to or use original source platform infrastructure (on-premises SQL servers, file shares, message queues, FTP servers, etc.).

- For local-capable connectors (File System, HTTP, Timer) → use LOCAL resources.
- For cloud-only connectors (Service Bus, Event Hubs, etc.) → use ONLY Azure resources provisioned in the configured resource group.
- Ensure Azurite is running before `func start` (`AzureWebJobsStorage` uses `UseDevelopmentStorage=true`).

---

## 5. Local-First Resource Strategy

- Use Azurite (`UseDevelopmentStorage=true`) for `AzureWebJobsStorage`.
- Use local file paths for File System connector `mountPath`.
- Use `localhost` for HTTP triggers.
- For SQL Server, Cosmos DB, SFTP, PostgreSQL, MySQL → use Docker containers.
- Check Docker availability with `docker --version`.
- Only provision Azure resources for connectors with NO local/Docker alternative (Service Bus, Event Hubs, Integration Account).

---

## 6. TEST-REPORT.md

After testing, generate `TEST-REPORT.md` in the project root with:

- This report is MANDATORY. Do NOT consider the local testing task complete until `TEST-REPORT.md` has been created and populated.

- Test results per workflow.
- **Output content validation results** — for each workflow, list fields checked, values found, and pass/fail per field. Flag any empty/wrong values.
- Azure resources provisioned.
- Adjustments made during testing.
- Design deviations from plan (should be none — see plan adherence).
- Deployment notes.
- Re-test instructions with exact commands.

---

## 7. Completion Gate

Do NOT call `migration_conversion_finalize` until ALL tests pass and `TEST-REPORT.md` exists. The delivered workspace MUST be fully working with zero manual setup.
