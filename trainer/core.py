import base64
import re
from pathlib import Path
from typing import Any

LORA_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
WINDOWS_RESERVED_NAME_RE = re.compile(r"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", re.IGNORECASE)
HASH_SUFFIX_RE = re.compile(r"\s*\[[0-9a-fA-F]+\]\s*$")
TQDM_STEP_RE = re.compile(r"(\d+)/(\d+)\s*\[")
AVR_LOSS_RE = re.compile(r"(?:avr_loss|loss)=([0-9.eE+-]+)")
OOM_RE = re.compile(r"(CUDA out of memory|OutOfMemoryError|CUDNN_STATUS_ALLOC_FAILED)", re.IGNORECASE)


def validate_lora_name(name: str) -> str:
    """Validate LoRA output name against safe filename characters."""
    if not isinstance(name, str) or not LORA_NAME_RE.fullmatch(name):
        raise ValueError("Invalid LoRA name: must match ^[a-zA-Z0-9_-]{1,64}$")
    if WINDOWS_RESERVED_NAME_RE.fullmatch(name):
        raise ValueError(f"Invalid LoRA name: '{name}' is a reserved Windows device name")
    return name


def resolve_checkpoint_path(models_dir: Path, base_model: str) -> Path:
    """Resolve a base model name strictly inside models_dir."""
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
            resolved = path.resolve()
            try:
                resolved.relative_to(root)
            except ValueError as exc:
                raise ValueError("Base model escapes SD_MODELS_DIR") from exc
            return resolved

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
    """Stage PNG images and UTF-8 caption files in Kohya's repeat_trigger directory layout."""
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
    """Build the kohya-ss/sd-scripts accelerate launch command."""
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
        # stage_kohya_dataset writes captions as <stem>.txt; sd-scripts looks for ".caption" by default.
        "--caption_extension=.txt",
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
    """Parse step, totalSteps, and optional loss from a tqdm progress line."""
    m = TQDM_STEP_RE.search(line)
    if not m:
        return None
    result: dict[str, Any] = {
        "step": int(m.group(1)),
        "totalSteps": int(m.group(2)),
    }
    loss_m = AVR_LOSS_RE.search(line)
    if loss_m:
        try:
            result["loss"] = float(loss_m.group(1))
        except ValueError:
            pass
    return result


EXCEPTION_LINE_RE = re.compile(r"^[A-Za-z_][\w.]*(?:Error|Exception|Interrupt)\b.*")
WRAPPER_EXCEPTION_RE = re.compile(r"^subprocess\.CalledProcessError\b")


def summarize_failure(lines: list[str], returncode: int, tail: int = 15) -> str:
    """Build a readable failure message from the training subprocess output.

    accelerate re-raises the script's failure as subprocess.CalledProcessError, so the
    last lines are usually its own wrapper traceback. Lead with the last exception
    raised by the training script itself, then append the tail for context.
    """
    stripped = [line.rstrip() for line in lines if line.strip()]
    if not stripped:
        return f"sd-scripts exited with code {returncode}"
    root_cause = ""
    for line in stripped:
        candidate = line.strip()
        if EXCEPTION_LINE_RE.match(candidate) and not WRAPPER_EXCEPTION_RE.match(candidate):
            root_cause = candidate
    context = "\n".join(stripped[-tail:])
    return f"{root_cause}\n\n{context}" if root_cause else context


def is_cuda_oom(text: str) -> bool:
    """Return True if the log line indicates a CUDA out-of-memory error."""
    return bool(OOM_RE.search(text))
