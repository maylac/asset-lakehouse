---
id: TASK-28
title: age暗号化SQLite snapshot backupとNAS restore rehearsal
status: Done
assignee:
  - '@terra'
created_date: '2026-07-13 11:19'
updated_date: '2026-07-13 11:36'
labels:
  - phase-2
  - nas
  - backup
  - security
dependencies:
  - TASK-24
  - TASK-26
references:
  - docs/design.md
  - /Users/maylac/workspace/mf-dashboard/README.NAS.md
modified_files:
  - Dockerfile
  - docs/design.md
  - src/backup.ts
  - src/cli.ts
  - test/backup.test.ts
  - test/cli.test.ts
  - test/entrypoint.test.ts
  - docs/learnings/2026-07-13-encrypted-backup-atomic-publication.md
  - ../mf-dashboard/docker-compose.yml
  - ../mf-dashboard/.env.nas.example
  - ../mf-dashboard/README.NAS.md
  - ../mf-dashboard/src/lib/compose-operations.test.mjs
ordinal: 27000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
alh backupで既存SQLite Storeのcommit済み状態をVACUUM INTO snapshotへ固定し、age recipient公開鍵で暗号化して別mountへ原子的に保存する。source・financial rowsは不変とし、平文snapshotの永続残留はproduction tmpfs境界で防ぐ。実recipient・実金融データ・外部mountは使わずsyntheticで検証する。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 alh backup --output <file.age> [--recipient <age1...>] --jsonを追加し、env recipient fallbackを許す。既存Storeをmigrationなしのread-write fileMustExist接続で開いてVACUUM INTOし、WALのcommit済み行を含むsnapshotをreadonly quick_checkしてから暗号化する
- [x] #2 平文snapshotはALH_BACKUP_TMP_DIR配下のmode 0700専用dir・0600 fileに限定し、正常・例外・SIGTERMでfinally cleanupする。production Composeでは専用tmpfsにし、SIGKILL/container crashでも永続平文を残さない。unlinkを物理消去とは表現しない
- [x] #3 ageは引数配列で起動し、private key/passphraseを要求・保持しない。stdout/stderr/raw error/recipientを公開結果へ含めず固定安全messageとし、production imageにはage CLIだけを追加してPlaywright等を追加しない
- [x] #4 source DBのhash/mtime/sizeとfinancial rows不変、WAL未checkpointのcommit行が復号snapshotに存在し未commit行がないことをsyntheticで検証する。invalid recipient、age failure、既存target、unwritable target、corrupt source、cleanupも検証し、actual age integrationはsynthetic age-keygen identityだけを使う
- [x] #5 TASK-26 image/Compose operationsへbackup directory RWとtmpfsを追加し、README.NASへrecipient公開鍵・別ディスクpath・one-shot backup・復号後doctor/quick_checkのrestore rehearsalを追記する。現在の日次schedulerは有効化せずtemplateのみとし、cloudflared/dashboardはbackup mountを持たない
- [x] #6 asset-lakehouse full test/tsc/build/diff/audit、mf-dashboard test/lint/tsc/build/diff/audit、Docker build、actual encrypted backupからdecryptとquick_check smoke、compose config、artifact/secret scanを成功させる。app依存は追加せずruntime OS packageはageのみ追加する
- [x] #7 暗号化出力は指定先と同じdirectoryのランダム.tmpへ出し、file fsync後に同一filesystemのatomic hard-link publishで既存finalを競合下でも上書きしない。可能ならdirectory fsyncし、失敗時final不変かつtemp/plaintextをcleanupする。成功JSONはpath/bytes/SHA-256/quickCheckを返す
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. backup moduleの公開結果・固定失敗・temp/output境界をsynthetic fixtureで固定する。2. migrationなしfileMustExist source接続、VACUUM INTO、readonly quick_check、age引数配列、fsync/atomic hard-link publish、signal cleanupを実装してCLIへ接続する。3. imageへage runtime package、Compose operationsへ別backup RW bindと専用tmpfsを追加し、mount非共有を機械検証する。4. 設計正本とREADME.NASへ公開recipient、one-shot、restore rehearsal、disabled scheduler境界を記載する。5. failure matrixとWAL committed/uncommitted/source不変をtargeted testし、Docker実age encrypt/decrypt smokeと両repo全回帰・監査後に完了する。
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
早期レビューでPOSIX renameのno-clobber TOCTOUを検出したため、同一directory tempからlinkSyncで原子公開しEEXISTを失敗にする方式へ変更。SIGTERMは暗号化/fsync後に短くevent loopへ戻して公開直前にもinterruptedを検査する。競合targetと公開直前signalを実プロセステストへ追加した。

実装: alh backupは既存StoreをmigrationなしのRW fileMustExist接続で開き、0700専用dir内の0600 snapshotへVACUUM INTOする。readonly quick_check後、公開recipientだけをargvでageへ渡し、stdioを破棄した最小PATH環境で暗号化する。暗号化sibling tempをhash/file fsync後、atomic hard-linkでno-clobber公開し、可能なfilesystemではdirectory fsyncする。成功はpath/bytes/SHA-256/quickCheck、全失敗は固定JSONのみ。

安全性fixture: targeted 4/4。WAL未checkpointのcommit済みbalanceはsnapshotへ入り、別connectionの未commit balanceは入らなかった。source main hash/mtime/sizeとfinancial rowsは前後一致。平文dir/file mode 0700/0600、passphrase env非継承、normal/age failure/corrupt/missing/unwritable/existing/raced target/SIGTERM中/公開直前のcleanupを確認。競合finalはEEXISTで元bytes不変、recipient・age stderr・raw errorは公開されない。

NAS/Docker: operationsに別backup RW bindとmode0700 uid/gid1000 tmpfsを追加し、dashboard/cloudflaredはbackupをmountしない。runbookへoffline identity、公開recipientだけのNAS設定、one-shot、復号後doctor quickCheck、未有効scheduler templateを追加。Compose token unset config/profile build/run成功。final image sha256:b0c12282fd97bf686880c996963e52f2d27cd16226b0cf1a7e8fe00167bcec21、USER node、age 1.1.1、Playwright/Chromiumなし。synthetic age-keygen identityでnetwork none暗号化65736 bytes、復号、doctor healthy/quickCheck ok、actual invalid recipient固定失敗・cleanupを確認。root独立Docker smokeも追加P1なしで合格。

回帰/監査: asset-lakehouse npm test 66/66、tsc --noEmit、build、diff check、npm audit 0 vulnerabilities。mf-dashboard test 45/45、lint 0 errors（既存seed-demo warning 2件）、tsc --noEmit、Next build、diff check、npm audit 0 vulnerabilities。Compose境界test、image history、変更範囲secret/whitespace scan、repo内age/identity/snapshot artifact scanが成功。app dependency、実data、実identity、credential、外部mount、外部送信は追加・使用していない。
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
一貫したSQLite snapshotをage公開鍵で暗号化し、既存finalを競合下でも上書きしないalh backupを完成した。平文は専用0700/0600領域に限定し、productionではtmpfsに置いてSIGKILL時も永続mountへ残さない。source/WAL境界、固定安全失敗、atomic hard-link公開、SIGTERM cleanupをsynthetic fixtureで証明し、別backup mount・復元演習runbookへ接続した。実age暗号化から復号・doctor quickCheck、両repo全回帰・Docker/Compose/secret監査まで成功し、schedulerは有効化していない。
<!-- SECTION:FINAL_SUMMARY:END -->
