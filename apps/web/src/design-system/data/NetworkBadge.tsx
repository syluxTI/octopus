import { NETWORK_LABELS, type Network } from '@octopus/shared';
import { cn } from '../utils/cn';

/** Monograma de cada rede. A biblioteca de ícones não tem logotipos de marca, e o guia não usa as cores delas. */
const MONOGRAMS: Record<Network, string> = {
  FACEBOOK: 'Fb',
  INSTAGRAM: 'Ig',
  TIKTOK: 'Tk',
  YOUTUBE: 'Yt',
};

export interface NetworkBadgeProps {
  network: Network;
  /** sm = 28px; md = 36px (círculo de ícone do guia §4). */
  size?: 'sm' | 'md';
  /** Mostra o nome da rede ao lado do selo (o círculo passa a ser decorativo). */
  showLabel?: boolean;
  /**
   * Triângulo laranja sobre o selo (guia §5.1). Reservado a pendência real: conexão expirada ou com erro.
   * O motivo precisa estar em texto perto do selo; aqui só entra "requer atenção" para leitores de tela.
   */
  alert?: boolean;
  className?: string;
}

const CIRCLES = {
  sm: 'size-pill-xs micro-meta font-semibold',
  md: 'size-circle card-label font-semibold',
} as const;

const ATTENTION = 'requer atenção';

/** Triângulo de alerta do guia §5.1, no quadrante superior direito do círculo. */
function AlertMark({ small }: { small: boolean }) {
  return (
    <svg
      viewBox="0 0 16 15"
      aria-hidden="true"
      data-part="alert"
      className={cn('absolute text-alert', small ? '-right-1 -top-1 size-3.5' : '-right-1.5 -top-1.5 size-4')}
    >
      <path
        d="M8 1.6 14.6 13H1.4L8 1.6Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M8 5.6v3.6" className="stroke-white" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.2" r="0.9" className="fill-white" />
    </svg>
  );
}

/**
 * Selo redondo que identifica a rede (Facebook, Instagram, TikTok, YouTube) por um monograma, só com as cores
 * dos tokens. O nome da rede é sempre o texto acessível: no próprio selo ou, com `showLabel`, no rótulo ao lado.
 */
export function NetworkBadge({ network, size = 'md', showLabel = false, alert = false, className }: NetworkBadgeProps) {
  const label = NETWORK_LABELS[network];
  const circleClass = cn(
    'relative inline-grid shrink-0 select-none place-items-center rounded-pill border border-line text-fg',
    CIRCLES[size],
  );
  const mark = (
    <>
      <span aria-hidden="true">{MONOGRAMS[network]}</span>
      {alert ? <AlertMark small={size === 'sm'} /> : null}
    </>
  );

  if (!showLabel) {
    return (
      <span
        role="img"
        aria-label={alert ? `${label} (${ATTENTION})` : label}
        data-network={network}
        data-alert={alert || undefined}
        className={cn(circleClass, className)}
      >
        {mark}
      </span>
    );
  }
  return (
    <span
      data-network={network}
      data-alert={alert || undefined}
      className={cn('inline-flex min-w-0 items-center', size === 'sm' ? 'gap-1.5' : 'gap-2.5', className)}
    >
      <span aria-hidden="true" className={circleClass}>
        {mark}
      </span>
      <span className="card-label truncate text-fg">
        {label}
        {alert ? <span className="sr-only"> ({ATTENTION})</span> : null}
      </span>
    </span>
  );
}
