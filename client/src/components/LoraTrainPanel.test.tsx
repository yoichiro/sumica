import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LoraTrainPanel } from './LoraTrainPanel';
import { LoraDatasetPanel, type LoraDatasetItem } from './LoraDatasetPanel';
import type { LoraTrainParams } from '../utils/loraPresets';
import { t } from '../i18n';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LoraTrainPanel', () => {
  const baseProps = {
    loraName: 'my_heroine_v1',
    setLoraName: vi.fn(),
    architecture: 'sdxl' as const,
    setArchitecture: vi.fn(),
    baseModel: 'sd_xl_base_1.0.safetensors',
    setBaseModel: vi.fn(),
    availableModels: ['sd_xl_base_1.0.safetensors'],
    triggerWord: 'my_heroine',
    setTriggerWord: vi.fn(),
    preset: 'character' as const,
    onSelectPreset: vi.fn(),
    params: {
      resolution: 1024,
      networkDim: 32,
      networkAlpha: 16,
      repeats: 10,
      epochs: 10,
      learningRate: 1e-4,
      optimizer: 'Adafactor',
      mixedPrecision: 'bf16',
    } satisfies LoraTrainParams,
    setParams: vi.fn(),
    overwrite: false,
    setOverwrite: vi.fn(),
    datasetCount: 6,
    trainerConnected: true,
    training: false,
    stage: null,
    progress: null,
    completedLora: null,
    errorInfo: null,
    onStart: vi.fn(),
    onCancel: vi.fn(),
    onUseTrainedLora: vi.fn(),
  };

  it('lists SD1.5 before SDXL in the architecture switch, matching the image form', () => {
    render(<LoraTrainPanel {...baseProps} />);
    const labels = screen
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((text) => text === 'SD1.5' || text === 'SDXL');
    expect(labels).toEqual(['SD1.5', 'SDXL']);
  });

  it('keeps the start button in place but disabled with a training label while training, next to a cancel button', () => {
    const onCancel = vi.fn();
    render(<LoraTrainPanel {...baseProps} training stage="training" onCancel={onCancel} />);
    const start = screen.getByTestId('lora-train-start-btn');
    expect(start).toBeDisabled();
    expect(start).toHaveTextContent(t.loraTrain.trainingButton);
    fireEvent.click(screen.getByRole('button', { name: t.loraTrain.cancelButton }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('hides the cancel button when idle', () => {
    render(<LoraTrainPanel {...baseProps} />);
    expect(screen.queryByTestId('lora-train-cancel-btn')).toBeNull();
    expect(screen.getByTestId('lora-train-start-btn')).toHaveTextContent(t.loraTrain.startButton);
  });

  it('omits the mode toggle when onChangeMode is not provided', () => {
    render(<LoraTrainPanel {...baseProps} />);
    expect(screen.queryByRole('button', { name: t.controlPanel.modeImage })).toBeNull();
  });

  it('shows the mode toggle with LoRA active and lets the user switch back to image', () => {
    const onChangeMode = vi.fn();
    render(<LoraTrainPanel {...baseProps} onChangeMode={onChangeMode} />);
    expect(screen.getByRole('button', { name: t.controlPanel.modeLora })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: t.controlPanel.modeImage }));
    expect(onChangeMode).toHaveBeenCalledWith('image');
  });

  it('disables start button when trainer is offline', () => {
    render(<LoraTrainPanel {...baseProps} trainerConnected={false} />);
    expect(screen.getByTestId('lora-train-start-btn')).toBeDisabled();
    expect(screen.getByText(t.loraTrain.trainerOfflineHint)).toBeInTheDocument();
  });

  it('disables start button when dataset is empty', () => {
    render(<LoraTrainPanel {...baseProps} datasetCount={0} />);
    expect(screen.getByTestId('lora-train-start-btn')).toBeDisabled();
  });

  it('disables start button when loraName is invalid', () => {
    render(<LoraTrainPanel {...baseProps} loraName="bad/name!" />);
    expect(screen.getByTestId('lora-train-start-btn')).toBeDisabled();
  });

  it('disables start button while captions are still being generated', () => {
    render(<LoraTrainPanel {...baseProps} captioning={true} />);
    expect(screen.getByTestId('lora-train-start-btn')).toBeDisabled();
  });

  it('shows low image count warning when datasetCount is between 1 and 4', () => {
    render(<LoraTrainPanel {...baseProps} datasetCount={3} />);
    expect(screen.getByTestId('lora-low-count-warning')).toBeInTheDocument();
    expect(screen.getByTestId('lora-train-start-btn')).not.toBeDisabled();
  });

  it('renders progress and cancel button during training', () => {
    render(
      <LoraTrainPanel
        {...baseProps}
        training={true}
        stage="training"
        progress={{
          epoch: 2,
          totalEpochs: 10,
          step: 40,
          totalSteps: 200,
          loss: 0.0812,
          elapsedSec: 35,
          etaSec: 140,
        }}
      />
    );
    expect(screen.getByText(t.loraTrain.stages.training)).toBeInTheDocument();
    expect(screen.getByText(/Epoch 2\/10/)).toBeInTheDocument();
    expect(screen.getByTestId('lora-train-cancel-btn')).toBeInTheDocument();
  });

  it('renders completion banner with one-click use button', () => {
    const onUse = vi.fn();
    render(
      <LoraTrainPanel
        {...baseProps}
        completedLora={{
          loraName: 'my_heroine_v1',
          filename: 'my_heroine_v1.safetensors',
          architecture: 'sdxl',
          triggerWord: 'my_heroine',
        }}
        onUseTrainedLora={onUse}
      />
    );
    const btn = screen.getByTestId('lora-use-trained-btn');
    fireEvent.click(btn);
    expect(onUse).toHaveBeenCalledTimes(1);
  });

  it('renders CUDA_OOM hint on OOM error', () => {
    render(
      <LoraTrainPanel
        {...baseProps}
        errorInfo={{ code: 'CUDA_OOM', message: 'CUDA out of memory' }}
      />
    );
    expect(screen.getByText(t.loraTrain.oomHint)).toBeInTheDocument();
  });

  it('renders LORA_EXISTS hint on LORA_EXISTS error', () => {
    render(
      <LoraTrainPanel
        {...baseProps}
        errorInfo={{ code: 'LORA_EXISTS', message: 'Already exists' }}
      />
    );
    expect(screen.getByText(t.loraTrain.loraExistsHint)).toBeInTheDocument();
  });

  it('disables start button and shows noBaseModels when availableModels is empty', () => {
    render(<LoraTrainPanel {...baseProps} baseModel="" availableModels={[]} />);
    expect(screen.getByTestId('lora-train-start-btn')).toBeDisabled();
    expect(screen.getByText(t.loraTrain.noBaseModels)).toBeInTheDocument();
  });

  it('safely renders progress when loss and etaSec are null', () => {
    render(
      <LoraTrainPanel
        {...baseProps}
        training={true}
        stage="caching_latents"
        progress={{
          epoch: 1,
          totalEpochs: 10,
          step: 0,
          totalSteps: 100,
          loss: null,
          elapsedSec: 5,
          etaSec: null,
        }}
      />
    );
    expect(screen.getByText(/ETA --/)).toBeInTheDocument();
    expect(screen.queryByText(/loss:/)).not.toBeInTheDocument();
  });

  it('fires onStart and onCancel callbacks', () => {
    const onStart = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(<LoraTrainPanel {...baseProps} onStart={onStart} />);
    fireEvent.click(screen.getByTestId('lora-train-start-btn'));
    expect(onStart).toHaveBeenCalledTimes(1);

    rerender(<LoraTrainPanel {...baseProps} training={true} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId('lora-train-cancel-btn'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('expands Advanced Settings and updates params on change', () => {
    const setParams = vi.fn();
    render(<LoraTrainPanel {...baseProps} setParams={setParams} />);
    fireEvent.click(screen.getByText(new RegExp(t.loraTrain.advancedSettings)));
    const epochsInput = screen.getByLabelText(t.loraTrain.epochs);
    fireEvent.change(epochsInput, { target: { value: '15' } });
    expect(setParams).toHaveBeenCalledWith(expect.objectContaining({ epochs: 15 }));
  });
});

describe('LoraDatasetPanel', () => {
  const sampleItems: LoraDatasetItem[] = [
    {
      id: 'item-1',
      source: 'gallery',
      previewUrl: 'data:image/png;base64,abc',
      caption: '1girl, smile',
      captionStatus: 'done',
    },
  ];

  it('renders empty hint when items is empty', () => {
    render(
      <LoraDatasetPanel
        items={[]}
        interrogateModel="deepdanbooru"
        setInterrogateModel={vi.fn()}
        disabled={false}
        onUploadFiles={vi.fn()}
        onUpdateCaption={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onAutoCaptionOne={vi.fn()}
        onAutoCaptionEmpty={vi.fn()}
      />
    );
    expect(screen.getByText(t.loraTrain.emptyDatasetHint)).toBeInTheDocument();
  });

  it('renders staged item and fires caption update', () => {
    const onUpdateCaption = vi.fn();
    render(
      <LoraDatasetPanel
        items={sampleItems}
        interrogateModel="deepdanbooru"
        setInterrogateModel={vi.fn()}
        disabled={false}
        onUploadFiles={vi.fn()}
        onUpdateCaption={onUpdateCaption}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onAutoCaptionOne={vi.fn()}
        onAutoCaptionEmpty={vi.fn()}
      />
    );
    const textarea = screen.getByDisplayValue('1girl, smile');
    fireEvent.change(textarea, { target: { value: '1girl, blue eyes' } });
    expect(onUpdateCaption).toHaveBeenCalledWith('item-1', '1girl, blue eyes');
  });

  it('triggers file input click without recursing when dropzone is clicked', () => {
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    render(
      <LoraDatasetPanel
        items={[]}
        interrogateModel="deepdanbooru"
        setInterrogateModel={vi.fn()}
        disabled={false}
        onUploadFiles={vi.fn()}
        onUpdateCaption={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onAutoCaptionOne={vi.fn()}
        onAutoCaptionEmpty={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText(t.loraTrain.dropzoneText));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('passes a snapshot File[] to onUploadFiles and resets input value', () => {
    const onUploadFiles = vi.fn();
    const { container } = render(
      <LoraDatasetPanel
        items={[]}
        interrogateModel="deepdanbooru"
        setInterrogateModel={vi.fn()}
        disabled={false}
        onUploadFiles={onUploadFiles}
        onUpdateCaption={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onAutoCaptionOne={vi.fn()}
        onAutoCaptionEmpty={vi.fn()}
      />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['png'], 'sample.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onUploadFiles).toHaveBeenCalledTimes(1);
    expect(Array.isArray(onUploadFiles.mock.calls[0][0])).toBe(true);
    expect(onUploadFiles.mock.calls[0][0]).toEqual([file]);
    expect(input.value).toBe('');
  });

  it('fires interactive callbacks and respects disabled/loading states', () => {
    const onRemoveItem = vi.fn();
    const onClearAll = vi.fn();
    const onAutoCaptionOne = vi.fn();
    const onAutoCaptionEmpty = vi.fn();
    const setInterrogateModel = vi.fn();
    const loadingItems: LoraDatasetItem[] = [
      ...sampleItems,
      {
        id: 'item-2',
        source: 'upload',
        previewUrl: 'data:image/png;base64,def',
        caption: '',
        captionStatus: 'loading',
      },
    ];
    const { rerender } = render(
      <LoraDatasetPanel
        items={loadingItems}
        interrogateModel="deepdanbooru"
        setInterrogateModel={setInterrogateModel}
        disabled={false}
        onUploadFiles={vi.fn()}
        onUpdateCaption={vi.fn()}
        onRemoveItem={onRemoveItem}
        onClearAll={onClearAll}
        onAutoCaptionOne={onAutoCaptionOne}
        onAutoCaptionEmpty={onAutoCaptionEmpty}
      />
    );

    fireEvent.change(screen.getByLabelText(t.loraTrain.interrogateModel), { target: { value: 'clip' } });
    expect(setInterrogateModel).toHaveBeenCalledWith('clip');

    // Non-reentrant: ignored while an interrogation is already in flight.
    fireEvent.click(screen.getByText(t.loraTrain.autoCaptionAll));
    expect(onAutoCaptionEmpty).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText(t.loraTrain.clearDataset));
    expect(onClearAll).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText(t.loraTrain.autoCaptionOne));
    expect(onAutoCaptionOne).toHaveBeenCalledWith('item-1');

    expect(screen.getByText('...')).toBeDisabled();

    fireEvent.click(screen.getAllByLabelText('Remove')[0]);
    expect(onRemoveItem).toHaveBeenCalledWith('item-1');

    rerender(
      <LoraDatasetPanel
        items={loadingItems}
        interrogateModel="deepdanbooru"
        setInterrogateModel={setInterrogateModel}
        disabled={true}
        onUploadFiles={vi.fn()}
        onUpdateCaption={vi.fn()}
        onRemoveItem={onRemoveItem}
        onClearAll={onClearAll}
        onAutoCaptionOne={onAutoCaptionOne}
        onAutoCaptionEmpty={onAutoCaptionEmpty}
      />
    );
    expect(screen.getByText(t.loraTrain.autoCaptionAll)).toBeDisabled();
    expect(screen.getByText(t.loraTrain.clearDataset)).toBeDisabled();
  });

  it('handles drag-and-drop file upload via onDrop', () => {
    const onUploadFiles = vi.fn();
    render(
      <LoraDatasetPanel
        items={[]}
        interrogateModel="deepdanbooru"
        setInterrogateModel={vi.fn()}
        disabled={false}
        onUploadFiles={onUploadFiles}
        onUpdateCaption={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onAutoCaptionOne={vi.fn()}
        onAutoCaptionEmpty={vi.fn()}
      />
    );
    const file = new File(['png'], 'dropped.png', { type: 'image/png' });
    fireEvent.drop(screen.getByText(t.loraTrain.dropzoneText), {
      dataTransfer: { files: [file] },
    });
    expect(onUploadFiles).toHaveBeenCalledWith([file]);
  });

  it('fires caption-empty when no caption is loading', () => {
    const onAutoCaptionEmpty = vi.fn();
    render(
      <LoraDatasetPanel
        items={sampleItems}
        interrogateModel="deepdanbooru"
        setInterrogateModel={vi.fn()}
        disabled={false}
        onUploadFiles={vi.fn()}
        onUpdateCaption={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onAutoCaptionOne={vi.fn()}
        onAutoCaptionEmpty={onAutoCaptionEmpty}
      />
    );
    fireEvent.click(screen.getByText(t.loraTrain.autoCaptionAll));
    expect(onAutoCaptionEmpty).toHaveBeenCalledTimes(1);
  });

  it('disables the caption-empty button while any caption is loading', () => {
    render(
      <LoraDatasetPanel
        items={[{ ...sampleItems[0], captionStatus: 'loading' }]}
        interrogateModel="deepdanbooru"
        setInterrogateModel={vi.fn()}
        disabled={false}
        onUploadFiles={vi.fn()}
        onUpdateCaption={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onAutoCaptionOne={vi.fn()}
        onAutoCaptionEmpty={vi.fn()}
      />
    );
    expect(screen.getByText(t.loraTrain.autoCaptionAll).closest('button')).toBeDisabled();
  });
});
