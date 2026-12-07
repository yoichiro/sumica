import asyncio
import base64
import json
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

import trainer.app as trainer_app

PNG_1X1_B64 = base64.b64encode(
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00"
    b"\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
).decode("ascii")


def _parse_sse_events(body: str) -> list[dict]:
    events = []
    for chunk in body.split("\n\n"):
        line = chunk.strip()
        if line.startswith("data: "):
            events.append(json.loads(line[len("data: "):]))
    return events


def _make_payload(**overrides) -> dict:
    payload = {
        "loraName": "my_heroine_v1",
        "architecture": "sdxl",
        "baseModel": "animagine-xl-3.1.safetensors",
        "triggerWord": "my_heroine",
        "overwrite": False,
        "params": {
            "resolution": 1024,
            "networkDim": 32,
            "networkAlpha": 16,
            "repeats": 10,
            "epochs": 2,
            "learningRate": 0.0001,
            "optimizer": "Adafactor",
            "mixedPrecision": "bf16",
        },
        "images": [
            {"image": f"data:image/png;base64,{PNG_1X1_B64}", "caption": "1girl, smile"}
        ],
    }
    payload.update(overrides)
    return payload


@pytest.fixture
def env_dirs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    models_dir = tmp_path / "models"
    lora_dir = tmp_path / "loras"
    work_dir = tmp_path / "work"
    sd_scripts_dir = tmp_path / "sd-scripts"
    models_dir.mkdir()
    lora_dir.mkdir()
    work_dir.mkdir()
    sd_scripts_dir.mkdir()
    (sd_scripts_dir / "train_network.py").write_text("# stub", encoding="utf-8")
    (sd_scripts_dir / "sdxl_train_network.py").write_text("# stub", encoding="utf-8")
    (models_dir / "animagine-xl-3.1.safetensors").write_bytes(b"ckpt")

    monkeypatch.setenv("SD_MODELS_DIR", str(models_dir))
    monkeypatch.setenv("SD_LORA_OUTPUT_DIR", str(lora_dir))
    monkeypatch.setenv("TRAINER_WORK_DIR", str(work_dir))
    monkeypatch.setenv("SD_SCRIPTS_DIR", str(sd_scripts_dir))
    monkeypatch.setenv("PYTHON_BIN", "python")

    trainer_app._state.busy = False
    trainer_app._state.cancel_requested = False
    trainer_app._state.active_proc = None
    trainer_app._state.stream_started = False

    yield {
        "models_dir": models_dir,
        "lora_dir": lora_dir,
        "work_dir": work_dir,
        "sd_scripts_dir": sd_scripts_dir,
    }

    trainer_app._state.busy = False
    trainer_app._state.cancel_requested = False
    trainer_app._state.active_proc = None


def test_health_endpoint(env_dirs):
    client = TestClient(trainer_app.app)
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"ok": True, "busy": False, "sdScriptsReady": True}


def test_cancel_endpoint_sets_flag_and_terminates_proc(env_dirs):
    mock_proc = MagicMock()
    mock_proc.pid = 12345
    mock_proc.returncode = None
    mock_proc.terminate = MagicMock()
    mock_proc.kill = MagicMock()
    mock_proc.wait = AsyncMock(return_value=0)
    trainer_app._state.active_proc = mock_proc
    trainer_app._state.busy = True

    client = TestClient(trainer_app.app)
    res = client.post("/cancel")
    assert res.status_code == 200
    assert res.json() == {"success": True}
    assert trainer_app._state.cancel_requested is True
    mock_proc.terminate.assert_called_once()
    mock_proc.kill.assert_not_called()


def test_cancel_endpoint_kills_proc_on_timeout(env_dirs):
    mock_proc = MagicMock()
    mock_proc.pid = 12345
    mock_proc.returncode = None
    mock_proc.terminate = MagicMock()
    mock_proc.kill = MagicMock()
    mock_proc.wait = AsyncMock(side_effect=asyncio.TimeoutError)
    trainer_app._state.active_proc = mock_proc
    trainer_app._state.busy = True

    client = TestClient(trainer_app.app)
    res = client.post("/cancel")
    assert res.status_code == 200
    mock_proc.terminate.assert_called_once()
    mock_proc.kill.assert_called_once()


def test_train_returns_409_when_busy(env_dirs):
    trainer_app._state.busy = True
    client = TestClient(trainer_app.app)
    res = client.post("/train", json=_make_payload())
    assert res.status_code == 409


def test_train_emits_invalid_request_for_bad_lora_name(env_dirs):
    client = TestClient(trainer_app.app)
    res = client.post("/train", json=_make_payload(loraName="../evil"))
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    assert events[-1]["type"] == "error"
    assert events[-1]["code"] == "INVALID_REQUEST"


