import { DESTINATION_LABELS, type PublicationMode, type PublicationTarget } from '@octopus/shared';
import { ExternalLink, Info, RotateCcw } from 'lucide-react';
import { memo, useId, useState } from 'react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { Button, NetworkBadge, StatusPill } from '@/design-system';
import { describeTarget, destinationText, handleOf, ownTextOf } from '../tracking';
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
  /** Intervalo entre perfis da publicação (decisão P2): com ele, a entrega que ainda não saiu mostra a hora prevista. */
  staggerMinutes?: number;
}

/**
 * Texto próprio do perfil (variação por perfil, decisão P2): diz que esta entrega não usa o texto da rede, deixa
 * ver o texto e copiar. No rascunho do TikTok quem copia é "Copiar legenda" (com este mesmo texto).
 */
function OwnText({ target, showCopy }: { target: PublicationTarget; showCopy: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const text = target.text;
  const copyable = ownTextOf(target);
  if (!text || !copyable) return null;
  const title = text.title?.trim() ?? '';
  return (
    <div data-part="own-text" className="mt-1.5 flex min-w-0 flex-col items-start gap-1">
      <p className="micro-meta flex flex-wrap items-center gap-x-2 text-fg-secondary">
        <span>Texto próprio deste perfil</span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${open ? 'Ocultar' : 'Ver'} o texto próprio de ${target.profile.name}`}
          className="touch-target font-semibold text-fg underline underline-offset-2"
          onClick={() => setOpen((current) => !current)}
        >
          {open ? 'Ocultar texto' : 'Ver texto'}
        </button>
      </p>
      <div id={panelId} hidden={!open} className="w-full rounded-inner bg-canvas px-3 py-2">
        {title ? (
          <p className="card-label break-words font-semibold text-fg">
            <span className="sr-only">Título: </span>
            {title}
          </p>
        ) : null}
        <p className="micro-meta whitespace-pre-wrap break-words text-fg">{text.body}</p>
      </div>
      {showCopy ? <CopyCaptionButton kind="own-text" caption={copyable} profileName={target.profile.name} /> : null}
    </div>
  );
}

/**
 * Uma entrega (perfil × destino): selo da rede, perfil, destino, situação em pílula e o complemento do momento
 * (RF-14) — horário agendado, próxima tentativa, liberação do limite com o motivo da espera (aviso, não erro),
 * link do post (RF-23), rascunho no TikTok com a instrução e "Copiar legenda" (D15) ou o motivo do erro, sempre visível, com atalho para Conexões quando é lá que se resolve.
 * Com variação por perfil (P2), a entrega que tem texto próprio diz isso e deixa ver e copiar; com intervalo entre
 * perfis, a que ainda não saiu mostra a hora prevista.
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
  staggerMinutes = 0,
}: TargetRowProps) {
  const { profile } = target;
  const view = describeTarget(target, mode, today, staggerMinutes);
  // No rascunho do TikTok, a legenda a copiar é a do próprio perfil, quando ele tem texto próprio.
  const caption = view.tiktokDraft ? (target.text?.body.trim() || tiktokCaption) : null;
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
            <OwnText target={target} showCopy={!caption} />
            {caption ? <CopyCaptionButton caption={caption} profileName={profile.name} /> : null}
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
