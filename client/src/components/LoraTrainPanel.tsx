import { useId, useState, type CSSProperties } from 'react';
import { ChevronDown, FlaskConical, RotateCw, Square } from 'lucide-react';
import type { Architecture } from './presets';
import {
  isValidLoraName,
  type LoraPresetKind,
  type LoraTrainParams,
  type LoraTrainStage,
} from '../utils/loraPresets';
import { t } from '../i18n';
import { MediaModeToggle, type MediaMode } from './MediaModeToggle';

export interface LoraTrainProgressState {
  epoch: number;
  totalEpochs: number;
  step: number;
  totalSteps: number;
  loss?: number | null;
  elapsedSec: number;
  etaSec: number | null;
}

export interface LoraCompletedInfo {
  loraName: string;
  filename: string;
  architecture: Architecture;
  triggerWord: string;
}

export interface LoraTrainErrorInfo {
  code: string;
  message: string;
}

export interface LoraTrainPanelProps {
  loraName: string;
  setLoraName: (name: string) => void;
  architecture: Architecture;
  setArchitecture: (arch: Architecture) => void;
  baseModel: string;
  setBaseModel: (model: string) => void;
  availableModels: string[];
  triggerWord: string;
  setTriggerWord: (word: string) => void;
  preset: LoraPresetKind;
  onSelectPreset: (preset: LoraPresetKind) => void;
  params: LoraTrainParams;
  setParams: (params: LoraTrainParams) => void;
  overwrite: boolean;
  setOverwrite: (overwrite: boolean) => void;
  datasetCount: number;
  /** True while any caption interrogation is in flight; blocks Start. */
  captioning?: boolean;
  trainerConnected: boolean;
  training: boolean;
  stage: LoraTrainStage | null;
  progress: LoraTrainProgressState | null;
  completedLora: LoraCompletedInfo | null;
  errorInfo: LoraTrainErrorInfo | null;
  onStart: () => void;
  onCancel: () => void;
  onUseTrainedLora: () => void;
  /** Switches the left column between Image / Video / LoRA; the toggle is hidden when omitted. */
  onChangeMode?: (mode: MediaMode) => void;
}

function formatDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '--';
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

// Shared styles copied from ControlPanel so the LoRA column reads as the same form.
const LABEL_STYLE: CSSProperties = { fontSize: '12px', color: 'var(--text-secondary)', fontWeight: 700 };
const FIELD_STYLE: CSSProperties = { display: 'flex', flexDirection: 'column', gap: '6px', textAlign: 'left' };
const INPUT_STYLE: CSSProperties = { borderRadius: '8px' };
const NOTICE_STYLE: CSSProperties = { padding: '10px 12px', borderRadius: '10px', fontSize: '12px', fontWeight: 700, textAlign: 'left' };
const NOTICE_DANGER: CSSProperties = { background: 'rgba(239, 68, 68, 0.12)', border: '2px solid rgba(239, 68, 68, 0.35)', color: 'var(--danger)' };
const NOTICE_WARNING: CSSProperties = { background: 'rgba(245, 158, 11, 0.12)', border: '2px solid rgba(245, 158, 11, 0.35)', color: 'var(--text-primary)' };
const NOTICE_SUCCESS: CSSProperties = { background: 'rgba(34, 197, 94, 0.12)', border: '2px solid rgba(34, 197, 94, 0.35)', color: 'var(--text-primary)' };

/**
 * Sidebar form for configuring and running LoRA training jobs.
 */
