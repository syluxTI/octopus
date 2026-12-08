import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ArcGauge } from './ArcGauge';
import { findPeaks, smoothPath } from './chart-utils';
import { DotMatrix } from './DotMatrix';
import { DotScale } from './DotScale';
import { HistoryBars } from './HistoryBars';
import { MiniBars } from './MiniBars';
import { PeakCurve } from './PeakCurve';

const part = (root: Element, name: string) => Array.from(root.querySelectorAll(`[data-part="${name}"]`));

/** Todo micrográfico é uma imagem com texto alternativo, sem eixos nem rótulos. */
function expectAccessibleChart(label: string): SVGElement {
  const chart = screen.getByRole('img', { name: label }) as unknown as SVGElement;
  expect(chart.tagName.toLowerCase()).toBe('svg');
  expect(chart.querySelector('title')).toHaveTextContent(label);
  expect(chart.querySelector('text')).toBeNull();
  return chart;
}

describe('ArcGauge', () => {
  it('desenha o arco fino (1.5px), o segmento ativo espesso (4px) e o ponteiro', () => {
    render(<ArcGauge value={72} label="Pontuação: 72 de 100" />);
    const chart = expectAccessibleChart('Pontuação: 72 de 100');
    const [track] = part(chart, 'track');
    const [active] = part(chart, 'active');
    const [needle] = part(chart, 'needle');
    expect(track).toHaveAttribute('stroke-width', '1.5');
    expect(active).toHaveAttribute('stroke-width', '4');
    expect(needle).toHaveAttribute('stroke-width', '1.5');
    // o ponteiro parte do centro do semicírculo
    expect(needle).toHaveAttribute('x1', '60');
    expect(needle).toHaveAttribute('y1', '60');
  });

  it('o ponteiro acompanha o valor: esquerda no mínimo, topo no meio, direita no máximo', () => {
    const tip = (value: number) => {
      const { container, unmount } = render(<ArcGauge value={value} label="g" />);
      const needle = part(container, 'needle')[0]!;
      const point = { x: Number(needle.getAttribute('x2')), y: Number(needle.getAttribute('y2')) };
      unmount();
      return point;
    };
    expect(tip(0)).toEqual({ x: 16, y: 60 });
    expect(tip(50)).toEqual({ x: 60, y: 16 });
    expect(tip(100)).toEqual({ x: 104, y: 60 });
    // fora da escala fica preso nos limites
    expect(tip(-20)).toEqual(tip(0));
    expect(tip(250)).toEqual(tip(100));
  });

  it('sem progresso não desenha segmento ativo; a variante band destaca só a faixa do valor', () => {
    const { container, rerender } = render(<ArcGauge value={0} label="g" />);
    expect(part(container, 'active')).toHaveLength(0);
    rerender(<ArcGauge value={0} variant="band" label="g" />);
    expect(part(container, 'active')).toHaveLength(1);
    const first = part(container, 'active')[0]!.getAttribute('d');
    rerender(<ArcGauge value={90} variant="band" label="g" />);
    expect(part(container, 'active')[0]!.getAttribute('d')).not.toBe(first);
  });

  it('respeita min e max próprios e o tamanho pedido', () => {
    const { container } = render(<ArcGauge value={15} min={10} max={20} size={240} label="g" />);
    const needle = part(container, 'needle')[0]!;
    expect(needle).toHaveAttribute('x2', '60');
    expect(container.querySelector('svg')).toHaveAttribute('width', '240');
    expect(container.querySelector('svg')).toHaveAttribute('height', '132');
  });
});

