import { NETWORK_LABELS, NETWORKS } from '@octopus/shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NetworkBadge } from './NetworkBadge';

describe('NetworkBadge', () => {
  it('identifica cada rede por um monograma, com o nome da rede como texto acessível', () => {
    render(
      <>
        {NETWORKS.map((network) => (
          <NetworkBadge key={network} network={network} />
        ))}
      </>,
    );
    const badges = screen.getAllByRole('img');
    expect(badges.map((badge) => badge.getAttribute('aria-label'))).toEqual(['Facebook', 'Instagram', 'TikTok', 'YouTube']);
    expect(badges.map((badge) => badge.textContent)).toEqual(['Fb', 'Ig', 'Tk', 'Yt']);
    for (const network of NETWORKS) {
      expect(screen.getByRole('img', { name: NETWORK_LABELS[network] })).toHaveAttribute('data-network', network);
    }
  });

  it('é um círculo de 36px com borda fina (md) ou de 28px (sm)', () => {
    render(
      <>
        <NetworkBadge network="INSTAGRAM" />
        <NetworkBadge network="TIKTOK" size="sm" />
      </>,
    );
    expect(screen.getByRole('img', { name: 'Instagram' })).toHaveClass('size-circle', 'rounded-pill', 'border', 'border-line');
    expect(screen.getByRole('img', { name: 'TikTok' })).toHaveClass('size-pill-xs', 'rounded-pill');
  });

  it('com showLabel mostra o nome ao lado e o círculo vira decorativo (sem leitura duplicada)', () => {
    const { container } = render(<NetworkBadge network="YOUTUBE" showLabel />);
    expect(screen.getByText('YouTube')).toBeVisible();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent('Yt');
    expect(container.firstElementChild).toHaveAttribute('data-network', 'YOUTUBE');
  });

  it('alerta: triângulo laranja sobre o selo e "requer atenção" para leitores de tela', () => {
    const { container, rerender } = render(<NetworkBadge network="FACEBOOK" alert />);
    const badge = screen.getByRole('img', { name: 'Facebook (requer atenção)' });
    expect(badge).toHaveAttribute('data-alert', 'true');
    expect(badge.querySelector('[data-part="alert"]')).toHaveClass('text-alert');

    rerender(<NetworkBadge network="FACEBOOK" alert showLabel />);
    expect(container.firstElementChild).toHaveTextContent('Facebook (requer atenção)');
    expect(container.querySelector('[data-part="alert"]')).toBeInTheDocument();
  });

  it('sem alerta não usa a cor de alerta nem cores de marca: só tokens', () => {
    const { container } = render(
      <>
        {NETWORKS.map((network) => (
          <NetworkBadge key={network} network={network} showLabel />
        ))}
      </>,
    );
    expect(container.querySelector('[data-part="alert"]')).toBeNull();
    expect(container.innerHTML).not.toMatch(/alert/);
    // nenhuma cor escrita à mão (hexadecimal, rgb ou estilo embutido)
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|style=/i);
  });

  it('aceita classes extras no elemento raiz', () => {
    const { container } = render(<NetworkBadge network="TIKTOK" className="opacity-45" />);
    expect(container.firstElementChild).toHaveClass('opacity-45');
  });
});
