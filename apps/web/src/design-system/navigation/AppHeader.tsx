import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

export interface AppHeaderProps {
  /** Zona esquerda: botão circular de menu + logotipo. */
  brand: ReactNode;
  /**
   * Zona central: abas em pílulas. No celular desce para uma segunda linha de borda a borda: use
   * <PillNav scrollable className="max-lg:px-page"> para virar barra rolável.
   */
  nav?: ReactNode;
  /** Zona direita: utilitários e perfil. */
  utilities?: ReactNode;
  className?: string;
}

/**
 * Barra superior de três zonas (guia §5.2): marca à esquerda, abas em pílulas ao centro, utilitários e perfil
 * à direita. Em telas estreitas as abas viram uma barra rolável logo abaixo — o mesmo elemento, reposicionado.
 */
export function AppHeader({ brand, nav, utilities, className }: AppHeaderProps) {
  return (
    <header
      className={cn(
        'sticky top-0 z-(--z-header) grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 bg-canvas/85 px-page py-3',
        'backdrop-blur-md lg:grid-cols-[1fr_auto_1fr]',
        className,
      )}
    >
      <div data-zone="brand" className="col-start-1 row-start-1 flex min-w-0 items-center gap-3">
        {brand}
      </div>
      {nav ? (
        <div
          data-zone="nav"
          className="col-span-2 row-start-2 -mx-page min-w-0 lg:col-span-1 lg:col-start-2 lg:row-start-1 lg:mx-0"
        >
          {nav}
        </div>
      ) : null}
      <div
        data-zone="utilities"
        className="col-start-2 row-start-1 flex min-w-0 items-center justify-end gap-2 lg:col-start-3"
      >
        {utilities}
      </div>
    </header>
  );
}
