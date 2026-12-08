import { useState } from 'react';
import { cn } from '../utils/cn';
import { initialsOf } from '../utils/format';

export interface AvatarProps {
  /** Nome da pessoa: vira as iniciais quando não há foto e o texto alternativo. */
  name: string;
  /** URL da foto (ex.: `photoUrl` da sessão) ou null. */
  src?: string | null | undefined;
  /** sm = 28px, md = 36px (círculo padrão do guia), lg = 64px, xl = 96px. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** true quando o nome já aparece ao lado (evita leitura duplicada). */
  decorative?: boolean;
  className?: string;
}

const SIZES = {
  sm: 'size-pill-xs micro-meta font-semibold',
  md: 'size-circle card-label font-semibold',
  lg: 'size-16 section-title',
  xl: 'size-24 page-title',
} as const;

/** Foto circular da pessoa; sem foto (ou se ela falhar ao carregar), mostra as iniciais. */
export function Avatar({ name, src, size = 'md', decorative = false, className }: AvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showPhoto = Boolean(src) && failedSrc !== src;
  return (
    <span
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': name })}
      data-has-photo={showPhoto || undefined}
      className={cn(
        'inline-grid shrink-0 select-none place-items-center overflow-hidden rounded-pill bg-dark text-white',
        SIZES[size],
        className,
      )}
    >
      {showPhoto && src ? (
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          draggable={false}
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <span aria-hidden="true">{initialsOf(name)}</span>
      )}
    </span>
  );
}
