import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from '../actions/IconButton';
import { cn } from '../utils/cn';
import { formatNumber } from '../utils/format';

export interface PaginationProps {
  /** Página atual (começa em 1). */
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  /** Total de itens e tamanho da página: mostra "21–40 de 97". */
  total?: number;
  pageSize?: number;
  /** Nome da navegação (padrão "Paginação"). */
  label?: string;
  disabled?: boolean;
  className?: string;
}

/** Paginação compacta: intervalo mostrado, "Página X de Y" e botões circulares de anterior/próxima. */
export function Pagination({
  page,
  totalPages,
  onPageChange,
  total,
  pageSize,
  label = 'Paginação',
  disabled = false,
  className,
}: PaginationProps) {
  const pages = Math.max(1, totalPages);
  const hasRange = total !== undefined && pageSize !== undefined && total > 0;
  const first = hasRange ? (page - 1) * pageSize + 1 : 0;
  const last = hasRange ? Math.min(total, page * pageSize) : 0;
  return (
    <nav aria-label={label} className={cn('flex flex-wrap items-center justify-between gap-3', className)}>
      <p className="micro-meta tabular text-fg-muted">
        {hasRange ? `${formatNumber(first)}–${formatNumber(last)} de ${formatNumber(total)}` : null}
      </p>
      <div className="flex items-center gap-2">
        <IconButton
          label="Página anterior"
          icon={<ChevronLeft />}
          disabled={disabled || page <= 1}
          onClick={() => onPageChange(page - 1)}
        />
        <p aria-live="polite" className="card-label tabular px-1 text-fg">
          Página {formatNumber(page)} de {formatNumber(pages)}
        </p>
        <IconButton
          label="Próxima página"
          icon={<ChevronRight />}
          disabled={disabled || page >= pages}
          onClick={() => onPageChange(page + 1)}
        />
      </div>
    </nav>
  );
}
