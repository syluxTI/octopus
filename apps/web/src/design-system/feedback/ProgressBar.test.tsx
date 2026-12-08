import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProgressBar } from './ProgressBar';

describe('ProgressBar', () => {
  it('anuncia o percentual e desenha a barra na mesma medida', () => {
    render(<ProgressBar value={37.4} label="Envio de aula-01.mp4" showValue />);
    const bar = screen.getByRole('progressbar', { name: 'Envio de aula-01.mp4' });
    expect(bar).toHaveAttribute('aria-valuenow', '37');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(bar).toHaveAttribute('aria-valuetext', '37%');
    expect(bar.querySelector('[data-part="fill"]')).toHaveStyle({ width: '37%' });
    expect(bar.querySelector('[data-part="fill"]')).toHaveClass('bg-action');
    expect(screen.getByText('37%')).toHaveAttribute('aria-hidden', 'true');
  });

  it('mantém o valor entre 0 e 100', () => {
    const { rerender } = render(<ProgressBar value={140} label="Envio" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    rerender(<ProgressBar value={-5} label="Envio" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  });

  it('sem medida não informa valor (andamento indeterminado)', () => {
    render(<ProgressBar value={null} label="Conferindo o vídeo" showValue />);
    const bar = screen.getByRole('progressbar', { name: 'Conferindo o vídeo' });
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(bar.querySelector('[data-part="fill"]')).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it('o tom de alerta usa o laranja semântico', () => {
    render(<ProgressBar value={50} label="Envio interrompido" tone="alert" />);
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('data-tone', 'alert');
    expect(bar.querySelector('[data-part="fill"]')).toHaveClass('bg-alert');
  });
});
