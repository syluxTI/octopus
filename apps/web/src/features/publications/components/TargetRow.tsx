import { DESTINATION_LABELS, type PublicationMode, type PublicationTarget } from '@polvo/shared';
import { ExternalLink, Info, RotateCcw } from 'lucide-react';
import { memo } from 'react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { Button, NetworkBadge, StatusPill } from '@/design-system';
import { describeTarget, destinationText, handleOf } from '../tracking';
import { CopyCaptionButton } from './CopyCaptionButton';

export interface TargetRowProps {
  target: PublicationTarget;
  /** Modo da publicação (decide como aparece a entrega recém-criada). */
  mode: PublicationMode;
  /** Dia de hoje em Brasília ("2026-12-02"). */
  today: string;
  /** Esta entrega está sendo reenviada agora. */
  retrying: boolean;
  /** Há outra ação em andamento na publicação: o reenvio fica indisponível. */
  busy: boolean;
  onRetry: (target: PublicationTarget) => void;
  /** Legenda sugerida do TikTok (texto do destino TIKTOK_VIDEO da publicação), para copiar no rascunho. */
  tiktokCaption?: string | null;
}

/**
 * Uma entrega (perfil × destino): selo da rede, perfil, destino, situação em pílula e o complemento do momento
 * (RF-14) — horário agendado, próxima tentativa, liberação do limite com o motivo da espera (aviso, não erro),
 * link do post (RF-23), rascunho no TikTok com a instrução e "Copiar legenda" (D15) ou o motivo do erro, sempre visível, com atalho para Conexões quando é lá que se resolve.
 * Empilha quando a lista é estreita (celular); fica em linha quando há largura.
 * Só redesenha quando a própria entrega muda: os eventos de um lote grande não mexem nas demais linhas.
 */
export const TargetRow = memo(function TargetRow({
  target,
  mode,
  today,
  retrying,
  busy,
  onRetry,
  tiktokCaption = null,
}: TargetRowProps) {
  const { profile } = target;
  const view = describeTarget(target, mode, today);
  const destination = destinationText(target.destination);
  const meta = [handleOf(profile.username), destination].filter(Boolean).join(' · ');

  return (
    <li
      data-target={target.id}
      data-status={target.status}
      data-group={view.group}
      className="@container border-t border-line py-3 first:border-t-0"
    >
      <div className="flex flex-col gap-2 @xl:flex-row @xl:items-start @xl:gap-4">
        <div className="flex min-w-0 items-start gap-3 @xl:w-2/5 @xl:shrink-0">
          <NetworkBadge network={profile.network} size="sm" alert={view.error !== null} />
          <div className="min-w-0 flex-1">
            <p className="card-label break-words text-fg">{profile.name}</p>
            <p className="micro-meta break-words text-fg-muted">{meta}</p>
          </div>
        </div>

        {/* No celular, situação e ação alinham com o texto do perfil (depois do selo). */}
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-2 pl-10 @xl:pl-0">
          <div className="min-w-0 flex-1 basis-56">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <StatusPill tone={view.tone} size="sm">
                {view.label}
              </StatusPill>
              {view.detail ? <span className="micro-meta text-fg-muted">{view.detail}</span> : null}
              {view.permalink ? (
                <a
                  href={view.permalink}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Ver post de ${profile.name} no ${DESTINATION_LABELS[target.destination]} (nova aba)`}
                  className="micro-meta touch-target inline-flex items-center gap-1 font-semibold text-fg underline underline-offset-2"
                >
                  Ver post
                  <ExternalLink aria-hidden="true" className="size-3.5 stroke-[1.75]" />
                </a>
              ) : null}
            </div>
            {view.error ? (
              <p data-part="error" className="micro-meta mt-1.5 break-words text-alert-ink">
                {view.error}{' '}
                {view.connectionsLink ? (
                  <Link to={PATHS.connections} className="font-semibold underline underline-offset-2">
                    {view.connectionsLink}
                  </Link>
                ) : null}
              </p>
            ) : null}
            {view.notice ? (
              <p
                data-part="notice"
                className="micro-meta mt-1.5 flex items-start gap-1.5 break-words text-fg-secondary"
              >
                <Info aria-hidden="true" className="mt-px size-3.5 shrink-0 stroke-[1.75]" />
                <span className="min-w-0">{view.notice}</span>
              </p>
            ) : null}
            {view.note ? (
              <p data-part="note" className="micro-meta mt-1.5 break-words text-fg-muted">
                {view.note}
              </p>
            ) : null}
            {view.tiktokDraft && tiktokCaption ? <CopyCaptionButton caption={tiktokCaption} profileName={profile.name} /> : null}
          </div>
          {view.canRetry ? (
            <Button
              size="sm"
              variant="secondary"
              leftIcon={<RotateCcw />}
              aria-label={`Reenviar para ${profile.name} (${destination})`}
              loading={retrying}
              disabled={busy && !retrying}
              onClick={() => onRetry(target)}
            >
              Reenviar
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
});
