# Stable Diffusion LoRA 作成（学習）サポート 設計書

## 1. 背景と目的

Sumica AI Studio は現在、AUTOMATIC1111 / Forge を通じた画像生成（SD1.5 / SDXL）、LM Studio による自然言語プロンプト拡張、ComfyUI + LTX-Video-2 による動画生成、および既存 LoRA の適用（`/api/sd-loras`・`<lora:name:weight>`・トリガーワード注入）をサポートしている。

一方で、ユーザーが Sumica で生成したお気に入り画像や手元の画像素材を使って **オリジナルの LoRA（キャラクター・画風・衣装／コンセプト等）を新規作成する機能** は存在せず、外部ツール（`kohya_ss` GUI 等）へ手動で画像を移し替えてデータセット準備・キャプション付け・学習・モデル配置を行う必要があった。

本設計では、Sumica の既存の疎結合アーキテクチャ（WSL2 の Node.js サーバーから HTTP 経由で Windows ホスト側の AI サービスを駆動する構成）を踏襲し、**データセット準備 → 自動キャプション補助 → ローカル GPU での LoRA 学習（SD1.5 / SDXL 両対応）→ A1111 への即時反映と画像生成へのワンクリック導線** を Sumica 内で完結できる機能を追加する。

---

## 2. スコープ

### 本設計で扱うもの
- **Windows 側軽量学習ラッパー (`trainer/`)**:
  - FastAPI ベースの単一用途 HTTP サービス。
  - `kohya-ss/sd-scripts`（`train_network.py` / `sdxl_train_network.py`）をサブプロセスとして実行。
  - Windows 上の A1111 チェックポイント（`models/Stable-diffusion/`）を直接参照し、学習済み `.safetensors` を A1111 の `models/Lora/` へ直接出力。
  - SSE による進捗ストリーミング、キャンセル処理、一時データセットの自動クリーンアップ。
- **サーバー API (`server/loraTrainer.ts`, `server/index.ts`)**:
  - `GET /api/health` への `loraTrainer` 接続状態追加。
  - `POST /api/lora-train/caption`（A1111 `/sdapi/v1/interrogate` 経由の自動キャプション生成）。
  - `POST /api/lora-train/start`（A1111 VRAM 解放 → `trainer/` SSE 中継 → A1111 `/sdapi/v1/refresh-loras`）。
  - `POST /api/lora-train/cancel`（実行中ジョブの中断）。
- **クライアント UI (`client/src/`)**:
  - モード切替に `lora`（🧪 LoRA作成）を追加（`'image' | 'video' | 'lora'`）。
  - `LoraTrainPanel.tsx`（設定フォーム・プリセット・詳細設定・進捗・キャンセル）と `LoraDatasetPanel.tsx`（ギャラリー画像＋PC アップロード統合管理・キャプション編集）。
  - `HistoryGallery` / `Lightbox` に「🧪 LoRA学習に追加」ボタンを追加。
  - ギャラリー画像の `enhancedPrompt` からの自動クレンジングキャプション生成（`cleanPromptForCaption`）。
  - 学習完了後のワンクリック「🎨 このLoRAを使って画像生成する」導線（アーキテクチャ切替・LoRA 選択・トリガーワード自動セット＆`localStorage` 保存）。
  - `AppHeader` への `LoRA Trainer` 接続バッジ追加、日英 i18n 対応。
- **テスト・ドキュメント**:
  - Client（Vitest）、Server（Vitest）、Trainer（pytest）の単体テスト。
  - `README.md` / `README_ja.md` への Windows `trainer/` セットアップ手順追記、`CLAUDE.md` 更新、ADR 追加。

### 本設計のスコープ外（YAGNI）
- クラウド GPU（fal.ai / Replicate / RunPod）連携。
- Flux / SD3 系アーキテクチャの LoRA 学習（Sumica の現行画像生成対象である SD1.5 / SDXL に限定）。
- 複数ジョブのキューイング／同時実行（ローカル GPU 1 枚・単一ユーザー前提のため同時実行は 1 ジョブのみ）。
- 学習済みデータセットの Firebase Storage 永続化（学習用の一時素材として扱い、完了時に作業ディレクトリをクリーンアップ）。
- 中間エポックごとのサンプル画像自動生成機能（初期リリースでは Loss と進捗表示に集中）。

---

## 3. 全体アーキテクチャとサービス境界

