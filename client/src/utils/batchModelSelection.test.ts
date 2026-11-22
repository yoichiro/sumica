import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BATCH_EXCLUDED_MODELS_STORAGE_KEY,
  loadExcludedBatchModels,
  mergeExcludedBatchModels,
  resolveBatchModelSelection,
  saveExcludedBatchModels,
} from './batchModelSelection';

describe('resolveBatchModelSelection', () => {
  it('selects every available model when nothing was excluded before', () => {
    expect(resolveBatchModelSelection(['a', 'b', 'c'], new Set())).toEqual(new Set(['a', 'b', 'c']));
  });

  it('keeps previously excluded models deselected', () => {
    expect(resolveBatchModelSelection(['a', 'b', 'c'], new Set(['b']))).toEqual(new Set(['a', 'c']));
  });

  it('selects newly added models that were never excluded', () => {
    expect(resolveBatchModelSelection(['a', 'new'], new Set(['a']))).toEqual(new Set(['new']));
  });

  it('returns an empty selection when every available model was excluded', () => {
    expect(resolveBatchModelSelection(['a', 'b'], new Set(['a', 'b']))).toEqual(new Set());
  });
});

describe('mergeExcludedBatchModels', () => {
  it('records the in-scope models the user deselected', () => {
    expect(mergeExcludedBatchModels(new Set(), ['a', 'b', 'c'], new Set(['a']))).toEqual(new Set(['b', 'c']));
  });

  it('drops an exclusion once the user re-selects that model', () => {
    expect(mergeExcludedBatchModels(new Set(['a', 'b']), ['a', 'b'], new Set(['a']))).toEqual(new Set(['b']));
  });

  it('preserves exclusions for models outside the current scope (other architecture)', () => {
    expect(mergeExcludedBatchModels(new Set(['sd15-x']), ['xl-a', 'xl-b'], new Set(['xl-a'])))
      .toEqual(new Set(['sd15-x', 'xl-b']));
  });

  it('leaves exclusions untouched when no models are in scope', () => {
    expect(mergeExcludedBatchModels(new Set(['a']), [], new Set())).toEqual(new Set(['a']));
  });
});

describe('load/saveExcludedBatchModels', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('returns an empty set when nothing is stored', () => {
    expect(loadExcludedBatchModels()).toEqual(new Set());
  });

  it('round-trips through localStorage', () => {
    saveExcludedBatchModels(new Set(['a', 'b']));
    expect(loadExcludedBatchModels()).toEqual(new Set(['a', 'b']));
  });

  it('falls back to an empty set on malformed JSON', () => {
    localStorage.setItem(BATCH_EXCLUDED_MODELS_STORAGE_KEY, '{not json');
    expect(loadExcludedBatchModels()).toEqual(new Set());
  });

  it('ignores non-array or non-string payloads', () => {
    localStorage.setItem(BATCH_EXCLUDED_MODELS_STORAGE_KEY, JSON.stringify({ a: 1 }));
    expect(loadExcludedBatchModels()).toEqual(new Set());
    localStorage.setItem(BATCH_EXCLUDED_MODELS_STORAGE_KEY, JSON.stringify(['a', 3, null]));
    expect(loadExcludedBatchModels()).toEqual(new Set(['a']));
  });
});
