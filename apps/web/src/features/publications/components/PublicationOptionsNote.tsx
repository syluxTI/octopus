import type { Publication } from '@octopus/shared';
import { cn } from '@/design-system';
import { publicationOptionNotes } from '../tracking';

export interface PublicationOptionsNoteProps {
  publication: Pick<Publication, 'varyTextPerProfile' | 'staggerMinutes'>;
  className?: string;
}

/**
 * Opções ligadas ao criar a publicação (decisão P2), em pílulas discretas: "Texto diferente em cada perfil" e
 * "Intervalo de N minutos entre perfis da mesma rede". Nada aparece quando as duas estão desligadas (o padrão).
 */
export function PublicationOptionsNote({ publication, className }: PublicationOptionsNoteProps) {
  const notes = publicationOptionNotes(publication);
  if (notes.length === 0) return null;
  return (
    <ul
      aria-label="Opções desta publicação"
      data-part="publication-options"
      className={cn('flex list-none flex-wrap gap-1.5', className)}
    >
      {notes.map((note) => (
        <li key={note} className="micro-meta max-w-full rounded-pill bg-canvas px-2.5 py-1 text-fg-secondary">
          {note}
        </li>
      ))}
    </ul>
  );
}