```text
[Client: React 19 + Vite (Browser)]
        │  HTTP / SSE
        ▼
[Server: Express 5 (WSL2)] ── server/loraTrainer.ts (comfyui.ts と同じ分離構造)
   ├──▶ LM Studio (Windows)        : 既存・プロンプト拡張
   ├──▶ AUTOMATIC1111/Forge (Win)  : 既存・画像生成 / interrogate / unload-checkpoint / refresh-loras
   ├──▶ ComfyUI (Windows)          : 既存・動画生成
   └──▶ LoraTrainer (Windows)      : 新規・FastAPI + kohya-ss/sd-scripts ラッパー
              ├── 参照: SD_MODELS_DIR (A1111 の models/Stable-diffusion/)
              └── 出力: SD_LORA_OUTPUT_DIR (A1111 の models/Lora/)
```

### 3.1 環境変数設定

- **`server/.env`** に追加:
  - `LORA_TRAINER_URL=http://localhost:7870`（未設定時のデフォルト `http://localhost:7870`）
- **`trainer/.env`**（Windows 側）:
  - `TRAINER_PORT=7870`
  - `SD_SCRIPTS_DIR=C:\path\to\sd-scripts`
  - `SD_MODELS_DIR=C:\path\to\stable-diffusion-webui\models\Stable-diffusion`
  - `SD_LORA_OUTPUT_DIR=C:\path\to\stable-diffusion-webui\models\Lora`
  - `TRAINER_WORK_DIR=C:\path\to\trainer\work`（一時データセット作業ディレクトリ）
  - `PYTHON_BIN=`（任意。空の場合は `sd-scripts` 配下の venv または現在の Python を使用）

### 3.2 ヘルスチェック統合

- `GET /api/health` に `loraTrainer: { connected: boolean, busy?: boolean, error: string | null }` を追加する。
- `trainer/` 側は `GET /health` で `{ ok: true, busy: boolean, sdScriptsReady: boolean }` を返す（タイムアウト 4000ms）。
- `loraTrainer` が未起動であっても `GET /api/health` は 200 を返し、画像生成・動画生成の既存機能には一切影響しない。

### 3.3 VRAM 競合ケアと即時反映

1. **学習開始前**: `server` が A1111 の `POST /sdapi/v1/unload-checkpoint` をベストエフォートで呼び出し、GPU VRAM を解放する（A1111 が未起動または非対応ビルドで失敗しても警告ログのみで続行）。
2. **学習完了後**: `trainer/` が `SD_LORA_OUTPUT_DIR/<loraName>.safetensors` へ出力完了した後、`server` が A1111 の `POST /sdapi/v1/refresh-loras` を呼び出す。これにより、直後の `GET /api/sd-loras` で新規 LoRA が即座に取得でき、`sd-scripts` が埋め込むメタデータにより既存の `classifyLoraArchitecture()` が `sd15` / `sdxl` を自動判別する。

---

## 4. データセット準備と自動キャプションのフロー

### 4.1 データセット項目モデル（クライアント）

ギャラリー画像と PC アップロード画像を同一の配列 `loraDataset: LoraDatasetItem[]` として管理する。

```ts
export interface LoraDatasetItem {
  id: string;                      // gallery の場合は generation.id、upload の場合は crypto.randomUUID()
  source: 'gallery' | 'upload';
  previewUrl: string;              // gallery は thumbnailUrl ?? imageUrl、upload は ObjectURL
  fullImageUrl?: string;           // gallery 画像のフル解像度取得元（imageUrl）
  file?: File;                     // upload 画像の元ファイル
  caption: string;                 // トリガーワードを除いた個別キャプション
  captionStatus: 'idle' | 'loading' | 'done' | 'error';
}
```

- **ギャラリーからの追加**: `HistoryGallery` の選択操作バーおよび `Lightbox` に「🧪 LoRA学習に追加」ボタンを配置。動画の `videoSourceImages` と同様に `id` で重複排除しつつ追加する。
- **PC からの追加**: `LoraDatasetPanel` 内のドロップゾーン／ファイル選択（`image/png`, `image/jpeg`, `image/webp`）から追加。
- **個別削除**: 各画像カードの `×` ボタンで削除（upload の場合は `URL.revokeObjectURL` でメモリ解放）。

### 4.2 トリガーワードとキャプション自動補助

