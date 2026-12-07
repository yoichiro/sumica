import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import {
  LORA_NAME_REGEX,
  isValidLoraName,
  checkLoraTrainer,
  interrogateImage,
  unloadSdCheckpoint,
  refreshSdLoras,
  cancelLoraTraining,
  parseSseChunk,
  mapTrainerHttpError,
} from './loraTrainer.js';

vi.mock('axios');
const mockedAxios = vi.mocked(axios, true);

describe('isValidLoraName / LORA_NAME_REGEX', () => {
  it('accepts valid alphanumeric, underscore, and hyphen names up to 64 chars', () => {
    expect(isValidLoraName('my_lora-01')).toBe(true);
    expect(isValidLoraName('a')).toBe(true);
    expect(isValidLoraName('a'.repeat(64))).toBe(true);
    expect(LORA_NAME_REGEX.test('Valid_Name-123')).toBe(true);
  });

  it('rejects empty, over-64-char, path traversal, and special-char names', () => {
    expect(isValidLoraName('')).toBe(false);
    expect(isValidLoraName('a'.repeat(65))).toBe(false);
    expect(isValidLoraName('../etc/passwd')).toBe(false);
    expect(isValidLoraName('foo/bar')).toBe(false);
    expect(isValidLoraName('foo\\bar')).toBe(false);
    expect(isValidLoraName('my lora')).toBe(false);
    expect(isValidLoraName('my.lora')).toBe(false);
    expect(isValidLoraName(undefined as unknown as string)).toBe(false);
    expect(isValidLoraName(null as unknown as string)).toBe(false);
    expect(isValidLoraName(123 as unknown as string)).toBe(false);
  });
});

describe('checkLoraTrainer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns connected: true and busy status when /health succeeds', async () => {
    mockedAxios.get.mockResolvedValueOnce({ data: { ok: true, busy: false } });
    const res = await checkLoraTrainer('http://127.0.0.1:8190/');
    expect(mockedAxios.get).toHaveBeenCalledWith('http://127.0.0.1:8190/health', { timeout: 4000 });
    expect(res).toEqual({ connected: true, busy: false, error: null });
  });

  it('returns connected: false when /health responds without ok: true', async () => {
    mockedAxios.get.mockResolvedValueOnce({ data: { ok: false, busy: false } });
    const resFalse = await checkLoraTrainer('http://127.0.0.1:8190');
    expect(resFalse.connected).toBe(false);
    expect(resFalse.error).toBeTruthy();

    mockedAxios.get.mockResolvedValueOnce({ data: {} });
    const resMissing = await checkLoraTrainer('http://127.0.0.1:8190');
    expect(resMissing.connected).toBe(false);
    expect(resMissing.error).toBeTruthy();
  });

  it('returns connected: false with error message when /health fails', async () => {
    mockedAxios.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await checkLoraTrainer('http://127.0.0.1:8190');
    expect(res).toEqual({ connected: false, error: 'ECONNREFUSED' });
  });
});

describe('interrogateImage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts to /sdapi/v1/interrogate and returns trimmed caption', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { caption: '  1girl, solo, smile  ' } });
    const caption = await interrogateImage('http://127.0.0.1:7860/', 'base64img', 'deepdanbooru');
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:7860/sdapi/v1/interrogate',
      { image: 'base64img', model: 'deepdanbooru' },
      { timeout: 60000 }
    );
    expect(caption).toBe('1girl, solo, smile');
  });

  it('defaults model to deepdanbooru when omitted', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { caption: 'cat' } });
    const caption = await interrogateImage('http://127.0.0.1:7860', 'img');
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:7860/sdapi/v1/interrogate',
      { image: 'img', model: 'deepdanbooru' },
      { timeout: 60000 }
    );
    expect(caption).toBe('cat');
  });

  it('throws if caption is missing or not a string', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: {} });
    await expect(interrogateImage('http://127.0.0.1:7860', 'img', 'clip')).rejects.toThrow();
  });
});

describe('best-effort SD/trainer helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('unloadSdCheckpoint posts to /sdapi/v1/unload-checkpoint and swallows errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockedAxios.post.mockResolvedValueOnce({ data: {} });
    await unloadSdCheckpoint('http://127.0.0.1:7860/');
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:7860/sdapi/v1/unload-checkpoint',
      {},
      { timeout: 10000 }
    );

    mockedAxios.post.mockRejectedValueOnce(new Error('timeout'));
    await expect(unloadSdCheckpoint('http://127.0.0.1:7860')).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('refreshSdLoras posts to /sdapi/v1/refresh-loras and swallows errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockedAxios.post.mockResolvedValueOnce({ data: {} });
    await refreshSdLoras('http://127.0.0.1:7860/');
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:7860/sdapi/v1/refresh-loras',
      {},
      { timeout: 10000 }
    );

    mockedAxios.post.mockRejectedValueOnce(new Error('network'));
    await expect(refreshSdLoras('http://127.0.0.1:7860')).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('cancelLoraTraining posts to /cancel and swallows errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockedAxios.post.mockResolvedValueOnce({ data: {} });
    await cancelLoraTraining('http://127.0.0.1:8190/');
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://127.0.0.1:8190/cancel',
      {},
      { timeout: 5000 }
    );

    mockedAxios.post.mockRejectedValueOnce(new Error('down'));
    await expect(cancelLoraTraining('http://127.0.0.1:8190')).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe('parseSseChunk', () => {
  it('parses complete LF and CRLF SSE frames and preserves incomplete remainder', () => {
    const chunk =
      'data: {"type":"progress","step":1}\n\n' +
      'event: message\r\ndata: {"type":"log","msg":"ok"}\r\n\r\n' +
      'data: {"type":"incomplete"';
    const { events, remainder } = parseSseChunk(chunk);
    expect(events).toEqual([
      { type: 'progress', step: 1 },
      { type: 'log', msg: 'ok' },
    ]);
    expect(remainder).toBe('data: {"type":"incomplete"');
  });

  it('ignores malformed JSON frames and non-data frames', () => {
    const chunk =
      ': keepalive\n\n' +
      'data: {not valid json}\n\n' +
      'data: {"type":"done"}\n\n';
    const { events, remainder } = parseSseChunk(chunk);
    expect(events).toEqual([{ type: 'done' }]);
    expect(remainder).toBe('');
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

describe('mapTrainerHttpError', () => {
  const axiosErr = (status?: number, data?: unknown, message = 'boom') =>
    Object.assign(new Error(message), {
      isAxiosError: true,
      response: status === undefined ? undefined : { status, data },
    });

  it('maps 409 to TRAINER_BUSY', () => {
    expect(mapTrainerHttpError(axiosErr(409)).code).toBe('TRAINER_BUSY');
  });

  it('maps 422 to INVALID_PARAMS', () => {
    expect(mapTrainerHttpError(axiosErr(422)).code).toBe('INVALID_PARAMS');
  });

  it('maps other HTTP statuses to TRAINING_FAILED with the status in the message', () => {
    const mapped = mapTrainerHttpError(axiosErr(500));
    expect(mapped.code).toBe('TRAINING_FAILED');
    expect(mapped.message).toContain('500');
  });

  it('keeps TRAINER_UNREACHABLE when there is no response', () => {
    const mapped = mapTrainerHttpError(axiosErr(undefined, undefined, 'connect ECONNREFUSED'));
    expect(mapped.code).toBe('TRAINER_UNREACHABLE');
    expect(mapped.message).toBe('connect ECONNREFUSED');
  });

  it('handles non-Error values', () => {
    expect(mapTrainerHttpError('x').code).toBe('TRAINER_UNREACHABLE');
  });
});
