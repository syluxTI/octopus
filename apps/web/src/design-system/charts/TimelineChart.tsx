import { useCallback, useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '../utils/cn';
import { formatCompact, formatNumber } from '../utils/format';
import { clamp, round } from './chart-utils';
import { timelineScale } from './timeline-scale';

export interface TimelineChartPoint {
  /** Identificador único (ex.: o dia "2026-12-02"). */
  key: string;
  /** Rótulo completo, lido na dica e na tabela (ex.: "2 de dez."). */
  label: string;
  /** Rótulo curto do eixo horizontal (ex.: "02/12"). Padrão: `label`. */
  tick?: string;
  value: number;
}

export interface TimelineChartProps {
  /** Nome do gráfico (ex.: "Visualizações por dia"). É a legenda da tabela alternativa. */
  label: string;
  /** Pontos em ordem cronológica, sem buracos (dia sem dado = zero). */
  data: readonly TimelineChartPoint[];
  /** Formata o valor na dica e na tabela (padrão: número pt-BR). */
  formatValue?: (value: number) => string;
  /** Formata os rótulos do eixo vertical (padrão: número abreviado). */
  formatAxis?: (value: number) => string;
  /**
   * Ponto em destaque ao abrir e quando o ponteiro sai do gráfico (ex.: hoje). Sem ele, a dica só aparece
   * durante a interação.
   */
  defaultActiveKey?: string | undefined;
  /** Altura em px (padrão 240). A largura acompanha o contêiner. */
  height?: number;
  className?: string;
}

/** Largura usada enquanto o contêiner não foi medido (e em ambientes sem layout, como os testes). */
export const TIMELINE_FALLBACK_WIDTH = 640;
/** Abaixo desta largura por ponto as barras ficariam finas demais: o gráfico passa a linha com área. */
export const TIMELINE_MIN_BAR_SLOT = 6;

const PAD_TOP = 50;
const PAD_BOTTOM = 24;
const PAD_RIGHT = 6;
const MAX_BAR = 24;
/** Largura média estimada de um caractere dos rótulos do eixo (micro-meta, 11–12px). */
const TICK_CHAR_WIDTH = 6.4;

/** Barra com a ponta do dado arredondada e a base reta, encostada na linha do zero. */
function barPath(x: number, width: number, base: number, tip: number): string {
  const radius = Math.min(4, width / 2, Math.abs(base - tip));
  const direction = tip < base ? 1 : -1;
  const left = round(x - width / 2);
  const right = round(x + width / 2);
  const shoulder = round(tip + direction * radius);
  return (
    `M${left} ${round(base)} V${shoulder} Q${left} ${round(tip)} ${round(left + radius)} ${round(tip)} ` +
    `H${round(right - radius)} Q${right} ${round(tip)} ${right} ${shoulder} V${round(base)} Z`
  );
}

/**
 * Gráfico de evolução no tempo (guia §6: gráfico histórico da zona escura, com dica flutuante escura), para
 * qualquer tamanho de período: com espaço, uma barra por ponto; com muitos pontos, linha com área. Tem eixo
 * vertical em números redondos, datas no eixo horizontal e aceita valores negativos (descem da linha do zero).
 * Usa a cor do texto da superfície, então funciona na zona clara e na escura.
 *
 * Mouse ou toque: a dica acompanha o ponto mais próximo do ponteiro. Teclado: o gráfico recebe foco e as
 * setas percorrem os pontos (Home/End vão às pontas; Esc solta). Leitores de tela recebem os mesmos dados em
 * uma tabela e o ponto ativo é anunciado.
 */
export function TimelineChart({
  label,
  data,
  formatValue = formatNumber,
  formatAxis = formatCompact,
  defaultActiveKey,
  height = 240,
  className,
}: TimelineChartProps) {
  const tableId = useId();
  const [width, setWidth] = useState<number | null>(null);
  const [pickedKey, setPickedKey] = useState<string | null>(null);

  // Mede a largura do contêiner (e acompanha as mudanças). Sem layout (testes), vale a largura de reserva.
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return undefined;
    const apply = () => setWidth(element.clientWidth > 0 ? element.clientWidth : TIMELINE_FALLBACK_WIDTH);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const count = data.length;
  const pickedIndex = pickedKey === null ? -1 : data.findIndex((point) => point.key === pickedKey);
  const defaultIndex = defaultActiveKey ? data.findIndex((point) => point.key === defaultActiveKey) : -1;
  const activeIndex = pickedIndex >= 0 ? pickedIndex : defaultIndex;
  const active = activeIndex >= 0 ? data[activeIndex] : undefined;

  const scale = timelineScale(data.map((point) => point.value));
  const axisLabels = scale.ticks.map((tick) => formatAxis(tick));
  const padLeft = Math.max(28, Math.max(0, ...axisLabels.map((text) => text.length)) * 6.5 + 10);
  const chartWidth = width ?? TIMELINE_FALLBACK_WIDTH;
  const plotWidth = Math.max(40, chartWidth - padLeft - PAD_RIGHT);
  const plotHeight = Math.max(40, height - PAD_TOP - PAD_BOTTOM);
  const slot = count > 0 ? plotWidth / count : plotWidth;
  const mode: 'bars' | 'line' = slot >= TIMELINE_MIN_BAR_SLOT ? 'bars' : 'line';
  const xOf = (index: number) => padLeft + slot * (index + 0.5);
  const yOf = (value: number) => PAD_TOP + ((scale.max - value) / (scale.max - scale.min)) * plotHeight;
  const baseline = yOf(0);
  const barWidth = Math.min(MAX_BAR, Math.max(2, Math.min(slot * 0.62, slot - 2)));

  // Rótulos de data: só os que cabem, a partir do primeiro ponto, sem encostar um no outro.
  const tickText = (point: TimelineChartPoint) => point.tick ?? point.label;
  const longestTick = data.reduce((longest, point) => Math.max(longest, tickText(point).length), 0);
  const tickSlot = longestTick * TICK_CHAR_WIDTH + 16;
  const tickStep = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(plotWidth / tickSlot))));
  const xTicks: { key: string; text: string; x: number }[] = [];
  let lastTickEnd = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < count; index += tickStep) {
    const point = data[index]!;
    const text = tickText(point);
    const half = (text.length * TICK_CHAR_WIDTH) / 2;
    // Nas pontas o rótulo é puxado para dentro da área do gráfico; se isso o encostar no anterior, ele sai.
    const x = clamp(xOf(index), padLeft + half, padLeft + plotWidth - half);
    if (x - half < lastTickEnd + 6) continue;
    xTicks.push({ key: point.key, text, x });
    lastTickEnd = x + half;
  }

  const indexAt = (event: PointerEvent<SVGRectElement>): number => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return clamp(Math.floor((event.clientX - bounds.left) / slot), 0, count - 1);
  };
  const pickAt = (event: PointerEvent<SVGRectElement>) => {
    if (count === 0) return;
    setPickedKey(data[indexAt(event)]?.key ?? null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    let next: number;
    if (event.key === 'ArrowRight') next = activeIndex < 0 ? 0 : Math.min(count - 1, activeIndex + 1);
    else if (event.key === 'ArrowLeft') next = activeIndex < 0 ? count - 1 : Math.max(0, activeIndex - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else if (event.key === 'Escape') {
      setPickedKey(null);
      return;
    } else return;
    event.preventDefault();
    setPickedKey(data[next]?.key ?? null);
  };

  const linePath =
    mode === 'line' && count > 0
      ? data.map((point, index) => `${index === 0 ? 'M' : 'L'}${round(xOf(index))} ${round(yOf(point.value))}`).join(' ')
      : '';
  const areaPath = linePath
    ? `${linePath} L${round(xOf(count - 1))} ${round(baseline)} L${round(xOf(0))} ${round(baseline)} Z`
    : '';
  const activeX = active ? xOf(activeIndex) : 0;
  const tooltipOnLeftHalf = activeX <= padLeft + plotWidth / 2;

  return (
    <div className={cn('flex min-w-0 flex-col text-fg', className)}>
      <div
        ref={measure}
        role="group"
        tabIndex={0}
        aria-label={`${label}. Use as setas para percorrer.`}
        aria-describedby={tableId}
        data-mode={mode}
        onKeyDown={onKeyDown}
        className="relative w-full rounded-inner"
        style={{ height }}
      >
        {width === null ? null : (
          <svg
            aria-hidden="true"
            focusable="false"
            width={chartWidth}
            height={height}
            viewBox={`0 0 ${chartWidth} ${height}`}
            className="block touch-pan-y select-none"
          >
            {scale.ticks.map((tick, index) => {
              const y = round(yOf(tick));
              return (
                <g key={tick} data-part="y-tick">
                  <line
                    x1={padLeft}
                    x2={round(padLeft + plotWidth)}
                    y1={y}
                    y2={y}
                    stroke="currentColor"
                    strokeOpacity={tick === 0 ? 0.34 : 0.14}
                    strokeWidth="1"
                  />
                  <text x={padLeft - 8} y={y} dy="0.32em" textAnchor="end" className="micro-meta tabular fill-fg-secondary">
                    {axisLabels[index]}
                  </text>
                </g>
              );
            })}

            {xTicks.map((tick) => (
              <text
                key={tick.key}
                data-part="x-tick"
                x={round(tick.x)}
                y={height - 6}
                textAnchor="middle"
                className="micro-meta tabular fill-fg-secondary"
              >
                {tick.text}
              </text>
            ))}

            {active ? (
              <line
                data-part="cursor"
                x1={round(activeX)}
                x2={round(activeX)}
                y1={PAD_TOP - 6}
                y2={round(Math.max(baseline, yOf(scale.min)))}
                stroke="currentColor"
                strokeOpacity="0.34"
                strokeWidth="1"
              />
            ) : null}

            {mode === 'bars'
              ? data.map((point, index) => {
                  if (point.value === 0) return null;
                  const tip = yOf(point.value);
                  // Valor pequeno diante da escala ainda precisa aparecer: pelo menos 2px.
                  const visibleTip = Math.abs(baseline - tip) < 2 ? baseline + (point.value > 0 ? -2 : 2) : tip;
                  return (
                    <path
                      key={point.key}
                      data-part="bar"
                      data-active={index === activeIndex || undefined}
                      d={barPath(xOf(index), barWidth, baseline, visibleTip)}
                      fill="currentColor"
                      fillOpacity={active && index !== activeIndex ? 0.4 : 1}
                    />
                  );
                })
              : null}

            {mode === 'line' && linePath ? (
              <>
                <path data-part="area" d={areaPath} fill="currentColor" fillOpacity="0.1" />
                <path
                  data-part="line"
                  d={linePath}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {active ? (
                  <circle
                    data-part="marker"
                    cx={round(activeX)}
                    cy={round(yOf(active.value))}
                    r="4"
                    fill="currentColor"
                  />
                ) : null}
              </>
            ) : null}

            <rect
              data-part="hit-area"
              x={padLeft}
              y={0}
              width={round(plotWidth)}
              height={height}
              fill="transparent"
              onPointerDown={pickAt}
              onPointerMove={pickAt}
              onPointerLeave={(event) => {
                // No toque, o último ponto escolhido continua na tela para leitura.
                if (event.pointerType !== 'touch') setPickedKey(null);
              }}
            />
          </svg>
        )}

        {active && width !== null ? (
          <div
            data-part="tooltip"
            className="micro-meta pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-inner border border-line bg-dark-raised px-2.5 py-1.5 text-white shadow-float"
            style={
              tooltipOnLeftHalf
                ? { left: round(Math.max(0, activeX - 14)) }
                : { right: round(Math.max(0, chartWidth - activeX - 14)) }
            }
          >
            <span className="card-label tabular block text-white">{formatValue(active.value)}</span>
            <span className="text-(--ink-on-dark-secondary)">{active.label}</span>
          </div>
        ) : null}
      </div>

      <p aria-live="polite" className="sr-only">
        {active ? `${active.label}: ${formatValue(active.value)}` : ''}
      </p>
      {/* A tabela fica dentro de um bloco oculto: sozinha, uma <table> não respeita a altura de 1px do sr-only. */}
      <div className="sr-only">
        <table id={tableId}>
          <caption>{label}</caption>
          <tbody>
            {data.map((point) => (
              <tr key={point.key}>
                <th scope="row">{point.label}</th>
                <td>{formatValue(point.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
