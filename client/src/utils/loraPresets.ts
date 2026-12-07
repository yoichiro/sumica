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
      loss?: number | null;
      elapsedSec: number;
      etaSec: number | null;
    }
  | {
      type: 'done';
      loraName: string;
      filename: string;
      architecture: Architecture;
      triggerWord: string;
    }
  | { type: 'cancelled' }
  | { type: 'error'; code: string; message: string };

const LORA_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

// Windows device names are unusable as file names; rejected in all three layers.
const WINDOWS_RESERVED_NAME_REGEX = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function isValidLoraName(name: string): boolean {
  return (
    typeof name === 'string' &&
    LORA_NAME_REGEX.test(name) &&
    !WINDOWS_RESERVED_NAME_REGEX.test(name)
  );
}

const PRESET_TABLE: Record<Architecture, Record<LoraPresetKind, LoraTrainParams>> = {
  sd15: {
    character: {
      resolution: 512,
      networkDim: 16,
      networkAlpha: 8,
      repeats: 10,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'AdamW8bit',
      mixedPrecision: 'fp16',
    },
    style: {
      resolution: 512,
      networkDim: 32,
      networkAlpha: 16,
      repeats: 8,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'AdamW8bit',
      mixedPrecision: 'fp16',
    },
    concept: {
      resolution: 512,
      networkDim: 16,
      networkAlpha: 8,
      repeats: 10,
      epochs: 8,
      learningRate: 1e-4,
      optimizer: 'AdamW8bit',
      mixedPrecision: 'fp16',
    },
  },
  sdxl: {
    character: {
      resolution: 1024,
      networkDim: 32,
      networkAlpha: 16,
      repeats: 10,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'Adafactor',
      mixedPrecision: 'bf16',
    },
    style: {
      resolution: 1024,
      networkDim: 32,
      networkAlpha: 16,
      repeats: 8,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'Adafactor',
      mixedPrecision: 'bf16',
    },
    concept: {
      resolution: 1024,
      networkDim: 16,
      networkAlpha: 8,
      repeats: 10,
      epochs: 8,
      learningRate: 1e-4,
      optimizer: 'Adafactor',
      mixedPrecision: 'bf16',
    },
  },
};

export function getLoraPresetParams(
  arch: Architecture,
  preset: LoraPresetKind,
): LoraTrainParams {
  return { ...PRESET_TABLE[arch][preset] };
}

/**
 * Parse SSE frames from a buffered text chunk. Supports both LF and CRLF
 * delimiters, ignores malformed or non-object JSON frames, and returns any
 * trailing incomplete frame as `remainder`.
 */
export function parseLoraSseEvents(chunk: string): {
  events: LoraTrainSseEvent[];
  remainder: string;
} {
  const normalized = chunk.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const remainder = parts.pop() ?? '';
  const events: LoraTrainSseEvent[] = [];

  for (const frame of parts) {
    const dataLines = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());

    if (dataLines.length === 0) continue;

    const payload = dataLines.join('\n');
    try {
      const parsed: unknown = JSON.parse(payload);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed as LoraTrainSseEvent);
      }
    } catch {
      // Ignore malformed JSON frames
    }
  }

  return { events, remainder };
}
