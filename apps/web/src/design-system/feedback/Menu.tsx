import { DropdownMenu as DropdownPrimitive, Tooltip as TooltipPrimitive } from 'radix-ui';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '../utils/cn';

// ── Menu suspenso (perfil, ações de linha) ───────────────────────────────────
export const Menu = DropdownPrimitive.Root;
export const MenuTrigger = DropdownPrimitive.Trigger;

export function MenuContent({
  className,
  sideOffset = 8,
  align = 'end',
  ...rest
}: ComponentPropsWithoutRef<typeof DropdownPrimitive.Content>) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.Content
        sideOffset={sideOffset}
        align={align}
        data-surface="card"
        className={cn(
          'z-(--z-modal) min-w-52 rounded-inner border border-line bg-card p-1.5 shadow-float data-[state=open]:animate-pop-in',
          className,
        )}
        {...rest}
      />
    </DropdownPrimitive.Portal>
  );
}

export interface MenuItemProps extends ComponentPropsWithoutRef<typeof DropdownPrimitive.Item> {
  /** danger = ação de bloquear/remover. */
  tone?: 'default' | 'danger';
}

export function MenuItem({ className, tone = 'default', ...rest }: MenuItemProps) {
  return (
    <DropdownPrimitive.Item
      className={cn(
        'body-text flex min-h-10 cursor-pointer select-none items-center gap-2.5 rounded-pill px-3.5 outline-none ' +
          '[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5] ' +
          'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 data-[highlighted]:bg-hover',
        tone === 'danger' ? 'text-alert-ink' : 'text-fg',
        className,
      )}
      {...rest}
    />
  );
}

export function MenuSeparator({ className, ...rest }: ComponentPropsWithoutRef<typeof DropdownPrimitive.Separator>) {
  return <DropdownPrimitive.Separator className={cn('mx-2 my-1.5 h-px bg-line', className)} {...rest} />;
}

export function MenuLabel({ className, ...rest }: ComponentPropsWithoutRef<typeof DropdownPrimitive.Label>) {
  return <DropdownPrimitive.Label className={cn('micro-meta px-3.5 py-1.5 text-fg-secondary', className)} {...rest} />;
}

// ── Dica flutuante escura ────────────────────────────────────────────────────
export interface TooltipProps {
  content: ReactNode;
  /** Elemento que dispara a dica (precisa aceitar ref e foco: botão, link). */
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
}

/**
 * Dica escura ao passar o mouse ou focar (guia §6). Nunca é o único lugar de uma informação essencial:
 * não existe em telas de toque.
 */
export function Tooltip({ content, children, side = 'top' }: TooltipProps) {
  return (
    <TooltipPrimitive.Provider delayDuration={250}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={side}
            sideOffset={8}
            data-surface="dark"
            className="micro-meta z-(--z-toast) max-w-64 rounded-inner bg-dark px-3 py-1.5 text-white shadow-float data-[state=delayed-open]:animate-fade-in"
          >
            {content}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
