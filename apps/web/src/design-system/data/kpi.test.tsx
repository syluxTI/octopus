import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Heart } from 'lucide-react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { MiniBars } from '../charts/MiniBars';
import { splitCompact, splitNumber, splitPercent } from '../utils/format';
import { KpiCard } from './KpiCard';
import { KpiGrid, type KpiGridItem } from './KpiGrid';
import { KpiValue } from './KpiValue';

const part = (root: Element, name: string) => root.querySelector(`[data-part="${name}"]`);

describe('KpiValue', () => {
  it('separa o inteiro (grande) da fração (pequena, secundária) e lê o valor inteiro de uma vez', () => {
    const { container } = render(<KpiValue value={splitCompact(137_036)} />);
    expect(part(container, 'integer')).toHaveTextContent('137');
    expect(part(container, 'integer')).toHaveClass('kpi-integer');
    expect(part(container, 'fraction')).toHaveTextContent(',0 mil');
    expect(part(container, 'fraction')).toHaveClass('kpi-fraction', 'text-fg-secondary');
    // a parte visual fica fora da leitura; o texto completo vai em um trecho só
    expect(part(container, 'integer')!.parentElement).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.sr-only')?.textContent.replace(/\u00a0/g, ' ')).toBe('137,0 mil');
  });

  it('percentual, prefixo e tamanho de destaque', () => {
    const { container, rerender } = render(<KpiValue value={splitPercent(9)} />);
    expect(part(container, 'integer')).toHaveTextContent('9');
    expect(part(container, 'fraction')).toHaveTextContent('%');
    rerender(<KpiValue size="display" value={{ prefix: 'R$', integer: '1.250', fraction: ',00' }} />);
    expect(part(container, 'prefix')).toHaveTextContent('R$');
    expect(part(container, 'integer')).toHaveClass('display-score');
  });

  it('número sem fração não cria o trecho pequeno', () => {
    const { container } = render(<KpiValue value={splitNumber(1286)} />);
    expect(part(container, 'integer')).toHaveTextContent('1.286');
    expect(part(container, 'fraction')).toBeNull();
  });
});

