from pathlib import Path
import pytest
from trainer.core import (
    LORA_NAME_RE,
    validate_lora_name,
    resolve_checkpoint_path,
    stage_kohya_dataset,
    build_sd_scripts_command,
    parse_tqdm_progress,
    is_cuda_oom,
    summarize_failure,
)

TINY_PNG_B64 = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def test_validate_lora_name_accepts_safe_names():
    assert LORA_NAME_RE.match("my_heroine-v1")
    assert validate_lora_name("my_heroine-v1") == "my_heroine-v1"


@pytest.mark.parametrize(
    "reserved", ["CON", "con", "Prn", "AUX", "nul", "COM1", "com9", "LPT1", "lpt9"]
)
def test_validate_lora_name_rejects_windows_reserved_names(reserved):
    with pytest.raises(ValueError):
        validate_lora_name(reserved)


@pytest.mark.parametrize("ok", ["COM0", "COM10", "LPT0", "CONSOLE", "con_1", "nul-x"])
def test_validate_lora_name_allows_names_that_only_resemble_reserved(ok):
    assert validate_lora_name(ok) == ok


@pytest.mark.parametrize("bad", ["", "../evil", "a/b", "name with space", "a" * 65, "evil\n"])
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


def test_resolve_checkpoint_path_missing_raises_file_not_found(tmp_path: Path):
    with pytest.raises(FileNotFoundError):
        resolve_checkpoint_path(tmp_path, "nonexistent.safetensors")


def test_resolve_checkpoint_path_rejects_absolute_and_symlink_escape(tmp_path: Path):
    with pytest.raises(ValueError):
        resolve_checkpoint_path(tmp_path, "/etc/passwd")

    outside = tmp_path.parent / "outside_target.safetensors"
    outside.write_bytes(b"secret")
    sub = tmp_path / "sub"
    sub.mkdir()
    link = sub / "escaped.safetensors"
    link.symlink_to(outside)
    try:
        with pytest.raises(ValueError):
            resolve_checkpoint_path(tmp_path, "escaped.safetensors")
    finally:
        link.unlink(missing_ok=True)
        outside.unlink(missing_ok=True)


def test_resolve_checkpoint_path_ckpt_and_recursive_fallback(tmp_path: Path):
    sub = tmp_path / "sd15"
    sub.mkdir()
    ckpt = sub / "legacy.ckpt"
    ckpt.write_bytes(b"fake")
    assert resolve_checkpoint_path(tmp_path, "legacy") == ckpt.resolve()
    assert resolve_checkpoint_path(tmp_path, "legacy.ckpt") == ckpt.resolve()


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
    for flag in [
        "--cache_latents",
        "--gradient_checkpointing",
        "--sdpa",
        "--enable_bucket",
        "--save_model_as=safetensors",
        "--train_batch_size=1",
        "--max_data_loader_n_workers=0",
        "--optimizer_args",
        "scale_parameter=False",
        "relative_step=False",
        "warmup_init=False",
    ]:
        assert flag in cmd_xl

    cmd_15 = build_sd_scripts_command({**common, "architecture": "sd15", "optimizer": "AdamW8bit", "resolution": 512})
    assert str(tmp_path / "sd-scripts" / "train_network.py") in cmd_15
    assert "--optimizer_args" not in cmd_15


def test_parse_tqdm_progress():
    line = "steps:  14%|█▍        | 140/1000 [01:35<09:40,  1.48it/s, avr_loss=0.0842]"
    parsed = parse_tqdm_progress(line)
    assert parsed == {"step": 140, "totalSteps": 1000, "loss": 0.0842}
    no_loss = "steps:  14%|█▍        | 140/1000 [01:35<09:40,  1.48it/s]"
    assert parse_tqdm_progress(no_loss) == {"step": 140, "totalSteps": 1000}
    assert parse_tqdm_progress("random log line") is None


def test_is_cuda_oom():
    assert is_cuda_oom("torch.cuda.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB")
    assert is_cuda_oom("CUDNN_STATUS_ALLOC_FAILED")
    assert not is_cuda_oom("normal training info")


def test_build_sd_scripts_command_reads_txt_captions(tmp_path: Path):
    # stage_kohya_dataset writes <stem>.txt; sd-scripts defaults to ".caption" otherwise.
    cmd = build_sd_scripts_command({
        "architecture": "sd15",
        "python_bin": "python",
        "sd_scripts_dir": tmp_path,
        "base_model_path": tmp_path / "m.safetensors",
        "train_data_dir": tmp_path / "img",
        "output_dir": tmp_path / "out",
        "output_name": "__tmp_x",
        "resolution": 512,
        "network_dim": 16,
        "network_alpha": 8,
        "epochs": 1,
        "learning_rate": 1e-4,
        "optimizer": "AdamW8bit",
        "mixed_precision": "fp16",
    })
    assert "--caption_extension=.txt" in cmd


ACCELERATE_TAIL = [
    "Traceback (most recent call last):",
    '  File "E:\\sd-scripts\\venv\\Lib\\site-packages\\accelerate\\commands\\launch.py", line 1419, in main',
    "    launch_command(args)",
    "subprocess.CalledProcessError: Command '['python.exe', 'train_network.py']' returned non-zero exit status 1.",
]


def test_summarize_failure_prefers_the_training_script_exception_over_the_accelerate_wrapper():
    lines = [
        "prepare tokenizer",
        "Traceback (most recent call last):",
        '  File "E:\\sd-scripts\\train_network.py", line 10, in <module>',
        "    import bitsandbytes",
        "ModuleNotFoundError: No module named 'bitsandbytes'",
        *ACCELERATE_TAIL,
    ]
    summary = summarize_failure(lines, returncode=1)
    assert summary.splitlines()[0] == "ModuleNotFoundError: No module named 'bitsandbytes'"
    assert "CalledProcessError" not in summary.splitlines()[0]


def test_summarize_failure_falls_back_to_the_last_lines_without_a_script_exception():
    lines = [f"line {i}" for i in range(30)]
    summary = summarize_failure(lines, returncode=3)
    assert "line 29" in summary
    assert "line 0" not in summary


def test_summarize_failure_reports_exit_code_when_there_is_no_output():
    assert summary_has_code(summarize_failure([], returncode=7))


def summary_has_code(summary: str) -> bool:
    return "7" in summary
