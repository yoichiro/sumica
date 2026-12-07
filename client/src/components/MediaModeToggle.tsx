import { t } from '../i18n';

export type MediaMode = 'image' | 'video' | 'lora';

const MODES: readonly MediaMode[] = ['image', 'video', 'lora'];

function labelFor(mode: MediaMode): string {
  if (mode === 'video') return t.controlPanel.modeVideo;
  if (mode === 'lora') return t.controlPanel.modeLora;
  return t.controlPanel.modeImage;
}

export interface MediaModeToggleProps {
  mode: MediaMode;
  onChange: (mode: MediaMode) => void;
}

/**
 * Segmented Image / Video / LoRA switch shown at the top of the left column.
 * Rendered by both ControlPanel (image/video) and LoraTrainPanel (LoRA) so the
 * switch stays in the same place whichever panel occupies the column.
 */
export function MediaModeToggle({ mode, onChange }: MediaModeToggleProps) {
  return (
    <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
      {MODES.map((m) => {
        const active = m === mode;
        return (
          <button
            key={m}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(m)}
            style={{
              flex: 1,
              padding: '8px',
              borderRadius: '8px',
              border: active ? '2px solid var(--pop-blue)' : '2px solid var(--panel-border)',
              background: active ? 'var(--pop-blue)' : 'var(--panel-bg)',
              color: active ? '#fff' : 'var(--text-secondary)',
              fontWeight: 800,
              fontSize: '13px',
              cursor: 'pointer',
            }}
          >
            {labelFor(m)}
          </button>
        );
      })}
    </div>
  );
}
