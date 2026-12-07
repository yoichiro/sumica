import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AppHeader, type HealthStatus } from './AppHeader';

describe('AppHeader', () => {
  const baseProps = {
    user: null,
    cloudActive: false,
    healthChecking: false,
    onSignInError: () => {},
    notificationsEnabled: false,
    onToggleNotifications: () => {},
  };

  it('renders LoRA Trainer disconnected when health.loraTrainer is absent or false', () => {
    const health: HealthStatus = {
      lmStudio: { connected: true, model: null, error: null },
      stableDiffusion: { connected: true, error: null },
      comfyui: { connected: true, error: null },
    };

    render(<AppHeader {...baseProps} health={health} />);
    expect(screen.getByText(/LoRA Trainer/)).toBeInTheDocument();
  });

  it('renders LoRA Trainer connected when health.loraTrainer.connected is true', () => {
    const health: HealthStatus = {
      lmStudio: { connected: true, model: null, error: null },
      stableDiffusion: { connected: true, error: null },
      comfyui: { connected: true, error: null },
      loraTrainer: { connected: true, busy: false, error: null },
    };

    render(<AppHeader {...baseProps} health={health} />);
    expect(screen.getByText(/LoRA Trainer/)).toBeInTheDocument();
  });
});