export function LoraTrainPanel({
  loraName,
  setLoraName,
  architecture,
  setArchitecture,
  baseModel,
  setBaseModel,
  availableModels,
  triggerWord,
  setTriggerWord,
  preset,
  onSelectPreset,
  params,
  setParams,
  overwrite,
  setOverwrite,
  datasetCount,
  captioning = false,
  trainerConnected,
  training,
  stage,
  progress,
  completedLora,
  errorInfo,
  onStart,
  onCancel,
  onUseTrainedLora,
  onChangeMode,
}: LoraTrainPanelProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Ties each label to its control so assistive tech (and getByLabelText) can find it.
  const fieldId = useId();

  const validName = isValidLoraName(loraName);
  const canStart = trainerConnected && datasetCount > 0 && validName && Boolean(baseModel) && !training && !captioning;
  const progressPct =
    progress && progress.totalSteps > 0
      ? Math.min(100, Math.round((progress.step / progress.totalSteps) * 100))
      : 0;


  const numberFields = [
    ['resolution', t.loraTrain.resolution, undefined],
    ['networkDim', t.loraTrain.networkDim, undefined],
    ['networkAlpha', t.loraTrain.networkAlpha, undefined],
    ['repeats', t.loraTrain.repeats, undefined],
    ['epochs', t.loraTrain.epochs, undefined],
    ['learningRate', t.loraTrain.learningRate, '0.00001'],
  ] as const;

  return (
    <section className="glass-panel" style={{
      padding: '24px',
      display: 'flex',
      flexDirection: 'column',
      borderRadius: '20px',
      overflow: 'hidden',
      height: '100%'
    }}>
      {/* Same Image / Video / LoRA switch as ControlPanel, so the user can leave LoRA mode */}
      {onChangeMode && <MediaModeToggle mode="lora" onChange={onChangeMode} />}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', flex: 1, minHeight: 0 }}>
        {/* Scrollable form body — mirrors ControlPanel's video form column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '6px' }}>
          {!trainerConnected && (
            <div style={{ ...NOTICE_STYLE, ...NOTICE_DANGER }}>{t.loraTrain.trainerOfflineHint}</div>
          )}

          <div style={FIELD_STYLE}>
            <label htmlFor={`${fieldId}-name`} style={LABEL_STYLE}>{t.loraTrain.loraName}</label>
            <input
              id={`${fieldId}-name`}
              type="text"
              className="input-field"
              value={loraName}
              disabled={training}
              placeholder={t.loraTrain.loraNamePlaceholder}
              onChange={(e) => setLoraName(e.target.value)}
              style={INPUT_STYLE}
            />
            <span
              style={{
                fontSize: '11px',
                color: loraName.length > 0 && !validName ? 'var(--danger)' : 'var(--text-muted)',
              }}
            >
              {t.loraTrain.loraNameHint}
            </span>
          </div>

          <div style={FIELD_STYLE}>
            <label htmlFor={`${fieldId}-trigger`} style={LABEL_STYLE}>{t.loraTrain.triggerWord}</label>
            <input
              id={`${fieldId}-trigger`}
              type="text"
              className="input-field"
              value={triggerWord}
              disabled={training}
              placeholder={t.loraTrain.triggerWordPlaceholder}
              onChange={(e) => setTriggerWord(e.target.value)}
              style={INPUT_STYLE}
            />
          </div>

          {/* Training settings — sunk box, same treatment as ControlPanel's ADVANCED PARAMETERS */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            padding: '18px',
            background: 'var(--panel-bg-sunk)',
            borderRadius: '14px',
            border: '2px solid var(--panel-border)',
          }}>
            <div style={FIELD_STYLE}>
              <div style={LABEL_STYLE}>{t.loraTrain.architecture}</div>
              <div style={{ display: 'flex', gap: '6px', background: 'var(--panel-bg)', borderRadius: '10px', padding: '3px' }}>
                {(['sd15', 'sdxl'] as const).map((arch) => {
                  const active = architecture === arch;
                  return (
                    <button
                      key={arch}
                      type="button"
                      disabled={training}
                      onClick={() => setArchitecture(arch)}
                      style={{
                        flex: 1,
                        padding: '6px',
                        borderRadius: '7px',
                        border: 'none',
                        cursor: training ? 'default' : 'pointer',
                        fontWeight: 800,
                        fontSize: '12px',
                        background: active ? 'var(--pop-blue)' : 'transparent',
                        color: active ? '#fff' : 'var(--text-secondary)',
                      }}
                    >
                      {arch === 'sdxl' ? 'SDXL' : 'SD1.5'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={FIELD_STYLE}>
              <label htmlFor={`${fieldId}-base`} style={LABEL_STYLE}>{t.loraTrain.baseModel}</label>
              <select
                id={`${fieldId}-base`}
                className="input-field"
                value={baseModel}
                disabled={training || availableModels.length === 0}
                onChange={(e) => setBaseModel(e.target.value)}
                style={INPUT_STYLE}
              >
                {availableModels.length === 0 ? (
                  <option value="">{t.loraTrain.noBaseModels}</option>
                ) : (
                  availableModels.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div style={FIELD_STYLE}>
              <div style={LABEL_STYLE}>{t.loraTrain.preset}</div>
              <div style={{ display: 'flex', gap: '6px' }}>
                {(
                  [
                    ['character', t.loraTrain.presetCharacter],
                    ['style', t.loraTrain.presetStyle],
                    ['concept', t.loraTrain.presetConcept],
                  ] as const
                ).map(([kind, label]) => {
                  const active = preset === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      disabled={training}
                      onClick={() => onSelectPreset(kind)}
                      className={training ? '' : 'scale-hover'}
                      style={{
                        flex: 1,
                        padding: '8px',
                        borderRadius: '10px',
                        border: active ? '2px solid var(--pop-blue)' : '2px solid var(--panel-border)',
                        background: active ? 'var(--pop-blue)' : 'var(--panel-bg)',
                        color: active ? '#fff' : 'var(--text-secondary)',
                        fontWeight: 800,
                        fontSize: '12px',
                        cursor: training ? 'not-allowed' : 'pointer',
                        opacity: training ? 0.6 : 1,
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <label style={{ ...LABEL_STYLE, display: 'flex', alignItems: 'center', gap: '8px', cursor: training ? 'default' : 'pointer' }}>
              <input
                type="checkbox"
                checked={overwrite}
                disabled={training}
                onChange={(e) => setOverwrite(e.target.checked)}
              />
              {t.loraTrain.overwrite}
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <button
                type="button"
                onClick={() => setAdvancedOpen((prev) => !prev)}
                aria-expanded={advancedOpen}
                style={{
                  ...LABEL_STYLE,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: 0,
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <ChevronDown
                  size={14}
                  style={{ transform: advancedOpen ? 'none' : 'rotate(-90deg)', transition: 'transform 0.15s' }}
                />
                {t.loraTrain.advancedSettings}
              </button>
              {advancedOpen && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  {numberFields.map(([key, label, step]) => (
                    <div key={key} style={FIELD_STYLE}>
                      <label htmlFor={`${fieldId}-${key}`} style={LABEL_STYLE}>{label}</label>
                      <input
                        id={`${fieldId}-${key}`}
                        type="number"
                        className="input-field"
                        style={INPUT_STYLE}
                        step={step}
                        value={params[key]}
                        disabled={training}
                        onChange={(e) => setParams({ ...params, [key]: Number(e.target.value) })}
                      />
                    </div>
                  ))}
                  <div style={FIELD_STYLE}>
                    <label htmlFor={`${fieldId}-optimizer`} style={LABEL_STYLE}>{t.loraTrain.optimizer}</label>
                    <select
                      id={`${fieldId}-optimizer`}
                      className="input-field"
                      style={INPUT_STYLE}
                      value={params.optimizer}
                      disabled={training}
                      onChange={(e) => setParams({ ...params, optimizer: e.target.value as 'Adafactor' | 'AdamW8bit' })}
                    >
                      <option value="Adafactor">Adafactor</option>
                      <option value="AdamW8bit">AdamW8bit</option>
                    </select>
                  </div>
                  <div style={FIELD_STYLE}>
                    <label htmlFor={`${fieldId}-precision`} style={LABEL_STYLE}>{t.loraTrain.mixedPrecision}</label>
                    <select
                      id={`${fieldId}-precision`}
                      className="input-field"
                      style={INPUT_STYLE}
                      value={params.mixedPrecision}
                      disabled={training}
                      onChange={(e) => setParams({ ...params, mixedPrecision: e.target.value as 'bf16' | 'fp16' })}
                    >
                      <option value="bf16">bf16</option>
                      <option value="fp16">fp16</option>
                    </select>
                  </div>
                </div>
              )}
            </div>
          </div>

          {datasetCount > 0 && datasetCount < 5 && (
            <div data-testid="lora-low-count-warning" style={{ ...NOTICE_STYLE, ...NOTICE_WARNING }}>
              {t.loraTrain.lowImageCountWarning(datasetCount)}
            </div>
          )}

          {training && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {stage && <div style={LABEL_STYLE}>{t.loraTrain.stages[stage]}</div>}
              <div style={{ width: '100%', height: '8px', borderRadius: '4px', background: 'var(--track-bg)', overflow: 'hidden' }}>
                <div style={{ width: `${progressPct}%`, height: '100%', background: 'var(--pop-blue)', transition: 'width 0.2s' }} />
              </div>
              {progress && (
                <div style={{ fontSize: '11px', color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px', fontVariantNumeric: 'tabular-nums' }}>
                  <span>{t.loraTrain.progressLine(progress.epoch, progress.totalEpochs, progress.step, progress.totalSteps)}</span>
                  <span>
                    {progress.loss !== null && progress.loss !== undefined ? `loss: ${progress.loss.toFixed(4)} · ` : ''}
                    {formatDuration(progress.elapsedSec)} / ETA {formatDuration(progress.etaSec)}
                  </span>
                </div>
              )}
            </div>
          )}

          {completedLora && (
            <div style={{ ...NOTICE_STYLE, ...NOTICE_SUCCESS, display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div>{t.loraTrain.doneTitle(completedLora.loraName)}</div>
              <button
                type="button"
                data-testid="lora-use-trained-btn"
                onClick={onUseTrainedLora}
                className="scale-hover"
                style={{
                  padding: '10px',
                  borderRadius: '10px',
                  background: 'var(--panel-bg)',
                  color: 'var(--pop-blue)',
                  border: '2px solid var(--pop-blue)',
                  fontWeight: 800,
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                {t.loraTrain.useThisLora}
              </button>
            </div>
          )}

          {errorInfo && (
            <div style={{ ...NOTICE_STYLE, ...NOTICE_DANGER, display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {errorInfo.code === 'CUDA_OOM' && <div>{t.loraTrain.oomHint}</div>}
              {errorInfo.code === 'LORA_EXISTS' && <div>{t.loraTrain.loraExistsHint}</div>}
              <div
                style={{
                  color: 'var(--text-muted)',
                  fontWeight: 500,
                  // The trainer sends the root cause plus a log tail; keep line breaks and let long logs scroll.
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  fontSize: '11px',
                  maxHeight: '200px',
                  overflowY: 'auto',
                }}
              >
                {errorInfo.message}
              </div>
            </div>
          )}
        </div>

        {/* Start / Cancel buttons — same shape as ControlPanel's generate row */}
        <div style={{ display: 'flex', gap: '10px', flexShrink: 0 }}>
          <button
            type="button"
            data-testid="lora-train-start-btn"
            className="btn-neon"
            disabled={!canStart}
            onClick={onStart}
            style={{
              flex: 1,
              padding: '16px',
              borderRadius: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              fontSize: '17px',
              whiteSpace: 'nowrap',
              minWidth: 0,
            }}
          >
            {training ? (
              <>
                <RotateCw size={20} className="animate-spin-custom" />
                <span>{t.loraTrain.trainingButton}</span>
              </>
            ) : (
              <>
                <FlaskConical size={20} />
                <span>{t.loraTrain.startButton}</span>
              </>
            )}
          </button>
          {training && (
            <button
              type="button"
              data-testid="lora-train-cancel-btn"
              onClick={onCancel}
              className="scale-hover"
              title={t.loraTrain.cancelButton}
              aria-label={t.loraTrain.cancelButton}
              style={{
                flexShrink: 0,
                padding: '16px',
                borderRadius: '12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--panel-bg)',
                color: 'var(--danger)',
                border: '2px solid var(--danger)',
                cursor: 'pointer',
              }}
            >
              <Square size={20} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
