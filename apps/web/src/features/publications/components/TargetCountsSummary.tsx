import { TARGET_STATUS_GROUP_LABELS, type TargetCounts, type TargetStatusGroup } from '@octopus/shared';
import { TriangleAlert } from 'lucide-react';
import { cn, formatNumber, pluralize } from '@/design-system';
import { countOf, MAIN_GROUPS, remainingText } from '../tracking';

export interface TargetCountsSummaryProps {
  counts: TargetCounts;
  /**
   * stats = números grandes, barra de andamento e o que ainda falta (cabeçalho de um lote ou de uma publicação);
   * inline = uma linha compacta (cartão de uma publicação, itens da Biblioteca).
   */
  variant?: 'stats' | 'inline';
  /** Nome do resumo para leitores de tela (ex.: "Resumo do lote"). */
  label: string;
  className?: string;
}

/** Laranja só quando há pendência real: entrega com erro. */
const isAlert = (group: TargetStatusGroup, value: number): boolean => group === 'ERROR' && value > 0;

function otherNote(counts: TargetCounts): string | null {
  if (counts.other === 0) return null;
  return `${pluralize(counts.other, 'entrega cancelada ou não enviada', 'entregas canceladas ou não enviadas')} de propósito.`;
}

/** Barra fina de andamento: publicado (preto), com erro (laranja), encerrado sem envio (cinza) e o que falta. */
function SegmentsBar({ counts }: { counts: TargetCounts }) {
  if (counts.total === 0) return null;
  const share = (value: number) => `${(value / counts.total) * 100}%`;
  return (
    <div
      aria-hidden="true"
      data-part="progress"
      className="flex h-1.5 w-full overflow-hidden rounded-pill bg-hover"
    >
      <span
        className="bg-ink transition-[width] duration-(--duration-slow)"
        style={{ width: share(counts.published) }}
      />
      <span
        className="bg-alert transition-[width] duration-(--duration-slow)"
        style={{ width: share(counts.failed) }}
      />
      <span
        className="bg-ink-secondary/50 transition-[width] duration-(--duration-slow)"
        style={{ width: share(counts.other) }}
      />
    </div>
  );
}

/**
 * Resumo das entregas nos três grupos do RF-14 — na fila, publicado e com erro — a partir dos contadores do
 * contrato (`counts`). Canceladas e não enviadas aparecem à parte, só quando existem.
 */
export function TargetCountsSummary({
  counts,
  variant = 'inline',
  label,
  className,
}: TargetCountsSummaryProps) {
  if (variant === 'inline') {
    return (
      <div role="group" aria-label={label} className={className}>
        <dl className="micro-meta flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-muted">
          {[...MAIN_GROUPS, ...(counts.other > 0 ? (['OTHER'] as const) : [])].map((group) => {
            const value = countOf(counts, group);
            const alert = isAlert(group, value);
            return (
              <div
                key={group}
                data-stat={group}
                data-alert={alert || undefined}
                className={cn('flex items-center gap-1', alert && 'font-medium text-alert-ink')}
              >
                {alert ? (
                  <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0 stroke-[1.75] text-alert" />
                ) : null}
                <dt>{TARGET_STATUS_GROUP_LABELS[group]}</dt>
                <dd className={cn('tabular font-semibold', alert ? 'text-alert-ink' : 'text-fg')}>
                  {formatNumber(value)}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    );
  }

  const note = otherNote(counts);
  return (
    <div role="group" aria-label={label} className={cn('flex flex-col gap-4', className)}>
      <dl className="grid grid-cols-3 divide-x divide-line">
        {MAIN_GROUPS.map((group) => {
          const value = countOf(counts, group);
          const alert = isAlert(group, value);
          return (
            <div
              key={group}
              data-stat={group}
              data-alert={alert || undefined}
              className="flex min-w-0 flex-col-reverse justify-end gap-1.5 px-3 first:pl-0 last:pr-0 sm:px-6"
            >
              <dt className="micro-meta text-fg-secondary">{TARGET_STATUS_GROUP_LABELS[group]}</dt>
              <dd
                className={cn('kpi-integer flex items-center gap-1.5', alert ? 'text-alert-ink' : 'text-fg')}
              >
                {alert ? (
                  <TriangleAlert aria-hidden="true" className="size-5 shrink-0 stroke-[1.75] text-alert" />
                ) : null}
                {formatNumber(value)}
              </dd>
            </div>
          );
        })}
      </dl>
      <SegmentsBar counts={counts} />
      <p data-part="remaining" className="body-text text-fg-muted">
        {remainingText(counts)}
        {note ? ` ${note}` : ''}
      </p>
    </div>
  );
}
