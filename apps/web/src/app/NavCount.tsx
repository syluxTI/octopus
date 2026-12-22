import { formatNumber } from '@/design-system';

/** Acima disso o selo mostra "99+". */
const NAV_COUNT_CAP = 99;

/**
 * Selo de contagem ao lado de uma aba (comentários esperando resposta). Laranja de alerta: é pendência real, que
 * pede uma decisão da pessoa. Dentro da pílula da navegação ele vai para depois do rótulo (`order-last`).
 */
export function NavCount({ count, className = '' }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      data-part="nav-count"
      className={`micro-meta tabular order-last inline-grid h-5 min-w-5 shrink-0 place-items-center rounded-pill bg-alert-soft px-1.5 font-semibold text-alert-ink ${className}`}
    >
      {count > NAV_COUNT_CAP ? `${NAV_COUNT_CAP}+` : formatNumber(count)}
    </span>
  );
}
