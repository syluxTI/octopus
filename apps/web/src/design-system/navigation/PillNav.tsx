import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router';
import { cn } from '../utils/cn';
import { pillStyles, type PillSize } from './pill-styles';

export interface PillNavItem {
  /** Rota de destino. */
  to: string;
  label: string;
  icon?: ReactNode;
  /** true = só fica ativa na rota exata (padrão: ativa também nas sub-rotas). */
  end?: boolean;
}

export interface PillNavProps {
  items: readonly PillNavItem[];
  /** Nome da navegação para leitores de tela (ex.: "Abas do sistema"). */
  label: string;
  /** md = abas principais (40px); sm = sub-navegação (32px). */
  size?: Extract<PillSize, 'md' | 'sm'>;
  /** Vira barra rolável de lado quando não cabe (celular). */
  scrollable?: boolean;
  className?: string;
}

/**
 * Navegação em pílulas contíguas (guia §5.2): a aba da rota atual fica em preto sólido com texto branco
 * (aria-current="page"); as outras têm borda sutil. Teclado: Tab chega em cada aba; setas esquerda/direita,
 * Home e End movem o foco entre elas; Enter abre.
 */
export function PillNav({ items, label, size = 'md', scrollable = false, className }: PillNavProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const { pathname } = useLocation();

  // Barra rolável: mantém a aba ativa à vista ao trocar de rota. Rola só a própria barra, de lado —
  // scrollIntoView também moveria a página quando a barra está fora da área visível.
  useEffect(() => {
    if (!scrollable) return;
    const bar = listRef.current?.parentElement;
    const current = listRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!bar || !current || bar.scrollWidth <= bar.clientWidth) return;
    const barBox = bar.getBoundingClientRect();
    const itemBox = current.getBoundingClientRect();
    const offset = itemBox.left - barBox.left - (barBox.width - itemBox.width) / 2;
    bar.scrollLeft += offset;
  }, [pathname, scrollable]);

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const links = Array.from(listRef.current?.querySelectorAll<HTMLAnchorElement>('a') ?? []);
    const index = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (index < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % links.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + links.length) % links.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = links.length - 1;
    if (next < 0) return;
    event.preventDefault();
    links[next]?.focus();
  };

  return (
    <nav aria-label={label} className={cn('min-w-0', scrollable && 'scroll-pills', className)}>
      <ul ref={listRef} onKeyDown={onKeyDown} className="flex w-max list-none items-center gap-1.5 p-0.5">
        {items.map((item) => (
          <li key={item.to}>
            <NavLink
              to={item.to}
              {...(item.end !== undefined ? { end: item.end } : {})}
              className={({ isActive }) => pillStyles({ active: isActive, size })}
            >
              {item.icon ? <span aria-hidden="true" className="contents">{item.icon}</span> : null}
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
