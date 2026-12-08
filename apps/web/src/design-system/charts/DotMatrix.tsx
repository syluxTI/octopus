import { cn } from '../utils/cn';
import { clamp, type MicroChartProps } from './chart-utils';

export interface DotMatrixProps extends MicroChartProps {
  /** Quantos pontos ficam ativos. */
  active: number;
  /** Total de pontos (padrão 12; sempre em 2 linhas). */
  total?: number;
}

const STEP = 6;
const RADIUS = 1.75;
const ROWS = 2;

/**
 * Matriz de pontos (guia §5.3): grade compacta de 2 linhas de micropontos, com contraste entre ativos e
 * inativos. Para contagens discretas (perfis conectados, entregas concluídas de um lote).
 */
export function DotMatrix({ active, total = 12, label, className }: DotMatrixProps) {
  const count = Math.max(ROWS, Math.ceil(total / ROWS) * ROWS);
  const columns = count / ROWS;
  const filled = clamp(Math.round(active), 0, count);
  const width = (columns - 1) * STEP + RADIUS * 2;
  const height = (ROWS - 1) * STEP + RADIUS * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className={cn('shrink-0 text-fg', className)}
    >
      <title>{label}</title>
      {Array.from({ length: count }, (_, index) => {
        // Preenche coluna a coluna (de cima para baixo, da esquerda para a direita).
        const column = Math.floor(index / ROWS);
        const row = index % ROWS;
        const on = index < filled;
        return (
          <circle
            key={index}
            data-part="dot"
            data-active={on || undefined}
            cx={RADIUS + column * STEP}
            cy={RADIUS + row * STEP}
            r={RADIUS}
            fill="currentColor"
            fillOpacity={on ? 1 : 0.25}
          />
        );
      })}
    </svg>
  );
}