def test_train_emits_lora_exists_when_overwrite_false(env_dirs):
    (env_dirs["lora_dir"] / "my_heroine_v1.safetensors").write_bytes(b"existing")
    client = TestClient(trainer_app.app)
    res = client.post("/train", json=_make_payload(overwrite=False))
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    assert events[-1]["type"] == "error"
    assert events[-1]["code"] == "LORA_EXISTS"


def test_train_emits_checkpoint_not_found(env_dirs):
    client = TestClient(trainer_app.app)
    res = client.post("/train", json=_make_payload(baseModel="missing.safetensors"))
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    assert events[-1]["type"] == "error"
    assert events[-1]["code"] == "CHECKPOINT_NOT_FOUND"


def _make_fake_process(lines: list[bytes], returncode: int = 0, on_wait=None):
    proc = MagicMock()
    proc.pid = 9999
    proc.returncode = None

    chunks = list(lines)

    async def read(_n: int = 4096):
        if chunks:
            return chunks.pop(0)
        return b""

    stdout = MagicMock()
    stdout.read = read
    proc.stdout = stdout

    async def wait():
        if on_wait is not None:
            on_wait()
        proc.returncode = returncode
        return returncode

    proc.wait = wait
    proc.terminate = MagicMock()
    proc.kill = MagicMock()
    return proc


def test_train_emits_cuda_oom_error(env_dirs):
    lines = [
        b"caching latents\n",
        b"torch.cuda.OutOfMemoryError: CUDA out of memory.\n",
    ]
    fake_proc = _make_fake_process(lines, returncode=1)

    with patch("trainer.app.asyncio.create_subprocess_exec", new=AsyncMock(return_value=fake_proc)):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json=_make_payload())

    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    assert any(e.get("type") == "stage" and e.get("stage") == "caching_latents" for e in events)
    assert events[-1]["type"] == "error"
    assert events[-1]["code"] == "CUDA_OOM"
    assert list(env_dirs["work_dir"].iterdir()) == []


def test_train_failure_reports_script_exception_and_echoes_logs(env_dirs, capsys):
    # accelerate's own CalledProcessError traceback (10+ lines) must not hide the real cause.
    lines = [
        b"Traceback (most recent call last):\n",
        b'  File "train_network.py", line 1, in <module>\n',
        b"ModuleNotFoundError: No module named 'bitsandbytes'\n",
    ] + [f'  File "launch.py", line {i}, in main\n'.encode() for i in range(12)] + [
        b"subprocess.CalledProcessError: Command '['python.exe']' returned non-zero exit status 1.\n",
    ]
    fake_proc = _make_fake_process(lines, returncode=1)

    with patch("trainer.app.asyncio.create_subprocess_exec", new=AsyncMock(return_value=fake_proc)):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json=_make_payload())

    events = _parse_sse_events(res.text)
    assert events[-1]["code"] == "TRAINING_FAILED"
    assert events[-1]["message"].splitlines()[0] == "ModuleNotFoundError: No module named 'bitsandbytes'"
    # Full sd-scripts output is mirrored to the trainer console for debugging.
    assert "No module named 'bitsandbytes'" in capsys.readouterr().out


def test_train_happy_path_progress_atomic_rename_and_cleanup(env_dirs):
    lines = [
        b"caching latents...\n",
        b"epoch 1/2\n",
        b"steps:  50%|#####     | 5/10 [00:10<00:10,  2.00s/it, avr_loss=0.0842]\n",
        b"epoch 2/2\n",
        b"steps: 100%|##########| 10/10 [00:20<00:00,  2.00s/it, avr_loss=0.0510]\n",
    ]

    def _write_tmp_output():
        # Simulate sd-scripts writing __tmp_<job_id>.safetensors
        for cmd_arg in captured_args:
            if cmd_arg.startswith("--output_name="):
                out_name = cmd_arg.split("=", 1)[1]
                (env_dirs["lora_dir"] / f"{out_name}.safetensors").write_bytes(b"trained-lora")

    captured_args: list[str] = []
    fake_proc = _make_fake_process(lines, returncode=0, on_wait=_write_tmp_output)

    async def _fake_exec(*args, **kwargs):
        captured_args.extend(str(a) for a in args)
        return fake_proc

    with patch("trainer.app.asyncio.create_subprocess_exec", new=_fake_exec):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json=_make_payload())

    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    stages = [e["stage"] for e in events if e.get("type") == "stage"]
    assert "staging_dataset" in stages
    assert "caching_latents" in stages
    assert "training" in stages

    progress_events = [e for e in events if e.get("type") == "progress"]
    assert len(progress_events) == 2
    assert progress_events[0]["epoch"] == 1
    assert progress_events[0]["totalEpochs"] == 2
    assert progress_events[0]["step"] == 5
    assert progress_events[0]["totalSteps"] == 10
    assert progress_events[0]["loss"] == pytest.approx(0.0842)
    assert isinstance(progress_events[0]["elapsedSec"], int)
    assert isinstance(progress_events[0]["etaSec"], int)

    assert events[-1] == {
        "type": "done",
        "loraName": "my_heroine_v1",
        "filename": "my_heroine_v1.safetensors",
        "architecture": "sdxl",
        "triggerWord": "my_heroine",
    }

    final_file = env_dirs["lora_dir"] / "my_heroine_v1.safetensors"
    assert final_file.is_file()
    assert final_file.read_bytes() == b"trained-lora"
    assert not any(p.name.startswith("__tmp_") for p in env_dirs["lora_dir"].iterdir())
    assert list(env_dirs["work_dir"].iterdir()) == []