describe('KpiCard', () => {
  const base = { icon: <Heart />, label: 'Engajamentos', value: splitCompact(9_400) };

  it('segue a anatomia do guia: ícone circular, rótulo e número na base', () => {
    render(<KpiCard {...base} hint="+8% no mês" />);
    const card = screen.getByRole('article', { name: 'Engajamentos' });
    expect(part(card, 'icon')).toHaveClass('size-circle', 'rounded-pill', 'border');
    expect(part(card, 'icon')!.querySelector('svg')).toBeInTheDocument();
    expect(within(card).getByRole('heading', { name: 'Engajamentos' })).toHaveClass('card-label');
    expect(within(card).getByText('+8% no mês')).toHaveClass('micro-meta');
    expect(part(card, 'integer')).toHaveTextContent('9');
    expect(part(card, 'fraction')).toHaveTextContent(',4 mil');
    expect(card).toHaveAttribute('data-surface', 'card');
    expect(card).not.toHaveAttribute('data-featured');
    expect(card).not.toHaveAttribute('data-alert');
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    expect(part(card, 'chart')).toBeNull();
  });

  it('destaque: superfície em gradiente com texto claro', () => {
    render(<KpiCard {...base} featured />);
    const card = screen.getByRole('article', { name: 'Engajamentos' });
    expect(card).toHaveAttribute('data-featured', 'true');
    expect(card).toHaveAttribute('data-surface', 'featured');
    expect(card).toHaveClass('surface-featured');
  });

  it('variação glass para grades sobre o fundo atmosférico', () => {
    render(<KpiCard {...base} tone="glass" />);
    expect(screen.getByRole('article')).toHaveAttribute('data-surface', 'glass');
  });

  it('alerta com motivo: triângulo sobre o ícone e o texto do motivo', () => {
    render(<KpiCard {...base} alert="1 conexão expirada" />);
    const card = screen.getByRole('article');
    expect(card).toHaveAttribute('data-alert', 'true');
    expect(part(part(card, 'icon')!, 'alert')).toHaveClass('text-alert');
    expect(within(card).getByText('1 conexão expirada')).toBeInTheDocument();
    expect(within(card).getByText('Atenção:')).toHaveClass('sr-only');
  });

  it('alerta sem motivo ainda avisa leitores de tela', () => {
    render(<KpiCard {...base} alert />);
    expect(screen.getByText('Requer atenção')).toHaveClass('sr-only');
  });

  it('ação como botão circular com nome acessível', async () => {
    const onClick = vi.fn();
    render(<KpiCard {...base} action={{ label: 'Ver engajamentos', onClick }} />);
    const button = screen.getByRole('button', { name: 'Ver engajamentos' });
    expect(button).toHaveClass('size-circle');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('ação com rota vira link', () => {
    render(
      <MemoryRouter>
        <KpiCard {...base} action={{ label: 'Abrir a Biblioteca', to: '/biblioteca' }} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Abrir a Biblioteca' })).toHaveAttribute('href', '/biblioteca');
  });

  it('micrográfico fica no rodapé, ao lado do número', () => {
    render(<KpiCard {...base} chart={<MiniBars values={[1, 2, 3, 4, 5, 6]} label="Últimos 6 dias" />} />);
    const card = screen.getByRole('article');
    const chart = part(card, 'chart')!;
    expect(within(chart as HTMLElement).getByRole('img', { name: 'Últimos 6 dias' })).toBeInTheDocument();
    expect(chart.parentElement).toContainElement(part(card, 'integer') as HTMLElement);
  });

  it('métrica indisponível mostra o texto no lugar do número (nunca zero inventado)', () => {
    const { rerender } = render(<KpiCard {...base} value={null} />);
    expect(screen.getByText('Não disponível')).toBeInTheDocument();
    expect(part(screen.getByRole('article'), 'integer')).toBeNull();
    rerender(<KpiCard {...base} value={null} emptyText="A rede não informa" />);
    expect(screen.getByText('A rede não informa')).toBeInTheDocument();
  });

  it('carregando: esqueleto no lugar do número e do gráfico', () => {
    render(<KpiCard {...base} loading chart={<MiniBars values={[1]} label="g" />} />);
    const card = screen.getByRole('article');
    expect(card).toHaveAttribute('aria-busy', 'true');
    expect(within(card).getByTestId('skeleton')).toBeInTheDocument();
    expect(part(card, 'integer')).toBeNull();
    expect(part(card, 'chart')).toBeNull();
  });
});

describe('KpiGrid', () => {
  const items: KpiGridItem[] = ['Instagram', 'TikTok', 'Facebook', 'YouTube', 'YouTube Shorts', 'Publicações'].map(
    (label, index) => ({ id: label.toLowerCase(), icon: <Heart />, label, value: splitNumber(index * 10) }),
  );

  it('lista os seis cartões na ordem recebida', () => {
    render(<KpiGrid label="Resultados por rede" items={items} />);
    const grid = screen.getByRole('list', { name: 'Resultados por rede' });
    expect(within(grid).getAllByRole('listitem')).toHaveLength(6);
    expect(within(grid).getAllByRole('article').map((card) => card.getAttribute('aria-labelledby'))).toHaveLength(6);
    expect(within(grid).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(items.map((item) => item.label));
  });

  it('garante um único cartão em destaque', () => {
    const { rerender } = render(<KpiGrid label="Redes" items={items} featuredId="tiktok" />);
    const featured = () => screen.getAllByRole('article').filter((card) => card.hasAttribute('data-featured'));
    expect(featured()).toHaveLength(1);
    expect(featured()[0]).toHaveAccessibleName('TikTok');
    rerender(<KpiGrid label="Redes" items={items} featuredId="youtube" />);
    expect(featured()).toHaveLength(1);
    expect(featured()[0]).toHaveAccessibleName('YouTube');
    rerender(<KpiGrid label="Redes" items={items} />);
    expect(featured()).toHaveLength(0);
    rerender(<KpiGrid label="Redes" items={items} featuredId="não-existe" />);
    expect(featured()).toHaveLength(0);
  });

  it('3 colunas no desktop, 2 e depois 1 conforme a largura do próprio contêiner', () => {
    const { rerender } = render(<KpiGrid label="Redes" items={items} />);
    const grid = () => screen.getByRole('list');
    expect(grid().parentElement).toHaveClass('@container');
    expect(grid()).toHaveClass('grid-cols-1', '@min-[20rem]:grid-cols-2', '@min-[40rem]:grid-cols-3');
    rerender(<KpiGrid label="Redes" items={items} columns={2} />);
    expect(grid()).not.toHaveClass('@min-[40rem]:grid-cols-3');
  });
});
