# Stable Diffusion LoRA Training Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add end-to-end SD1.5 / SDXL LoRA training support to Sumica AI Studio — dataset staging from both gallery and PC uploads, auto-captioning via A1111 interrogate, local GPU training via a Windows FastAPI + `kohya-ss/sd-scripts` sidecar with SSE progress & cancellation, and one-click use of the newly trained LoRA in Image mode.

**Architecture:** Sumica's WSL2 Express 5 server (`server/loraTrainer.ts` + routes in `server/index.ts`) talks over HTTP/SSE to a thin Python FastAPI sidecar (`trainer/`) running on the Windows host alongside AUTOMATIC1111/Forge. The sidecar reads base checkpoints directly from A1111's `models/Stable-diffusion/`, stages temporary Kohya dataset folders, executes `sd-scripts`, streams parsed progress over SSE, and atomically writes `.safetensors` directly into A1111's `models/Lora/` so `/sdapi/v1/refresh-loras` makes them immediately selectable in Sumica.

**Tech Stack:** Python 3.10+ / FastAPI / Uvicorn / pytest (`trainer/`), TypeScript / Express 5 / Axios / Vitest (`server/`), React 19 / Vite 8 / TypeScript / Lucide React / Vitest (`client/`).

**Spec:** `docs/superpowers/specs/2026-12-07-lora-training-design.md`

## Global Constraints

- LoRA output names MUST match `/^[a-zA-Z0-9_-]{1,64}$/` across Client, Server, and Trainer (no path traversal).
- Base checkpoint resolution MUST stay strictly inside `SD_MODELS_DIR` (reject `..` or external paths).
- Only one LoRA training job may run at a time (HTTP `409` if busy).
- Output `.safetensors` MUST be written to a temporary filename (`__tmp_<job_id>.safetensors`) and renamed to `<loraName>.safetensors` only on exit code 0; temp dataset and temp output MUST be deleted on error or cancel.
- `GET /api/health` MUST always return HTTP 200 even when `loraTrainer` is offline, and existing image/video flows MUST remain unaffected.
- Code comments in English; git commit messages in English (one line).
- Both `client/` and `server/` are ESM (`"type": "module"`); server imports local TS modules with `.js` extension.

---

### Task 1: Windows Trainer Core Logic (`trainer/core.py`)

**Files:**
- Create: `trainer/requirements.txt`
- Create: `trainer/.env.example`
- Create: `trainer/__init__.py`
- Create: `trainer/core.py`
- Test: `trainer/tests/test_core.py`

**Interfaces:**
- Consumes: none (standalone Python module)
- Produces:
  - `LORA_NAME_RE: re.Pattern[str]`
  - `validate_lora_name(name: str) -> str`
  - `resolve_checkpoint_path(models_dir: Path, base_model: str) -> Path`
  - `stage_kohya_dataset(work_dir: Path, job_id: str, trigger_word: str, repeats: int, images: list[dict]) -> Path`
  - `build_sd_scripts_command(config: dict) -> list[str]`
  - `parse_tqdm_progress(line: str) -> dict | None`
  - `is_cuda_oom(text: str) -> bool`

- [x] **Step 1: Create `trainer/requirements.txt`, `trainer/.env.example`, and `trainer/__init__.py`**

```txt
# trainer/requirements.txt
fastapi>=0.115.0
uvicorn[standard]>=0.32.0
pydantic>=2.9.0
python-dotenv>=1.0.1
pytest>=8.3.0
httpx>=0.27.0
```

```env
# trainer/.env.example
TRAINER_PORT=7870
SD_SCRIPTS_DIR=C:\sd-scripts
SD_MODELS_DIR=C:\stable-diffusion-webui\models\Stable-diffusion
SD_LORA_OUTPUT_DIR=C:\stable-diffusion-webui\models\Lora
TRAINER_WORK_DIR=C:\sumica-trainer-work
PYTHON_BIN=
```

Create empty `trainer/__init__.py`.

- [x] **Step 2: Write failing tests in `trainer/tests/test_core.py`**

```python
import base64
from pathlib import Path
import pytest
from trainer.core import (
    validate_lora_name,
    resolve_checkpoint_path,
    stage_kohya_dataset,
    build_sd_scripts_command,
    parse_tqdm_progress,
    is_cuda_oom,
)

TINY_PNG_B64 = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def test_validate_lora_name_accepts_safe_names():
    assert validate_lora_name("my_heroine-v1") == "my_heroine-v1"


@pytest.mark.parametrize("bad", ["", "../evil", "a/b", "name with space", "a" * 65])
def test_validate_lora_name_rejects_unsafe_names(bad):
    with pytest.raises(ValueError):
        validate_lora_name(bad)


def test_resolve_checkpoint_path_matches_exact_and_strips_hash(tmp_path: Path):
    ckpt = tmp_path / "animagine-xl-3.1.safetensors"
    ckpt.write_bytes(b"fake")
    assert resolve_checkpoint_path(tmp_path, "animagine-xl-3.1.safetensors") == ckpt.resolve()
    assert resolve_checkpoint_path(tmp_path, "animagine-xl-3.1.safetensors [abcdef1234]") == ckpt.resolve()
    assert resolve_checkpoint_path(tmp_path, "animagine-xl-3.1") == ckpt.resolve()


def test_resolve_checkpoint_path_rejects_traversal(tmp_path: Path):
    outside = tmp_path.parent / "secret.safetensors"
    outside.write_bytes(b"nope")
    try:
        with pytest.raises(ValueError):
            resolve_checkpoint_path(tmp_path, "../secret.safetensors")
    finally:
        outside.unlink(missing_ok=True)


def test_stage_kohya_dataset_writes_images_and_captions(tmp_path: Path):
    img_root = stage_kohya_dataset(
        work_dir=tmp_path,
        job_id="job1",
        trigger_word="my_char",
        repeats=10,
        images=[
            {"image": TINY_PNG_B64, "caption": "1girl, blue hair"},
            {"image": TINY_PNG_B64, "caption": "my_char, smile"},
            {"image": TINY_PNG_B64, "caption": ""},
        ],
    )
    concept_dir = img_root / "10_my_char"
    assert (concept_dir / "0001.png").exists()
    assert (concept_dir / "0001.txt").read_text(encoding="utf-8") == "my_char, 1girl, blue hair"
    assert (concept_dir / "0002.txt").read_text(encoding="utf-8") == "my_char, smile"
    assert (concept_dir / "0003.txt").read_text(encoding="utf-8") == "my_char"


def test_build_sd_scripts_command_sdxl_and_sd15(tmp_path: Path):
    common = {
        "python_bin": "python",
        "sd_scripts_dir": tmp_path / "sd-scripts",
        "base_model_path": tmp_path / "model.safetensors",
        "train_data_dir": tmp_path / "img",
        "output_dir": tmp_path / "out",
        "output_name": "__tmp_job1",
        "resolution": 1024,
        "network_dim": 32,
        "network_alpha": 16,
        "epochs": 10,
        "learning_rate": 1e-4,
        "optimizer": "Adafactor",
        "mixed_precision": "bf16",
    }
    cmd_xl = build_sd_scripts_command({**common, "architecture": "sdxl"})
    assert str(tmp_path / "sd-scripts" / "sdxl_train_network.py") in cmd_xl
    assert "--optimizer_args" in cmd_xl
    assert "--cache_latents" in cmd_xl

    cmd_15 = build_sd_scripts_command({**common, "architecture": "sd15", "optimizer": "AdamW8bit", "resolution": 512})
    assert str(tmp_path / "sd-scripts" / "train_network.py") in cmd_15
    assert "--optimizer_args" not in cmd_15


def test_parse_tqdm_progress():
    line = "steps:  14%|█▍        | 140/1000 [01:35<09:40,  1.48it/s, avr_loss=0.0842]"
    parsed = parse_tqdm_progress(line)
    assert parsed == {"step": 140, "totalSteps": 1000, "loss": 0.0842}
    assert parse_tqdm_progress("random log line") is None


def test_is_cuda_oom():
    assert is_cuda_oom("torch.cuda.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB")
    assert not is_cuda_oom("normal training info")
```

