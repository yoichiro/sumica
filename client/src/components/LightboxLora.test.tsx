import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Lightbox } from './Lightbox';

afterEach(() => {
  cleanup();
});

const baseProps = {
  url: '/outputs/cat.png',
  onClose: () => {},
  containerRef: { current: null },
  showInfo: false,
  onToggleInfo: () => {},
  lightboxIndex: 0,
  displayedHistory: [
    {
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
      timestamp: '2026-12-07T00:00:00.000Z',
      mediaType: 'image' as const,
    },
  ],
  onNavigate: () => {},
  selectedIds: new Set<string>(),
  isItemSelected: () => false,
  onToggleSelect: () => {},
  onToggleSelected: () => {},
  isFavorite: false,
  onToggleFavorite: () => {},
  onLoadIntoForm: () => {},
  onDownload: () => {},
  onRequestDelete: () => {},
  itemKey: (item: { id?: string }) => item.id ?? '',
  slideshowPlaying: false,
  slideshowIntervalSec: 5,
  slideshowProgress: 0,
  onToggleSlideshow: () => {},
  onChangeSlideshowInterval: () => {},
  onOpenVideoForm: () => {},
  onOpenChildVideos: () => {},
  onJumpToParentImage: () => {},
  parentImageExists: false,
  childVideoCount: 0,
} as unknown as React.ComponentProps<typeof Lightbox>;

describe('Lightbox LoRA staging button', () => {
  it('renders and triggers onAddToLoraDataset for image items', () => {
    const onAddToLoraDataset = vi.fn();
    render(
      <Lightbox
        {...baseProps}
        meta={baseProps.displayedHistory[0]}
        onAddToLoraDataset={onAddToLoraDataset}
      />,
    );

    const btn = screen.getByRole('button', { name: /LoRA/i });
    fireEvent.click(btn);
    expect(onAddToLoraDataset).toHaveBeenCalledTimes(1);
  });

  it('does not render onAddToLoraDataset button for video items', () => {
    const onAddToLoraDataset = vi.fn();
    render(
      <Lightbox
        {...baseProps}
        meta={{
          ...baseProps.displayedHistory[0],
          mediaType: 'video',
          videoUrl: '/outputs/cat.mp4',
        }}
        onAddToLoraDataset={onAddToLoraDataset}
      />,
    );

    expect(screen.queryByRole('button', { name: /LoRA/i })).toBeNull();
  });
});
