# ADR 66: LoRA 学習を Windows ホスト側の FastAPI + sd-scripts サイドカーとして分離する

## Context

Sumica AI Studio は画像生成（AUTOMATIC1111 / Forge）、プロンプト拡張（LM Studio）、動画生成（ComfyUI、[[adr-0058-video-prompt-single-input-with-lm-studio-enhance]] 参照）をいずれも「WSL2 上の Express サーバーから HTTP で Windows ホスト側の AI サービスを駆動する」疎結合構成で実現しています。一方、Sumica で生成したお気に入り画像や手元の素材から**オリジナル LoRA（キャラクター・画風・コンセプト）を作る手段**はなく（既存 LoRA の複数選択・重み指定は [[adr-0028-lora-multiselect-stack-weights]]、トリガーワード注入は [[adr-0064-lora-checkpoint-keyword-injection]] で対応済み）、`kohya_ss` GUI へ画像を手動で移してキャプション付け・学習・モデル配置を行う必要がありました。

LoRA 学習には次の制約がありました。

- 学習は GPU（VRAM）を長時間占有するため、Windows ホスト側の CUDA 環境で実行する必要があります（WSL2 からの GPU 利用は Stable Diffusion 側の環境と二重管理になります）。
- ベースモデル（A1111 の `models/Stable-diffusion/`）と出力先（`models/Lora/`）はどちらも Windows 側にあり、学習済み LoRA は A1111 から即座に使える必要があります。
- 学習中は A1111 と VRAM を奪い合うため、競合の扱いを決める必要があります。
- 進捗・キャンセル・失敗時のクリーンアップ・パストラバーサル対策を Sumica の UI から一貫して扱いたい、という要件がありました。

## Decision

私たちは、Windows ホスト側に**単一用途の FastAPI サイドカー（`trainer/`）**を置き、`kohya-ss/sd-scripts`（`train_network.py` / `sdxl_train_network.py`）をサブプロセスとして実行する構成を採用します。WSL2 の Express サーバーは `server/loraTrainer.ts` 経由で HTTP / SSE によりこのサイドカーを駆動します（`server/comfyui.ts` と同じ分離構造）。

- **サイドカーの責務**: `GET /health`、`POST /train`（SSE で stage / progress / done / cancelled / error を配信）、`POST /cancel`。同時実行は 1 ジョブのみで、実行中の `/train` は 409 を返します。
- **出力の保護**: まず `__tmp_<job_id>.safetensors` へ出力し、正常終了時のみ `<loraName>.safetensors` へアトミックにリネームします。エラー・キャンセル時は一時出力と作業ディレクトリ（`TRAINER_WORK_DIR/<job_id>/`）を `finally` で削除し、破損ファイルが `models/Lora/` に残らないようにします。
- **セキュリティ**: LoRA 名は `/^[a-zA-Z0-9_-]{1,64}$/` をクライアント・サーバー・トレーナーの 3 層で個別に検証し、ベースチェックポイントは `SD_MODELS_DIR` 配下に限定して解決します。
- **VRAM 競合**: サーバーの `/api/lora-train/start` が学習前に A1111 の `/sdapi/v1/unload-checkpoint`、学習後に `/sdapi/v1/refresh-loras` をベストエフォートで呼び出します（失敗しても警告ログのみで続行）。
- **キャプション補助**: アップロード画像の自動キャプションは A1111 の `/sdapi/v1/interrogate`（`deepdanbooru` / `clip`）を `POST /api/lora-train/caption` 経由で再利用し、新たな推論依存を増やしません。
- **ボディサイズ**: `/api/lora-train/start` のみ専用の `express.json({ limit: '250mb' })` を適用します（画像を base64 で送るため）。
- **オプション機能**: サイドカーが停止していても `/api/health` は 200 のまま `loraTrainer` を未接続と報告し、既存の画像・動画機能には影響しません。

検討のうえ却下した代替案は次のとおりです。

- **`kohya_ss` の Gradio GUI / API を駆動する**: GUI は自動化を前提とした安定 API を持たず、バージョン更新で画面構成が変わりやすいため、進捗取得・キャンセル・出力保護を確実に制御できません。
- **WSL2 上のサーバーから `sd-scripts` を直接実行する**: GPU・CUDA 環境を WSL2 側に別途構築する必要があり、ベースモデルや出力先が Windows 側にあるため、パス変換やファイル共有の I/O 負荷と二重管理が発生します。
- **クラウド GPU（fal.ai / Replicate / RunPod）連携**: ローカル完結という Sumica の方針とコストの観点から、初期スコープ外としました。

## Status

承認済み（Accepted）— 2026-12-07

## Consequences

- LoRA 学習を Sumica の UI（🧪 LoRA作成 モード）で完結でき、学習完了後は A1111 の LoRA 一覧へ即時反映され、ワンクリックで画像生成フォームに適用できます（適用時のトリガーワード保存は [[adr-0064-lora-checkpoint-keyword-injection]] の `sumica.loraKeywords.<name>` と同じキーを使います）。
- 運用上、Windows 側で動かすプロセスが 1 つ増え、Python の依存関係（FastAPI 等）と `sd-scripts` の導入・保守が必要になります。ただし機能自体はオプションで、未導入でも他機能は変わりません。
- 学習中は A1111 のチェックポイントをアンロードするため、その間は画像生成が使えず、完了後に最初の生成でモデルが再ロードされます。`unload-checkpoint` 非対応の A1111 ビルドでは VRAM が解放されず、CUDA OOM になる可能性があります（その場合は `CUDA_OOM` エラーとして対処ヒントを表示します）。
- 単一ユーザー・ローカル GPU 1 枚の前提のため、ジョブキューや同時実行はサポートしません（409 で拒否）。
- 3 層のバリデーションと一時名リネームにより、パストラバーサルや破損 LoRA の混入を防げる一方、検証ロジックが 3 か所に存在するため、LoRA 名の仕様を変える際は 3 か所を揃えて更新する必要があります。
- 学習用データセットは Firebase に永続化せず、ジョブ終了時に削除されます（再学習には画像の再追加が必要です）。