describe('DotScale', () => {
  it('liga 5 nós por uma linha e marca só o nó ativo', () => {
    render(<DotScale active={3} label="Faixa 4 de 5" />);
    const chart = expectAccessibleChart('Faixa 4 de 5');
    const nodes = part(chart, 'node');
    expect(nodes).toHaveLength(5);
    expect(chart.querySelectorAll('line')).toHaveLength(1);
    expect(nodes.map((node) => node.hasAttribute('data-active'))).toEqual([false, false, false, true, false]);
    expect(nodes[3]).toHaveAttribute('fill-opacity', '1');
    expect(Number(nodes[3]!.getAttribute('r'))).toBeGreaterThan(Number(nodes[0]!.getAttribute('r')));
  });

  it('com pesos, o tamanho de cada nó acompanha o valor', () => {
    const { container } = render(<DotScale active={1} values={[1, 5, 10, 2, 0]} label="g" />);
    const radii = part(container, 'node').map((node) => Number(node.getAttribute('r')));
    expect(radii[2]).toBe(Math.max(...radii));
    expect(radii[4]).toBe(Math.min(...radii));
  });

  it('prende o índice ativo entre 0 e 4', () => {
    const { container, rerender } = render(<DotScale active={12} label="g" />);
    expect(part(container, 'node')[4]).toHaveAttribute('data-active');
    rerender(<DotScale active={-3} label="g" />);
    expect(part(container, 'node')[0]).toHaveAttribute('data-active');
  });
});

describe('MiniBars', () => {
  it('desenha barras de 2.5px com pontas arredondadas', () => {
    render(<MiniBars values={[3, 5, 2, 8, 6, 9, 4]} label="Publicações nos últimos 7 dias" />);
    const chart = expectAccessibleChart('Publicações nos últimos 7 dias');
    const bars = part(chart, 'bar');
    expect(bars).toHaveLength(7);
    for (const bar of bars) {
      expect(bar).toHaveAttribute('stroke-width', '2.5');
      expect(bar).toHaveAttribute('stroke-linecap', 'round');
    }
  });

  it('mostra sempre de 6 a 8 barras: completa com zero ou fica com as 8 mais recentes', () => {
    const { container, rerender } = render(<MiniBars values={[4, 2]} label="g" />);
    expect(part(container, 'bar')).toHaveLength(6);
    rerender(<MiniBars values={[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]} label="g" />);
    expect(part(container, 'bar')).toHaveLength(8);
    rerender(<MiniBars values={[]} label="g" />);
    expect(part(container, 'bar')).toHaveLength(6);
  });

  it('a barra mais alta é a do maior valor e o destaque escurece as outras', () => {
    const { container, rerender } = render(<MiniBars values={[1, 2, 9, 3, 4, 5]} highlight="max" label="g" />);
    const tops = () => part(container, 'bar').map((bar) => Number(bar.getAttribute('y2')));
    expect(tops().indexOf(Math.min(...tops()))).toBe(2);
    const opacity = () => part(container, 'bar').map((bar) => bar.getAttribute('stroke-opacity'));
    expect(opacity()).toEqual(['0.4', '0.4', '1', '0.4', '0.4', '0.4']);
    rerender(<MiniBars values={[1, 2, 9, 3, 4, 5]} highlight="last" label="g" />);
    expect(opacity()).toEqual(['0.4', '0.4', '0.4', '0.4', '0.4', '1']);
  });
});

describe('PeakCurve', () => {
  it('desenha uma curva contínua suavizada com marcadores nos picos', () => {
    render(<PeakCurve values={[2, 6, 3, 9, 4, 5, 1]} label="Visualizações por dia" />);
    const chart = expectAccessibleChart('Visualizações por dia');
    const [curve] = part(chart, 'curve');
    expect(curve!.getAttribute('d')).toMatch(/^M[\d. ]+( C[\d. -]+){6}$/);
    // traço sem preenchimento (o fill vem do <svg>)
    expect(chart).toHaveAttribute('fill', 'none');
    expect(curve).toHaveAttribute('stroke-linecap', 'round');
    expect(part(chart, 'peak')).toHaveLength(2);
  });

  it('marca a quantidade de picos pedida e nenhum em série constante', () => {
    const { container, rerender } = render(<PeakCurve values={[1, 5, 1, 7, 1, 9, 1]} peaks={3} label="g" />);
    expect(part(container, 'peak')).toHaveLength(3);
    rerender(<PeakCurve values={[4, 4, 4, 4]} label="g" />);
    expect(part(container, 'peak')).toHaveLength(0);
    expect(part(container, 'curve')).toHaveLength(1);
  });

  it('utilidades: picos do maior para o menor, em ordem cronológica; curva passa pelos pontos', () => {
    expect(findPeaks([1, 5, 1, 9, 1, 7, 1], 2)).toEqual([3, 5]);
    expect(findPeaks([3, 2, 1], 2)).toEqual([0]);
    expect(findPeaks([5], 2)).toEqual([]);
    expect(smoothPath([])).toBe('');
    expect(smoothPath([{ x: 1, y: 2 }])).toBe('M1 2');
    expect(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }])).toMatch(/^M0 0 C.* 10 10$/);
  });
});

