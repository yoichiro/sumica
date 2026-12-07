import { useState } from 'react';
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

  const validName = isValidLoraName(loraName);
  const canStart = trainerConnected && datasetCount > 0 && validName && Boolean(baseModel) && !training && !captioning;
  const progressPct =
    progress && progress.totalSteps > 0
      ? Math.min(100, Math.round((progress.step / progress.totalSteps) * 100))
      : 0;

  return (
    <div className="glass-panel" style={{ padding: '24px', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Same Image / Video / LoRA switch as ControlPanel, so the user can leave LoRA mode */}
      {onChangeMode && <MediaModeToggle mode="lora" onChange={onChangeMode} />}
      <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 600 }}>{t.loraTrain.panelTitle}</h2>

      {!trainerConnected && (
        <div
          style={{
            padding: '8px 10px',
            borderRadius: '8px',
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            fontSize: '12px',
          }}
        >
          {t.loraTrain.trainerOfflineHint}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <label style={{ fontSize: '12px', fontWeight: 500 }}>{t.loraTrain.loraName}</label>
        <input
          type="text"
          className="input-field"
          value={loraName}
          disabled={training}
          placeholder={t.loraTrain.loraNamePlaceholder}
          onChange={(e) => setLoraName(e.target.value)}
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

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <label style={{ fontSize: '12px', fontWeight: 500 }}>{t.loraTrain.architecture}</label>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
          {(['sd15', 'sdxl'] as const).map((arch) => (
            <button
              key={arch}
              type="button"
              disabled={training}
              onClick={() => setArchitecture(arch)}
              style={{
                padding: '6px 10px',
                fontSize: '12px',
                fontWeight: 600,
                borderRadius: '8px',
                border: `1px solid ${architecture === arch ? 'var(--pop-blue)' : 'var(--panel-border)'}`,
                background: architecture === arch ? 'var(--pop-blue)' : 'var(--panel-bg-sunk)',
                color: architecture === arch ? '#fff' : 'var(--text-primary)',
                cursor: training ? 'not-allowed' : 'pointer',
              }}
            >
              {arch === 'sdxl' ? 'SDXL' : 'SD1.5'}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <label style={{ fontSize: '12px', fontWeight: 500 }}>{t.loraTrain.baseModel}</label>
        <select
          className="input-field"
          value={baseModel}
          disabled={training || availableModels.length === 0}
          onChange={(e) => setBaseModel(e.target.value)}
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

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <label style={{ fontSize: '12px', fontWeight: 500 }}>{t.loraTrain.triggerWord}</label>
        <input
          type="text"
          className="input-field"
          value={triggerWord}
          disabled={training}
          placeholder={t.loraTrain.triggerWordPlaceholder}
          onChange={(e) => setTriggerWord(e.target.value)}
        />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <label style={{ fontSize: '12px', fontWeight: 500 }}>{t.loraTrain.preset}</label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
          {(
            [
              ['character', t.loraTrain.presetCharacter],
              ['style', t.loraTrain.presetStyle],
              ['concept', t.loraTrain.presetConcept],
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              disabled={training}
              onClick={() => onSelectPreset(kind)}
              style={{
                padding: '6px 8px',
                fontSize: '12px',
                fontWeight: 600,
                borderRadius: '8px',
                border: `1px solid ${preset === kind ? 'var(--pop-blue)' : 'var(--panel-border)'}`,
                background: preset === kind ? 'var(--pop-blue)' : 'var(--panel-bg-sunk)',
                color: preset === kind ? '#fff' : 'var(--text-primary)',
                cursor: training ? 'not-allowed' : 'pointer',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', cursor: training ? 'not-allowed' : 'pointer' }}>
        <input
          type="checkbox"
          checked={overwrite}
          disabled={training}
          onChange={(e) => setOverwrite(e.target.checked)}
        />
        {t.loraTrain.overwrite}
      </label>

      <div>
        <button
          type="button"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          style={{
            width: '100%',
            fontSize: '12px',
            padding: '6px 10px',
            textAlign: 'left',
            borderRadius: '8px',
            border: '1px solid var(--panel-border)',
            background: 'var(--panel-bg-sunk)',
            color: 'var(--text-primary)',
            cursor: 'pointer',
          }}
        >
          {advancedOpen ? '▼' : '▶'} {t.loraTrain.advancedSettings}
        </button>
        {advancedOpen && (
          <div style={{ marginTop: '8px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.resolution}
              <input
                type="number"
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                value={params.resolution}
                disabled={training}
                onChange={(e) => setParams({ ...params, resolution: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.networkDim}
              <input
                type="number"
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                value={params.networkDim}
                disabled={training}
                onChange={(e) => setParams({ ...params, networkDim: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.networkAlpha}
              <input
                type="number"
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                value={params.networkAlpha}
                disabled={training}
                onChange={(e) => setParams({ ...params, networkAlpha: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.repeats}
              <input
                type="number"
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                value={params.repeats}
                disabled={training}
                onChange={(e) => setParams({ ...params, repeats: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.epochs}
              <input
                type="number"
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                value={params.epochs}
                disabled={training}
                onChange={(e) => setParams({ ...params, epochs: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.learningRate}
              <input
                type="number"
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                step="0.00001"
                value={params.learningRate}
                disabled={training}
                onChange={(e) => setParams({ ...params, learningRate: Number(e.target.value) })}
              />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.optimizer}
              <select
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                value={params.optimizer}
                disabled={training}
                onChange={(e) => setParams({ ...params, optimizer: e.target.value as 'Adafactor' | 'AdamW8bit' })}
              >
                <option value="Adafactor">Adafactor</option>
                <option value="AdamW8bit">AdamW8bit</option>
              </select>
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {t.loraTrain.mixedPrecision}
              <select
                className="input-field"
                style={{ padding: '6px 8px', fontSize: '12px' }}
                value={params.mixedPrecision}
                disabled={training}
                onChange={(e) => setParams({ ...params, mixedPrecision: e.target.value as 'bf16' | 'fp16' })}
              >
                <option value="bf16">bf16</option>
                <option value="fp16">fp16</option>
              </select>
            </label>
          </div>
        )}
      </div>

      {datasetCount > 0 && datasetCount < 5 && (
        <div
          data-testid="lora-low-count-warning"
          style={{
            padding: '8px 10px',
            borderRadius: '8px',
            background: 'rgba(245, 158, 11, 0.14)',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            fontSize: '12px',
          }}
        >
          {t.loraTrain.lowImageCountWarning(datasetCount)}
        </div>
      )}

      {!training ? (
        <button
          type="button"
          data-testid="lora-train-start-btn"
          className="btn-neon"
          disabled={!canStart}
          onClick={onStart}
          style={{ width: '100%', padding: '10px', fontWeight: 600 }}
        >
          {t.loraTrain.startButton}
        </button>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {stage && (
            <div style={{ fontSize: '12px', fontWeight: 500 }}>
              {t.loraTrain.stages[stage]}
            </div>
          )}
          <div style={{ width: '100%', height: '8px', borderRadius: '4px', background: 'var(--track-bg)', overflow: 'hidden' }}>
            <div style={{ width: `${progressPct}%`, height: '100%', background: 'var(--pop-blue)', transition: 'width 0.2s' }} />
          </div>
          {progress && (
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px' }}>
              <span>{t.loraTrain.progressLine(progress.epoch, progress.totalEpochs, progress.step, progress.totalSteps)}</span>
              <span>
                {progress.loss !== null && progress.loss !== undefined ? `loss: ${progress.loss.toFixed(4)} · ` : ''}
                {formatDuration(progress.elapsedSec)} / ETA {formatDuration(progress.etaSec)}
              </span>
            </div>
          )}
          <button
            type="button"
            data-testid="lora-train-cancel-btn"
            onClick={onCancel}
            style={{
              width: '100%',
              padding: '8px',
              borderRadius: '8px',
              border: '1px solid var(--panel-border)',
              background: 'var(--panel-bg-sunk)',
              color: 'var(--text-primary)',
              cursor: 'pointer',
            }}
          >
            {t.loraTrain.cancelButton}
          </button>
        </div>
      )}

      {completedLora && (
        <div
          style={{
            padding: '10px',
            borderRadius: '8px',
            background: 'rgba(34, 197, 94, 0.14)',
            border: '1px solid rgba(34, 197, 94, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            fontSize: '12px',
          }}
        >
          <div>{t.loraTrain.doneTitle(completedLora.loraName)}</div>
          <button
            type="button"
            data-testid="lora-use-trained-btn"
            className="btn-neon"
            onClick={onUseTrainedLora}
            style={{ width: '100%', padding: '8px', fontSize: '12px' }}
          >
            {t.loraTrain.useThisLora}
          </button>
        </div>
      )}

      {errorInfo && (
        <div
          style={{
            padding: '10px',
            borderRadius: '8px',
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            fontSize: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
          }}
        >
          {errorInfo.code === 'CUDA_OOM' && <div>{t.loraTrain.oomHint}</div>}
          {errorInfo.code === 'LORA_EXISTS' && <div>{t.loraTrain.loraExistsHint}</div>}
          <div style={{ color: 'var(--text-muted)' }}>{errorInfo.message}</div>
        </div>
      )}
    </div>
  );
}
