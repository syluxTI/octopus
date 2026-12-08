import { cn } from '../utils/cn';

export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  /** Texto para leitores de tela (padrão "Carregando"). */
  label?: string;
  /** true quando há outro texto visível dizendo o mesmo (ex.: dentro de um botão). */
  decorative?: boolean;
  className?: string;
}

const SIZES = { sm: 'size-4', md: 'size-5', lg: 'size-8' } as const;

/** Indicador de espera circular (usa a cor do texto). */
export function Spinner({ size = 'md', label = 'Carregando', decorative = false, className }: SpinnerProps) {
  return (
    <span
      {...(decorative ? { 'aria-hidden': true } : { role: 'status', 'aria-label': label })}
      className={cn('inline-grid shrink-0 place-items-center', className)}
    >
      <svg viewBox="0 0 24 24" fill="none" className={cn(SIZES[size], 'animate-spin')}>
        <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.5" />
        <path d="M21.25 12A9.25 9.25 0 0 0 12 2.75" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    </span>
  );
}
