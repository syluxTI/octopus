import {
  DASHBOARD_MAX_DAYS,
  DESTINATION_LABELS,
  DESTINATIONS,
  NETWORK_LABELS,
  type Block,
  type Destination,
} from '@octopus/shared';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import { Button, Field, IconButton, Input, PillSelector, Select, type SelectOption } from '@/design-system';
import { formatMonth } from '../dates';
import {
  clearFilters,
  connectedProfiles,
  hasActiveFilters,
  monthOf,
  monthPeriod,
  profilesFor,
  rangeError,
  rangeFromPeriod,
  shiftMonth,
  type DashboardPeriod,
  type DashboardView,
} from '../filters';

const ALL = 'ALL';

const PERIOD_MODES = [
  { value: 'month', label: 'Mês' },
  { value: 'range', label: 'Intervalo' },
] as const;

const DESTINATION_OPTIONS = [
  { value: ALL, label: 'Todas' },
  ...DESTINATIONS.map((destination) => ({ value: destination, label: DESTINATION_LABELS[destination] })),
];

interface RangeFieldsProps {
  period: DashboardPeriod;
  today: string;
  onApply: (range: { from: string; to: string }) => void;
}

/** Intervalo livre: só vai para o endereço (e para a API) quando as duas datas formam um período válido. */
function RangeFields({ period, today, onApply }: RangeFieldsProps) {
  const applied = `${period.from}|${period.to}`;
  const [syncedWith, setSyncedWith] = useState(applied);
  const [draft, setDraft] = useState({ from: period.from, to: period.to });
  // O período mudou por fora (limpar filtros, voltar no navegador): os campos acompanham.
  if (syncedWith !== applied) {
    setSyncedWith(applied);
    setDraft({ from: period.from, to: period.to });
  }
  const error = draft.from === period.from && draft.to === period.to ? null : rangeError(draft.from, draft.to, today);

  const change = (patch: Partial<typeof draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    if (rangeError(next.from, next.to, today) === null) onApply(next);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="De" className="w-40">
          <Input type="date" value={draft.from} max={today} onChange={(event) => change({ from: event.target.value })} />
        </Field>
        <Field label="Até" className="w-40">
          <Input
            type="date"
            value={draft.to}
            min={draft.from}
            max={today}
            onChange={(event) => change({ to: event.target.value })}
          />
        </Field>
      </div>
      <p role={error ? 'alert' : undefined} className={error ? 'micro-meta font-medium text-alert-ink' : 'micro-meta text-fg-muted'}>
        {error ?? `Até ${DASHBOARD_MAX_DAYS} dias por consulta.`}
      </p>
    </div>
  );
}

export interface DashboardFiltersProps {
  view: DashboardView;
  /** Hoje no calendário de Brasília. */
  today: string;
  /** Blocos da área de trabalho (undefined enquanto carregam). */
  blocks: readonly Block[] | undefined;
  onChange: (next: DashboardView) => void;
}

/**
 * Filtros do Dashboard, em uma faixa acima de tudo o que eles recortam: período (mês com um toque ou intervalo
 * livre), rede, bloco e perfil. O perfil depende do bloco e da rede escolhidos.
 */
