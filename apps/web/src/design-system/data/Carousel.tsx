import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Children, useRef, type ReactNode } from 'react';
import { IconButton } from '../actions/IconButton';
import { cn } from '../utils/cn';

export interface CarouselProps {
  /** Nome do carrossel (ex.: "Vídeos de melhor desempenho"). */
  label: string;
  /** Um filho por item (cartões). Cada um vira um item de lista com largura fixa. */
  children: ReactNode;
  /** Cabeçalho à esquerda dos botões (título, contagem). */
  header?: ReactNode;
  /** Classe de largura de cada item (padrão w-56). */
  itemClassName?: string;
  className?: string;
}

/**
 * Carrossel horizontal de cartões (guia §6): rola de lado com o dedo, o trackpad, o teclado (a lista recebe
 * foco) ou os botões circulares. Sem rolagem automática.
 */
export function Carousel({ label, children, header, itemClassName = 'w-56', className }: CarouselProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const scrollBy = (direction: 1 | -1) => {
    const list = listRef.current;
    if (!list || typeof list.scrollBy !== 'function') return;
    list.scrollBy({ left: direction * Math.max(200, list.clientWidth * 0.8), behavior: 'smooth' });
  };
  return (
    <section aria-label={label} className={cn('flex min-w-0 flex-col gap-4', className)}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">{header}</div>
        <div className="flex shrink-0 gap-2">
          <IconButton label="Anteriores" icon={<ChevronLeft />} onClick={() => scrollBy(-1)} />
          <IconButton label="Próximos" icon={<ChevronRight />} onClick={() => scrollBy(1)} />
        </div>
      </div>
      <ul
        ref={listRef}
        tabIndex={0}
        aria-label={label}
        className="scroll-pills flex list-none snap-x snap-mandatory gap-cards rounded-card"
      >
        {Children.map(children, (child) =>
          child === null || child === undefined || child === false ? null : (
            <li className={cn('shrink-0 snap-start', itemClassName)}>{child}</li>
          ),
        )}
      </ul>
    </section>
  );
}
