import { cn } from '../utils/cn';
import { clamp, round, type MicroChartProps } from './chart-utils';

export interface DotScaleProps extends MicroChartProps {
  /** Índice do nó ativo (0 a 4): a faixa em que o valor está. */
  active: number;
  /**
   * Peso de cada um dos 5 nós (ex.: quanto cada faixa concentra). Define o tamanho dos nós.
   * Sem isso, os nós são pequenos e só o ativo cresce.
   */
  values?: readonly number[];
}

const STEPS = 5;
const WIDTH = 72;
const HEIGHT = 16;
const MIN_R = 1.75;
const MAX_R = 5.5;

/**
 * Escala de pontos conectados (guia §5.3): linha horizontal fina ligando 5 nós circulares de tamanhos
 * variáveis; o nó ativo é sólido. Para percentuais de utilização e faixas de intensidade.
 */
export function DotScale({ active, values, label, className }: DotScaleProps) {
  const activeIndex = clamp(Math.round(active), 0, STEPS - 1);
  const weights = Array.from({ length: STEPS }, (_, index) => Math.max(0, values?.[index] ?? 0));
  const maxWeight = Math.max(...weights);
  const step = (WIDTH - 2 * MAX_R) / (STEPS - 1);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      className={cn('shrink-0 text-fg', className)}
    >
      <title>{label}</title>
      <line
        x1={MAX_R}
        y1={HEIGHT / 2}
        x2={WIDTH - MAX_R}
        y2={HEIGHT / 2}
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1"
      />
      {weights.map((weight, index) => {
        const isActive = index === activeIndex;
        const radius = values
          ? MIN_R + (maxWeight > 0 ? weight / maxWeight : 0) * (MAX_R - MIN_R)
          : isActive
            ? MAX_R
            : MIN_R;
        return (
          <circle
            key={index}
            data-part="node"
            data-active={isActive || undefined}
            cx={round(MAX_R + index * step)}
            cy={HEIGHT / 2}
            r={round(isActive ? Math.max(radius, MIN_R + 1) : radius)}
            fill="currentColor"
            fillOpacity={isActive ? 1 : 0.5}
          />
        );
      })}
    </svg>
  );
}
