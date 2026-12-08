import { cva } from 'class-variance-authority';

/**
 * Anatomia de pílula do guia §5.2, compartilhada pelas abas principais e pelos seletores de filtro:
 * ativa em preto sólido com texto branco; inativa com borda sutil (1px, 15% de preto).
 * Tamanhos: md = 40px (abas do cabeçalho), sm = 32px e xs = 28px (seletores contextuais, escala reduzida).
 */
export const pillStyles = cva(
  'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-pill border ' +
    'transition-[background-color,border-color,color] duration-(--duration-fast) ease-standard ' +
    '[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]',
  {
    variants: {
      active: {
        true: 'border-transparent bg-action text-on-action',
        false: 'border-line-control bg-transparent text-fg hover:bg-hover',
      },
      size: {
        md: 'card-label h-pill px-4',
        sm: 'micro-meta touch-target h-pill-sm px-3.5 font-medium',
        xs: 'micro-meta touch-target h-pill-xs px-3 font-medium',
      },
    },
    defaultVariants: { active: false, size: 'md' },
  },
);

export type PillSize = 'md' | 'sm' | 'xs';
