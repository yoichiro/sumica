import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveLocale } from './index';
import { ja } from './ja';
import { en } from './en';

// Save/restore the mocked window.location and navigator across tests.
let originalLocation: Location;
let originalNavigator: Navigator;

function mockEnv(search: string, language: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, search },
  });
  Object.defineProperty(navigator, 'language', {
    configurable: true,
    value: language,
  });
}

describe('resolveLocale', () => {
  beforeEach(() => {
    originalLocation = window.location;
    originalNavigator = navigator;
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
    Object.defineProperty(navigator, 'language', {
      configurable: true,
      value: originalNavigator.language,
    });
  });

  it('returns "ja" when URL has ?hl=ja', () => {
    mockEnv('?hl=ja', 'en-US');
    expect(resolveLocale()).toBe('ja');
  });

  it('returns "en" when URL has ?hl=en', () => {
    mockEnv('?hl=en', 'ja-JP');
    expect(resolveLocale()).toBe('en');
  });

  it('falls back to navigator.language when hl is invalid (e.g. ?hl=fr)', () => {
    mockEnv('?hl=fr', 'ja-JP');
    expect(resolveLocale()).toBe('ja');
  });

  it('returns "ja" when no URL param and navigator.language is "ja-JP"', () => {
    mockEnv('', 'ja-JP');
    expect(resolveLocale()).toBe('ja');
  });

  it('returns "ja" when no URL param and navigator.language is "ja"', () => {
    mockEnv('', 'ja');
    expect(resolveLocale()).toBe('ja');
  });

  it('returns "en" when no URL param and navigator.language is "en-US"', () => {
    mockEnv('', 'en-US');
    expect(resolveLocale()).toBe('en');
  });

  it('returns "en" fallback when navigator.language is unrelated (e.g. "fr-FR")', () => {
    mockEnv('', 'fr-FR');
    expect(resolveLocale()).toBe('en');
  });

  it('handles uppercase navigator.language ("JA-JP")', () => {
    mockEnv('', 'JA-JP');
    expect(resolveLocale()).toBe('ja');
  });
});

describe('loraTrain dictionary', () => {
  it('has matching loraTrain keys in ja and en', () => {
    expect(Object.keys(ja.loraTrain).sort()).toEqual(Object.keys(en.loraTrain).sort());
    expect(Object.keys(ja.loraTrain.stages).sort()).toEqual(Object.keys(en.loraTrain.stages).sort());
  });

  it('formats dynamic loraTrain strings in ja and en', () => {
    expect(ja.loraTrain.lowImageCountWarning(1)).toContain('1 枚');
    expect(en.loraTrain.lowImageCountWarning(1)).toContain('1 image ');
    expect(en.loraTrain.lowImageCountWarning(3)).toContain('3 images ');
    expect(ja.loraTrain.progressLine(1, 10, 5, 100)).toContain('1/10');
    expect(en.loraTrain.progressLine(1, 10, 5, 100)).toContain('5/100');
    expect(ja.loraTrain.stagedToast(1)).toContain('1枚');
    expect(en.loraTrain.stagedToast(1)).toContain('1 image ');
    expect(en.loraTrain.stagedToast(2)).toContain('2 images ');
  });
});

describe('loraTrain.failedToast', () => {
  it.each([['ja', ja], ['en', en]] as const)('%s keeps only the first line of a multi-line trainer error', (_locale, dict) => {
    const toast = dict.loraTrain.failedToast("ModuleNotFoundError: No module named 'bitsandbytes'\n\nTraceback ...\n  File x");
    expect(toast).toContain("No module named 'bitsandbytes'");
    expect(toast).not.toContain('Traceback');
  });
});
