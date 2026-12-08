import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

export interface EmptyStateProps {
  /** Ícone (lucide) dentro de um círculo com borda fina. */
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  /** Ação principal (ex.: <Button variant="primary">). */
  action?: ReactNode;
  /** Nível do título (padrão h2). */
  as?: 'h2' | 'h3';
  className?: string;
}

/** Estado vazio honesto: diz o que não há e, quando existe, o próximo passo. Sem números inventados. */
export function EmptyState({ icon, title, description, action, as: Heading = 'h2', className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center px-4 py-10 text-center', className)}>
      {icon ? (
        <span
          aria-hidden="true"
          className="mb-4 inline-grid size-12 place-items-center rounded-pill border border-line text-fg [&_svg]:size-5 [&_svg]:stroke-[1.5]"
        >
          {icon}
        </span>
      ) : null}
      <Heading className="section-title text-fg">{title}</Heading>
      {description ? <div className="body-text mt-1.5 max-w-md text-fg-muted">{description}</div> : null}
      {action ? <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}
