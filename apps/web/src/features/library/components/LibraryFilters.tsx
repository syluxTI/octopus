import {
  DESTINATIONS,
  NETWORK_LABELS,
  PUBLICATION_STATUS_LABELS,
  PUBLICATION_STATUSES,
  type Destination,
  type Profile,
  type PublicationStatus,
} from '@octopus/shared';
import { SlidersHorizontal } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Button,
  Card,
  cn,
  Field,
  Input,
  MEDIA,
  PillSelector,
  SearchInput,
  Select,
  useMediaQuery,
  type PillOption,
  type SelectOption,
} from '@/design-system';
import { destinationText } from '@/features/publications';
import { activeFilterCount, SEARCH_MAX, type LibraryFilters as Filters } from '../library-url';

/** Valor de "sem filtro" nas listas (o seletor não aceita valor vazio). */
const ALL = 'ALL';

const STATUS_OPTIONS: PillOption<PublicationStatus | typeof ALL>[] = [
  { value: ALL, label: 'Todas' },
  ...PUBLICATION_STATUSES.map((status) => ({ value: status, label: PUBLICATION_STATUS_LABELS[status] })),
];

const DESTINATION_OPTIONS: SelectOption<Destination | typeof ALL>[] = [
  { value: ALL, label: 'Todas as redes' },
  ...DESTINATIONS.map((destination) => ({ value: destination, label: destinationText(destination) })),
];

const NAME_ORDER = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

/** "Clínica Aurora · Instagram (bloco Clínica Aurora)"; perfil fora de bloco aparece como desconectado. */
function profileLabel(profile: Profile): string {
  const where = profile.blockName ? `bloco ${profile.blockName}` : 'desconectado';
  return `${profile.name} · ${NETWORK_LABELS[profile.network]} (${where})`;
}

/**
 * Traz a opção para o meio da fileira de pílulas quando ela rola de lado (celular). Mexe só na rolagem
 * horizontal da fileira: a página não sai do lugar.
 */
function revealInRow(element: HTMLElement): void {
  let row = element.parentElement;
  while (row && row.scrollWidth <= row.clientWidth) row = row.parentElement;
  if (!row || row === document.documentElement || row === document.body) return;
  const item = element.getBoundingClientRect();
  const frame = row.getBoundingClientRect();
  row.scrollLeft += item.left - frame.left - (frame.width - item.width) / 2;
}

export interface LibraryFiltersProps {
  filters: Filters;
  /** Aplica a mudança no endereço (a página volta à primeira). */
  onChange: (patch: Partial<Filters>) => void;
  /** Texto da busca como está no campo (vai para o endereço quando a pessoa para de digitar). */
  searchText: string;
  onSearchTextChange: (text: string) => void;
  /** Perfis da área (GET /profiles); `undefined` enquanto carrega ou se a leitura falhou. */
  profiles: readonly Profile[] | undefined;
  /** Dia de hoje em Brasília: não há publicação criada depois dele. */
  today: string;
  className?: string;
}

/**
 * Busca e filtros da Biblioteca (RF-24): texto, situação, intervalo de datas de criação (dias de Brasília),
 * rede e perfil. Quem guarda o estado é o endereço. No celular, os filtros ficam recolhidos atrás do botão
 * "Filtros", que mostra quantos estão ligados; a busca fica sempre à vista.
 */
export function LibraryFilters({
  filters,
  onChange,
  searchText,
  onSearchTextChange,
  profiles,
  today,
  className,
}: LibraryFiltersProps) {
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const wide = useMediaQuery(MEDIA.md);

  // A situação escolhida pode estar fora da vista na fileira rolável do celular.
  useEffect(() => {
    const chosen = panelRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    if (chosen) revealInRow(chosen);
  }, [expanded, filters.status]);

  const profileOptions = useMemo<SelectOption[]>(() => {
    const known = [...(profiles ?? [])].sort(
      (a, b) =>
        NAME_ORDER.compare(a.name, b.name) ||
        NAME_ORDER.compare(NETWORK_LABELS[a.network], NETWORK_LABELS[b.network]) ||
        a.id.localeCompare(b.id),
    );
    const options: SelectOption[] = [
      { value: ALL, label: 'Todos os perfis' },
      ...known.map((profile) => ({ value: profile.id, label: profileLabel(profile) })),
    ];
    // O perfil do endereço não está na lista (carregando, ou removido): o filtro continua visível e removível.
    if (filters.profileId && !known.some((profile) => profile.id === filters.profileId)) {
      options.push({
        value: filters.profileId,
        label: profiles ? 'Perfil que não existe mais' : 'Perfil selecionado',
      });
    }
    return options;
  }, [profiles, filters.profileId]);

  // "De" depois de "Até" (ou o contrário) não devolveria nada: o outro lado acompanha.
  const changeFrom = (value: string) => {
    const from = value || null;
    onChange({ from, ...(from && filters.to && from > filters.to ? { to: from } : {}) });
  };
  const changeTo = (value: string) => {
    const to = value || null;
    onChange({ to, ...(to && filters.from && to < filters.from ? { from: to } : {}) });
  };

  // No botão do celular a busca não conta: ela está sempre à vista.
  const hiddenCount = activeFilterCount({ ...filters, search: '' });

  return (
    <Card as="section" aria-label="Busca e filtros" className={cn('flex flex-col gap-4', className)}>
      <div className="flex items-center gap-2">
        <div role="search" className="min-w-0 flex-1">
          <SearchInput
            aria-label="Buscar no texto ou no nome do arquivo"
            placeholder={wide ? 'Buscar no texto ou no nome do arquivo' : 'Buscar'}
            value={searchText}
            maxLength={SEARCH_MAX}
            onChange={(event) => onSearchTextChange(event.target.value)}
          />
        </div>
        <Button
          className="md:hidden"
          leftIcon={<SlidersHorizontal />}
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded((current) => !current)}
        >
          Filtros{hiddenCount > 0 ? ` (${hiddenCount})` : ''}
        </Button>
      </div>

      <div
        id={panelId}
        ref={panelRef}
        data-part="filters"
        data-expanded={expanded}
        className={cn('flex-col gap-4 md:flex', expanded ? 'flex' : 'hidden')}
      >
        <PillSelector
          label="Situação"
          value={filters.status ?? ALL}
          onValueChange={(value) => onChange({ status: value === ALL ? null : value })}
          options={STATUS_OPTIONS}
          scrollable
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Criada de">
            <Input
              type="date"
              value={filters.from ?? ''}
              max={today}
              onChange={(event) => changeFrom(event.target.value)}
            />
          </Field>
          <Field label="Criada até">
            <Input
              type="date"
              value={filters.to ?? ''}
              max={today}
              onChange={(event) => changeTo(event.target.value)}
            />
          </Field>
          <Field label="Rede">
            <Select
              value={filters.destination ?? ALL}
              onValueChange={(value) => onChange({ destination: value === ALL ? null : value })}
              options={DESTINATION_OPTIONS}
            />
          </Field>
          <Field label="Perfil">
            <Select
              value={filters.profileId ?? ALL}
              onValueChange={(value) => onChange({ profileId: value === ALL ? null : value })}
              options={profileOptions}
            />
          </Field>
        </div>
        <p className="micro-meta text-fg-muted">
          As datas valem pelo dia em que a publicação foi criada, no horário de Brasília.
        </p>
      </div>
    </Card>
  );
}
