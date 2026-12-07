import asyncio
import json
import os
import re
import shutil
import subprocess
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import FastAPI
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from trainer.core import (
    build_sd_scripts_command,
    is_cuda_oom,
    parse_tqdm_progress,
    resolve_checkpoint_path,
    stage_kohya_dataset,
    validate_lora_name,
)

EPOCH_RE = re.compile(r"epoch\s+(\d+)/(\d+)", re.IGNORECASE)


@dataclass
class TrainerState:
    busy: bool = False
    cancel_requested: bool = False
    active_proc: Any = None


_state = TrainerState()
app = FastAPI(title="Sumica LoRA Trainer")


class TrainParams(BaseModel):
    resolution: int = 1024
    networkDim: int = 32
    networkAlpha: int = 16
    repeats: int = 10
    epochs: int = 10
    learningRate: float = 0.0001
    optimizer: str = "Adafactor"
    mixedPrecision: str = "bf16"


class TrainImage(BaseModel):
    image: str
    caption: str = ""


class TrainRequest(BaseModel):
    loraName: str
    architecture: str
    baseModel: str
    triggerWord: str
    overwrite: bool = False
    params: TrainParams
    images: list[TrainImage] = Field(min_length=1)


def _env_path(name: str, default: str) -> Path:
    return Path(os.environ.get(name, default))


def _sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _terminate_proc_tree(proc: Any) -> None:
    if proc is None or proc.returncode is not None:
        return
    if os.name == "nt" and getattr(proc, "pid", None):
        try:
            subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                capture_output=True,
                check=False,
            )
            return
        except OSError:
            pass
    try:
        proc.terminate()
    except ProcessLookupError:
        pass


@app.get("/health")
def health() -> dict[str, Any]:
    sd_scripts_dir = _env_path("SD_SCRIPTS_DIR", "./sd-scripts")
    sd_scripts_ready = (
        (sd_scripts_dir / "train_network.py").is_file()
        and (sd_scripts_dir / "sdxl_train_network.py").is_file()
    )
    return {
        "ok": True,
        "busy": _state.busy,
        "sdScriptsReady": sd_scripts_ready,
    }


@app.post("/cancel")
def cancel() -> dict[str, bool]:
    _state.cancel_requested = True
    _terminate_proc_tree(_state.active_proc)
    return {"success": True}


