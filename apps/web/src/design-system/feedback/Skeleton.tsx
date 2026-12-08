import type { HTMLAttributes } from 'react';
import { cn } from '../utils/cn';

export interface SkeletonProps extends HTMLAttributes<HTMLSpanElement> {
  /** text = linha de texto; block = bloco (defina a altura por className); circle = círculo de 36px. */
  shape?: 'text' | 'block' | 'circle';
}

const SHAPES = {
  text: 'h-4 w-full rounded-pill',
  block: 'h-24 w-full rounded-inner',
  circle: 'size-circle rounded-pill',
} as const;

/** Marcador de conteúdo carregando. Invisível para leitores de tela: anuncie o carregamento no contêiner. */
export function Skeleton({ shape = 'text', className, ...rest }: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      data-testid="skeleton"
      className={cn('shimmer block bg-hover', SHAPES[shape], className)}
      {...rest}
    />
  );
}
