---
id: TASK-42
title: Wire local notification dry-run into CLI results
status: Done
assignee:
  - '@luna'
created_date: '2026-07-13 14:26'
updated_date: '2026-07-13 14:37'
labels: []
dependencies:
  - TASK-38
modified_files:
  - src/cli.ts
  - test/notification-cli.test.ts
  - docs/design.md
priority: high
ordinal: 41000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Expose the existing secret-safe notification envelopes through explicit JSON-only CLI dry-run wiring for report, sync, market sync, and normal doctor. This remains local and network-free: no webhook, credentials, environment-driven notification configuration, persistent dedupe, scheduler, or external delivery.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 report, failed sync, failed market sync, and normal doctor results with issues can opt in through --notify-dry-run --json and return an accepted existing typed envelope
- [x] #2 successful sync, successful market sync, and healthy doctor return deterministic notification null without fabricating an event
- [x] #3 without --notify-dry-run every command preserves its prior stdout, stderr, exit code, and filesystem behavior byte-for-byte; --notify-dry-run requires --json before command mutation
- [x] #4 logical keys are deterministic, safe, scope/date-bound, and contain no account names, amounts, filesystem paths, credentials, arbitrary errors, or unsafe IDs
- [x] #5 failure exit codes remain unchanged and repeated equivalent inputs produce the same eventId
- [x] #6 tests poison notification environment/network access and prove no notification-specific Store, raw, or export mutation
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Lock existing CLI output and mutation behavior with integration fixtures. 2. Add one JSON-only --notify-dry-run option and a local DryRunNotificationSink adapter around existing TASK-38 factories. 3. Derive safe deterministic report/month, sync/day+mode+scope-digest, market/date+source, and doctor/day logical keys; emit null for successful/no-issue results. 4. Add adversarial no-network/no-secret/no-extra-mutation/retry-identity/exit-code tests. 5. Synchronize only notification CLI claims in docs/design without overwriting TASK-41 changes. 6. Run focused/full verification and finalize from fresh evidence.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented explicit JSON-only notification dry-run wiring in src/cli.ts using TASK-38 factories and a fresh DryRunNotificationSink. Added accepted envelopes for monthly reports, failed syncs, failed validated market syncs, and doctor issues; successful/no-issue results emit notification:null. Invalid/path-like market inputs remain fixed and redacted with no event. Logical keys are report month, market date/source, doctor Tokyo date, and sync Tokyo date/mode/sorted-scope SHA-256. Added test/notification-cli.test.ts with pre-mutation JSON gating, no-flag compatibility, stable event IDs, failure exit preservation, poison network/environment, redaction, and logical/filesystem neutrality checks. Updated only notification-specific docs/design claims. Fresh verification: focused 14/14, affected 41/41, full npm test 153/153, tsc --noEmit, build, audit 0, and tracked/untracked whitespace checks passed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Wired report, sync, market sync, and normal doctor to the existing local notification boundary through explicit JSON-only --notify-dry-run. Successful/no-issue runs return notification:null; validated failures/issues return accepted deterministic redacted envelopes, while unsafe market identifiers remain fixed and event-free. Preserved no-flag output, filesystem behavior, and failure exits; added poisoned network/environment and mutation-neutral CLI integration tests. Verified 14/14 notification-focused, 41/41 affected, 153/153 full tests, typecheck, build, zero audit findings, and whitespace checks. No external send, dependency change, commit, push, or deploy.
<!-- SECTION:FINAL_SUMMARY:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Focused/full tests, typecheck, build, audit, and diff checks pass with no dependency change
- [x] #2 No Discord/webhook/fetch/credential/external send, persistent dedupe, scheduler, commit, push, or deploy is added
<!-- DOD:END -->