1. **トリガーワード一括管理**:
   - フォーム上部に単一の「トリガーワード」入力欄（例: `my_heroine`）を配置。
   - 学習データ書き出し時、各画像のキャプション先頭に `triggerWord` が未含であれば `<triggerWord>, <caption>`（キャプションが空なら `<triggerWord>`）として結合する。
2. **ギャラリー画像の初期キャプション (`client/src/utils/loraCaption.ts`)**:
   - ギャラリーから追加した際、`cleanPromptForCaption(enhancedPrompt)` で自動生成して初期値にセットする。
   - 処理内容:
     - `<lora:[^>]+>` タグを削除
     - `(phrase:1.3)` 形式の重み括弧を `phrase` へ展開
     - 汎用クオリティタグ（`masterpiece`, `best quality`, `highly detailed`, `absurdres`, `highres`, `ultra-detailed`, `8k`, `4k` 等）を大文字小文字無視で除去
     - カンマ区切りでトリム・空要素除去・重複除去
3. **アップロード画像（および再生成）の自動キャプション**:
   - 「🏷️ 自動キャプション」ボタン（個別カード用 ＋ 未入力を一括処理するボタン）を用意。
   - クライアントから `POST /api/lora-train/caption`（`{ image: base64, model: 'deepdanbooru' | 'clip' }`）を呼び出し、サーバーが A1111 の `POST /sdapi/v1/interrogate` へ転送して `{ caption }` を返す。
   - デフォルトはアニメ・イラスト用途で扱いやすい `deepdanbooru`、写真・自然文向けトグルとして `clip` を選択可能にする。
4. **手動編集**:
   - すべての画像カードに編集可能なキャプション欄を持ち、ユーザーが自由に追記・削除できる。

### 4.3 `trainer/` 側での Kohya フォルダ構築

学習開始時にクライアントが各画像を base64（gallery 画像は `fullImageUrl` を fetch して PNG/JPEG 化、upload 画像は `File` を読み込み）と最終キャプションの配列として送信する。`trainer/` は以下の構造を一時ディレクトリへ書き出す：

```text
<TRAINER_WORK_DIR>/<job_id>/
  └── img/
      └── <repeats>_<sanitized_trigger>/
          ├── 0001.png
          ├── 0001.txt   # UTF-8: "<triggerWord>, <caption>"
          ├── 0002.png
          ├── 0002.txt
          └── ...
```

- 学習完了・エラー終了・キャンセル時の `finally` ブロックで `<TRAINER_WORK_DIR>/<job_id>/` を確実に削除する。

---

## 5. 学習プリセット・API・進捗／キャンセル制御

### 5.1 パラメータと目的別プリセット (`client/src/utils/loraPresets.ts`)

基本表示は 5 項目（LoRA 名、アーキテクチャ、ベースモデル、トリガーワード、目的プリセット）に絞り、詳細パラメータは折りたたみパネル（詳細設定）に収める。

| プリセット | アーキテクチャ | resolution | networkDim | networkAlpha | repeats | epochs | learningRate | optimizer | mixedPrecision |
|---|---|---|---|---|---|---|---|---|---|
| `character` | `sd15` | 512 | 16 | 8 | 10 | 10 | `1e-4` | `AdamW8bit` | `fp16` |
| `character` | `sdxl` | 1024 | 32 | 16 | 10 | 10 | `1e-4` | `Adafactor` | `bf16` |
| `style` | `sd15` | 512 | 32 | 16 | 8 | 10 | `1e-4` | `AdamW8bit` | `fp16` |
| `style` | `sdxl` | 1024 | 32 | 16 | 8 | 10 | `1e-4` | `Adafactor` | `bf16` |
| `concept` | `sd15` | 512 | 16 | 8 | 10 | 8 | `1e-4` | `AdamW8bit` | `fp16` |
| `concept` | `sdxl` | 1024 | 16 | 8 | 10 | 8 | `1e-4` | `Adafactor` | `bf16` |

- 省 VRAM フラグは標準で有効化する：`--cache_latents`, `--gradient_checkpointing`, `--sdpa`, `--enable_bucket`, `--save_model_as=safetensors`, `--train_batch_size=1`, `--max_data_loader_n_workers=0`。
- `Adafactor` 選択時は SDXL 定番の `--optimizer_args scale_parameter=False relative_step=False warmup_init=False` を自動付与する。
- スクリプト選択：
  - `sd15` → `accelerate launch --num_cpu_threads_per_process 1 train_network.py`
  - `sdxl` → `accelerate launch --num_cpu_threads_per_process 1 sdxl_train_network.py`