describe('DotMatrix', () => {
  it('monta uma grade de 2 linhas com pontos ativos e inativos', () => {
    render(<DotMatrix active={5} total={12} label="5 de 12 perfis conectados" />);
    const chart = expectAccessibleChart('5 de 12 perfis conectados');
    const dots = part(chart, 'dot');
    expect(dots).toHaveLength(12);
    expect(new Set(dots.map((dot) => dot.getAttribute('cy'))).size).toBe(2);
    expect(dots.filter((dot) => dot.hasAttribute('data-active'))).toHaveLength(5);
    expect(dots[0]).toHaveAttribute('fill-opacity', '1');
    expect(dots[11]).toHaveAttribute('fill-opacity', '0.25');
  });

  it('total ímpar fecha a segunda linha; ativos nunca passam do total', () => {
    const { container, rerender } = render(<DotMatrix active={99} total={7} label="g" />);
    expect(part(container, 'dot')).toHaveLength(8);
    expect(container.querySelectorAll('[data-active]')).toHaveLength(8);
    rerender(<DotMatrix active={-2} total={7} label="g" />);
    expect(container.querySelectorAll('[data-active]')).toHaveLength(0);
  });
});

describe('HistoryBars', () => {
  const data = [
    { key: '2026-11-30', label: '30 de nov.', value: 1200 },
    { key: '2026-12-01', label: '1 de dez.', value: 4800 },
    { key: '2026-12-02', label: '2 de dez.', value: 6500 },
  ];

  it('abre com a última barra em destaque e a dica escura sobre ela', () => {
    const { container } = render(<HistoryBars label="Visualizações por dia" data={data} />);
    const bars = part(container, 'bar');
    expect(bars).toHaveLength(3);
    expect(bars[2]).toHaveAttribute('data-active');
    const [tooltip] = part(container, 'tooltip');
    expect(tooltip).toHaveTextContent('6.500');
    expect(tooltip).toHaveTextContent('2 de dez.');
  });

  it('as setas percorrem as barras e o valor é anunciado', async () => {
    const user = userEvent.setup();
    const { container } = render(<HistoryBars label="Visualizações por dia" data={data} />);
    const chart = screen.getByRole('group', { name: /Visualizações por dia/ });
    await user.tab();
    expect(chart).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(part(container, 'tooltip')[0]).toHaveTextContent('4.800');
    expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent('1 de dez.: 4.800');
    await user.keyboard('{Home}');
    expect(part(container, 'bar')[0]).toHaveAttribute('data-active');
    await user.keyboard('{ArrowLeft}');
    expect(part(container, 'bar')[0]).toHaveAttribute('data-active');
    await user.keyboard('{End}');
    expect(part(container, 'bar')[2]).toHaveAttribute('data-active');
  });

  it('passar o mouse sobre uma barra move a dica', () => {
    const { container } = render(<HistoryBars label="g" data={data} formatValue={(value) => `${value} views`} />);
    fireEvent.pointerEnter(part(container, 'bar')[0]!);
    expect(part(container, 'tooltip')).toHaveLength(1);
    expect(part(container, 'tooltip')[0]).toHaveTextContent('1200 views');
  });

  it('oferece os mesmos dados em tabela para leitores de tela', () => {
    render(<HistoryBars label="Visualizações por dia" data={data} defaultActiveKey="2026-11-30" />);
    const table = screen.getByRole('table', { name: 'Visualizações por dia' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByRole('rowheader', { name: '1 de dez.' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '4.800' })).toBeInTheDocument();
  });
});
