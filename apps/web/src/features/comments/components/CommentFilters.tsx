import {
  COMMENT_NETWORKS,
  NETWORK_LABELS,
  supportsComments,
  type CommentNetwork,
  type CommentSummary,
  type Profile,
} from '@octopus/shared';
import { useMemo } from 'react';
import {
  Card,
  Field,
  MEDIA,
  PillSelector,
  SearchInput,
  Select,
  useMediaQuery,
  type PillOption,
  type SelectOption,
} from '@/design-system';
import {
  COMMENT_BOX_LABELS,
  COMMENT_BOXES,
  COMMENT_SEARCH_MAX,
  type CommentBox,
  type CommentFilters as Filters,
} from '../comments-url';

/** Valor de "sem filtro" nas listas (o seletor não aceita valor vazio). */
const ALL = 'ALL';

const NETWORK_OPTIONS: SelectOption<CommentNetwork | typeof ALL>[] = [
  { value: ALL, label: 'Todas as redes' },
  ...COMMENT_NETWORKS.map((network) => ({ value: network, label: NETWORK_LABELS[network] })),
];

const NAME_ORDER = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

/** Quantos comentários há em cada caixa, pela contagem do servidor. */
function boxCount(box: CommentBox, summary: CommentSummary | undefined): number | null {
  if (!summary) return null;
  switch (box) {
    case 'pending':
      return summary.pending;
    case 'replied':
      return summary.byStatus.REPLIED;
    case 'ignored':
      return summary.byStatus.IGNORED;
    case 'blocked':
      return summary.byStatus.BLOCKED;
    case 'all':
      return null;
  }
}

export interface CommentFiltersProps {
  filters: Filters;
  /** Aplica a mudança no endereço (a página volta à primeira). */
  onChange: (patch: Partial<Filters>) => void;
  /** Texto da busca como está no campo (vai para o endereço quando a pessoa para de digitar). */
  searchText: string;
  onSearchTextChange: (text: string) => void;
  /** Perfis da área (GET /profiles); `undefined` enquanto carrega ou se a leitura falhou. */
  profiles: readonly Profile[] | undefined;
  summary: CommentSummary | undefined;
}

/**
 * Caixas em pílula (Pendentes · Respondidos · Ignorados · Bloqueados · Todos), busca e filtros por rede e por
 * perfil. Quem guarda o estado é o endereço. Só entram as redes cuja API lê e responde comentários.
 */
export function CommentFilters({
  filters,
  onChange,
  searchText,
  onSearchTextChange,
  profiles,
  summary,
}: CommentFiltersProps) {
  const wide = useMediaQuery(MEDIA.md);

  const boxOptions = useMemo<PillOption<CommentBox>[]>(
    () =>
      COMMENT_BOXES.map((box) => {
        const count = boxCount(box, summary);
        return { value: box, label: count ? `${COMMENT_BOX_LABELS[box]} (${count})` : COMMENT_BOX_LABELS[box] };
      }),
    [summary],
  );

  const profileOptions = useMemo<SelectOption[]>(() => {
    const known = (profiles ?? [])
      .filter((profile) => supportsComments(profile.network))
      .filter((profile) => !filters.network || profile.network === filters.network)
      .sort((a, b) => NAME_ORDER.compare(a.name, b.name) || a.id.localeCompare(b.id));
    const options: SelectOption[] = [
      { value: ALL, label: 'Todos os perfis' },
      ...known.map((profile) => ({ value: profile.id, label: `${profile.name} · ${NETWORK_LABELS[profile.network]}` })),
    ];
    // O perfil do endereço não está na lista (carregando, removido ou de outra rede): continua visível e removível.
    if (filters.profileId && !known.some((profile) => profile.id === filters.profileId)) {
      options.push({ value: filters.profileId, label: profiles ? 'Perfil fora desta lista' : 'Perfil selecionado' });
    }
    return options;
  }, [profiles, filters.network, filters.profileId]);

  return (
    <Card as="section" aria-label="Caixas e filtros" className="flex flex-col gap-4">
      <PillSelector
        label="Caixa"
        value={filters.box}
        onValueChange={(box) => onChange({ box })}
        options={boxOptions}
        scrollable
      />
      <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-end">
        <div role="search" className="min-w-0">
          <SearchInput
            aria-label="Buscar no comentário ou no nome de quem comentou"
            placeholder={wide ? 'Buscar no comentário ou no nome de quem comentou' : 'Buscar'}
            value={searchText}
            maxLength={COMMENT_SEARCH_MAX}
            onChange={(event) => onSearchTextChange(event.target.value)}
          />
        </div>
        <Field label="Rede" hideLabel>
          <Select
            value={filters.network ?? ALL}
            onValueChange={(value) => onChange({ network: value === ALL ? null : value })}
            options={NETWORK_OPTIONS}
          />
        </Field>
        <Field label="Perfil" hideLabel>
          <Select
            value={filters.profileId ?? ALL}
            onValueChange={(value) => onChange({ profileId: value === ALL ? null : value })}
            options={profileOptions}
          />
        </Field>
      </div>
    </Card>
  );
}
