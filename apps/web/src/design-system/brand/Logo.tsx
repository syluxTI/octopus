import type { SVGProps } from 'react';
import { cn } from '../utils/cn';

/**
 * Símbolo do Octopus: uma cabeça e cinco tentáculos — um corpo, cinco saídas (Instagram, TikTok, Facebook,
 * YouTube e Shorts). Desenho original; usa a cor do texto (currentColor) e o fundo para o olho.
 */
export function LogoMark({ className, ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
      className={cn('size-7 shrink-0', className)}
      {...rest}
    >
      <path d="M5 16C5 9.92 9.92 5 16 5s11 4.92 11 11v2.5H5V16Z" fill="currentColor" />
      <g fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round">
        <path d="M6.4 18.5v3.2c0 2.2-1.2 3.6-3 4.1" />
        <path d="M11.2 18.5v5.2c0 1.9-.7 3.2-1.9 4.1" />
        <path d="M16 18.5v8.3" />
        <path d="M20.8 18.5v5.2c0 1.9.7 3.2 1.9 4.1" />
        <path d="M25.6 18.5v3.2c0 2.2 1.2 3.6 3 4.1" />
      </g>
      <circle cx="20.2" cy="13.2" r="2.7" className="fill-on-action" />
      <circle cx="20.9" cy="13.5" r="1.1" className="fill-warm" />
    </svg>
  );
}

export interface LogoProps {
  /** "full" = símbolo + nome; "mark" = só o símbolo. */
  variant?: 'full' | 'mark';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const MARK_SIZE = { sm: 'size-6', md: 'size-7', lg: 'size-10' } as const;
const WORD_SIZE = { sm: 'card-label', md: 'section-title', lg: 'page-title' } as const;

/** Logotipo do Octopus (símbolo + nome). Sempre anunciado como "Octopus". */
export function Logo({ variant = 'full', size = 'md', className }: LogoProps) {
  return (
    <span role="img" aria-label="Octopus" className={cn('inline-flex items-center gap-2 text-fg', className)}>
      <LogoMark className={MARK_SIZE[size]} />
      {variant === 'full' ? (
        <span aria-hidden="true" className={cn(WORD_SIZE[size], 'font-bold tracking-[0.02em]')}>
          Octopus
        </span>
      ) : null}
    </span>
  );
}
