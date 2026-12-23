import type { BlockListResponse } from '@octopus/shared';
import { TriangleAlert } from 'lucide-react';
import { Card, cn, formatNumber } from '@/design-system';

interface StatProps {
  id: string;
  label: string;
  value: number;
  /** Destaque de alerta: só para pendência real (conexões expiradas ou com erro). */
  alert?: boolean;
}

function Stat({ id, label, value, alert = false }: StatProps) {
  return (
    <div
      data-stat={id}
      data-alert={alert || undefined}
      className="flex min-w-0 flex-col-reverse justify-end gap-1.5 px-3 first:pl-0 last:pr-0 sm:px-6"
    >
      <dt className="micro-meta text-fg-secondary">{label}</dt>
      <dd className={cn('kpi-integer flex items-center gap-1.5', alert ? 'text-alert-ink' : 'text-fg')}>
        {alert ? <TriangleAlert aria-hidden="true" className="size-5 shrink-0 stroke-[1.75] text-alert" /> : null}
        {formatNumber(value)}
      </dd>
    </div>
  );
}

/** Totais de GET /blocks no cabeçalho da aba: blocos, perfis disponíveis e conexões que pedem atenção. */
export function ConnectionsSummary({ totals }: { totals: BlockListResponse['totals'] }) {
  return (
    <Card as="section" aria-label="Resumo das conexões">
      <dl className="grid grid-cols-3 divide-x divide-line">
        <Stat id="blocks" label="Blocos" value={totals.blocks} />
        <Stat id="profiles" label="Perfis disponíveis para publicar" value={totals.profilesAvailable} />
        <Stat
          id="attention"
          label="Conexões que pedem atenção"
          value={totals.connectionsNeedingAttention}
          alert={totals.connectionsNeedingAttention > 0}
        />
      </dl>
    </Card>
  );
}
