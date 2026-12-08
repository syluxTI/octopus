import type { ElementType, HTMLAttributes } from 'react';
import { cn } from '../utils/cn';

export interface DarkPanelProps extends HTMLAttributes<HTMLElement> {
  /**
   * top = só o topo é curvo: a zona escura encosta na base da página (zona inferior do guia §6);
   * all = painel escuro solto, com os quatro cantos curvos.
   */
  curve?: 'top' | 'all';
  as?: ElementType;
}

/**
 * Zona inferior escura (#0D0D0D) separada da zona clara por uma transição curva. Tudo dentro dela usa texto
 * branco, bordas claras e botões invertidos automaticamente (data-surface="dark").
 */
export function DarkPanel({ curve = 'all', as, className, ...rest }: DarkPanelProps) {
  const Comp: ElementType = as ?? 'section';
  return (
    <Comp
      data-surface="dark"
      className={cn('bg-dark p-card text-fg', curve === 'top' ? 'rounded-t-zone' : 'rounded-zone', className)}
      {...rest}
    />
  );
}
