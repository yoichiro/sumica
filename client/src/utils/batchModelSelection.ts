// Remembers the model-cycling selection of the batch generation modal across
// openings and page reloads. We persist the models the user DESELECTED rather
// than the ones they selected, so a checkpoint added to SD later still shows up
// selected by default (matching the historical "all selected" default), while
// every explicit opt-out survives.

export const BATCH_EXCLUDED_MODELS_STORAGE_KEY = 'sumica.batchExcludedModels';

// Initial selection for the modal: every in-scope model except the excluded ones.
export function resolveBatchModelSelection(
  available: readonly string[],
  excluded: ReadonlySet<string>,
): Set<string> {
  return new Set(available.filter((m) => !excluded.has(m)));
}

// New exclusion set after the user edited the selection. Only models in the
// current scope (the active architecture) are re-evaluated; exclusions for
// out-of-scope models (the other architecture) are kept as-is.
export function mergeExcludedBatchModels(
  prevExcluded: ReadonlySet<string>,
  available: readonly string[],
  selected: ReadonlySet<string>,
): Set<string> {
  const inScope = new Set(available);
  const next = new Set([...prevExcluded].filter((m) => !inScope.has(m)));
  for (const m of available) {
    if (!selected.has(m)) next.add(m);
  }
  return next;
}

export function loadExcludedBatchModels(): Set<string> {
  try {
    const raw = localStorage.getItem(BATCH_EXCLUDED_MODELS_STORAGE_KEY);
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === 'string'));
  } catch {
    return new Set();
  }
}

export function saveExcludedBatchModels(excluded: ReadonlySet<string>): void {
  try {
    localStorage.setItem(BATCH_EXCLUDED_MODELS_STORAGE_KEY, JSON.stringify([...excluded]));
  } catch {
    // Storage disabled — the selection just won't persist.
  }
}
