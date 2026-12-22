import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { Card, cn, InlineAlert } from '@/design-system';
import { STEP_DOM_ID, stepTitleId, type ServerProblem, type StepId } from '../publish-model';

/** Recusa do servidor mostrada dentro do passo a que ela se refere. */
export function ServerProblems({
  problems,
  onDismiss,
  onPublishWithoutVariation,
}: {
  problems: readonly ServerProblem[];
  onDismiss: () => void;
  /** Publica de novo sem o texto diferente em cada perfil (recusas da IA ao criar). */
  onPublishWithoutVariation?: (() => void) | undefined;
}) {
  if (problems.length === 0) return null;
  return (
    <div className="mb-4 flex flex-col gap-2">
      {problems.map((problem) => (
        <InlineAlert key={`${problem.step}-${problem.title}`} title={problem.title}>
          {problem.messages.length === 1 ? (
            <p>{problem.messages[0]}</p>
          ) : (
            <ul className="list-disc pl-4">
              {problem.messages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {problem.connections ? (
              <Link to={PATHS.connections} className="font-semibold underline">
                Abrir Conexões
              </Link>
            ) : null}
            {problem.withoutVariation && onPublishWithoutVariation ? (
              <button type="button" className="font-semibold underline" onClick={onPublishWithoutVariation}>
                Publicar sem a variação
              </button>
            ) : null}
            <button type="button" className="font-semibold underline" onClick={onDismiss}>
              Fechar aviso
            </button>
          </p>
        </InlineAlert>
      ))}
    </div>
  );
}

export interface StepCardProps {
  step: StepId;
  number: number;
  title: string;
  description: ReactNode;
  /** Ação do passo, no topo direito do cartão. */
  action?: ReactNode;
  problems: readonly ServerProblem[];
  onDismissProblems: () => void;
  /** Ver `ServerProblems`. */
  onPublishWithoutVariation?: (() => void) | undefined;
  children: ReactNode;
  className?: string;
}

/**
 * Cartão de um passo da aba Publicar: número no círculo do topo esquerdo, ação no topo direito (anatomia do
 * guia §5.1) e, antes do conteúdo, o que o servidor recusou neste passo.
 */
export function StepCard({
  step,
  number,
  title,
  description,
  action,
  problems,
  onDismissProblems,
  onPublishWithoutVariation,
  children,
  className,
}: StepCardProps) {
  const titleId = stepTitleId(step);
  return (
    <Card
      as="section"
      id={STEP_DOM_ID[step]}
      aria-label={`Passo ${number}: ${title}`}
      className={cn('@container min-w-0 scroll-mt-24', className)}
    >
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <span
          aria-hidden="true"
          className="card-label tabular inline-grid size-circle shrink-0 place-items-center rounded-pill border border-line font-semibold text-fg"
        >
          {number}
        </span>
        <div className="min-w-0 flex-1 basis-48">
          <h2 id={titleId} tabIndex={-1} className="section-title text-fg">
            <span className="sr-only">Passo {number}: </span>
            {title}
          </h2>
          <p className="body-text mt-0.5 text-fg-muted">{description}</p>
        </div>
        {action ? <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
      </div>
      <ServerProblems
        problems={problems}
        onDismiss={onDismissProblems}
        onPublishWithoutVariation={onPublishWithoutVariation}
      />
      {children}
    </Card>
  );
}
