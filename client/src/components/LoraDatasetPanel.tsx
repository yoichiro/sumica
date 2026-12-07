import { useRef, useState } from 'react';
import { t } from '../i18n';

export interface LoraDatasetItem {
  id: string;
  source: 'gallery' | 'upload';
  previewUrl: string;
  fullImageUrl?: string;
  file?: File;
  caption: string;
  captionStatus: 'idle' | 'loading' | 'done' | 'error';
}

export interface LoraDatasetPanelProps {
  items: LoraDatasetItem[];
  interrogateModel: 'deepdanbooru' | 'clip';
  setInterrogateModel: (model: 'deepdanbooru' | 'clip') => void;
  disabled: boolean;
  onUploadFiles: (files: FileList | File[]) => void;
  onUpdateCaption: (id: string, caption: string) => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onAutoCaptionOne: (id: string) => void;
  onAutoCaptionEmpty: () => void;
}

/**
 * Displays the staged LoRA training dataset with drag-and-drop upload,
 * per-image caption editing, and auto-captioning controls.
 */
export function LoraDatasetPanel({
  items,
  interrogateModel,
  setInterrogateModel,
  disabled,
  onUploadFiles,
  onUpdateCaption,
  onRemoveItem,
  onClearAll,
  onAutoCaptionOne,
  onAutoCaptionEmpty,
}: LoraDatasetPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const captionBusy = items.some((item) => item.captionStatus === 'loading');

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled || !e.dataTransfer.files.length) return;
    onUploadFiles(Array.from(e.dataTransfer.files));
  };

  return (
    <div className="glass-panel" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>
          {t.loraTrain.datasetTitle(items.length)}
        </h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <label style={{ fontSize: '12px', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
            {t.loraTrain.interrogateModel}
            <select
              className="input-field"
              value={interrogateModel}
              onChange={(e) => setInterrogateModel(e.target.value as 'deepdanbooru' | 'clip')}
              disabled={disabled}
              style={{ padding: '4px 8px', borderRadius: '6px', fontSize: '12px', width: 'auto' }}
            >
              <option value="deepdanbooru">DeepDanbooru</option>
              <option value="clip">CLIP</option>
            </select>
          </label>
          <button
            type="button"
            disabled={disabled || items.length === 0 || captionBusy}
            onClick={onAutoCaptionEmpty}
            style={{
              fontSize: '12px',
              padding: '5px 10px',
              borderRadius: '8px',
              border: '1px solid var(--panel-border)',
              background: 'var(--panel-bg-sunk)',
              color: 'var(--text-primary)',
              cursor: disabled || items.length === 0 || captionBusy ? 'not-allowed' : 'pointer',
            }}
          >
            {t.loraTrain.autoCaptionAll}
          </button>
          <button
            type="button"
            disabled={disabled || items.length === 0}
            onClick={onClearAll}
            style={{
              fontSize: '12px',
              padding: '5px 10px',
              borderRadius: '8px',
              border: '1px solid var(--panel-border)',
              background: 'var(--panel-bg-sunk)',
              color: 'var(--text-primary)',
              cursor: disabled || items.length === 0 ? 'not-allowed' : 'pointer',
            }}
          >
            {t.loraTrain.clearDataset}
          </button>
        </div>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => !disabled && fileInputRef.current?.click()}
        style={{
          border: `1.5px dashed ${dragging ? 'var(--pop-blue)' : 'var(--panel-border)'}`,
          borderRadius: '10px',
          padding: '14px',
          textAlign: 'center',
          fontSize: '13px',
          color: 'var(--text-muted)',
          cursor: disabled ? 'not-allowed' : 'pointer',
          background: dragging ? 'var(--panel-bg-sunk)' : 'transparent',
          transition: 'border-color 0.15s, background 0.15s',
        }}
      >
        {t.loraTrain.dropzoneText}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        disabled={disabled}
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onUploadFiles(Array.from(e.target.files));
            e.target.value = '';
          }
        }}
      />

      {items.length === 0 ? (
        <p style={{ margin: '12px 0', textAlign: 'center', fontSize: '13px', color: 'var(--text-muted)' }}>
          {t.loraTrain.emptyDatasetHint}
        </p>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: '12px',
          }}
        >
          {items.map((item) => (
            <div
              key={item.id}
              className="glass-panel"
              style={{
                padding: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                position: 'relative',
              }}
            >
              <div style={{ position: 'relative', aspectRatio: '1 / 1', overflow: 'hidden', borderRadius: '8px', background: 'rgba(0,0,0,0.2)' }}>
                <img
                  src={item.previewUrl}
                  alt={item.id}
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '6px',
                    left: '6px',
                    fontSize: '10px',
                    padding: '2px 6px',
                    borderRadius: '4px',
                    background: 'rgba(0,0,0,0.65)',
                    color: '#fff',
                  }}
                >
                  {item.source === 'gallery' ? t.loraTrain.gallerySource : t.loraTrain.uploadSource}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onRemoveItem(item.id)}
                  aria-label="Remove"
                  style={{
                    position: 'absolute',
                    top: '6px',
                    right: '6px',
                    width: '22px',
                    height: '22px',
                    borderRadius: '50%',
                    border: 'none',
                    background: 'rgba(0,0,0,0.65)',
                    color: '#fff',
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    fontSize: '14px',
                    lineHeight: '22px',
                    padding: 0,
                  }}
                >
                  ×
                </button>
              </div>
              <textarea
                rows={3}
                className="input-field"
                value={item.caption}
                disabled={disabled}
                placeholder={t.loraTrain.captionPlaceholder}
                onChange={(e) => onUpdateCaption(item.id, e.target.value)}
                style={{ width: '100%', resize: 'vertical', fontSize: '12px', padding: '6px', borderRadius: '6px' }}
              />
              <button
                type="button"
                disabled={disabled || item.captionStatus === 'loading'}
                onClick={() => onAutoCaptionOne(item.id)}
                style={{
                  fontSize: '11px',
                  padding: '4px 8px',
                  borderRadius: '6px',
                  border: '1px solid var(--panel-border)',
                  background: 'var(--panel-bg-sunk)',
                  color: 'var(--text-primary)',
                  cursor: disabled || item.captionStatus === 'loading' ? 'not-allowed' : 'pointer',
                }}
              >
                {item.captionStatus === 'loading' ? '...' : t.loraTrain.autoCaptionOne}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
