import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Spinner } from '../feedback/Spinner';
import { cn } from '../utils/cn';

const iconButtonStyles = cva(
  'touch-target inline-grid size-circle shrink-0 place-items-center rounded-pill ' +
    'transition-[background-color,border-color,color,opacity,transform] duration-(--duration-fast) ease-standard ' +
    'active:scale-95 disabled:opacity-45 disabled:active:scale-100 [&_svg]:size-4 [&_svg]:stroke-[1.5]',
  {
    variants: {
      variant: {
        /** Botão de ação do guia: preto sólido com ícone branco (inverte sozinho em destaque/escuro). */
        solid: 'bg-action text-on-action hover:opacity-85',
        /** Círculo com borda fina (menu, utilitários). */
        outline: 'border border-line-control bg-transparent text-fg hover:bg-hover',
        /** Sem contorno. */
        ghost: 'bg-transparent text-fg hover:bg-hover',
      },
    },
    defaultVariants: { variant: 'outline' },
  },
);

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'>,
    VariantProps<typeof iconButtonStyles> {
  /** Nome acessível, obrigatório (o botão não tem texto visível). */
  label: string;
  icon: ReactNode;
  loading?: boolean;
  /** Renderiza o filho (ex.: <Link>) como o círculo; o ícone vai dentro dele. */
  asChild?: boolean;
  children?: ReactNode;
}

/** Botão circular de 36px (guia §4). O `label` vira aria-label e dica nativa. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant, loading = false, asChild = false, className, type, children, ...rest },
  ref,
) {
  const content = loading ? <Spinner size="sm" decorative /> : icon;
  if (asChild) {
    return (
      <Slot.Root
        ref={ref}
        aria-label={label}
        title={label}
        className={cn(iconButtonStyles({ variant }), className)}
        {...rest}
      >
        {children}
      </Slot.Root>
    );
  }
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      title={label}
      aria-busy={loading || undefined}
      className={cn(iconButtonStyles({ variant }), className)}
      {...rest}
    >
      <span aria-hidden="true" className="contents">
        {content}
      </span>
    </button>
  );
});