def test_train_parses_cr_delimited_tqdm_progress(env_dirs):
    lines = [
        b"epoch 1/1\r",
        b"steps:  25%|##5       | 1/4 [00:05<00:15,  5.00s/it, avr_loss=0.1200]\r"
        b"steps:  50%|#####     | 2/4 [00:10<00:10,  5.00s/it, avr_loss=0.0900]\r",
    ]
    captured_args: list[str] = []

    def _write_tmp_output():
        for cmd_arg in captured_args:
            if cmd_arg.startswith("--output_name="):
                out_name = cmd_arg.split("=", 1)[1]
                (env_dirs["lora_dir"] / f"{out_name}.safetensors").write_bytes(b"ok")

    fake_proc = _make_fake_process(lines, returncode=0, on_wait=_write_tmp_output)

    async def _fake_exec(*args, **kwargs):
        captured_args.extend(str(a) for a in args)
        return fake_proc

    with patch("trainer.app.asyncio.create_subprocess_exec", new=_fake_exec):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json=_make_payload())

    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    progress_events = [e for e in events if e.get("type") == "progress"]
    assert len(progress_events) == 2
    assert progress_events[0]["step"] == 1
    assert progress_events[1]["step"] == 2
    assert events[-1]["type"] == "done"


def test_train_cancel_emits_cancelled_and_cleans_up(env_dirs):
    lines = [b"epoch 1/2\n"]
    captured_args: list[str] = []

    def _simulate_cancel():
        for cmd_arg in captured_args:
            if cmd_arg.startswith("--output_name="):
                out_name = cmd_arg.split("=", 1)[1]
                (env_dirs["lora_dir"] / f"{out_name}.safetensors").write_bytes(b"partial")
        trainer_app._state.cancel_requested = True

    fake_proc = _make_fake_process(lines, returncode=-15, on_wait=_simulate_cancel)

    async def _fake_exec(*args, **kwargs):
        captured_args.extend(str(a) for a in args)
        return fake_proc

    with patch("trainer.app.asyncio.create_subprocess_exec", new=_fake_exec):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json=_make_payload())

    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    assert events[-1] == {"type": "cancelled"}
    assert not any(p.name.startswith("__tmp_") for p in env_dirs["lora_dir"].iterdir())
    assert not (env_dirs["lora_dir"] / "my_heroine_v1.safetensors").exists()
    assert list(env_dirs["work_dir"].iterdir()) == []


def test_train_rejects_invalid_architecture_with_422(env_dirs):
    client = TestClient(trainer_app.app)
    res = client.post("/train", json=_make_payload(architecture="flux"))
    assert res.status_code == 422


@pytest.mark.anyio
async def test_train_disconnect_terminates_active_proc_and_resets_busy(env_dirs):
    fake_proc = _make_fake_process([b"epoch 1/2\n"], returncode=None)
    fake_proc.wait = AsyncMock(return_value=-15)

    async def _fake_exec(*args, **kwargs):
        return fake_proc

    req = trainer_app.TrainRequest(**_make_payload())
    with patch("trainer.app.asyncio.create_subprocess_exec", new=_fake_exec):
        response = await trainer_app.train(req)
        agen = response.body_iterator
        # Consume staging_dataset and training stage events, then close stream early
        await agen.__anext__()
        await agen.__anext__()
        await agen.aclose()

    fake_proc.terminate.assert_called_once()
    assert trainer_app._state.busy is False
    assert trainer_app._state.active_proc is None
    assert list(env_dirs["work_dir"].iterdir()) == []


