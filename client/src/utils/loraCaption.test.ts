import { describe, expect, it } from 'vitest';
import { cleanPromptForCaption } from './loraCaption';

describe('cleanPromptForCaption', () => {
  it('returns empty string for empty or whitespace-only input', () => {
    expect(cleanPromptForCaption('')).toBe('');
    expect(cleanPromptForCaption('   ,  , ')).toBe('');
  });

  it('removes <lora:...> tags case-insensitively', () => {
    const input = '1girl, <lora:my_heroine:0.8>, blue hair, <LORA:detail_tweaker:1.0>, smile';
    expect(cleanPromptForCaption(input)).toBe('1girl, blue hair, smile');
  });

  it('unwraps weighted syntax (phrase:weight) to phrase', () => {
    const input = '(blue hair:1.3), (looking at viewer:0.9), (smile:1.25)';
    expect(cleanPromptForCaption(input)).toBe('blue hair, looking at viewer, smile');
  });

  it('removes generic quality boilerplate case-insensitively', () => {
    const input =
      'Masterpiece, BEST QUALITY, high quality, ultra-detailed, Ultra Detailed, highly detailed, absurdres, HIGHRES, newest, 8k, 4K, score_9, score_8_up, score_7_up, 1girl, red eyes';
    expect(cleanPromptForCaption(input)).toBe('1girl, red eyes');
  });

  it('normalizes internal whitespace and deduplicates case-insensitively preserving first-seen casing', () => {
    const input = '  Blue   Hair ,  smile , blue hair ,  SMILE ,  long   sleeves ';
    expect(cleanPromptForCaption(input)).toBe('Blue Hair, smile, long sleeves');
  });

  it('handles Japanese text mixed with tags safely', () => {
    const input = 'masterpiece, 青い髪, (笑顔:1.2), <lora:test:0.5>, 青い髪';
    expect(cleanPromptForCaption(input)).toBe('青い髪, 笑顔');
  });
});
