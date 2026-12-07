import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MediaModeToggle } from './MediaModeToggle';
import { t } from '../i18n';

describe('MediaModeToggle', () => {
  it('renders image, video and LoRA buttons in that order', () => {
    render(<MediaModeToggle mode="image" onChange={() => {}} />);
    const labels = screen.getAllByRole('button').map((b) => b.textContent);
    expect(labels).toEqual([t.controlPanel.modeImage, t.controlPanel.modeVideo, t.controlPanel.modeLora]);
  });

  it.each(['image', 'video', 'lora'] as const)('marks only the %s button as pressed', (mode) => {
    render(<MediaModeToggle mode={mode} onChange={() => {}} />);
    const pressed = screen
      .getAllByRole('button')
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.textContent);
    const expected = { image: t.controlPanel.modeImage, video: t.controlPanel.modeVideo, lora: t.controlPanel.modeLora }[mode];
    expect(pressed).toEqual([expected]);
  });

  it('reports the clicked mode', () => {
    const onChange = vi.fn();
    render(<MediaModeToggle mode="image" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: t.controlPanel.modeLora }));
    expect(onChange).toHaveBeenCalledWith('lora');
    fireEvent.click(screen.getByRole('button', { name: t.controlPanel.modeVideo }));
    expect(onChange).toHaveBeenCalledWith('video');
  });
});
