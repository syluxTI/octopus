import { cn } from '../utils/cn';
import { findPeaks, round, smoothPath, type MicroChartProps, type Point } from './chart-utils';

export interface PeakCurveProps extends MicroChartProps {
  /** Valores em ordem cronológica (pelo menos 2). */
  values: readonly number[];
  /** Quantos picos marcar (padrão 2). */
  peaks?: number;
}

const WIDTH = 64;
const HEIGHT = 24;
const PAD = 3;

/**
 * Curva orgânica com picos (guia §5.3): traço contínuo suavizado com marcadores circulares sólidos nos pontos
 * mais altos. Para evolução no tempo (visualizações por dia, crescimento de seguidores).
 */
export function PeakCurve({ values, peaks = 2, label, className }: PeakCurveProps) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const points: Point[] = values.map((value, index) => ({
    x: values.length > 1 ? PAD + (index * (WIDTH - 2 * PAD)) / (values.length - 1) : WIDTH / 2,
    y: span > 0 ? HEIGHT - PAD - ((value - min) / span) * (HEIGHT - 2 * PAD) : HEIGHT / 2,
  }));
  const marked = span > 0 ? findPeaks(values, peaks) : [];
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      fill="none"
      className={cn('shrink-0 text-fg', className)}
    >
      <title>{label}</title>
      {points.length > 1 ? (
        <path
          data-part="curve"
          d={smoothPath(points)}
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {marked.map((index) => {
        const point = points[index]!;
        return (
          <circle key={index} data-part="peak" cx={round(point.x)} cy={round(point.y)} r="2.25" fill="currentColor" />
        );
      })}
    </svg>
  );
}
