import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import { forwardRef, type ButtonHTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { Spinner } from '../feedback/Spinner';
import { cn } from '../utils/cn';

const buttonStyles = cva(
  'card-label relative inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-pill ' +
    'transition-[background-color,border-color,color,opacity,transform] duration-(--duration-fast) ease-standard ' +
    'active:scale-[0.98] disabled:opacity-45 disabled:active:scale-100 aria-busy:cursor-progress ' +
    '[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]',
  {
    variants: {
      variant: {
        /** Ação principal da tela: preto sólido (branco sobre superfícies escuras). */
        primary: 'bg-action text-on-action hover:opacity-88 disabled:hover:opacity-45',
        /** Ação secundária: contorno fino. */
        secondary: 'border border-line-field bg-transparent text-fg hover:bg-hover',
        /** Ação discreta: sem contorno. */
        ghost: 'bg-transparent text-fg hover:bg-hover',
        /** Ação destrutiva ou de bloqueio. */
        danger: 'bg-alert-ink text-white hover:opacity-88 disabled:hover:opacity-45',
      },
      size: {
        sm: 'h-pill-sm px-3.5 touch-target',
        md: 'h-field px-5',
        lg: 'h-12 px-6',
      },
      fullWidth: { true: 'w-full', false: '' },
    },
    defaultVariants: { variant: 'secondary', size: 'md', fullWidth: false },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, Omit<VariantProps<typeof buttonStyles>, 'fullWidth'> {
  /** Mostra o indicador de espera e ignora cliques (o botão continua focável). */
  loading?: boolean;
  fullWidth?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  /** Renderiza o filho (ex.: <Link>) com a aparência do botão. */
  asChild?: boolean;
}

/**
 * Botão em pílula. `primary` (preto sólido) é a ação principal — uma por tela ou por cartão;
 * `secondary` contornado; `ghost` discreto; `danger` para bloquear/remover.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant,
    size,
    fullWidth,
    loading = false,
    leftIcon,
    rightIcon,
    asChild = false,
    className,
    children,
    onClick,
    type,
    disabled,
    ...rest
  },
  ref,
) {
  const Comp = asChild ? Slot.Root : 'button';
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };
  return (
    <Comp
      ref={ref}
      type={asChild ? undefined : (type ?? 'button')}
      className={cn(buttonStyles({ variant, size, fullWidth }), className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      onClick={handleClick}
      {...rest}
    >
      {loading ? <Spinner size="sm" decorative /> : leftIcon}
      <Slot.Slottable>{children}</Slot.Slottable>
      {!loading ? rightIcon : null}
    </Comp>
  );
});