- [x] **Step 3: Run pytest to verify it fails**

Run: `pytest trainer/tests/test_core.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'trainer.core'`

- [x] **Step 4: Implement `trainer/core.py`**

```python
import base64
import re
from pathlib import Path
from typing import Any

LORA_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
HASH_SUFFIX_RE = re.compile(r"\s*\[[0-9a-fA-F]+\]\s*$")
TQDM_STEP_RE = re.compile(r"(\d+)/(\d+)\s*\[")
AVR_LOSS_RE = re.compile(r"(?:avr_loss|loss)=([0-9.eE+-]+)")
OOM_RE = re.compile(r"(CUDA out of memory|OutOfMemoryError|CUDNN_STATUS_ALLOC_FAILED)", re.IGNORECASE)


def validate_lora_name(name: str) -> str:
    if not isinstance(name, str) or not LORA_NAME_RE.match(name):
        raise ValueError("Invalid LoRA name: must match ^[a-zA-Z0-9_-]{1,64}$")
    return name


def resolve_checkpoint_path(models_dir: Path, base_model: str) -> Path:
    cleaned = HASH_SUFFIX_RE.sub("", base_model.strip())
    if not cleaned or ".." in Path(cleaned).parts or Path(cleaned).is_absolute():
        raise ValueError(f"Invalid base model path: {base_model}")

    root = models_dir.resolve()
    candidates = [
        root / cleaned,
        root / f"{cleaned}.safetensors",
        root / f"{cleaned}.ckpt",
    ]
    for candidate in candidates:
        resolved = candidate.resolve()
        try:
            resolved.relative_to(root)
        except ValueError as exc:
            raise ValueError("Base model escapes SD_MODELS_DIR") from exc
        if resolved.is_file():
            return resolved

    # Fallback recursive search by basename inside root
    target_names = {cleaned, f"{cleaned}.safetensors", f"{cleaned}.ckpt"}
    for path in root.rglob("*"):
        if path.is_file() and path.name in target_names:
            return path.resolve()

    raise FileNotFoundError(f"Checkpoint not found in {root}: {base_model}")


def _sanitize_trigger_for_dirname(trigger_word: str) -> str:
    safe = re.sub(r"[^a-zA-Z0-9_-]+", "_", trigger_word.strip()).strip("_")
    return safe or "concept"


def _decode_base64_image(data: str) -> bytes:
    payload = data.split(",", 1)[1] if "," in data else data
    return base64.b64decode(payload)


def _format_caption(trigger_word: str, caption: str) -> str:
    tw = trigger_word.strip()
    cap = caption.strip()
    if not tw:
        return cap
    if not cap:
        return tw
    if cap.lower().startswith(tw.lower()):
        return cap
    return f"{tw}, {cap}"


def stage_kohya_dataset(
    work_dir: Path,
    job_id: str,
    trigger_word: str,
    repeats: int,
    images: list[dict[str, Any]],
) -> Path:
    img_root = work_dir / job_id / "img"
    concept_dir = img_root / f"{max(1, int(repeats))}_{_sanitize_trigger_for_dirname(trigger_word)}"
    concept_dir.mkdir(parents=True, exist_ok=True)

    for idx, item in enumerate(images, start=1):
        raw = _decode_base64_image(item["image"])
        stem = f"{idx:04d}"
        (concept_dir / f"{stem}.png").write_bytes(raw)
        caption_text = _format_caption(trigger_word, item.get("caption", ""))
        (concept_dir / f"{stem}.txt").write_text(caption_text, encoding="utf-8")

    return img_root


def build_sd_scripts_command(config: dict[str, Any]) -> list[str]:
    arch = config["architecture"]
    script_name = "sdxl_train_network.py" if arch == "sdxl" else "train_network.py"
    script_path = Path(config["sd_scripts_dir"]) / script_name
    res = int(config["resolution"])
    optimizer = str(config["optimizer"])

    cmd = [
        str(config["python_bin"]),
        "-m",
        "accelerate.commands.launch",
        "--num_cpu_threads_per_process",
        "1",
        str(script_path),
        f"--pretrained_model_name_or_path={config['base_model_path']}",
        f"--train_data_dir={config['train_data_dir']}",
        f"--output_dir={config['output_dir']}",
        f"--output_name={config['output_name']}",
        "--save_model_as=safetensors",
        "--network_module=networks.lora",
        f"--network_dim={int(config['network_dim'])}",
        f"--network_alpha={int(config['network_alpha'])}",
        f"--resolution={res},{res}",
        f"--max_train_epochs={int(config['epochs'])}",
        f"--learning_rate={config['learning_rate']}",
        f"--optimizer_type={optimizer}",
        f"--mixed_precision={config['mixed_precision']}",
        "--train_batch_size=1",
        "--max_data_loader_n_workers=0",
        "--cache_latents",
        "--gradient_checkpointing",
        "--sdpa",
        "--enable_bucket",
    ]
    if optimizer.lower() == "adafactor":
        cmd.extend([
            "--optimizer_args",
            "scale_parameter=False",
            "relative_step=False",
            "warmup_init=False",
        ])
    return cmd


def parse_tqdm_progress(line: str) -> dict[str, Any] | None:
    step_match = TQDM_STEP_RE.search(line)
    if not step_match:
        return None
    result: dict[str, Any] = {
        "step": int(step_match.group(1)),
        "totalSteps": int(step_match.group(2)),
    }
    loss_match = AVR_LOSS_RE.search(line)
    if loss_match:
        try:
            result["loss"] = float(loss_match.group(1))
        except ValueError:
            pass
    return result


def is_cuda_oom(text: str) -> bool:
    return bool(OOM_RE.search(text))
```

- [x] **Step 5: Run pytest to verify all tests pass**

Run: `pytest trainer/tests/test_core.py -v`
Expected: PASS (all 7 tests pass)

- [x] **Step 6: Commit**

```bash
git add trainer/requirements.txt trainer/.env.example trainer/__init__.py trainer/core.py trainer/tests/test_core.py
git commit -m "feat(trainer): add core dataset staging, command builder, and progress parser"
```

---

### Task 2: Windows Trainer FastAPI Service (`trainer/app.py`)

**Files:**
- Create: `trainer/app.py`
- Test: `trainer/tests/test_app.py`

**Interfaces:**
- Consumes: `trainer.core` (`validate_lora_name`, `resolve_checkpoint_path`, `stage_kohya_dataset`, `build_sd_scripts_command`, `parse_tqdm_progress`, `is_cuda_oom`)
- Produces: HTTP endpoints:
  - `GET /health` → `{ ok: true, busy: bool, sdScriptsReady: bool }`
  - `POST /train` → `text/event-stream` (`stage`, `progress`, `done`, `cancelled`, `error`)
  - `POST /cancel` → `{ success: true }`

- [x] **Step 1: Write failing tests in `trainer/tests/test_app.py`**

