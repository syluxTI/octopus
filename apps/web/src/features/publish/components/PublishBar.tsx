import type { PublicationMode } from '@octopus/shared';
import { Send } from 'lucide-react';
import { useId } from 'react';
import { Button, Card } from '@/design-system';
import type { PublishIssue, PublishSummary, ServerProblem } from '../publish-model';
import { ServerProblems } from './StepCard';
import { TiktokDraftNotice } from './TiktokDraftNotice';

export interface PublishBarProps {
  summary: PublishSummary;
  /** O que impede publicar agora; vazio = pode publicar. */
  issues: readonly PublishIssue[];
  /** Leva a pessoa até o passo (e o vídeo/destino) do problema. */
  onGoToIssue: (issue: PublishIssue) => void;
  mode: PublicationMode;
  /** "5 de dezembro de 2026 às 17:30" quando há agendamento válido. */
  scheduleLabel: string | null;
  /** Há conta do TikTok entre os destinos: o resumo lembra que o vídeo vai como rascunho. */
  tiktok: boolean;
  /** "Texto diferente em cada perfil" está ligado. */
  variation: boolean;
  /** Previsão do intervalo entre perfis ("O último perfil de Instagram sai cerca de..."), quando há. */
  staggerNote: string | null;
  pending: boolean;
  onPublish: () => void;
  /** Recusas do servidor que não pertencem a um passo. */
  problems: readonly ServerProblem[];
  onDismissProblems: () => void;
}

/**
 * Fecho da aba Publicar (RF-12): a conta do que será criado, o que ainda falta e o botão único que cria tudo
 * com UM clique (POST /publications).
 */
export function PublishBar({
  summary,
  issues,
  onGoToIssue,
  mode,
  scheduleLabel,
  tiktok,
  variation,
  staggerNote,
  pending,
  onPublish,
  problems,
  onDismissProblems,
}: PublishBarProps) {
  const issuesId = useId();
  const blocked = issues.length > 0;
  const scheduled = mode === 'SCHEDULED';

  return (
    <Card as="section" aria-label="Resumo e publicação" className="min-w-0">
      <ServerProblems problems={problems} onDismiss={onDismissProblems} />

      <p className="micro-meta text-fg-secondary">Resumo</p>
      <p role="status" data-part="summary" className="section-title tabular mt-1 break-words text-fg">
        {summary.text}
      </p>
      <p className="micro-meta mt-1 text-fg-muted">
        {scheduled
          ? scheduleLabel
            ? `Agendado para ${scheduleLabel}, horário de Brasília.`
            : 'Agendado: falta escolher a data e a hora.'
          : 'Vai para a fila de envio na hora.'}
      </p>
      {variation || staggerNote ? (
        <p data-part="options" className="micro-meta mt-1 text-fg-muted">
          {[variation ? 'Texto diferente em cada perfil, pela IA.' : null, staggerNote].filter(Boolean).join(' ')}
        </p>
      ) : null}

      {blocked ? (
        <div id={issuesId} className="mt-4 rounded-inner bg-alert-soft p-3">
          <p className="card-label text-alert-ink">Para publicar, falta:</p>
          <ul aria-label="O que falta para publicar" className="mt-1 flex list-none flex-col">
            {issues.map((issue) => (
              <li key={issue.id}>
                <button
                  type="button"
                  className="body-text touch-target w-full rounded-tick py-1 text-left text-fg underline decoration-line-control underline-offset-2 hover:decoration-current"
                  onClick={() => onGoToIssue(issue)}
                >
                  {issue.message}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tiktok ? <TiktokDraftNotice videoCount={summary.videos} className="mt-4" /> : null}

      <Button
        variant="primary"
        size="lg"
        fullWidth
        className="mt-4"
        leftIcon={<Send />}
        disabled={blocked}
        loading={pending}
        aria-describedby={blocked ? issuesId : undefined}
        onClick={onPublish}
      >
        {scheduled ? 'Agendar publicação' : 'Publicar agora'}
      </Button>
    </Card>
  );
}
