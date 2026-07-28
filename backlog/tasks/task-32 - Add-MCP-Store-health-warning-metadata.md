---
id: TASK-32
title: Add MCP Store health warning metadata
status: Done
assignee: []
created_date: '2026-07-13 12:36'
updated_date: '2026-07-13 12:44'
labels: []
dependencies: []
modified_files:
  - src/mcp/store.ts
  - src/mcp/server.ts
  - test/mcp.test.ts
  - README.md
  - docs/design.md
priority: high
ordinal: 31000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Return deterministic safe Store-health metadata from all seven existing read-only MCP tools, preserving query restrictions and fail-loud incompatible Store behavior.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 All seven existing MCP tools return the same required metadata shape in structuredContent and text content; healthy responses include an empty warning list
- [x] #2 Institutions whose latest attempt is newer than their latest success, including no prior success, appear in deterministic institution order with fixed safe code/state only
- [x] #3 Warnings never include raw paths, caught errors, credentials, or source values and do not block otherwise valid reads
- [x] #4 MCP remains readonly/query_only with no migration or Store writes; query SELECT/one-statement/MAX_ROWS guardrails remain enforced
- [x] #5 Old or corrupt Stores remain fail-loud and trigger_sync is not exposed
- [x] #6 A real @modelcontextprotocol/sdk stdio client subprocess verifies tools/list, representative healthy/warning calls, write rejection, Store immutability, and clean shutdown
- [x] #7 Invalid attempted or successful timestamps produce a fixed invalid_timestamp warning for that institution without exposing the stored value
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Define one additive stable metadata shape shared by all seven existing read-only tool outputs.
2. Read institution attempt/success state deterministically from the existing readonly/query_only Store and classify only incomplete sync attempts as safe warnings.
3. Preserve schema validation, SELECT/row-limit guardrails, and the seven-tool surface.
4. Add in-memory all-tool coverage and real SDK stdio subprocess integration including clean shutdown.
5. Clarify README/design contract and run full validation.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Added one required additive metadata.storeHealth shape to all seven existing MCP tool outputs in both structured and text content. Health is recomputed read-only per call from institution attempt/success timestamps. Attempted-without-success and attempted-newer-than-success rows return fixed institution_sync_incomplete warnings in institution ID order; never-attempted and current-success rows remain healthy. Warning payloads contain only code, institution ID, and fixed state.

The server remains readonly + query_only, retains schema validation, the single SELECT/WITH statement guard and 200-row limits, and still exposes exactly seven tools with no trigger_sync. Old-schema and corrupt Stores remain fail-loud.

Validation: targeted MCP 5/5 including all-tool healthy/warning coverage and a real SDK stdio subprocess; full npm test 84/84; npx tsc --noEmit; npm run build; npm audit --omit=dev --audit-level=high found 0 vulnerabilities; git diff --check and changed-file trailing-whitespace scan passed.

Root review follow-up: invalid institution attempt/success timestamps must not produce a false healthy state. Add a fixed invalid-timestamp warning code/state without exposing stored timestamp values, and rerun all validation.

Root review repair complete: either invalid attempted or successful timestamp now emits institution_sync_timestamp_invalid / invalid_timestamp in deterministic ID order. Stored timestamp strings remain absent from metadata. Both invalid sides are exercised through all seven tools; an invalid attempt is also exercised through the real stdio client. Revalidation: targeted 5/5; full 84/84; tsc, build, audit 0, diff/whitespace checks all pass.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Implemented and root-review-hardened the missing §6.2 MCP degraded-sync contract as backward-compatible additive metadata on all seven read-only tools. Healthy, incomplete-sync, and invalid-timestamp shapes are stable and deterministic; reads remain available during warnings; raw values and secrets are excluded; readonly/query limits and incompatible-Store failure behavior are unchanged. Real stdio SDK coverage proves tool listing, warning calls, write rejection, Store immutability, and clean process shutdown.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Targeted and full tests pass
- [x] #2 TypeScript check, build, audit, and diff-check pass
- [x] #3 README/design contract and Backlog evidence are finalized
<!-- DOD:END -->