@app.post("/train")
async def train(req: TrainRequest):
    if _state.busy:
        return JSONResponse(
            status_code=409,
            content={"error": "A LoRA training job is already running."},
        )

    _state.busy = True
    _state.cancel_requested = False

    async def event_stream() -> AsyncIterator[str]:
        job_id = uuid.uuid4().hex[:12]
        models_dir = _env_path("SD_MODELS_DIR", "./models/Stable-diffusion")
        lora_dir = _env_path("SD_LORA_OUTPUT_DIR", "./models/Lora")
        work_dir = _env_path("TRAINER_WORK_DIR", "./work")
        sd_scripts_dir = _env_path("SD_SCRIPTS_DIR", "./sd-scripts")
        python_bin = os.environ.get("SD_SCRIPTS_PYTHON", "python")

        tmp_name = f"__tmp_{job_id}"
        tmp_output = lora_dir / f"{tmp_name}.safetensors"
        job_work_dir = work_dir / job_id

        try:
            try:
                lora_name = validate_lora_name(req.loraName)
            except ValueError as exc:
                yield _sse({"type": "error", "code": "INVALID_REQUEST", "message": str(exc)})
                return

            final_output = lora_dir / f"{lora_name}.safetensors"
            if final_output.exists() and not req.overwrite:
                yield _sse({
                    "type": "error",
                    "code": "LORA_EXISTS",
                    "message": f"LoRA '{lora_name}' already exists.",
                })
                return

            try:
                checkpoint_path = resolve_checkpoint_path(models_dir, req.baseModel)
            except (ValueError, FileNotFoundError) as exc:
                yield _sse({"type": "error", "code": "CHECKPOINT_NOT_FOUND", "message": str(exc)})
                return

            lora_dir.mkdir(parents=True, exist_ok=True)
            yield _sse({"type": "stage", "stage": "staging_dataset"})

            train_data_dir = stage_kohya_dataset(
                work_dir=work_dir,
                job_id=job_id,
                trigger_word=req.triggerWord,
                repeats=req.params.repeats,
                images=[item.model_dump() for item in req.images],
            )

            cmd = build_sd_scripts_command({
                "architecture": req.architecture,
                "sd_scripts_dir": str(sd_scripts_dir),
                "python_bin": python_bin,
                "base_model_path": str(checkpoint_path),
                "train_data_dir": str(train_data_dir),
                "output_dir": str(lora_dir),
                "output_name": tmp_name,
                "resolution": req.params.resolution,
                "network_dim": req.params.networkDim,
                "network_alpha": req.params.networkAlpha,
                "epochs": req.params.epochs,
                "learning_rate": req.params.learningRate,
                "optimizer": req.params.optimizer,
                "mixed_precision": req.params.mixedPrecision,
            })

            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            _state.active_proc = proc

            current_epoch = 0
            total_epochs = req.params.epochs
            emitted_caching = False
            emitted_training = False
            training_start: float | None = None
            oom_detected = False
            last_error_line = ""

            while proc.stdout is not None:
                raw_line = await proc.stdout.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue

                if is_cuda_oom(line):
                    oom_detected = True
                    last_error_line = line

                if "caching latents" in line.lower() and not emitted_caching:
                    emitted_caching = True
                    yield _sse({"type": "stage", "stage": "caching_latents"})

                epoch_match = EPOCH_RE.search(line)
                if epoch_match:
                    current_epoch = int(epoch_match.group(1))
                    total_epochs = int(epoch_match.group(2))
                    if not emitted_training:
                        emitted_training = True
                        yield _sse({"type": "stage", "stage": "training"})

                progress = parse_tqdm_progress(line)
                if progress is not None:
                    if not emitted_training:
                        emitted_training = True
                        yield _sse({"type": "stage", "stage": "training"})
                    if training_start is None:
                        training_start = time.monotonic()
                    elapsed_sec = int(time.monotonic() - training_start)
                    step = progress["step"]
                    total_steps = progress["totalSteps"]
                    eta_sec = (
                        int(elapsed_sec * (total_steps - step) / step)
                        if step > 0 and total_steps >= step
                        else 0
                    )
                    yield _sse({
                        "type": "progress",
                        "epoch": current_epoch,
                        "totalEpochs": total_epochs,
                        "step": step,
                        "totalSteps": total_steps,
                        "loss": progress.get("loss"),
                        "elapsedSec": elapsed_sec,
                        "etaSec": eta_sec,
                    })

            returncode = await proc.wait()

            if _state.cancel_requested:
                yield _sse({"type": "cancelled"})
                return

            if returncode != 0:
                code = "CUDA_OOM" if oom_detected else "TRAINING_FAILED"
                message = last_error_line or f"sd-scripts exited with code {returncode}"
                yield _sse({"type": "error", "code": code, "message": message})
                return

            if not tmp_output.is_file():
                yield _sse({
                    "type": "error",
                    "code": "TRAINING_FAILED",
                    "message": "Training finished without producing output file.",
                })
                return

            os.replace(tmp_output, final_output)
            yield _sse({
                "type": "done",
                "loraName": lora_name,
                "filename": f"{lora_name}.safetensors",
                "architecture": req.architecture,
                "triggerWord": req.triggerWord,
            })
        finally:
            _state.active_proc = None
            _state.cancel_requested = False
            _state.busy = False
            if tmp_output.exists():
                tmp_output.unlink(missing_ok=True)
            shutil.rmtree(job_work_dir, ignore_errors=True)

    return StreamingResponse(event_stream(), media_type="text/event-stream")
