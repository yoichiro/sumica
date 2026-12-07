import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AppHeader, type HealthStatus } from './AppHeader';
import { t } from '../i18n';

describe('AppHeader', () => {
  const baseProps = {
    user: null,
    cloudActive: false,
    healthChecking: false,
    onSignInError: () => {},
    notificationsEnabled: false,
    onToggleNotifications: () => {},
  };

  it('renders LoRA Trainer disconnected when health.loraTrainer is absent', () => {
    const health: HealthStatus = {
      lmStudio: { connected: true, model: null, error: null },
      stableDiffusion: { connected: true, error: null },
      comfyui: { connected: true, error: null },
    };

    render(<AppHeader {...baseProps} health={health} />);
    expect(screen.getByText(t.header.serviceDisconnected('LoRA Trainer'))).toBeInTheDocument();
    expect(screen.queryByText(t.header.serviceConnected('LoRA Trainer'))).not.toBeInTheDocument();
  });

  it('renders LoRA Trainer disconnected when health.loraTrainer.connected is false', () => {
    const health: HealthStatus = {
      lmStudio: { connected: true, model: null, error: null },
      stableDiffusion: { connected: true, error: null },
      comfyui: { connected: true, error: null },
      loraTrainer: { connected: false, error: 'offline' },
    };

    render(<AppHeader {...baseProps} health={health} />);
    expect(screen.getByText(t.header.serviceDisconnected('LoRA Trainer'))).toBeInTheDocument();
    expect(screen.queryByText(t.header.serviceConnected('LoRA Trainer'))).not.toBeInTheDocument();
  });

  it('renders LoRA Trainer connected when health.loraTrainer.connected is true', () => {
    const health: HealthStatus = {
      lmStudio: { connected: true, model: null, error: null },
      stableDiffusion: { connected: true, error: null },
      comfyui: { connected: true, error: null },
      loraTrainer: { connected: true, busy: false, error: null },
    };

    render(<AppHeader {...baseProps} health={health} />);
    expect(screen.getByText(t.header.serviceConnected('LoRA Trainer'))).toBeInTheDocument();
    expect(screen.queryByText(t.header.serviceDisconnected('LoRA Trainer'))).not.toBeInTheDocument();
  });

  it('renders LoRA Trainer checking when healthChecking is true and health is null', () => {
    render(<AppHeader {...baseProps} health={null} healthChecking={true} />);
    expect(screen.getByText(t.header.serviceChecking('LoRA Trainer'))).toBeInTheDocument();
  });
});