```python
import json
from pathlib import Path
from unittest.mock import MagicMock, patch
from fastapi.testclient import TestClient
import trainer.app as trainer_app

TINY_PNG_B64 = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def _setup_env(tmp_path: Path, monkeypatch):
    scripts = tmp_path / "sd-scripts"
    models = tmp_path / "models"
    loras = tmp_path / "loras"
    work = tmp_path / "work"
    for d in (scripts, models, loras, work):
        d.mkdir()
    (scripts / "sdxl_train_network.py").write_text("# stub", encoding="utf-8")
    (models / "base-xl.safetensors").write_bytes(b"ckpt")
    monkeypatch.setattr(trainer_app, "SD_SCRIPTS_DIR", scripts)
    monkeypatch.setattr(trainer_app, "SD_MODELS_DIR", models)
    monkeypatch.setattr(trainer_app, "SD_LORA_OUTPUT_DIR", loras)
    monkeypatch.setattr(trainer_app, "TRAINER_WORK_DIR", work)
    return scripts, models, loras, work


def test_health_endpoint(tmp_path: Path, monkeypatch):
    _setup_env(tmp_path, monkeypatch)
    client = TestClient(trainer_app.app)
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"ok": True, "busy": False, "sdScriptsReady": True}


def test_train_rejects_existing_lora_without_overwrite(tmp_path: Path, monkeypatch):
    _, _, loras, _ = _setup_env(tmp_path, monkeypatch)
    (loras / "dup_lora.safetensors").write_bytes(b"existing")
    client = TestClient(trainer_app.app)
    res = client.post("/train", json={
        "loraName": "dup_lora",
        "architecture": "sdxl",
        "baseModel": "base-xl.safetensors",
        "triggerWord": "my_char",
        "overwrite": False,
        "params": {
            "resolution": 1024, "networkDim": 32, "networkAlpha": 16,
            "repeats": 10, "epochs": 2, "learningRate": 0.0001,
            "optimizer": "Adafactor", "mixedPrecision": "bf16",
        },
        "images": [{"image": TINY_PNG_B64, "caption": "1girl"}],
    })
    assert res.status_code == 200
    events = [json.loads(line[6:]) for line in res.text.splitlines() if line.startswith("data: ")]
    assert any(e["type"] == "error" and e["code"] == "LORA_EXISTS" for e in events)


def test_train_streams_progress_and_renames_output(tmp_path: Path, monkeypatch):
    _, _, loras, work = _setup_env(tmp_path, monkeypatch)

    def fake_popen(cmd, **kwargs):
        out_name = next(arg.split("=", 1)[1] for arg in cmd if arg.startswith("--output_name="))
        (loras / f"{out_name}.safetensors").write_bytes(b"trained-weights")
        proc = MagicMock()
        proc.stdout = iter([
            "caching latents\n",
            "epoch 1/2\n",
            "steps: 50%|█████ | 50/100 [00:10<00:10, 5.0it/s, avr_loss=0.091]\n",
        ])
        proc.wait.return_value = 0
        proc.poll.return_value = 0
        return proc

    with patch("trainer.app.subprocess.Popen", side_effect=fake_popen):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json={
            "loraName": "hero_v1",
            "architecture": "sdxl",
            "baseModel": "base-xl.safetensors",
            "triggerWord": "hero",
            "overwrite": False,
            "params": {
                "resolution": 1024, "networkDim": 32, "networkAlpha": 16,
                "repeats": 10, "epochs": 2, "learningRate": 0.0001,
                "optimizer": "Adafactor", "mixedPrecision": "bf16",
            },
            "images": [{"image": TINY_PNG_B64, "caption": "1girl"}],
        })

    events = [json.loads(line[6:]) for line in res.text.splitlines() if line.startswith("data: ")]
    assert any(e["type"] == "progress" and e["step"] == 50 and e["loss"] == 0.091 for e in events)
    assert any(e["type"] == "done" and e["loraName"] == "hero_v1" for e in events)
    assert (loras / "hero_v1.safetensors").exists()
    assert list(work.iterdir()) == []
```

- [x] **Step 2: Run pytest to verify it fails**

Run: `pytest trainer/tests/test_app.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'trainer.app'`

- [x] **Step 3: Implement `trainer/app.py`**

