# Agent Guide

## Purpose

asset-lakehouse is a self-sovereign personal asset management platform replacing MoneyForward: institution connectors ingest balances/transactions into a local SQLite store on the NAS, exposed to agents via CLI (`alh`) and MCP. It is not a budgeting app and never moves money.

## Structure

- `docs/design.md` — 設計書の正本。アーキテクチャ変更はまずここを更新する
- `docs/learnings/` — extract-approach の出力先
- `src/connectors/` — 機関別プラグイン (direct-api / scraper / aggregation-api / manual-import)
- `src/ingest/`, `src/store/`, `src/cli/`, `src/mcp/` — 各層 (design.md §4-5 参照)
- `data/`, `raw/` — 実データ・取得原本 (git管理外)

## Commands

- `npm test` — テスト実行 (Phase 1 で導入)
- `npx tsc --noEmit` — 型検証 (Phase 1 で導入)
- `backlog task list` — タスク一覧

## Completion Standards (checkable)

A change is done only when:

- no real financial data, credentials, session state, or `raw/` artifacts appear in the diff (`git diff --stat` output pasted in the report)
- the test command output is pasted in the report and shows 0 failures
- a connector change includes evidence it was run against a fixture (recorded raw artifact), not only against the live institution
- an MCP/CLI surface change lists which tools/commands changed and confirms read-only defaults are preserved
- no new dependency was added without a stated reason

## Guardrails

- Never commit `data/`, `raw/`, `.env`, `.auth/` — real financial data and credentials live only on the NAS/Mac
- Credentials flow through 1Password Service Account only; never plaintext in code, config, or logs
- Institution access discipline: max 1 fetch/day per institution by default; never retry a failed login automatically (account-lock risk)
- MCP tools are read-only by default; the only mutating surface is the explicit sync trigger
- This system never executes trades or transfers — do not add such capabilities

<!-- BACKLOG.MD GUIDELINES START -->
<CRITICAL_INSTRUCTION>

## Backlog.md Workflow

This project uses Backlog.md for task and project management.

**For every user request in this project, run `backlog instructions overview` before answering or taking action.**

Use the overview to decide whether to search, read, create, or update Backlog tasks.

Use the detailed guides when needed:
- `backlog instructions task-creation` for creating or splitting tasks
- `backlog instructions task-execution` for planning and implementation workflow
- `backlog instructions task-finalization` for completion and handoff

Use `backlog <command> --help` before running unfamiliar commands. Help shows options, fields, and examples.

Do not edit Backlog task, draft, document, decision, or milestone markdown files directly. Use the `backlog` CLI so metadata, relationships, and history stay consistent.

</CRITICAL_INSTRUCTION>
<!-- BACKLOG.MD GUIDELINES END -->