export function DashboardFilters({ view, today, blocks, onChange }: DashboardFiltersProps) {
  const { period } = view;
  const currentMonth = monthOf(today);
  const month = period.mode === 'month' ? period.month : monthOf(period.to > today ? today : period.to);

  const setMode = (mode: DashboardPeriod['mode']) => {
    if (mode === period.mode) return;
    onChange({
      ...view,
      period: mode === 'range' ? { mode: 'range', ...rangeFromPeriod(period, today) } : monthPeriod(month),
    });
  };

  /** Mantém o perfil escolhido só se ele continuar cabendo nos outros filtros. */
  const keepProfile = (next: Pick<DashboardView, 'blockId' | 'destination'>): string | null => {
    if (view.profileId === null || !blocks) return view.profileId;
    const known = connectedProfiles(blocks).some((profile) => profile.id === view.profileId);
    if (!known) return view.profileId;
    return profilesFor(blocks, next).some((profile) => profile.id === view.profileId) ? view.profileId : null;
  };

  const setDestination = (value: string) => {
    const destination = value === ALL ? null : (value as Destination);
    onChange({ ...view, destination, profileId: keepProfile({ blockId: view.blockId, destination }) });
  };
  const setBlock = (value: string) => {
    const blockId = value === ALL ? null : value;
    onChange({ ...view, blockId, profileId: keepProfile({ blockId, destination: view.destination }) });
  };
  const setProfile = (value: string) => onChange({ ...view, profileId: value === ALL ? null : value });

  const sortedBlocks = [...(blocks ?? [])].sort((a, b) => a.position - b.position);
  const blockOptions: SelectOption[] = [
    { value: ALL, label: 'Todos os blocos' },
    ...sortedBlocks.map((block) => ({ value: block.id, label: block.name })),
  ];
  // Filtro vindo do endereço que não está mais na lista (bloco apagado, perfil desconectado): continua visível.
  if (blocks && view.blockId && !sortedBlocks.some((block) => block.id === view.blockId)) {
    blockOptions.push({ value: view.blockId, label: 'Bloco fora das conexões atuais' });
  }

  const profiles = blocks ? profilesFor(blocks, view) : [];
  const profileOptions: SelectOption[] = [
    { value: ALL, label: 'Todos os perfis' },
    ...profiles.map((profile) => ({
      value: profile.id,
      label:
        view.blockId === null && profile.blockName
          ? `${profile.name} · ${NETWORK_LABELS[profile.network]} · ${profile.blockName}`
          : `${profile.name} · ${NETWORK_LABELS[profile.network]}`,
    })),
  ];
  if (blocks && view.profileId && !profiles.some((profile) => profile.id === view.profileId)) {
    profileOptions.push({ value: view.profileId, label: 'Perfil fora das conexões atuais' });
  }

  return (
    <section aria-label="Filtros" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <PillSelector label="Tipo de período" value={period.mode} onValueChange={setMode} options={PERIOD_MODES} />
        {period.mode === 'month' ? (
          <div role="group" aria-label="Mês" className="flex items-center gap-1.5">
            <IconButton
              label="Mês anterior"
              icon={<ChevronLeft />}
              onClick={() => onChange({ ...view, period: monthPeriod(shiftMonth(period.month, -1)) })}
            />
            <p aria-live="polite" className="card-label min-w-36 text-center text-fg first-letter:uppercase">
              {formatMonth(period.month)}
            </p>
            <IconButton
              label="Próximo mês"
              icon={<ChevronRight />}
              disabled={period.month >= currentMonth}
              onClick={() => onChange({ ...view, period: monthPeriod(shiftMonth(period.month, 1)) })}
            />
          </div>
        ) : (
          <RangeFields
            period={period}
            today={today}
            onApply={(range) => onChange({ ...view, period: { mode: 'range', ...range } })}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <PillSelector
          label="Rede"
          value={view.destination ?? ALL}
          onValueChange={setDestination}
          options={DESTINATION_OPTIONS}
          scrollable
          className="max-sm:-mx-page max-sm:w-screen max-sm:px-page"
        />
        <Select
          size="sm"
          aria-label="Bloco"
          value={view.blockId ?? ALL}
          onValueChange={setBlock}
          options={blockOptions}
          disabled={!blocks}
          className="max-w-56"
        />
        <Select
          size="sm"
          aria-label="Perfil"
          value={view.profileId ?? ALL}
          onValueChange={setProfile}
          options={profileOptions}
          disabled={!blocks}
          className="max-w-72"
        />
        {hasActiveFilters(view, today) ? (
          <Button variant="ghost" size="sm" leftIcon={<X />} onClick={() => onChange(clearFilters(view, today))}>
            Limpar filtros
          </Button>
        ) : null}
      </div>
    </section>
  );
}
