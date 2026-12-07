# LoRA 作成サポート 作業引き継ぎ・再開メモ

**最終更新:** 2026-12-07
**作業ブランチ:** `feat/lora-training`（`main` から分岐済み）
**ステータス:** 実装完了（Task 1〜9 + 全体レビュー指摘の修正ウェーブ）、ブランチ全体レビュー PASS。Draft PR #1 でマージ判断待ち。

---

## 1. 完了済みの成果物

すべて `feat/lora-training` ブランチにコミット済み（作業ツリーはクリーン）。

- **設計書（承認済み）**: `docs/superpowers/specs/2026-12-07-lora-training-design.md`（commit `fd79a80`）
- **実装計画（承認済み・全9タスク）**: `docs/superpowers/plans/2026-12-07-lora-training.md`（commit `a669f6b`）

### 確定済みの設計方針
- **データセット**: `sumica` ギャラリーからの追加 ＋ PC からのアップロード両方対応
- **キャプション**: 単一トリガーワード一括付与 ＋ ギャラリー画像は `enhancedPrompt` をクレンジング流用 ＋ アップロード画像は A1111 `/sdapi/v1/interrogate`（`deepdanbooru` / `clip`）で自動生成 ＋ 個別手動編集
- **対象アーキテクチャ**: SDXL と SD1.5 の両方
- **学習バックエンド（案A）**: Windows ホスト側に軽量 FastAPI + `kohya-ss/sd-scripts` ラッパー（`trainer/`）を配置し、WSL2 の `server/`（Express 5）から HTTP / SSE で連携
- **VRAM ケア & 即時反映**: 学習前に A1111 `/sdapi/v1/unload-checkpoint`、完了後に `/sdapi/v1/refresh-loras` → ワンクリック「🎨 このLoRAを使って画像生成する」導線（`sumica.loraKeywords.<loraName>` へも自動保存）

---

## 2. 確定済みの実行設定（`noriba-subagent-driven-development`）

- **実行方式**: `noriba-subagent-driven-development`
- **プライバシー区分（Step 0.1 確認済み）**: `non-work`（個人開発 / OSS）
- **使用 CLI エンジン**: `agy`（3モデルとも `agy models` で存在確認済み）
  - `worker_launch`: `agy --model gemini-4-hydrogen-low --effort low --mode auto`
  - `reviewer_launch`: `agy --model gemini-4-neon-high --effort high --mode auto`
  - `lead_launch`: `agy --model gemini-4-neon-medium --effort medium --mode auto`

---

## 3. 一時停止の理由

- `noriba-cli msg status` 実行時に `noriba-cli: no passcode configured for this project` が返却された。
- `noriba` 側にパスコード入力に関する不具合があるため、先に `noriba` 側の不具合を修正してから実装を再開する。

---

## 4. 再開時の手順チェックリスト

1. `git checkout feat/lora-training` でブランチを確認する。
2. `noriba` で `sumica` プロジェクトのパスコードを設定し、`noriba-cli msg status` がエラーなく通ることを確認する。
3. `.superpowers/` を `.gitignore` または `.git/info/exclude` に追加する（現在未除外）。
4. `noriba-subagent-driven-development` の **Phase 0（Step 0.2 以降）** から再開する：
   - `.superpowers/sdd/2026-12-07-lora-training/` に `environment.md`, `project-profile.md`, `progress.md`, `terminals.txt` を作成
   - `noriba-cli msg join --role controller --auto-enter` を実行
   - `noriba-cli msg list` でトポロジー確認
   - **Task 1 〜 Task 9**（`docs/superpowers/plans/2026-12-07-lora-training.md`）を順次実行
   - ※補足: WSL2 側には現在 `pytest` が未インストール（`/bin/python3: No module named pytest`）。Task 1・2 のテスト実行時に venv 作成または `pytest` 導入が必要。
