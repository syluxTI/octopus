import { cn } from '../utils/cn';
import { clamp, round, type MicroChartProps } from './chart-utils';

export interface ArcGaugeProps extends MicroChartProps {
  value: number;
  min?: number;
  max?: number;
  /**
   * progress (padrão) = o segmento espesso vai do início até o valor;
   * band = a escala é dividida em faixas e só a faixa em que o valor cai fica espessa (como na Figura 1).
   */
  variant?: 'progress' | 'band';
  /** Número de faixas no modo "band" (padrão 5). */
  bands?: number;
  /** Largura em px (a altura acompanha). Padrão 160. */
  size?: number;
}

const WIDTH = 120;
const HEIGHT = 66;
const CX = 60;
const CY = 60;
const RADIUS = 54;
const NEEDLE = 44;

function pointAt(t: number, radius: number): { x: number; y: number } {
  const angle = Math.PI - t * Math.PI;
  return { x: round(CX + radius * Math.cos(angle)), y: round(CY - radius * Math.sin(angle)) };
}

function arc(from: number, to: number): string {
  const start = pointAt(from, RADIUS);
  const end = pointAt(to, RADIUS);
  return `M${start.x} ${start.y} A${RADIUS} ${RADIUS} 0 0 1 ${end.x} ${end.y}`;
}

/**
 * Medidor radial em arco (guia §5.3): arco semicircular fino (1.5px), segmento ativo espesso (4px) e ponteiro
 * linear fino partindo do centro. Para a pontuação geral, ao lado do número principal.
 */
export function ArcGauge({
  value,
  min = 0,
  max = 100,
  variant = 'progress',
  bands = 5,
  size = 160,
  label,
  className,
}: ArcGaugeProps) {
  const t = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
  let from = 0;
  let to = t;
  if (variant === 'band') {
    const count = Math.max(1, Math.floor(bands));
    const index = Math.min(count - 1, Math.floor(t * count));
    const gap = 0.012;
    from = index / count + gap;
    to = (index + 1) / count - gap;
  }
  const tip = pointAt(t, NEEDLE);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={size}
      height={round((size * HEIGHT) / WIDTH)}
      fill="none"
      className={cn('shrink-0 text-fg', className)}
    >
      <title>{label}</title>
      <path
        data-part="track"
        d={arc(0, 1)}
        stroke="currentColor"
        strokeOpacity="0.28"
        strokeWidth="1.5"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      {to > from ? (
        <path
          data-part="active"
          d={arc(from, to)}
          stroke="currentColor"
          strokeWidth="4"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      <line
        data-part="needle"
        x1={CX}
        y1={CY}
        x2={tip.x}
        y2={tip.y}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={CX} cy={CY} r="2.5" fill="currentColor" />
    </svg>
  );
}