```python
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Iterator, Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from trainer.core import (
    build_sd_scripts_command,
    is_cuda_oom,
    parse_tqdm_progress,
    resolve_checkpoint_path,
    stage_kohya_dataset,
    validate_lora_name,
)

load_dotenv()

TRAINER_PORT = int(os.getenv("TRAINER_PORT", "7870"))
SD_SCRIPTS_DIR = Path(os.getenv("SD_SCRIPTS_DIR", "."))
SD_MODELS_DIR = Path(os.getenv("SD_MODELS_DIR", "."))
SD_LORA_OUTPUT_DIR = Path(os.getenv("SD_LORA_OUTPUT_DIR", "."))
TRAINER_WORK_DIR = Path(os.getenv("TRAINER_WORK_DIR", "./work"))
PYTHON_BIN = os.getenv("PYTHON_BIN") or sys.executable

EPOCH_RE = re.compile(r"epoch\s+(\d+)\s*/\s*(\d+)", re.IGNORECASE)

app = FastAPI(title="Sumica LoRA Trainer")

_lock = threading.Lock()
_active_proc: subprocess.Popen | None = None
_cancel_requested = False


class TrainParams(BaseModel):
    resolution: int = Field(ge=256, le=2048)
    networkDim: int = Field(ge=1, le=256)
    networkAlpha: int = Field(ge=1, le=256)
    repeats: int = Field(ge=1, le=200)
    epochs: int = Field(ge=1, le=100)
    learningRate: float = Field(gt=0, le=0.01)
    optimizer: str = "Adafactor"
    mixedPrecision: Literal["bf16", "fp16", "no"] = "bf16"


class TrainImage(BaseModel):
    image: str
    caption: str = ""


class TrainRequest(BaseModel):
    loraName: str
    architecture: Literal["sd15", "sdxl"]
    baseModel: str
    triggerWord: str = ""
    overwrite: bool = False
    params: TrainParams
    images: list[TrainImage] = Field(min_length=1)


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _terminate_proc(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], check=False, capture_output=True)
    else:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


@app.get("/health")
def health():
    ready = (SD_SCRIPTS_DIR / "train_network.py").exists() or (SD_SCRIPTS_DIR / "sdxl_train_network.py").exists()
    with _lock:
        busy = _active_proc is not None and _active_proc.poll() is None
    return {"ok": True, "busy": busy, "sdScriptsReady": ready}


@app.post("/cancel")
def cancel():
    global _cancel_requested
    with _lock:
        _cancel_requested = True
        proc = _active_proc
    if proc is not None:
        _terminate_proc(proc)
    return {"success": True}


@app.post("/train")
def train(req: TrainRequest):
    global _active_proc, _cancel_requested
    with _lock:
        if _active_proc is not None and _active_proc.poll() is None:
            raise HTTPException(status_code=409, detail="A training job is already running.")
        _cancel_requested = False

    def event_stream() -> Iterator[str]:
        global _active_proc, _cancel_requested
        job_id = uuid.uuid4().hex[:12]
        tmp_output_name = f"__tmp_{job_id}"
        tmp_output_file = SD_LORA_OUTPUT_DIR / f"{tmp_output_name}.safetensors"
        job_work_dir = TRAINER_WORK_DIR / job_id

        try:
            lora_name = validate_lora_name(req.loraName)
            final_output = SD_LORA_OUTPUT_DIR / f"{lora_name}.safetensors"
            if final_output.exists() and not req.overwrite:
                yield _sse({"type": "error", "code": "LORA_EXISTS", "message": f"{lora_name}.safetensors already exists."})
                return

            try:
                ckpt_path = resolve_checkpoint_path(SD_MODELS_DIR, req.baseModel)
            except (ValueError, FileNotFoundError) as exc:
                yield _sse({"type": "error", "code": "CHECKPOINT_NOT_FOUND", "message": str(exc)})
                return

            yield _sse({"type": "stage", "stage": "staging_dataset"})
            train_data_dir = stage_kohya_dataset(
                work_dir=TRAINER_WORK_DIR,
                job_id=job_id,
                trigger_word=req.triggerWord,
                repeats=req.params.repeats,
                images=[img.model_dump() for img in req.images],
            )

            SD_LORA_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
            cmd = build_sd_scripts_command({
                "python_bin": PYTHON_BIN,
                "sd_scripts_dir": SD_SCRIPTS_DIR,
                "architecture": req.architecture,
                "base_model_path": ckpt_path,
                "train_data_dir": train_data_dir,
                "output_dir": SD_LORA_OUTPUT_DIR,
                "output_name": tmp_output_name,
                "resolution": req.params.resolution,
                "network_dim": req.params.networkDim,
                "network_alpha": req.params.networkAlpha,
                "epochs": req.params.epochs,
                "learning_rate": req.params.learningRate,
                "optimizer": req.params.optimizer,
                "mixed_precision": req.params.mixedPrecision,
            })

            start_ts = time.monotonic()
            current_epoch = 1
            total_epochs = req.params.epochs
            oom_detected = False
            tail_logs: list[str] = []

            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )
            with _lock:
                _active_proc = proc

            yield _sse({"type": "stage", "stage": "training"})
            if proc.stdout is not None:
                for raw_line in proc.stdout:
                    line = raw_line.strip()
                    if not line:
                        continue
                    tail_logs.append(line)
                    if len(tail_logs) > 40:
                        tail_logs.pop(0)
                    if is_cuda_oom(line):
                        oom_detected = True
                    if "caching latents" in line.lower():
                        yield _sse({"type": "stage", "stage": "caching_latents"})
                        continue
                    ep = EPOCH_RE.search(line)
                    if ep:
                        current_epoch = int(ep.group(1))
                        total_epochs = int(ep.group(2))
                    prog = parse_tqdm_progress(line)
                    if prog:
                        elapsed = int(time.monotonic() - start_ts)
                        eta = (
                            int(elapsed * (prog["totalSteps"] - prog["step"]) / prog["step"])
                            if prog["step"] > 0
                            else None
                        )
                        yield _sse({
                            "type": "progress",
                            "epoch": current_epoch,
                            "totalEpochs": total_epochs,
                            "step": prog["step"],
                            "totalSteps": prog["totalSteps"],
                            "loss": prog.get("loss"),
                            "elapsedSec": elapsed,
                            "etaSec": eta,
                        })

            rc = proc.wait()
            if _cancel_requested:
                yield _sse({"type": "cancelled"})
                return
            if rc != 0:
                code = "CUDA_OOM" if oom_detected else "TRAINING_FAILED"
                msg = "\n".join(tail_logs[-10:]) or f"sd-scripts exited with code {rc}"
                yield _sse({"type": "error", "code": code, "message": msg})
                return
            if not tmp_output_file.exists():
                yield _sse({"type": "error", "code": "TRAINING_FAILED", "message": "Output safetensors file was not produced."})
                return

            tmp_output_file.replace(final_output)
            yield _sse({
                "type": "done",
                "loraName": lora_name,
                "filename": final_output.name,
                "architecture": req.architecture,
                "triggerWord": req.triggerWord,
            })
        except ValueError as exc:
            yield _sse({"type": "error", "code": "INVALID_REQUEST", "message": str(exc)})
        finally:
            with _lock:
                _active_proc = None
                _cancel_requested = False
            tmp_output_file.unlink(missing_ok=True)
            shutil.rmtree(job_work_dir, ignore_errors=True)

    return StreamingResponse(event_stream(), media_type="text/event-stream")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("trainer.app:app", host="0.0.0.0", port=TRAINER_PORT, reload=False)
```

- [x] **Step 4: Run pytest to verify all trainer tests pass**

Run: `pytest trainer/tests -v`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add trainer/app.py trainer/tests/test_app.py
git commit -m "feat(trainer): add FastAPI SSE training service and cancel endpoint"
```

---

### Task 3: Server LoRA Trainer Client Module (`server/loraTrainer.ts`)

**Files:**
- Create: `server/loraTrainer.ts`
- Test: `server/loraTrainer.test.ts`

**Interfaces:**
- Consumes: `axios`
- Produces:
  - `LORA_NAME_REGEX: RegExp`
  - `isValidLoraName(name: string): boolean`
  - `checkLoraTrainer(trainerUrl: string): Promise<{ connected: boolean; busy?: boolean; error: string | null }>`
  - `interrogateImage(sdUrl: string, image: string, model: 'deepdanbooru' | 'clip'): Promise<string>`
  - `unloadSdCheckpoint(sdUrl: string): Promise<void>`
  - `refreshSdLoras(sdUrl: string): Promise<void>`
  - `cancelLoraTraining(trainerUrl: string): Promise<void>`
  - `parseSseChunk(chunk: string): { events: Record<string, unknown>[]; remainder: string }`

- [x] **Step 1: Write failing tests in `server/loraTrainer.test.ts`**

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import {
  isValidLoraName,
  checkLoraTrainer,
  interrogateImage,
  unloadSdCheckpoint,
  refreshSdLoras,
  parseSseChunk,
} from './loraTrainer.js';

vi.mock('axios');
const mockedAxios = vi.mocked(axios, true);

beforeEach(() => {
  vi.resetAllMocks();
});

describe('isValidLoraName', () => {
  it('accepts safe names and rejects traversal', () => {
    expect(isValidLoraName('hero_v1-xl')).toBe(true);
    expect(isValidLoraName('../evil')).toBe(false);
    expect(isValidLoraName('has space')).toBe(false);
    expect(isValidLoraName('')).toBe(false);
  });
});

describe('checkLoraTrainer', () => {
  it('returns connected true when /health responds ok', async () => {
    mockedAxios.get.mockResolvedValueOnce({ data: { ok: true, busy: false } });
    const res = await checkLoraTrainer('http://localhost:7870');
    expect(res).toEqual({ connected: true, busy: false, error: null });
  });

  it('returns connected false on network error', async () => {
    mockedAxios.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await checkLoraTrainer('http://localhost:7870');
    expect(res.connected).toBe(false);
    expect(res.error).toContain('ECONNREFUSED');
  });
});

describe('interrogateImage', () => {
  it('calls A1111 interrogate endpoint and returns caption', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { caption: '1girl, smile' } });
    const caption = await interrogateImage('http://127.0.0.1:7860', 'data:image/png;base64,AAA', 'deepdanbooru');
    expect(caption).toBe('1girl, smile');
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:7860/sdapi/v1/interrogate',
      { image: 'data:image/png;base64,AAA', model: 'deepdanbooru' },
      { timeout: 60000 }
    );
  });
});

describe('unloadSdCheckpoint & refreshSdLoras', () => {
  it('swallows errors as best-effort calls', async () => {
    mockedAxios.post.mockRejectedValue(new Error('offline'));
    await expect(unloadSdCheckpoint('http://127.0.0.1:7860')).resolves.toBeUndefined();
    await expect(refreshSdLoras('http://127.0.0.1:7860')).resolves.toBeUndefined();
  });
});

describe('parseSseChunk', () => {
  it('extracts complete JSON SSE events and preserves incomplete tail', () => {
    const raw = 'data: {"type":"stage","stage":"training"}\n\ndata: {"type":"prog';
    const { events, remainder } = parseSseChunk(raw);
    expect(events).toEqual([{ type: 'stage', stage: 'training' }]);
    expect(remainder).toBe('data: {"type":"prog');
  });
});
```

