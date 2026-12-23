import {
  CONNECTION_STATUS_LABELS,
  MEDIA_STATUS_LABELS,
  PUBLICATION_STATUS_LABELS,
  TARGET_STATUS_LABELS,
  USER_STATUS_LABELS,
  type ConnectionStatus,
  type MediaStatus,
  type PublicationStatus,
  type TargetStatus,
  type UserStatus,
} from '@octopus/shared';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn';
import {
  CONNECTION_STATUS_TONE,
  MEDIA_STATUS_TONE,
  PUBLICATION_STATUS_TONE,
  TARGET_STATUS_TONE,
  USER_STATUS_TONE,
  type StatusTone,
} from './status-tones';


export interface StatusPillProps {
  tone: StatusTone;
  children: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}

const TONES: Record<StatusTone, { pill: string; dot: string }> = {
  success: { pill: 'border-line-pill bg-card text-ink', dot: 'bg-ink' },
  progress: { pill: 'border-transparent bg-slate-soft text-slate-deep', dot: 'bg-slate animate-pulse-dot' },
  warning: { pill: 'border-transparent bg-warm-soft text-ink', dot: 'bg-warm' },
  alert: { pill: 'border-transparent bg-alert-soft text-alert-ink', dot: 'bg-alert' },
  neutral: { pill: 'border-line-pill bg-card text-ink-muted', dot: 'border border-ink-muted bg-transparent' },
  muted: { pill: 'border-transparent bg-canvas text-ink-muted', dot: 'bg-ink-secondary' },
  // Mesma família do `progress`, mas parado: nada mais acontece no Octopus até a pessoa agir no app da rede.
  handoff: { pill: 'border-slate/40 bg-card text-slate-deep', dot: 'bg-slate' },
};

/** Pílula de situação: ponto + texto curto. Não depende só da cor: o texto sempre diz a situação. */
export function StatusPill({ tone, children, size = 'md', className }: StatusPillProps) {
  const styles = TONES[tone];
  return (
    <span
      data-tone={tone}
      className={cn(
        'inline-flex max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border',
        size === 'sm' ? 'micro-meta h-5.5 px-2 font-medium' : 'card-label h-pill-xs px-2.5',
        styles.pill,
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-pill', styles.dot)} />
      <span className="truncate">{children}</span>
    </span>
  );
}

type PillOptions = Pick<StatusPillProps, 'size' | 'className'>;

export function ConnectionStatusPill({ status, ...rest }: PillOptions & { status: ConnectionStatus }) {
  return (
    <StatusPill tone={CONNECTION_STATUS_TONE[status]} {...rest}>
      {CONNECTION_STATUS_LABELS[status]}
    </StatusPill>
  );
}
export function TargetStatusPill({ status, ...rest }: PillOptions & { status: TargetStatus }) {
  return (
    <StatusPill tone={TARGET_STATUS_TONE[status]} {...rest}>
      {TARGET_STATUS_LABELS[status]}
    </StatusPill>
  );
}
export function PublicationStatusPill({ status, ...rest }: PillOptions & { status: PublicationStatus }) {
  return (
    <StatusPill tone={PUBLICATION_STATUS_TONE[status]} {...rest}>
      {PUBLICATION_STATUS_LABELS[status]}
    </StatusPill>
  );
}
export function MediaStatusPill({ status, ...rest }: PillOptions & { status: MediaStatus }) {
  return (
    <StatusPill tone={MEDIA_STATUS_TONE[status]} {...rest}>
      {MEDIA_STATUS_LABELS[status]}
    </StatusPill>
  );
}
export function UserStatusPill({ status, ...rest }: PillOptions & { status: UserStatus }) {
  return (
    <StatusPill tone={USER_STATUS_TONE[status]} {...rest}>
      {USER_STATUS_LABELS[status]}
    </StatusPill>
  );
}
