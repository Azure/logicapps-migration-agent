---
name: no-stubs-code-generation
description: Rules ensuring all generated code is fully implemented with real business logic. No stubs, no placeholders, no TODOs, no NotImplementedException. Source-code-first conversion policy.
---

# Skill: No-Stubs Code Generation

> **Purpose**: Authoritative rules ensuring generated code is production-ready. Follow exactly.

---

## 1. Core Rule

ALL generated code MUST be FULLY IMPLEMENTED with real business logic.

---

## 2. Prohibited Patterns

NEVER generate any of the following:

- Stubs
- Placeholders
- `NotImplementedException`
- Empty method bodies
- `TODO` comments
- `// Implement later` comments
- `throw new NotSupportedException()`
- Methods that return default/dummy values

---

## 3. Source-Code-First Conversion

For custom code / .NET local function tasks:

1. Read the original source code (`.esql`, `.java`, `.map` files) from the workspace.
2. Read decompiled code from `out/__decompiled__/` in the current migration workspace directory if original Java source is unavailable.
3. Translate the actual business logic — not a simplified approximation.
4. If source code is available in the workspace, use it directly.
5. For ESQL modules and graphical maps, convert the full transformation logic — do NOT leave partial conversions.
6. Preserve the original design intent and business rules.

---

## 3a. Parity Over Cleanup (IBM IIB / ACE)

1. Translate only REACHABLE logic: never convert unreachable nodes, artifacts used only by them, orphan modules / maps / classes, or commented-out code — they are listed in the `DEAD_CODE` gap instead.
2. Translate reachable logic EXACTLY, including ESQL runtime semantics (NULL logic, first-instance `SET`, default `PROPAGATE` delete, compute mode, ICU date patterns, `SUBSTRING` overlap rules) — use the tested helpers in `dotnet-local-functions-logic-apps` §10b instead of approximations.
3. Latent defects in reachable code (misspelt paths that read NULL, overwritten fields, week-year formats, SOAP 1.1 fault fields on SOAP 1.2) are reproduced unless the plan records a decision to fix them; mention each one in the task output. Security fixes (parameterised SQL, secrets moved to Key Vault) are applied and reported.
4. Values come from the effective configuration (promoted properties, BAR overrides, user-defined properties), never from raw node attributes that a promoted property overrides.

---

## 4. Applies To

This skill applies to ALL code generation tasks:

- .NET local functions
- Workflow JSON (action expressions)
- XSLT/Liquid maps
- ARM/Bicep templates
- Test scripts
- Any other generated code artifact