- [x] **Step 2: Run server tests to verify failure**

Run: `npm run test:run --prefix server -- loraTrainer.test.ts`
Expected: FAIL with cannot find module `./loraTrainer.js`

- [x] **Step 3: Implement `server/loraTrainer.ts`**

```ts
import axios from 'axios';

export const LORA_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidLoraName(name: string): boolean {
  return typeof name === 'string' && LORA_NAME_REGEX.test(name);
}

export async function checkLoraTrainer(
  trainerUrl: string
): Promise<{ connected: boolean; busy?: boolean; error: string | null }> {
  try {
    const res = await axios.get(`${trainerUrl.replace(/\/+$/, '')}/health`, { timeout: 4000 });
    return {
      connected: Boolean(res.data?.ok),
      busy: Boolean(res.data?.busy),
      error: null,
    };
  } catch (err) {
    return { connected: false, error: (err as Error).message };
  }
}

export async function interrogateImage(
  sdUrl: string,
  image: string,
  model: 'deepdanbooru' | 'clip' = 'deepdanbooru'
): Promise<string> {
  const res = await axios.post(
    `${sdUrl.replace(/\/+$/, '')}/sdapi/v1/interrogate`,
    { image, model },
    { timeout: 60000 }
  );
  return typeof res.data?.caption === 'string' ? res.data.caption.trim() : '';
}

export async function unloadSdCheckpoint(sdUrl: string): Promise<void> {
  try {
    await axios.post(`${sdUrl.replace(/\/+$/, '')}/sdapi/v1/unload-checkpoint`, {}, { timeout: 10000 });
  } catch (err) {
    console.warn('Best-effort unload-checkpoint failed:', (err as Error).message);
  }
}

export async function refreshSdLoras(sdUrl: string): Promise<void> {
  try {
    await axios.post(`${sdUrl.replace(/\/+$/, '')}/sdapi/v1/refresh-loras`, {}, { timeout: 10000 });
  } catch (err) {
    console.warn('Best-effort refresh-loras failed:', (err as Error).message);
  }
}

export async function cancelLoraTraining(trainerUrl: string): Promise<void> {
  try {
    await axios.post(`${trainerUrl.replace(/\/+$/, '')}/cancel`, {}, { timeout: 5000 });
  } catch (err) {
    console.warn('Best-effort trainer cancel failed:', (err as Error).message);
  }
}

export function parseSseChunk(chunk: string): { events: Record<string, unknown>[]; remainder: string } {
  const events: Record<string, unknown>[] = [];
  const parts = chunk.split('\n\n');
  const remainder = parts.pop() ?? '';
  for (const part of parts) {
    const line = part
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('data:'));
    if (!line) continue;
    const jsonStr = line.slice(5).trim();
    if (!jsonStr) continue;
    try {
      events.push(JSON.parse(jsonStr) as Record<string, unknown>);
    } catch {
      // Ignore malformed frames
    }
  }
  return { events, remainder };
}
```

- [x] **Step 4: Run server tests and typecheck**

