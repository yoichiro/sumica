const QUALITY_BOILERPLATE = new Set([
  'masterpiece',
  'best quality',
  'high quality',
  'ultra-detailed',
  'ultra detailed',
  'highly detailed',
  'absurdres',
  'highres',
  'newest',
  '8k',
  '4k',
  'score_9',
  'score_8_up',
  'score_7_up',
]);

/**
 * Clean a generation prompt into a training caption by stripping LoRA tags,
 * unwrapping weighted syntax, removing generic quality boilerplate, and
 * deduplicating tags case-insensitively.
 */
export function cleanPromptForCaption(prompt: string): string {
  const withoutLora = prompt.replace(/<lora:[^>]+>/gi, '');
  const unwrapped = withoutLora.replace(/\(([^():]+):[0-9.]+\)/g, '$1');

  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const rawPart of unwrapped.split(',')) {
    const normalized = rawPart.trim().replace(/\s+/g, ' ');
    if (!normalized) continue;

    const lower = normalized.toLowerCase();
    if (QUALITY_BOILERPLATE.has(lower)) continue;
    if (seen.has(lower)) continue;

    seen.add(lower);
    cleaned.push(normalized);
  }

  return cleaned.join(', ');
}
