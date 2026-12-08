import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import ShowcasePage from './ShowcasePage';

describe('vitrine /design-system', () => {
  it('mostra todas as seções do design system', () => {
    renderWithProviders(<ShowcasePage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Design system' })).toBeInTheDocument();
    for (const title of [
      'Composição de referência',
      'Cores',
      'Tipografia',
      'Geometria e superfícies',
      'Cartão de indicador',
      'Micrográficos',
      'Navegação em pílulas',
      'Ações',
      'Formulários',
      'Retorno e dados',
      'Formatação',
    ]) {
      expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    }
  });

  it('reproduz a Figura 1: número principal com medidor, grade com um só destaque e zona escura', () => {
    renderWithProviders(<ShowcasePage />);
    const composition = screen.getByRole('heading', { level: 2, name: 'Composição de referência' }).closest('section')!;
    const scope = within(composition);

    // zona superior: pontuação geral + medidor em arco
    expect(composition.querySelector('.display-score')).toHaveTextContent('137');
    expect(scope.getAllByRole('img').some((img) => img.querySelector('[data-part="needle"]'))).toBe(true);

    // grade 3×2 com um único cartão em destaque
    const grids = scope.getAllByRole('list').filter((list) => within(list).queryAllByRole('article').length === 6);
    expect(grids).toHaveLength(1);
    const cards = within(grids[0]!).getAllByRole('article');
    expect(cards.filter((card) => card.hasAttribute('data-featured'))).toHaveLength(1);
    expect(cards.filter((card) => card.hasAttribute('data-alert')).length).toBeGreaterThan(0);

    // zona inferior escura com o gráfico histórico e o carrossel
    const dark = composition.querySelector('[data-surface="dark"]')!;
    expect(dark).toHaveClass('rounded-t-zone');
    expect(within(dark as HTMLElement).getByRole('group', { name: /Use as setas/ })).toBeInTheDocument();
    expect(dark.querySelector('[data-part="tooltip"]')).toBeInTheDocument();
    expect(within(dark as HTMLElement).getByRole('button', { name: 'Próximos' })).toBeInTheDocument();
  });

  it('mostra os cinco micrográficos com texto alternativo', () => {
    renderWithProviders(<ShowcasePage />);
    const section = screen.getByRole('heading', { level: 2, name: 'Micrográficos' }).closest('section')!;
    for (const partName of ['needle', 'node', 'bar', 'curve', 'dot']) {
      const chart = section.querySelector(`svg:has([data-part="${partName}"])`);
      expect(chart).toHaveAttribute('role', 'img');
      expect(chart).toHaveAccessibleName();
    }
  });

  it('mostra o selo das quatro redes, com o nome acessível e a variação que pede atenção', () => {
    renderWithProviders(<ShowcasePage />);
    const section = screen.getByRole('heading', { level: 2, name: 'Retorno e dados' }).closest('section')!;
    for (const network of ['FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'YOUTUBE']) {
      expect(section.querySelector(`[data-network="${network}"]`)).toBeInTheDocument();
    }
    expect(within(section).getByRole('img', { name: 'Instagram' })).toBeInTheDocument();
    expect(within(section).getByRole('img', { name: 'Facebook (requer atenção)' })).toHaveAttribute('data-alert');
  });

  it('os exemplos funcionam de verdade: abrir e fechar o diálogo de confirmação', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ShowcasePage />);
    await user.click(screen.getByRole('button', { name: 'Abrir confirmação' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Bloquear usuário?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
