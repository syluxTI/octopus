import type { Publication } from '@octopus/shared';
import { Clapperboard } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/design-system';

export interface PublicationThumbProps {
  media: Pick<Publication['media'], 'thumbnailUrl'>;
  /** Largura (a altura segue a proporção 9:16). Padrão: 64px no celular, 80px a partir de `sm`. */
  className?: string;
}

/**
 * Miniatura vertical (9:16) do vídeo de uma publicação. Decorativa: o nome do arquivo e o texto ficam ao lado.
 * Sem miniatura (ainda não gerada, ou a imagem falhou), mostra um quadro escuro com o ícone de vídeo.
 */
export function PublicationThumb({ media, className }: PublicationThumbProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = media.thumbnailUrl;
  const showImage = Boolean(src) && failedSrc !== src;
  return (
    <div
      aria-hidden="true"
      data-part="thumb"
      className={cn('aspect-[9/16] w-16 shrink-0 overflow-hidden rounded-tick bg-dark sm:w-20', className)}
    >
      {showImage && src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          draggable={false}
          className="size-full object-cover"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <span className="grid size-full place-items-center text-white/70">
          <Clapperboard className="size-5 stroke-[1.5]" />
        </span>
      )}
    </div>
  );
}
