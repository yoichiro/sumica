import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { HistoryGallery } from './HistoryGallery';

afterEach(() => {
  cleanup();
});

const baseItem = {
  id: 'img-1',
  originalPrompt: 'a cat',
  enhancedPrompt: 'a cute cat',
  negativePrompt: '',
  width: 512,
  height: 512,
  steps: 20,
  cfgScale: 7,
  sampler: 'Euler a',
  imageUrl: '/outputs/cat.png',
  timestamp: 1700000000000,
  createdAt: '2026-12-07T00:00:00.000Z',
  backendMode: 'local' as const,
  mediaType: 'image' as const,
};

describe('HistoryGallery LoRA staging button', () => {
  it('calls onAddToLoraDataset with selected items when clicked', () => {
    const onAddToLoraDataset = vi.fn();
    render(
      <HistoryGallery
          historyLength={1}
          displayedHistory={[baseItem]}
          baseScopedHistory={[baseItem]}
          filterDate=""
          onSetFilterDate={() => {}}
          favoritesOnly={false}
          onSetFavoritesOnly={() => {}}
          selectedIds={new Set(['img-1'])}
          onSetSelectedIds={() => {}}
          itemKey={(item) => item.id!}
          onToggleSelected={() => {}}
          onToggleFavorite={() => {}}
          onRequestDelete={() => {}}
          onStageVideoSources={() => {}}
          onAddToLoraDataset={onAddToLoraDataset}
          onOpenLightbox={() => {}}
          onOpenInPreview={() => {}}
          morphSourceKey={null}
          lightboxUrl={null}
          baseScopedHistoryLength={1}
          galleryFilters={{
            model: null,
            sampler: null,
            aspectRatio: null,
            orientation: null,
            mediaType: null,
            arch: null,
            parentId: null,
          }}
          onSetGalleryFilters={() => {}}
          availableModels={[]}
          availableSamplers={[]}
          availableAspectRatios={[]}
          availableOrientations={[]}
          videoParentCounts={new Map()}
        />,
    );

    const btn = screen.getByRole('button', { name: /LoRA/i });
    fireEvent.click(btn);
    expect(onAddToLoraDataset).toHaveBeenCalledTimes(1);
    expect(onAddToLoraDataset).toHaveBeenCalledWith([baseItem]);
  });
});
