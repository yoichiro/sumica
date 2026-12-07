// HTTP and SSE client helpers for the LoRA training sidecar and SD WebUI
// interrogation / VRAM management endpoints. Kept separate from index.ts so
// validation, SSE framing, and HTTP calls can be unit tested cleanly.

import axios from 'axios';

export const LORA_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

// Windows device names are unusable as file names; reject them in every layer.
const WINDOWS_RESERVED_NAME_REGEX = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function isValidLoraName(name: string): boolean {
  return (
    typeof name === 'string' &&
    LORA_NAME_REGEX.test(name) &&
    !WINDOWS_RESERVED_NAME_REGEX.test(name)
  );
}

// Maps an error from the trainer `/train` call to an SSE error code. HTTP
// responses (the trainer answered) are distinguished from no-response errors.
export function mapTrainerHttpError(error: unknown): { code: string; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (typeof status !== 'number') {
    return { code: 'TRAINER_UNREACHABLE', message };
  }
  if (status === 409) {
    return { code: 'TRAINER_BUSY', message: 'The LoRA trainer is still running another job.' };
  }
  if (status === 422) {
    return { code: 'INVALID_PARAMS', message: 'The LoRA trainer rejected the training parameters.' };
  }
  return { code: 'TRAINING_FAILED', message: `LoRA trainer responded with HTTP ${status}.` };
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

async function bestEffortPost(url: string, timeout: number, label: string): Promise<void> {
  try {
    await axios.post(url, {}, { timeout });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[loraTrainer] ${label} failed (ignored): ${message}`);
  }
}

export async function checkLoraTrainer(
  trainerUrl: string
): Promise<{ connected: boolean; busy?: boolean; error: string | null }> {
  try {
    const base = trimTrailingSlash(trainerUrl);
    const res = await axios.get<{ ok?: boolean; busy?: boolean }>(`${base}/health`, { timeout: 4000 });
    const connected = res.data?.ok === true;
    return {
      connected,
      busy: Boolean(res.data?.busy),
      error: connected ? null : 'LoRA trainer health check returned ok=false',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      connected: false,
      error: message,
    };
  }
}

export async function interrogateImage(
  sdUrl: string,
  image: string,
  model: 'deepdanbooru' | 'clip' = 'deepdanbooru'
): Promise<string> {
  const base = trimTrailingSlash(sdUrl);
  const res = await axios.post<{ caption?: unknown }>(
    `${base}/sdapi/v1/interrogate`,
    { image, model },
    { timeout: 60000 }
  );
  if (typeof res.data?.caption !== 'string') {
    throw new Error('SD WebUI interrogate returned no caption');
  }
  return res.data.caption.trim();
}

export async function unloadSdCheckpoint(sdUrl: string): Promise<void> {
  const base = trimTrailingSlash(sdUrl);
  await bestEffortPost(`${base}/sdapi/v1/unload-checkpoint`, 10000, 'unloadSdCheckpoint');
}

export async function refreshSdLoras(sdUrl: string): Promise<void> {
  const base = trimTrailingSlash(sdUrl);
  await bestEffortPost(`${base}/sdapi/v1/refresh-loras`, 10000, 'refreshSdLoras');
}

export async function cancelLoraTraining(trainerUrl: string): Promise<void> {
  const base = trimTrailingSlash(trainerUrl);
  await bestEffortPost(`${base}/cancel`, 5000, 'cancelLoraTraining');
}

export function parseSseChunk(
  chunk: string
): { events: Record<string, unknown>[]; remainder: string } {
  const normalized = chunk.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const remainder = parts.pop() ?? '';
  const events: Record<string, unknown>[] = [];

  for (const frame of parts) {
    const dataLines = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());

    if (dataLines.length === 0) continue;

    try {
      const parsed = JSON.parse(dataLines.join('\n')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore malformed JSON frames.
    }
  }

  return { events, remainder };
}