- ベースモデルの解決：クライアントが選択した A1111 チェックポイント（`/api/sd-models` の `model_name` / `title` から拡張子・ハッシュを整理したファイル名）を `trainer/` へ渡し、`trainer/` 側が `SD_MODELS_DIR` 配下から一致する `.safetensors` / `.ckpt` を解決する。

### 5.2 API 仕様

#### 1. `POST /api/lora-train/caption`
- Request: `{ image: string (base64 data URL or raw base64), model?: 'deepdanbooru' | 'clip' }`
- Server 動作: A1111 `POST /sdapi/v1/interrogate` へ転送（タイムアウト 60s）。
- Response: `200 { caption: string }` / 失敗時 `502 { error: string }`

#### 2. `POST /api/lora-train/start`（SSE ストリーム）
- Request:
  ```json
  {
    "loraName": "my_heroine_v1",
    "architecture": "sdxl",
    "baseModel": "animagine-xl-3.1.safetensors",
    "triggerWord": "my_heroine",
    "overwrite": false,
    "params": {
      "resolution": 1024,
      "networkDim": 32,
      "networkAlpha": 16,
      "repeats": 10,
      "epochs": 10,
      "learningRate": 0.0001,
      "optimizer": "Adafactor",
      "mixedPrecision": "bf16"
    },
    "images": [
      { "image": "data:image/png;base64,...", "caption": "1girl, blue hair, smile" }
    ]
  }
  ```
- 同時実行ガード: すでに学習中なら `409 { error: "A LoRA training job is already running." }`。
- SSE イベント形式（`data: <JSON>\n\n`）:
  - `{ "type": "stage", "stage": "unloading_sd" | "staging_dataset" | "caching_latents" | "training" | "refreshing_sd" }`
  - `{ "type": "progress", "epoch": 2, "totalEpochs": 10, "step": 140, "totalSteps": 1000, "loss": 0.0842, "elapsedSec": 95, "etaSec": 580 }`
  - `{ "type": "done", "loraName": "my_heroine_v1", "filename": "my_heroine_v1.safetensors", "architecture": "sdxl", "triggerWord": "my_heroine" }`
  - `{ "type": "cancelled" }`
  - `{ "type": "error", "code": "CUDA_OOM" | "CHECKPOINT_NOT_FOUND" | "LORA_EXISTS" | "TRAINER_UNREACHABLE" | "TRAINING_FAILED", "message": "..." }`
- 出力ファイル保護: `trainer/` はまず一時名（`__tmp_<job_id>.safetensors`）で学習出力し、正常終了時のみ最終名 `<loraName>.safetensors` へリネームする。途中失敗やキャンセル時は一時出力を削除し、破損ファイルが `models/Lora/` に残らないようにする。

#### 3. `POST /api/lora-train/cancel`
- Server 動作: `loraTrainCancelRequested = true` をセットし、ベストエフォートで `trainer/` の `POST /cancel` を呼び出す。常に `200 { success: true }` を返す。
- Trainer 動作: 実行中の `sd-scripts` プロセスツリーを終了（Windows では `taskkill /T /F /PID` または `proc.terminate()` → kill フォールバック）し、SSE に `cancelled` を流して一時ディレクトリと一時出力を削除する。

---

## 6. UI 統合・エラーハンドリング・テスト方針

### 6.1 UI 構成と操作導線

- **モード切替**: 既存の画像 / 動画モード切替に `lora`（🧪 LoRA作成）を追加。既存の `App.tsx` の `mode` 状態を `'image' | 'video' | 'lora'` に拡張する。
- **新規コンポーネント（`client/src/components/`）**:
  - `LoraTrainPanel.tsx`: 左カラムの学習設定フォーム・進捗バー（Stage 表示、Epoch/Step、Loss、経過時間・残り時間 ETA）・開始／キャンセルボタン・完了バナー。
  - `LoraDatasetPanel.tsx`: 右側のメインパネル。ドラッグ＆ドロップ対応 PC アップローダー、データセット一覧グリッド（サムネイル、ソースバッジ、個別キャプション入力欄、個別／一括自動キャプションボタン、×削除ボタン）。
