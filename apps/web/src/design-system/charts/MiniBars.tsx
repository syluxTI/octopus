import { cn } from '../utils/cn';
import { round, type MicroChartProps } from './chart-utils';

export interface MiniBarsProps extends MicroChartProps {
  /** Valores em ordem cronológica. São mostradas de 6 a 8 barras: sobram os 8 últimos; faltando, completa com zero. */
  values: readonly number[];
  /** Destaca uma barra (as outras ficam mais claras). "last" = a mais recente; "max" = a maior. */
  highlight?: 'last' | 'max';
  /** Teto da escala (padrão: o maior valor). Use 100 para percentuais. */
  max?: number;
}

export const MINI_BARS_MIN = 6;
export const MINI_BARS_MAX = 8;
const BAR = 2.5;
const STEP = 6.5;
const HEIGHT = 24;

/**
 * Barras verticais minimalistas (guia §5.3): 6 a 8 barras de 2.5px com extremidades arredondadas.
 * Para histórico recente (publicações por dia, taxa de entrega).
 */
export function MiniBars({ values, highlight, max, label, className }: MiniBarsProps) {
  const recent = values.slice(-MINI_BARS_MAX).map((value) => Math.max(0, value));
  const padded = [...Array.from({ length: Math.max(0, MINI_BARS_MIN - recent.length) }, () => 0), ...recent];
  const top = Math.max(max ?? 0, ...padded, 0);
  const width = round((padded.length - 1) * STEP + BAR);
  const usable = HEIGHT - BAR;
  const highlighted =
    highlight === 'last' ? padded.length - 1 : highlight === 'max' ? padded.indexOf(Math.max(...padded)) : -1;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      width={width}
      height={HEIGHT}
      className={cn('shrink-0 text-fg', className)}
    >
      <title>{label}</title>
      {padded.map((value, index) => {
        const x = round(BAR / 2 + index * STEP);
        const height = top > 0 ? (value / top) * usable : 0;
        const dimmed = highlighted >= 0 ? index !== highlighted : value === 0;
        return (
          <line
            key={index}
            data-part="bar"
            x1={x}
            x2={x}
            y1={HEIGHT - BAR / 2}
            y2={round(HEIGHT - BAR / 2 - height)}
            stroke="currentColor"
            strokeOpacity={dimmed ? 0.4 : 1}
            strokeWidth={BAR}
            strokeLinecap="round"
          />
        );
      })}
    </svg>
  );
}