def test_train_caching_latents_tqdm_does_not_trigger_training_early(env_dirs):
    lines = [
        b"caching latents.\n",
        b"100%|##########| 10/10 [00:01<00:00, 8.12it/s]\r",
        b"epoch 1/2\n",
        b"steps:  50%|#####     | 5/10 [00:10<00:10,  2.00s/it, avr_loss=0.0842]\r",
    ]
    captured_args: list[str] = []

    def _write_tmp_output():
        for cmd_arg in captured_args:
            if cmd_arg.startswith("--output_name="):
                out_name = cmd_arg.split("=", 1)[1]
                (env_dirs["lora_dir"] / f"{out_name}.safetensors").write_bytes(b"ok")

    fake_proc = _make_fake_process(lines, returncode=0, on_wait=_write_tmp_output)

    async def _fake_exec(*args, **kwargs):
        captured_args.extend(str(a) for a in args)
        return fake_proc

    with patch("trainer.app.asyncio.create_subprocess_exec", new=_fake_exec):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json=_make_payload())

    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    progress_events = [e for e in events if e.get("type") == "progress"]
    assert len(progress_events) == 1
    assert progress_events[0]["epoch"] == 1
    assert progress_events[0]["step"] == 5


def test_train_emits_training_failed_with_stderr_tail(env_dirs):
    lines = [
        b"Loading model...\n",
        b"RuntimeError: invalid tensor shape\n",
    ]
    fake_proc = _make_fake_process(lines, returncode=1)

    with patch("trainer.app.asyncio.create_subprocess_exec", new=AsyncMock(return_value=fake_proc)):
        client = TestClient(trainer_app.app)
        res = client.post("/train", json=_make_payload())

    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    assert events[-1]["type"] == "error"
    assert events[-1]["code"] == "TRAINING_FAILED"
    assert "RuntimeError: invalid tensor shape" in events[-1]["message"]


@pytest.mark.anyio
async def test_cancel_during_handoff_ends_cancelled(env_dirs):
    # /train has been accepted (busy) but the stream has not produced its first
    # step yet: a /cancel arriving now must still end the job as cancelled.
    req = trainer_app.TrainRequest(**_make_payload())
    create_exec = AsyncMock()
    with patch("trainer.app.asyncio.create_subprocess_exec", new=create_exec):
        response = await trainer_app.train(req)
        await trainer_app.cancel()
        events = []
        async for chunk in response.body_iterator:
            events.extend(_parse_sse_events(chunk))

    assert events[-1] == {"type": "cancelled"}
    create_exec.assert_not_called()
    assert trainer_app._state.busy is False
    assert trainer_app._state.cancel_requested is False
    assert list(env_dirs["work_dir"].iterdir()) == []


@pytest.mark.anyio
async def test_cancel_while_idle_does_not_cancel_next_job(env_dirs):
    await trainer_app.cancel()
    assert trainer_app._state.cancel_requested is False

    captured_args: list[str] = []

    def _write_tmp_output():
        for cmd_arg in captured_args:
            if cmd_arg.startswith("--output_name="):
                out_name = cmd_arg.split("=", 1)[1]
                (env_dirs["lora_dir"] / f"{out_name}.safetensors").write_bytes(b"ok")

    fake_proc = _make_fake_process([b"epoch 1/2\n"], returncode=0, on_wait=_write_tmp_output)

    async def _fake_exec(*args, **kwargs):
        captured_args.extend(str(a) for a in args)
        return fake_proc

    req = trainer_app.TrainRequest(**_make_payload())
    with patch("trainer.app.asyncio.create_subprocess_exec", new=_fake_exec):
        response = await trainer_app.train(req)
        events = []
        async for chunk in response.body_iterator:
            events.extend(_parse_sse_events(chunk))

    assert events[-1]["type"] == "done"


@pytest.mark.anyio
async def test_stream_cancelled_before_first_step_releases_busy(env_dirs):
    # Simulates a client disconnect observed before the generator ever starts:
    # the generator's own finally never runs, so the response wrapper must
    # release the busy flag.
    req = trainer_app.TrainRequest(**_make_payload())
    response = await trainer_app.train(req)
    assert trainer_app._state.busy is True

    async def receive():
        return {"type": "http.disconnect"}

    async def send(_message):
        # Block the response start so the generator cannot begin before the
        # disconnect listener cancels the stream.
        await asyncio.sleep(3600)

    scope = {"type": "http", "asgi": {"spec_version": "2.3"}}
    try:
        await asyncio.wait_for(response(scope, receive, send), timeout=5)
    except (asyncio.TimeoutError, asyncio.CancelledError):
        pass

    assert trainer_app._state.busy is False
    assert trainer_app._state.cancel_requested is False
