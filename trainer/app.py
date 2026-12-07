import asyncio
import binascii
import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any, AsyncIterator, Literal

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from trainer.core import (
    build_sd_scripts_command,
    is_cuda_oom,
    parse_tqdm_progress,
    resolve_checkpoint_path,
    stage_kohya_dataset,
    summarize_failure,
    validate_lora_name,
)

load_dotenv(Path(__file__).resolve().parent / ".env", override=False)

EPOCH_RE = re.compile(r"epoch\s+(\d+)/(\d+)", re.IGNORECASE)


@dataclass
class TrainerState:
    busy: bool = False
    cancel_requested: bool = False
    active_proc: Any = None
    stream_started: bool = False


def _release_job_state() -> None:
    _state.active_proc = None
    _state.cancel_requested = False
    _state.busy = False
    _state.stream_started = False


_state = TrainerState()
app = FastAPI(title="Sumica LoRA Trainer")


class TrainParams(BaseModel):
    resolution: int = Field(default=1024, ge=256, le=2048)
    networkDim: int = Field(default=32, ge=1, le=256)
    networkAlpha: int = Field(default=16, ge=1, le=256)
    repeats: int = Field(default=10, ge=1, le=1000)
    epochs: int = Field(default=10, ge=1, le=100)
    learningRate: float = Field(default=0.0001, gt=0.0, le=1.0)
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


def _env_path(name: str, default: str) -> Path:
    return Path(os.environ.get(name, "").strip() or default)


def _resolve_python_bin(sd_scripts_dir: Path) -> str:
    configured = os.environ.get("PYTHON_BIN", "").strip()
    if configured:
        return configured
    for candidate in (
        sd_scripts_dir / "venv" / "Scripts" / "python.exe",
        sd_scripts_dir / "venv" / "bin" / "python",
    ):
        if candidate.is_file():
            return str(candidate)
    return sys.executable


def _sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


async def _terminate_proc_tree(proc: Any) -> None:
    if proc is None or proc.returncode is not None:
        return
    if os.name == "nt" and getattr(proc, "pid", None):
        try:
            res = await asyncio.to_thread(
                subprocess.run,
                ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                capture_output=True,
                check=False,
            )
            if res.returncode == 0:
                return
        except OSError:
            pass
    try:
        proc.terminate()
    except ProcessLookupError:
        return
    try:
        await asyncio.wait_for(proc.wait(), timeout=2.0)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass


async def _iter_proc_lines(stream: Any) -> AsyncIterator[str]:
    buffer = ""
    while True:
        chunk = await stream.read(4096)
        if not chunk:
            break
        buffer += chunk.decode("utf-8", errors="replace")
        while True:
            idx_r = buffer.find("\r")
            idx_n = buffer.find("\n")
            if idx_r == -1 and idx_n == -1:
                break
            if idx_r == -1:
                idx = idx_n
            elif idx_n == -1:
                idx = idx_r
            else:
                idx = min(idx_r, idx_n)
            line = buffer[:idx].strip()
            buffer = buffer[idx + 1 :]
            if line:
                yield line
    if buffer.strip():
        yield buffer.strip()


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
async def cancel() -> dict[str, bool]:
    # Cancel design: the flag is honoured only while a job is accepted (busy is
    # set synchronously in /train, before the stream's first step), and it is
    # never reset at /train start - only in the job's `finally`. So a cancel
    # that lands during the accepted-but-not-yet-streaming hand-off is seen by
    # the post-staging check, while a cancel sent when idle is ignored and
    # cannot poison the next job. A cancel that arrives before /train is even
    # parsed is re-sent by the Express server once the upstream stream opens.
    if _state.busy:
        _state.cancel_requested = True
        await _terminate_proc_tree(_state.active_proc)
    return {"success": True}


class _TrainStreamingResponse(StreamingResponse):
    """Releases the busy flag if the stream is torn down before its generator
    ever ran (a disconnect in that window skips the generator's `finally`)."""

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            if not _state.stream_started:
                _release_job_state()


