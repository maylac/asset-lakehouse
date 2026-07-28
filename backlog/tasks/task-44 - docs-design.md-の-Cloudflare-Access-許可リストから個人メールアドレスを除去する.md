---
id: TASK-44
title: docs/design.md の Cloudflare Access 許可リストから個人メールアドレスを除去する
status: To Do
assignee: []
created_date: '2026-07-28 04:51'
labels:
  - security
  - docs
dependencies: []
priority: medium
ordinal: 43000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
docs/design.md の Cloudflare Access 設定例に、実在の個人メールアドレスが許可リストのエントリとして直接書かれている。scaffold コミット 06ab573 から存在する既存記述で、2026-07-28 のコミット群で入ったものではない。

現状このリポジトリに remote は無く公開されていないが、将来 GitHub 等に push する場合、履歴にも残るため push 前に対処が必要。設定例としてはプレースホルダで十分。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 docs/design.md の許可リスト記載がプレースホルダ(例: redacted@example.com)に置き換わっている
- [ ] #2 同種の個人情報が docs/ 配下の他ファイルに無いことを rtk proxy grep で確認済み
- [ ] #3 push 前に履歴からの除去が必要かどうかの判断が task に記録されている
<!-- AC:END -->