Run: `npm run test:run --prefix server && npm run typecheck --prefix server`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add server/loraTrainer.ts server/loraTrainer.test.ts
git commit -m "feat(server): add loraTrainer client helpers and unit tests"
```

---

### Task 4: Server Routes & Health Integration (`server/index.ts`, `server/.env.example`)

**Files:**
- Modify: `server/.env.example`
- Modify: `server/index.ts` (imports, `loraTrainerUrl` const, `/api/health`, new `/api/lora-train/*` routes)

**Interfaces:**
- Consumes: `server/loraTrainer.ts`
- Produces:
  - `GET /api/health` (adds `loraTrainer`)
  - `POST /api/lora-train/caption`
  - `POST /api/lora-train/start` (SSE, `250mb` JSON limit)
  - `POST /api/lora-train/cancel`

- [x] **Step 1: Add `LORA_TRAINER_URL` to `server/.env.example`**

Append:
```env
LORA_TRAINER_URL=http://localhost:7870
```

- [x] **Step 2: Wire `loraTrainer` into `server/index.ts`**

1. Import helpers from `./loraTrainer.js`:
   `isValidLoraName`, `checkLoraTrainer`, `interrogateImage`, `unloadSdCheckpoint`, `refreshSdLoras`, `cancelLoraTraining`, `parseSseChunk`.
2. Add module-level config and concurrency flag:
   ```ts
   const loraTrainerUrl = process.env.LORA_TRAINER_URL || 'http://localhost:7870';
   let loraTrainActive = false;
   ```
3. In `GET /api/health`, run `checkLoraTrainer(loraTrainerUrl)` alongside `checkLmStudio()`, `checkStableDiffusion()`, and `checkComfyUi()`, and return `loraTrainer` in the JSON payload.
4. Add the three new routes:
   ```ts
   app.post('/api/lora-train/caption', async (req: Request, res: Response) => {
     const { image, model } = req.body ?? {};
     if (!image || typeof image !== 'string') {
       return res.status(400).json({ error: 'image (base64) is required' });
     }
     const interrogateModel = model === 'clip' ? 'clip' : 'deepdanbooru';
     try {
       const caption = await interrogateImage(stableDiffusionUrl, image, interrogateModel);
       res.json({ caption });
     } catch (err) {
       res.status(502).json({ error: (err as Error).message });
     }
   });

   app.post('/api/lora-train/start', express.json({ limit: '250mb' }), async (req: Request, res: Response) => {
     if (loraTrainActive) {
       return res.status(409).json({ error: 'A LoRA training job is already running.' });
     }
     const body = req.body ?? {};
     if (!isValidLoraName(body.loraName)) {
       return res.status(400).json({ error: 'Invalid LoRA name (allowed: A-Z, a-z, 0-9, _, -, max 64 chars).' });
     }
     if (!Array.isArray(body.images) || body.images.length === 0) {
       return res.status(400).json({ error: 'At least one training image is required.' });
     }

     loraTrainActive = true;
     res.setHeader('Content-Type', 'text/event-stream');
     res.setHeader('Cache-Control', 'no-cache');
     res.setHeader('Connection', 'keep-alive');
     const sendEvent = (payload: Record<string, unknown>) => {
       res.write(`data: ${JSON.stringify(payload)}\n\n`);
     };

     try {
       sendEvent({ type: 'stage', stage: 'unloading_sd' });
       await unloadSdCheckpoint(stableDiffusionUrl);

       const upstream = await axios.post(
         `${loraTrainerUrl.replace(/\/+$/, '')}/train`,
         body,
         { responseType: 'stream', timeout: 0 }
       );

       let buffer = '';
       let pendingDone: Record<string, unknown> | null = null;
       await new Promise<void>((resolve, reject) => {
         upstream.data.on('data', (chunk: Buffer) => {
           buffer += chunk.toString('utf-8');
           const parsed = parseSseChunk(buffer);
           buffer = parsed.remainder;
           for (const ev of parsed.events) {
             if (ev.type === 'done') {
               pendingDone = ev;
             } else {
               sendEvent(ev);
             }
           }
         });
         upstream.data.on('end', resolve);
         upstream.data.on('error', reject);
       });

       if (pendingDone) {
         sendEvent({ type: 'stage', stage: 'refreshing_sd' });
         await refreshSdLoras(stableDiffusionUrl);
         sendEvent(pendingDone);
       }
     } catch (err) {
       const msg = (err as Error).message || 'Trainer connection failed';
       sendEvent({ type: 'error', code: 'TRAINER_UNREACHABLE', message: msg });
     } finally {
       loraTrainActive = false;
       res.end();
     }
   });

   app.post('/api/lora-train/cancel', async (_req: Request, res: Response) => {
     await cancelLoraTraining(loraTrainerUrl);
     res.json({ success: true });
   });
   ```

- [x] **Step 3: Run server typecheck and tests**

Run: `npm run typecheck --prefix server && npm run test:run --prefix server`
Expected: PASS

- [x] **Step 4: Commit**

```bash
git add server/index.ts server/.env.example
git commit -m "feat(server): add LoRA training SSE routes and health integration"
```

---

### Task 5: Client Pure Utilities (`loraCaption.ts` & `loraPresets.ts`)

**Files:**
- Create: `client/src/utils/loraCaption.ts`
- Create: `client/src/utils/loraPresets.ts`
- Test: `client/src/utils/loraCaption.test.ts`
- Test: `client/src/utils/loraPresets.test.ts`

**Interfaces:**
- Consumes: `Architecture` from `../components/presets`
- Produces:
  - `cleanPromptForCaption(prompt: string): string`
  - `LoraPresetKind = 'character' | 'style' | 'concept'`
  - `LoraTrainParams` interface
  - `LoraTrainSseEvent` discriminated union
  - `getLoraPresetParams(arch: Architecture, preset: LoraPresetKind): LoraTrainParams`
  - `isValidLoraName(name: string): boolean`
  - `parseLoraSseEvents(chunk: string): { events: LoraTrainSseEvent[]; remainder: string }`

- [x] **Step 1: Write failing tests in `client/src/utils/loraCaption.test.ts` and `client/src/utils/loraPresets.test.ts`**

```ts
// client/src/utils/loraCaption.test.ts
import { describe, it, expect } from 'vitest';
import { cleanPromptForCaption } from './loraCaption';

describe('cleanPromptForCaption', () => {
  it('strips lora tags, unwraps weights, removes boilerplate, and dedupes', () => {
    const raw =
      'masterpiece, best quality, (blue hair:1.3), 1girl, <lora:my_style:0.8>, 1girl, (smile:1.2), absurdres, cafe';
    expect(cleanPromptForCaption(raw)).toBe('blue hair, 1girl, smile, cafe');
  });

  it('returns empty string for blank input', () => {
    expect(cleanPromptForCaption('   ')).toBe('');
  });
});
```

```ts
// client/src/utils/loraPresets.test.ts
import { describe, it, expect } from 'vitest';
import { getLoraPresetParams, isValidLoraName, parseLoraSseEvents } from './loraPresets';

describe('getLoraPresetParams', () => {
  it('returns SDXL character defaults with Adafactor and 1024 resolution', () => {
    const p = getLoraPresetParams('sdxl', 'character');
    expect(p.resolution).toBe(1024);
    expect(p.networkDim).toBe(32);
    expect(p.optimizer).toBe('Adafactor');
    expect(p.mixedPrecision).toBe('bf16');
  });

  it('returns SD1.5 concept defaults with AdamW8bit and 512 resolution', () => {
    const p = getLoraPresetParams('sd15', 'concept');
    expect(p.resolution).toBe(512);
    expect(p.epochs).toBe(8);
    expect(p.optimizer).toBe('AdamW8bit');
  });
});

describe('isValidLoraName', () => {
  it('validates alphanumeric, underscore, and hyphen only', () => {
    expect(isValidLoraName('hero_v1')).toBe(true);
    expect(isValidLoraName('../bad')).toBe(false);
    expect(isValidLoraName('')).toBe(false);
  });
});

describe('parseLoraSseEvents', () => {
  it('parses SSE frames and keeps incomplete remainder', () => {
    const { events, remainder } = parseLoraSseEvents(
      'data: {"type":"stage","stage":"training"}\n\ndata: {"type":"done"'
    );
    expect(events).toEqual([{ type: 'stage', stage: 'training' }]);
    expect(remainder).toBe('data: {"type":"done"');
  });
});
```

- [x] **Step 2: Run client Vitest to verify failure**

Run: `npm run test:run --prefix client -- loraCaption loraPresets`
Expected: FAIL (modules not found)

- [x] **Step 3: Implement `client/src/utils/loraCaption.ts` and `client/src/utils/loraPresets.ts`**

```ts
// client/src/utils/loraCaption.ts
const QUALITY_BOILERPLATE = new Set([
  'masterpiece',
  'best quality',
  'high quality',
  'ultra-detailed',
  'ultra detailed',
  'highly detailed',
  'absurdres',
  'highres',
  'newest',
  '8k',
  '4k',
  'score_9',
  'score_8_up',
  'score_7_up',
]);

export function cleanPromptForCaption(prompt: string): string {
  if (!prompt || !prompt.trim()) return '';
  // Remove <lora:...> tags
  const withoutLora = prompt.replace(/<lora:[^>]+>/gi, '');
  // Unwrap weighted syntax like (blue hair:1.3) -> blue hair
  const unwrapped = withoutLora.replace(/\(([^():]+):[0-9.]+\)/g, '$1');

  const seen = new Set<string>();
  const kept: string[] = [];
  for (const rawToken of unwrapped.split(',')) {
    const token = rawToken.trim().replace(/\s+/g, ' ');
    if (!token) continue;
    const lower = token.toLowerCase();
    if (QUALITY_BOILERPLATE.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    kept.push(token);
  }
  return kept.join(', ');
}
```

```ts
// client/src/utils/loraPresets.ts
import type { Architecture } from '../components/presets';

export type LoraPresetKind = 'character' | 'style' | 'concept';

export interface LoraTrainParams {
  resolution: number;
  networkDim: number;
  networkAlpha: number;
  repeats: number;
  epochs: number;
  learningRate: number;
  optimizer: 'Adafactor' | 'AdamW8bit';
  mixedPrecision: 'bf16' | 'fp16';
}

export type LoraTrainStage =
  | 'unloading_sd'
  | 'staging_dataset'
  | 'caching_latents'
  | 'training'
  | 'refreshing_sd';

export type LoraTrainSseEvent =
  | { type: 'stage'; stage: LoraTrainStage }
  | {
      type: 'progress';
      epoch: number;
      totalEpochs: number;
      step: number;
      totalSteps: number;
      loss?: number;
      elapsedSec: number;
      etaSec: number | null;
    }
  | { type: 'done'; loraName: string; filename: string; architecture: Architecture; triggerWord: string }
  | { type: 'cancelled' }
  | { type: 'error'; code: string; message: string };

const LORA_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidLoraName(name: string): boolean {
  return LORA_NAME_REGEX.test(name);
}

export function getLoraPresetParams(arch: Architecture, preset: LoraPresetKind): LoraTrainParams {
  const isXl = arch === 'sdxl';
  const base = {
    resolution: isXl ? 1024 : 512,
    learningRate: 0.0001,
    optimizer: (isXl ? 'Adafactor' : 'AdamW8bit') as 'Adafactor' | 'AdamW8bit',
    mixedPrecision: (isXl ? 'bf16' : 'fp16') as 'bf16' | 'fp16',
  };
  if (preset === 'style') {
    return { ...base, networkDim: 32, networkAlpha: 16, repeats: 8, epochs: 10 };
  }
  if (preset === 'concept') {
    return { ...base, networkDim: 16, networkAlpha: 8, repeats: 10, epochs: 8 };
  }
  // character
  return {
    ...base,
    networkDim: isXl ? 32 : 16,
    networkAlpha: isXl ? 16 : 8,
    repeats: 10,
    epochs: 10,
  };
}

export function parseLoraSseEvents(chunk: string): { events: LoraTrainSseEvent[]; remainder: string } {
  const events: LoraTrainSseEvent[] = [];
  const parts = chunk.split('\n\n');
  const remainder = parts.pop() ?? '';
  for (const part of parts) {
    const line = part
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('data:'));
    if (!line) continue;
    try {
      events.push(JSON.parse(line.slice(5).trim()) as LoraTrainSseEvent);
    } catch {
      // Ignore malformed SSE frame
    }
  }
  return { events, remainder };
}
```

- [x] **Step 4: Run client tests**

Run: `npm run test:run --prefix client -- loraCaption loraPresets`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add client/src/utils/loraCaption.ts client/src/utils/loraCaption.test.ts client/src/utils/loraPresets.ts client/src/utils/loraPresets.test.ts
git commit -m "feat(client): add LoRA caption cleaner, presets, and SSE parser utilities"
```

---

### Task 6: i18n Dictionaries & `AppHeader` Trainer Status Badge

**Files:**
- Modify: `client/src/i18n/ja.ts`
- Modify: `client/src/i18n/en.ts`
- Modify: `client/src/components/AppHeader.tsx`

**Interfaces:**
- Consumes: `t.header` and `t.loraTrain` dictionaries
- Produces: `HealthStatus.loraTrainer` field and `t.loraTrain` keys for Tasks 7 & 8

- [x] **Step 1: Add `loraTrain` section to `client/src/i18n/ja.ts` and `client/src/i18n/en.ts`**

Add matching keys in both `ja.ts` and `en.ts` for:
- Mode label (`modeLora`: `'🧪 LoRA作成'` / `'🧪 Train LoRA'`)
- Form labels (`loraName`, `loraNameHint`, `architecture`, `baseModel`, `triggerWord`, `preset`, `presetCharacter`, `presetStyle`, `presetConcept`, `advancedSettings`, `overwrite`, `startButton`, `cancelButton`, `trainerOfflineHint`, `lowImageCountWarning`)
- Dataset labels (`datasetTitle`, `dropzoneText`, `autoCaptionAll`, `autoCaptionOne`, `captionPlaceholder`, `interrogateModel`, `addFromGallery`, `clearDataset`, `gallerySource`, `uploadSource`)
- Stage labels (`stages: { unloading_sd, staging_dataset, caching_latents, training, refreshing_sd }`)
- Completion & error labels (`doneTitle`, `useThisLora`, `oomHint`, `loraExistsHint`, `stagedToast`, `cancelledToast`, `failedToast`).

- [x] **Step 2: Update `HealthStatus` and render `LoRA Trainer` badge in `client/src/components/AppHeader.tsx`**

Extend `HealthStatus`:
```ts
export interface HealthStatus {
  lmStudio: { connected: boolean; model: string | null; error: string | null };
  stableDiffusion: { connected: boolean; error: string | null };
  comfyui: { connected: boolean; error: string | null };
  loraTrainer?: { connected: boolean; busy?: boolean; error: string | null };
}
```
Add a `<ServiceStatusBadge label="LoRA Trainer" checking={healthChecking} connected={Boolean(health?.loraTrainer?.connected)} />` next to the existing ComfyUI badge.

- [x] **Step 3: Run client build and lint to verify types**

Run: `npm run build --prefix client && npm run lint --prefix client`
Expected: PASS

- [x] **Step 4: Commit**

```bash
git add client/src/i18n/ja.ts client/src/i18n/en.ts client/src/components/AppHeader.tsx
git commit -m "feat(client): add LoRA training i18n strings and header health badge"
```

---

### Task 7: Client UI Components (`LoraDatasetPanel.tsx` & `LoraTrainPanel.tsx`)

**Files:**
- Create: `client/src/components/LoraDatasetPanel.tsx`
- Create: `client/src/components/LoraTrainPanel.tsx`
- Test: `client/src/components/LoraTrainPanel.test.tsx`

**Interfaces:**
- Consumes: `Architecture` (`presets.ts`), `LoraPresetKind`, `LoraTrainParams`, `LoraTrainStage`, `isValidLoraName` (`utils/loraPresets.ts`), `t.loraTrain` (`i18n`)
- Produces:
  - `LoraDatasetItem` interface (exported from `LoraDatasetPanel.tsx`)
  - `LoraDatasetPanel` component
  - `LoraTrainPanel` component

- [x] **Step 1: Write failing tests in `client/src/components/LoraTrainPanel.test.tsx`**

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LoraTrainPanel } from './LoraTrainPanel';
import { getLoraPresetParams } from '../utils/loraPresets';

const baseProps = {
  loraName: 'my_hero',
  setLoraName: vi.fn(),
  architecture: 'sdxl' as const,
  setArchitecture: vi.fn(),
  baseModel: 'animagine-xl.safetensors',
  setBaseModel: vi.fn(),
  availableModels: ['animagine-xl.safetensors'],
  triggerWord: 'my_hero',
  setTriggerWord: vi.fn(),
  preset: 'character' as const,
  onSelectPreset: vi.fn(),
  params: getLoraPresetParams('sdxl', 'character'),
  setParams: vi.fn(),
  overwrite: false,
  setOverwrite: vi.fn(),
  datasetCount: 10,
  trainerConnected: true,
  training: false,
  stage: null,
  progress: null,
  completedLora: null,
  errorInfo: null,
  onStart: vi.fn(),
  onCancel: vi.fn(),
  onUseTrainedLora: vi.fn(),
};

describe('LoraTrainPanel', () => {
  it('disables start when trainer is offline', () => {
    render(<LoraTrainPanel {...baseProps} trainerConnected={false} />);
    const startBtn = screen.getByTestId('lora-train-start-btn');
    expect(startBtn).toBeDisabled();
  });

  it('shows warning when dataset has fewer than 5 images but keeps start enabled', () => {
    render(<LoraTrainPanel {...baseProps} datasetCount={3} />);
    expect(screen.getByTestId('lora-low-count-warning')).toBeInTheDocument();
    expect(screen.getByTestId('lora-train-start-btn')).not.toBeDisabled();
  });

  it('renders one-click use button when training completes', () => {
    const onUse = vi.fn();
    render(
      <LoraTrainPanel
        {...baseProps}
        completedLora={{ loraName: 'my_hero', filename: 'my_hero.safetensors', architecture: 'sdxl', triggerWord: 'my_hero' }}
        onUseTrainedLora={onUse}
      />
    );
    fireEvent.click(screen.getByTestId('lora-use-trained-btn'));
    expect(onUse).toHaveBeenCalledTimes(1);
  });
});
```

- [x] **Step 2: Run Vitest to verify failure**

Run: `npm run test:run --prefix client -- LoraTrainPanel.test.tsx`
Expected: FAIL (module not found)

- [x] **Step 3: Implement `LoraDatasetPanel.tsx` and `LoraTrainPanel.tsx`**

- `LoraDatasetPanel.tsx`:
  - Exports `LoraDatasetItem` (`id`, `source`, `previewUrl`, `fullImageUrl?`, `file?`, `caption`, `captionStatus`).
  - Drag & drop / file picker accepting `image/png,image/jpeg,image/webp`.
  - Toolbar with dataset count, `deepdanbooru` / `clip` selector, "Auto-caption empty" button, and "Clear all" button.
  - Responsive grid of cards: thumbnail, source badge (`Gallery` / `Upload`), caption `<textarea>`, single-item auto-caption button, and `×` remove button.
- `LoraTrainPanel.tsx`:
  - Left-column form matching `ControlPanel` styling (`glass-panel`).
  - LoRA name input (live `isValidLoraName` validation), Architecture toggle (`SDXL` / `SD1.5`), Base model `<select>`, Trigger word input, 3-button Preset selector (`Character` / `Style` / `Concept`), Overwrite checkbox, collapsible Advanced settings (`epochs`, `repeats`, `networkDim`, `networkAlpha`, `learningRate`, `resolution`, `optimizer`, `mixedPrecision`).
  - Low-count warning (`datasetCount > 0 && datasetCount < 5`, `data-testid="lora-low-count-warning"`).
  - Start button (`data-testid="lora-train-start-btn"`, disabled when `!trainerConnected || datasetCount === 0 || !isValidLoraName(loraName) || !baseModel || training`).
  - During training: live stage label, progress bar (`step / totalSteps`), epoch, loss, elapsed/ETA, and Cancel button.
  - On `completedLora`: success banner with one-click `data-testid="lora-use-trained-btn"` button.
  - On `errorInfo`: error alert box with OOM-specific actionable advice when `errorInfo.code === 'CUDA_OOM'`.

- [x] **Step 4: Run Vitest and lint**

Run: `npm run test:run --prefix client -- LoraTrainPanel.test.tsx && npm run lint --prefix client`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add client/src/components/LoraDatasetPanel.tsx client/src/components/LoraTrainPanel.tsx client/src/components/LoraTrainPanel.test.tsx
git commit -m "feat(client): add LoraTrainPanel and LoraDatasetPanel components"
```

---

### Task 8: Integrate LoRA Training into `App.tsx`, `HistoryGallery.tsx`, and `Lightbox.tsx`

**Files:**
- Modify: `client/src/App.tsx`
- Modify: `client/src/components/HistoryGallery.tsx`
- Modify: `client/src/components/Lightbox.tsx`

**Interfaces:**
- Consumes: `LoraTrainPanel`, `LoraDatasetPanel`, `LoraDatasetItem`, `cleanPromptForCaption`, `getLoraPresetParams`, `parseLoraSseEvents`
- Produces: End-to-end LoRA training mode in Sumica UI

- [x] **Step 1: Add mode toggle & LoRA training state/handlers in `client/src/App.tsx`**

1. Add `loraMode` state (mutually exclusive with `videoMode` — switching to `loraMode` sets `videoMode(false)` and vice versa; add a clean mode bar or button so user can switch between Image / Video / LoRA Training).
2. Add state: `loraDataset: LoraDatasetItem[]`, `loraTrainName`, `loraTrainArch`, `loraTrainBaseModel`, `loraTrainTriggerWord`, `loraTrainPreset`, `loraTrainParams`, `loraTrainOverwrite`, `loraInterrogateModel`, `loraTraining`, `loraTrainStage`, `loraTrainProgress`, `loraCompleted`, `loraTrainError`.
3. Add dataset handlers:
   - `handleAddToLoraDataset(items: GenerationData[])`: filters to image records only, dedupes by `id`, seeds `caption` via `cleanPromptForCaption(item.enhancedPrompt)`, appends to `loraDataset`, and shows a toast.
   - `handleUploadLoraFiles(files: FileList | File[])`: creates `ObjectURL` preview + `LoraDatasetItem` (`source: 'upload'`).
   - `handleAutoCaptionOne(id)` & `handleAutoCaptionEmpty()`: reads image as base64 and calls `POST ${API_BASE}/lora-train/caption`.
4. Add training runner `handleStartLoraTrain()`:
   - Converts all `loraDataset` items to base64 strings, calls `fetch(\`${API_BASE}/lora-train/start\`, { method: 'POST', ... })`, streams response via `res.body.getReader()` + `TextDecoder` + `parseLoraSseEvents()`.
   - Updates `loraTrainStage`, `loraTrainProgress`, `loraCompleted`, `loraTrainError`; on `done`, calls `fetchSdLoras()` and shows success toast.
5. Add `handleCancelLoraTrain()`: calls `POST ${API_BASE}/lora-train/cancel`.
6. Add `handleUseTrainedLora()`:
   - Switches to Image mode (`setLoraMode(false)`, `setVideoMode(false)`).
   - Sets `modelTypeFilter` to `loraCompleted.architecture`.
   - Persists `loraCompleted.triggerWord` to `localStorage.setItem(\`sumica.loraKeywords.${loraCompleted.loraName}\`, loraCompleted.triggerWord)`.
   - Selects `{ name: loraCompleted.loraName, weight: 0.8, keywords: loraCompleted.triggerWord }` in `selectedLoras`.
7. When `loraMode` is true, render `<LoraTrainPanel />` in the left column and `<LoraDatasetPanel />` in the right column.

- [x] **Step 2: Add "🧪 LoRA学習に追加" action to `HistoryGallery.tsx` and `Lightbox.tsx`**

- Pass `onAddToLoraDataset` prop from `App.tsx` to `HistoryGallery` (bulk action on selected items) and `Lightbox` (single-image action button next to "🎬 動画にする").

- [x] **Step 3: Run full client test suite, lint, and production build**

Run: `npm run test:run --prefix client && npm run lint --prefix client && npm run build --prefix client`
Expected: PASS

- [x] **Step 4: Commit**

```bash
git add client/src/App.tsx client/src/components/HistoryGallery.tsx client/src/components/Lightbox.tsx
git commit -m "feat(client): wire LoRA training mode, gallery staging, and one-click apply"
```

---

### Task 9: Documentation, ADR, and Full Verification

**Files:**
- Modify: `README.md`
- Modify: `README_ja.md`
- Modify: `CLAUDE.md`
- Create: `docs/arch/adr-0066-lora-training-sidecar.md`

- [x] **Step 1: Update `README.md` and `README_ja.md`**

Add a "LoRA Training Setup (Windows)" section explaining:
- Installing `kohya-ss/sd-scripts`
- Installing `trainer/requirements.txt`
- Copying `trainer/.env.example` → `trainer/.env` and configuring `SD_SCRIPTS_DIR`, `SD_MODELS_DIR`, `SD_LORA_OUTPUT_DIR`
- Starting `python -m trainer.app` on Windows and setting `LORA_TRAINER_URL` in `server/.env`.

- [x] **Step 2: Update `CLAUDE.md` and add `docs/arch/adr-0066-lora-training-sidecar.md`**

Document the LoRA training pipeline, new server endpoints, `trainer/` sidecar, and record the architectural decision (Windows FastAPI + `sd-scripts` sidecar vs. Gradio API vs. WSL2 direct execution) in ADR-0066.

- [x] **Step 3: Run full verification across all 3 packages**

Run:
```bash
npm run test:run --prefix client
npm run lint --prefix client
npm run build --prefix client
npm run test:run --prefix server
npm run typecheck --prefix server
pytest trainer/tests -v
```
Expected: All checks PASS with zero errors.

- [x] **Step 4: Commit**

```bash
git add README.md README_ja.md CLAUDE.md docs/arch/adr-0066-lora-training-sidecar.md
git commit -m "docs: document LoRA training setup and add ADR-0066"
```
