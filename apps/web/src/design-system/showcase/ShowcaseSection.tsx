import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

export interface ShowcaseSectionProps {
  id: string;
  title: string;
  /** De onde vem no guia e como usar. */
  description?: ReactNode;
  children: ReactNode;
}

/** Seção da vitrine: título, referência ao guia e os exemplos. */
export function ShowcaseSection({ id, title, description, children }: ShowcaseSectionProps) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex scroll-mt-24 flex-col gap-5">
      <div className="max-w-prose-box">
        <h2 id={`${id}-title`} className="page-title text-fg">
          {title}
        </h2>
        {description ? <p className="body-text mt-1.5 text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** Um exemplo com legenda (nome do componente/variação). */
export function Specimen({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <figure className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex min-w-0 flex-wrap items-center gap-3">{children}</div>
      <figcaption className="micro-meta text-fg-secondary">{label}</figcaption>
    </figure>
  );
}
