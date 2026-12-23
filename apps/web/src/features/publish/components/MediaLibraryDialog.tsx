import type { MediaAsset } from '@octopus/shared';
import { Check, Film, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import {
  Button,
  cn,
  Dialog,
  EmptyState,
  formatBytes,
  formatDate,
  InlineAlert,
  Pagination,
  pluralize,
  SearchInput,
  Skeleton,
} from '@/design-system';
import { errorMessage } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { formatDuration, isPurged } from '../publish-model';
import { LIBRARY_PAGE_SIZE, useReadyMedia } from '../queries';

export interface MediaLibraryDialogProps {
  /** Vídeos que já estão no lote (não dá para escolher de novo). */
  presentIds: readonly string[];
  /** Quantos vídeos ainda cabem no lote. */
  room: number;
  onAdd: (assets: MediaAsset[]) => void;
  onClose: () => void;
}

/** Vídeos já enviados antes (GET /media, situação READY): escolher um ou vários sem subir o arquivo de novo. */
export function MediaLibraryDialog({ presentIds, room, onAdd, onClose }: MediaLibraryDialogProps) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<readonly MediaAsset[]>([]);
  const debounced = useDebouncedValue(search);
  const media = useReadyMedia({ search: debounced, page }, true);
  const items = media.data?.items ?? [];
  const searching = debounced.trim() !== '';

  const toggle = (asset: MediaAsset) =>
    setChosen((current) =>
      current.some((item) => item.id === asset.id) ? current.filter((item) => item.id !== asset.id) : [...current, asset],
    );

  const confirm = () => {
    onAdd([...chosen]);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="lg"
      title="Vídeos já enviados"
      description="Vídeos aprovados desta área de trabalho. Escolha os que entram neste lote."
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={chosen.length === 0} onClick={confirm}>
            {chosen.length === 0 ? 'Adicionar ao lote' : `Adicionar ${pluralize(chosen.length, 'vídeo', 'vídeos')}`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <SearchInput
          aria-label="Buscar pelo nome do arquivo"
          placeholder="Buscar pelo nome do arquivo"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />

        {room === 0 ? <InlineAlert tone="info">O lote já está cheio: remova um vídeo para escolher outro.</InlineAlert> : null}

        {!media.data && media.isError ? (
          <InlineAlert title="Não foi possível carregar os vídeos">
            {errorMessage(media.error)}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void media.refetch()}>
              Tentar de novo
            </button>
          </InlineAlert>
        ) : !media.data ? (
          <div aria-busy="true" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <span role="status" className="sr-only">
              Carregando os vídeos
            </span>
            {[0, 1, 2, 3].map((item) => (
              <Skeleton key={item} shape="block" className="aspect-9/16 h-auto" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            as="h3"
            icon={<FolderOpen />}
            title={searching ? 'Nenhum vídeo com esse nome' : 'Nenhum vídeo enviado ainda'}
            description={
              searching
                ? 'Confira o nome ou limpe a busca.'
                : 'Os vídeos aprovados ficam guardados aqui depois do primeiro envio.'
            }
          />
        ) : (
          <>
            <ul aria-label="Vídeos disponíveis" className="grid list-none grid-cols-2 gap-3 sm:grid-cols-4">
              {items.map((asset) => {
                const present = presentIds.includes(asset.id);
                const selected = chosen.some((item) => item.id === asset.id);
                // Arquivo removido para liberar espaço (decisão P6): o vídeo continua no histórico, mas não entra em lote.
                const purged = isPurged(asset);
                const blocked = present || purged || (!selected && chosen.length >= room);
                return (
                  <li key={asset.id} className="min-w-0">
                    <button
                      type="button"
                      aria-pressed={selected}
                      disabled={blocked}
                      data-purged={purged || undefined}
                      onClick={() => toggle(asset)}
                      className={cn(
                        'flex w-full min-w-0 flex-col gap-1.5 rounded-inner border p-1.5 text-left',
                        'transition-[background-color,border-color] duration-(--duration-fast) ease-standard',
                        'hover:bg-hover disabled:opacity-45',
                        selected ? 'border-fg' : 'border-line',
                      )}
                    >
                      <span data-surface="dark" className="relative block aspect-9/16 w-full overflow-hidden rounded-inner bg-dark">
                        {asset.thumbnailUrl ? (
                          <img src={asset.thumbnailUrl} alt="" className="size-full object-cover" draggable={false} />
                        ) : (
                          <span aria-hidden="true" className="grid size-full place-items-center text-fg-secondary">
                            <Film className="size-5 stroke-[1.5]" />
                          </span>
                        )}
                        {selected ? (
                          <span
                            aria-hidden="true"
                            className="absolute right-1.5 top-1.5 inline-grid size-6 place-items-center rounded-pill bg-action text-on-action"
                          >
                            <Check className="size-3.5 stroke-[2.5]" />
                          </span>
                        ) : null}
                      </span>
                      <span className="card-label block truncate px-1 text-fg">{asset.originalName}</span>
                      <span className={cn('micro-meta tabular block px-1 pb-1 text-fg-muted', purged && 'whitespace-normal')}>
                        {purged
                          ? 'Arquivo removido para liberar espaço: envie o vídeo de novo'
                          : present
                          ? 'Já está no lote'
                          : [
                              asset.durationMs !== null ? formatDuration(asset.durationMs) : null,
                              formatBytes(asset.sizeBytes),
                              formatDate(asset.createdAt),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {media.data.totalPages > 1 ? (
              <Pagination
                label="Páginas de vídeos"
                page={media.data.page}
                totalPages={media.data.totalPages}
                total={media.data.total}
                pageSize={LIBRARY_PAGE_SIZE}
                onPageChange={setPage}
                disabled={media.isFetching}
              />
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