@app.post("/train")
async def train(req: TrainRequest):
    if _state.busy:
        return JSONResponse(
            status_code=409,
            content={"error": "A LoRA training job is already running."},
        )

    # Check-and-set is synchronous (no await in between), so the 409 guard is
    # race-free even though the generator starts later.
    _state.busy = True
    _state.stream_started = False

    async def event_stream() -> AsyncIterator[str]:
        _state.stream_started = True
        job_id = uuid.uuid4().hex[:12]
        models_dir = _env_path("SD_MODELS_DIR", "./models/Stable-diffusion")
        lora_dir = _env_path("SD_LORA_OUTPUT_DIR", "./models/Lora")
        work_dir = _env_path("TRAINER_WORK_DIR", "./work")
        sd_scripts_dir = _env_path("SD_SCRIPTS_DIR", "./sd-scripts")
        python_bin = _resolve_python_bin(sd_scripts_dir)

        tmp_name = f"__tmp_{job_id}"
        tmp_output = lora_dir / f"{tmp_name}.safetensors"
        job_work_dir = work_dir / job_id
        proc: Any = None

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

            try:
                train_data_dir = await asyncio.to_thread(
                    stage_kohya_dataset,
                    work_dir=work_dir,
                    job_id=job_id,
                    trigger_word=req.triggerWord,
                    repeats=req.params.repeats,
                    images=[item.model_dump() for item in req.images],
                )
            except (ValueError, binascii.Error) as exc:
                yield _sse({"type": "error", "code": "INVALID_REQUEST", "message": str(exc)})
                return

            if _state.cancel_requested:
                yield _sse({"type": "cancelled"})
                return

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

            try:
                proc = await asyncio.create_subprocess_exec(
                    *cmd,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                )
            except OSError as exc:
                yield _sse({"type": "error", "code": "TRAINING_FAILED", "message": str(exc)})
                return

            _state.active_proc = proc
            if _state.cancel_requested:
                await _terminate_proc_tree(proc)

            current_epoch = 0
            total_epochs = req.params.epochs
            emitted_caching = False
            emitted_training = False
            training_start: float | None = None
            oom_detected = False
            oom_line = ""
            recent_logs: deque[str] = deque(maxlen=200)

            if proc.stdout is not None:
                async for line in _iter_proc_lines(proc.stdout):
                    progress = parse_tqdm_progress(line)
                    if progress is None:
                        # Mirror sd-scripts' log lines (not the tqdm bars) to the trainer console.
                        print(line, flush=True)
                    if is_cuda_oom(line):
                        oom_detected = True
                        oom_line = line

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

                    if progress is not None:
                        is_training_bar = (
                            emitted_training
                            or "steps:" in line.lower()
                            or "loss" in progress
                        )
                        if is_training_bar and not (emitted_caching and not emitted_training and "steps:" not in line.lower() and "loss" not in progress):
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
                    else:
                        recent_logs.append(line)

            returncode = await proc.wait()

            if _state.cancel_requested:
                yield _sse({"type": "cancelled"})
                return

            if returncode != 0:
                code = "CUDA_OOM" if oom_detected else "TRAINING_FAILED"
                message = (
                    oom_line
                    if oom_detected and oom_line
                    else summarize_failure(list(recent_logs), returncode)
                )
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
            if proc is not None and proc.returncode is None:
                try:
                    await asyncio.shield(_terminate_proc_tree(proc))
                except BaseException:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
            _release_job_state()
            if tmp_output.exists():
                tmp_output.unlink(missing_ok=True)
            shutil.rmtree(job_work_dir, ignore_errors=True)

    return _TrainStreamingResponse(event_stream(), media_type="text/event-stream")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "trainer.app:app",
        # Loopback by default: the trainer has no authentication. See
        # trainer/.env.example for the WSL2 NAT-mode case that needs 0.0.0.0.
        host=os.environ.get("TRAINER_HOST", "").strip() or "127.0.0.1",
        port=int(os.environ.get("TRAINER_PORT", "7870")),
    )