- **既存コンポーネントへの最小変更**:
  - `AppHeader.tsx`: `LoRA Trainer` 接続ステータスバッジを追加。
  - `HistoryGallery.tsx` & `Lightbox.tsx`: 「🧪 LoRA学習に追加」ボタンを追加。
- **完了後ワンクリック導線**:
  - `done` イベント受信時に `fetchSdLoras()` を再実行し、完了バナーに「🎨 このLoRAを使って画像生成する」ボタンを表示。
  - クリック時に以下を一括適用する：
    1. `mode` を `'image'` に切替
    2. `architecture` を完成 LoRA の `architecture` に切替
    3. `selectedLoras` に `{ name: loraName, weight: 0.8, keywords: triggerWord }` をセット
    4. `localStorage` の `sumica.loraKeywords.${loraName}` に `triggerWord` を保存（既存の LoRA キーワード記憶仕様と統合）
- **多言語対応 (`client/src/i18n/`)**: `ja.ts` / `en.ts` 両方に全ラベル・警告・エラーメッセージを追加。

### 6.2 バリデーション・セキュリティ・エラーハンドリング

- **LoRA 名サニタイズ**: Client / Server / Trainer の 3 層すべてで `/^[a-zA-Z0-9_-]{1,64}$/` を検証し、パストラバーサルを完全に遮断する。
- **チェックポイントパス検証**: `trainer/` は `Path(SD_MODELS_DIR).resolve()` 配下に実ファイルが存在することを確認し、`..` やディレクトリ外参照を拒否する。
- **上書き防止**: `overwrite: false` かつ同名 `.safetensors` が既に存在する場合は `code: 'LORA_EXISTS'` を返し、UI で確認させる。
- **枚数バリデーション**: 0 枚は開始ボタンを無効化。1〜4 枚は警告バナーを表示（開始自体は許可）。
- **Trainer 未起動**: ヘルスチェックで `loraTrainer.connected === false` の場合、開始ボタンを無効化して起動案内を表示。
- **CUDA OOM 検知**: `trainer/` が `sd-scripts` の stderr から `CUDA out of memory` / `OutOfMemoryError` を検出し `code: 'CUDA_OOM'` を送出。UI で解像度引き下げ・`Adafactor` 利用・他 GPU アプリ終了の対処ヒントを表示する。
- **Express ボディサイズ**: 学習画像が 20〜30 枚になると JSON ペイロードが現行の `50mb` 上限を超える可能性があるため、`/api/lora-train/start` 専用の `express.json({ limit: '250mb' })`（または multipart 転送）を適用する。

### 6.3 テスト方針（TDD）

- **Client (`client/`, Vitest)**:
  - `src/utils/loraCaption.test.ts`: `cleanPromptForCaption()` のタグ除去・重み展開・クオリティタグ除外・重複排除・日本語混在時の安全動作。
  - `src/utils/loraPresets.test.ts`: SD1.5 / SDXL × 3 プリセットの解決、LoRA 名バリデーション、SSE 行パーサー。
  - `src/components/LoraTrainPanel.test.tsx`: 未入力／Trainer オフライン／5 枚未満警告／学習中進捗表示／完了時ワンクリックボタンの振る舞い。
- **Server (`server/`, Vitest)**:
  - `server/loraTrainer.test.ts`: `server/comfyui.test.ts` と同じパターンで、LoRA 名検証、A1111 `unload-checkpoint` → Trainer SSE 中継 → `refresh-loras` の呼び出し順、A1111 失敗時のフォールバック、キャンセル時のフラグ＆転送、エラーコードマッピングをモックテスト。
- **Trainer (`trainer/`, pytest)**:
  - `trainer/tests/test_trainer.py`: SD1.5 / SDXL それぞれの `sd-scripts` コマンド引数生成、tqdm 標準出力パーサー（Epoch / Step / Loss / ETA）、Kohya フォルダ生成＆クリーンアップ、パストラバーサル拒否、CUDA OOM 検知。

### 6.4 ドキュメント更新（実装時）

- `README.md` / `README_ja.md`: Windows 側での `sd-scripts` および `trainer/` セットアップ・起動手順を追記。
- `CLAUDE.md`: LoRA 学習パイプラインと新エンドポイント・設定項目を追記。
- `docs/arch/`: 本アーキテクチャ決定（Windows 側 FastAPI + `sd-scripts` ラッパー採用、A1111 interrogate 活用、SSE 進捗配信）を記録する ADR を追加。
