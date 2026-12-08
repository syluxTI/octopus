import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TIMELINE_FALLBACK_WIDTH, TimelineChart, type TimelineChartPoint } from './TimelineChart';
import { timelineScale } from './timeline-scale';

const part = (root: Element, name: string) => Array.from(root.querySelectorAll(`[data-part="${name}"]`));

const data: TimelineChartPoint[] = [
  { key: '2026-11-30', label: '30 de nov.', tick: '30/11', value: 1200 },
  { key: '2026-12-01', label: '1 de dez.', tick: '01/12', value: 4800 },
  { key: '2026-12-02', label: '2 de dez.', tick: '02/12', value: 0 },
  { key: '2026-12-03', label: '3 de dez.', tick: '03/12', value: 6500 },
];

/** Série longa (um ponto por dia, valores variados) para forçar o modo de linha. */
const long: TimelineChartPoint[] = Array.from({ length: 366 }, (_, index) => ({
  key: `d${index}`,
  label: `dia ${index + 1}`,
  value: (index * 37) % 500,
}));

describe('timelineScale', () => {
  it('parte do zero e termina em número redondo', () => {
    expect(timelineScale([1200, 4800, 6500])).toEqual({ min: 0, max: 8000, ticks: [0, 2000, 4000, 6000, 8000] });
    expect(timelineScale([3, 9, 28])).toEqual({ min: 0, max: 30, ticks: [0, 10, 20, 30] });
  });

  it('sem dados (tudo zero) mostra só a linha do zero', () => {
    expect(timelineScale([0, 0, 0])).toEqual({ min: 0, max: 1, ticks: [0] });
    expect(timelineScale([])).toEqual({ min: 0, max: 1, ticks: [0] });
  });

  it('contagens pequenas não ganham marcas fracionadas', () => {
    expect(timelineScale([0, 1, 2]).ticks).toEqual([0, 1, 2]);
    expect(timelineScale([1]).ticks).toEqual([0, 1]);
  });

  it('valores negativos descem abaixo do zero', () => {
    const scale = timelineScale([-12, 30, 4]);
    expect(scale.min).toBeLessThanOrEqual(-12);
    expect(scale.max).toBeGreaterThanOrEqual(30);
    expect(scale.ticks).toContain(0);
  });
});

