import { cn } from '../utils/cn';
import { formatPercent } from '../utils/format';

export interface ProgressBarProps {
  /** De 0 a 100; `null` = andamento sem medida (ex.: o servidor conferindo o arquivo). */
  value: number | null;
  /** O que está em andamento, para leitores de tela (ex.: "Envio de aula-01.mp4"). */
  label: string;
  /** Mostra o percentual ao lado da barra. */
  showValue?: boolean;
  /** alert = o andamento parou por erro (laranja). Reservado a falha real. */
  tone?: 'default' | 'alert';
  className?: string;
}

/** Barra de andamento fina, em pílula. Com medida, anuncia o percentual; sem medida, só que está em andamento. */
export function ProgressBar({ value, label, showValue = false, tone = 'default', className }: ProgressBarProps) {
  const percent = value === null ? null : Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)}>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent !== null ? { 'aria-valuenow': percent, 'aria-valuetext': formatPercent(percent) } : {})}
        data-tone={tone}
        className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-pill bg-hover"
      >
        {percent === null ? (
          <span className="shimmer absolute inset-0 rounded-pill bg-fg-secondary" />
        ) : (
          <span
            data-part="fill"
            // Largura calculada: é o próprio dado, não um valor de estilo fixo.
            style={{ width: `${percent}%` }}
            className={cn(
              'absolute inset-y-0 left-0 rounded-pill transition-[width] duration-(--duration-base) ease-standard',
              tone === 'alert' ? 'bg-alert' : 'bg-action',
            )}
          />
        )}
      </div>
      {showValue && percent !== null ? (
        <span aria-hidden="true" className="micro-meta tabular w-9 shrink-0 text-right text-fg-secondary">
          {formatPercent(percent)}
        </span>
      ) : null}
    </div>
  );
}
