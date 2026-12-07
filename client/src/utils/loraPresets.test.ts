import { describe, expect, it } from 'vitest';
import {
  getLoraPresetParams,
  isValidLoraName,
  parseLoraSseEvents,
} from './loraPresets';

describe('isValidLoraName', () => {
  it('accepts valid alphanumeric, underscore, and hyphen names up to 64 chars', () => {
    expect(isValidLoraName('my_heroine_v1')).toBe(true);
    expect(isValidLoraName('a')).toBe(true);
    expect(isValidLoraName('A-Z_0-9')).toBe(true);
    expect(isValidLoraName('a'.repeat(64))).toBe(true);
  });

  it('rejects empty, too long, path traversal, spaces, dots, and non-ASCII', () => {
    expect(isValidLoraName('')).toBe(false);
    expect(isValidLoraName('a'.repeat(65))).toBe(false);
    expect(isValidLoraName('../etc')).toBe(false);
    expect(isValidLoraName('foo/bar')).toBe(false);
    expect(isValidLoraName('foo bar')).toBe(false);
    expect(isValidLoraName('my.lora')).toBe(false);
    expect(isValidLoraName('日本語')).toBe(false);
  });
});

describe('getLoraPresetParams', () => {
  it('returns exact preset values for sd15', () => {
    expect(getLoraPresetParams('sd15', 'character')).toEqual({
      resolution: 512,
      networkDim: 16,
      networkAlpha: 8,
      repeats: 10,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'AdamW8bit',
      mixedPrecision: 'fp16',
    });

    expect(getLoraPresetParams('sd15', 'style')).toEqual({
      resolution: 512,
      networkDim: 32,
      networkAlpha: 16,
      repeats: 8,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'AdamW8bit',
      mixedPrecision: 'fp16',
    });

    expect(getLoraPresetParams('sd15', 'concept')).toEqual({
      resolution: 512,
      networkDim: 16,
      networkAlpha: 8,
      repeats: 10,
      epochs: 8,
      learningRate: 1e-4,
      optimizer: 'AdamW8bit',
      mixedPrecision: 'fp16',
    });
  });

  it('returns exact preset values for sdxl', () => {
    expect(getLoraPresetParams('sdxl', 'character')).toEqual({
      resolution: 1024,
      networkDim: 32,
      networkAlpha: 16,
      repeats: 10,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'Adafactor',
      mixedPrecision: 'bf16',
    });

    expect(getLoraPresetParams('sdxl', 'style')).toEqual({
      resolution: 1024,
      networkDim: 32,
      networkAlpha: 16,
      repeats: 8,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'Adafactor',
      mixedPrecision: 'bf16',
    });

    expect(getLoraPresetParams('sdxl', 'concept')).toEqual({
      resolution: 1024,
      networkDim: 16,
      networkAlpha: 8,
      repeats: 10,
      epochs: 8,
      learningRate: 1e-4,
      optimizer: 'Adafactor',
      mixedPrecision: 'bf16',
    });
  });
});

describe('parseLoraSseEvents', () => {
  it('parses complete LF-delimited SSE frames and preserves incomplete remainder', () => {
    const chunk =
      'data: {"type":"stage","stage":"unloading_sd"}\n\n' +
      'data: {"type":"progress","epoch":1,"totalEpochs":10,"step":10,"totalSteps":100,"loss":0.12,"elapsedSec":5,"etaSec":45}\n\n' +
      'data: {"type":"done","loraName":"test"';

    const result = parseLoraSseEvents(chunk);
    expect(result.events).toEqual([
      { type: 'stage', stage: 'unloading_sd' },
      {
        type: 'progress',
        epoch: 1,
        totalEpochs: 10,
        step: 10,
        totalSteps: 100,
        loss: 0.12,
        elapsedSec: 5,
        etaSec: 45,
      },
    ]);
    expect(result.remainder).toBe('data: {"type":"done","loraName":"test"');
  });

  it('handles CRLF-delimited SSE frames', () => {
    const chunk = 'data: {"type":"cancelled"}\r\n\r\ndata: {"type":"error","code":"CUDA_OOM","message":"oom"}\r\n\r\n';
    const result = parseLoraSseEvents(chunk);
    expect(result.events).toEqual([
      { type: 'cancelled' },
      { type: 'error', code: 'CUDA_OOM', message: 'oom' },
    ]);
    expect(result.remainder).toBe('');
  });

  it('ignores malformed JSON and non-object JSON frames', () => {
    const chunk =
      'data: {not-json}\n\n' +
      'data: null\n\n' +
      'data: 123\n\n' +
      'data: ["a"]\n\n' +
      'event: ping\n\n' +
      'data: {"type":"stage","stage":"training"}\n\n';

    const result = parseLoraSseEvents(chunk);
    expect(result.events).toEqual([{ type: 'stage', stage: 'training' }]);
    expect(result.remainder).toBe('');
  });

  it('parses progress event with null loss and etaSec', () => {
    const chunk =
      'data: {"type":"progress","epoch":1,"totalEpochs":10,"step":0,"totalSteps":100,"loss":null,"elapsedSec":0,"etaSec":null}\n\n';

    const result = parseLoraSseEvents(chunk);
    expect(result.events).toEqual([
      {
        type: 'progress',
        epoch: 1,
        totalEpochs: 10,
        step: 0,
        totalSteps: 100,
        loss: null,
        elapsedSec: 0,
        etaSec: null,
      },
    ]);
    expect(result.remainder).toBe('');
  });
});

describe('isValidLoraName reserved Windows device names', () => {
  it.each(['CON', 'con', 'Prn', 'AUX', 'nul', 'COM1', 'com9', 'LPT1', 'lpt9'])('rejects %s', (name) => {
    expect(isValidLoraName(name)).toBe(false);
  });

  it.each(['COM0', 'COM10', 'LPT0', 'CONSOLE', 'con_1', 'nul-x'])('still accepts %s', (name) => {
    expect(isValidLoraName(name)).toBe(true);
  });
});