describe('TimelineChart', () => {
  it('com espaço, desenha uma barra por ponto com valor, o eixo redondo e as datas', () => {
    const { container } = render(<TimelineChart label="Visualizações por dia" data={data} />);
    const chart = screen.getByRole('group', { name: /Visualizações por dia/ });
    expect(chart).toHaveAttribute('data-mode', 'bars');
    // o dia zerado não ganha barra: fica só a linha de base
    expect(part(container, 'bar')).toHaveLength(3);
    expect(part(container, 'y-tick').map((tick) => tick.textContent)).toEqual(['0', '2,0 mil', '4,0 mil', '6,0 mil', '8,0 mil']);
    expect(part(container, 'x-tick').map((tick) => tick.textContent)).toEqual(['30/11', '01/12', '02/12', '03/12']);
    // sem ponto padrão, a dica só aparece na interação
    expect(part(container, 'tooltip')).toHaveLength(0);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('com muitos pontos, passa a linha com área e mostra só as datas que cabem', () => {
    const { container } = render(<TimelineChart label="Um ano" data={long} />);
    expect(screen.getByRole('group', { name: /Um ano/ })).toHaveAttribute('data-mode', 'line');
    expect(part(container, 'bar')).toHaveLength(0);
    expect(part(container, 'line')).toHaveLength(1);
    expect(part(container, 'area')).toHaveLength(1);
    const ticks = part(container, 'x-tick');
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.length).toBeLessThanOrEqual(Math.floor(TIMELINE_FALLBACK_WIDTH / 58));
  });

  it('abre com o ponto padrão em destaque e a dica escura sobre ele', () => {
    const { container } = render(<TimelineChart label="g" data={data} defaultActiveKey="2026-12-01" />);
    const [tooltip] = part(container, 'tooltip');
    expect(tooltip).toHaveTextContent('4.800');
    expect(tooltip).toHaveTextContent('1 de dez.');
    expect(part(container, 'bar').filter((bar) => bar.hasAttribute('data-active'))).toHaveLength(1);
    expect(part(container, 'cursor')).toHaveLength(1);
  });

  it('a dica acompanha o ponteiro e volta ao ponto padrão quando ele sai', () => {
    const { container } = render(
      <TimelineChart label="g" data={data} defaultActiveKey="2026-12-01" formatValue={(value) => `${value} views`} />,
    );
    const [hitArea] = part(container, 'hit-area');
    // 4 pontos em ~600px de área útil: o último quarto é o dia 3
    fireEvent.pointerMove(hitArea!, { clientX: 560 });
    expect(part(container, 'tooltip')[0]).toHaveTextContent('6500 views');
    expect(part(container, 'tooltip')[0]).toHaveTextContent('3 de dez.');
    fireEvent.pointerMove(hitArea!, { clientX: 2 });
    expect(part(container, 'tooltip')[0]).toHaveTextContent('1200 views');
    fireEvent.pointerLeave(hitArea!);
    expect(part(container, 'tooltip')[0]).toHaveTextContent('4800 views');
  });

  it('as setas percorrem os pontos, o valor é anunciado e Esc solta', async () => {
    const user = userEvent.setup();
    const { container } = render(<TimelineChart label="Visualizações por dia" data={data} />);
    const chart = screen.getByRole('group', { name: /Visualizações por dia/ });
    await user.tab();
    expect(chart).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(part(container, 'tooltip')[0]).toHaveTextContent('6.500');
    await user.keyboard('{ArrowLeft}');
    expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent('2 de dez.: 0');
    await user.keyboard('{Home}');
    expect(part(container, 'tooltip')[0]).toHaveTextContent('30 de nov.');
    await user.keyboard('{ArrowLeft}');
    expect(part(container, 'tooltip')[0]).toHaveTextContent('30 de nov.');
    await user.keyboard('{End}');
    expect(part(container, 'tooltip')[0]).toHaveTextContent('3 de dez.');
    await user.keyboard('{Escape}');
    expect(part(container, 'tooltip')).toHaveLength(0);
  });

  it('no modo de linha marca o ponto ativo', async () => {
    const user = userEvent.setup();
    const { container } = render(<TimelineChart label="Um ano" data={long} />);
    await user.tab();
    await user.keyboard('{ArrowRight}');
    expect(part(container, 'marker')).toHaveLength(1);
    expect(part(container, 'tooltip')[0]).toHaveTextContent('dia 1');
  });

  it('valores negativos viram barras abaixo da linha do zero', () => {
    const { container } = render(
      <TimelineChart
        label="Seguidores"
        data={[
          { key: 'a', label: 'a', value: 12 },
          { key: 'b', label: 'b', value: -5 },
        ]}
      />,
    );
    expect(part(container, 'bar')).toHaveLength(2);
    expect(part(container, 'y-tick').map((tick) => tick.textContent)).toContain('0');
    expect(part(container, 'y-tick')[0]?.textContent).toMatch(/^−/);
  });

  it('oferece os mesmos dados em tabela para leitores de tela', () => {
    render(<TimelineChart label="Visualizações por dia" data={data} />);
    const table = screen.getByRole('table', { name: 'Visualizações por dia' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByRole('rowheader', { name: '1 de dez.' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '4.800' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /Visualizações por dia/ })).toHaveAttribute('aria-describedby', table.id);
  });

  it('sem pontos não quebra', () => {
    const { container } = render(<TimelineChart label="Vazio" data={[]} />);
    expect(part(container, 'bar')).toHaveLength(0);
    expect(screen.getByRole('table', { name: 'Vazio' })).toBeInTheDocument();
  });
});
