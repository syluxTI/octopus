import { NETWORK_LABELS, type Profile } from '@octopus/shared';
import { ExternalLink } from 'lucide-react';
import { Avatar, ConnectionStatusPill, formatCompact, notify, Switch } from '@/design-system';
import { errorMessage } from '@/lib/api';
import { destinationText, handleOf, safeExternalUrl, statusReasonOf } from '../connection-view';
import { useSetProfileEnabled } from '../queries';

function audienceText(profile: Profile): string | null {
  if (profile.followerCount === null) return null;
  const count = profile.followerCount;
  if (profile.kind === 'YOUTUBE_CHANNEL') return `${formatCompact(count)} ${count === 1 ? 'inscrito' : 'inscritos'}`;
  return `${formatCompact(count)} ${count === 1 ? 'seguidor' : 'seguidores'}`;
}

export interface ProfileRowProps {
  profile: Profile;
  /** true quando a própria conexão já mostra a pendência: a situação do perfil não se repete. */
  connectionNeedsAttention: boolean;
}

/**
 * Um perfil da conexão (fanpage, conta do Instagram ou do TikTok, canal do YouTube): quem é, os destinos que
 * atende e o interruptor que o liga ou desliga na seleção de destinos (PATCH /profiles/:id).
 */
export function ProfileRow({ profile, connectionNeedsAttention }: ProfileRowProps) {
  const setEnabled = useSetProfileEnabled();
  // Enquanto a API responde, o interruptor já mostra a escolha e fica travado (sem duplo envio).
  const enabled = setEnabled.isPending ? setEnabled.variables.enabled : profile.enabled;
  const handle = handleOf(profile.username);
  const audience = audienceText(profile);
  const url = safeExternalUrl(profile.url);
  const showOwnStatus = profile.status !== 'ACTIVE' && !connectionNeedsAttention;

  const toggle = (next: boolean) => {
    if (setEnabled.isPending) return;
    setEnabled.mutate(
      { id: profile.id, enabled: next },
      {
        onSuccess: (updated) =>
          notify.success(
            updated.enabled ? 'Perfil ligado' : 'Perfil desligado',
            updated.enabled
              ? `${updated.name} voltou à seleção de destinos.`
              : `${updated.name} saiu da seleção de destinos.`,
          ),
        onError: (error) =>
          notify.error(`Não foi possível ${next ? 'ligar' : 'desligar'} ${profile.name}`, errorMessage(error)),
      },
    );
  };

  return (
    <li data-profile={profile.id} data-enabled={enabled} className="@container rounded-inner bg-canvas px-3.5 py-3">
      {/* Pela largura do próprio item (não da janela): lado a lado quando cabe, empilhado quando o cartão é estreito. */}
      <div className="flex flex-col gap-1.5 @lg:grid @lg:grid-cols-[minmax(0,1fr)_16rem] @lg:items-center @lg:gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <Avatar name={profile.name} src={profile.avatarUrl} decorative />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="card-label min-w-0 break-words text-fg">{profile.name}</p>
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Abrir ${profile.name} no ${NETWORK_LABELS[profile.network]} (nova aba)`}
                  className="touch-target inline-grid size-5 shrink-0 place-items-center rounded-pill text-fg-muted transition-colors duration-(--duration-fast) hover:text-fg"
                >
                  <ExternalLink aria-hidden="true" className="size-3.5 stroke-[1.75]" />
                </a>
              ) : null}
            </div>
            {handle || audience ? (
              <p className="micro-meta truncate text-fg-muted">{[handle, audience].filter(Boolean).join(' · ')}</p>
            ) : null}
            <ul aria-label={`Destinos de ${profile.name}`} className="mt-1.5 flex list-none flex-wrap gap-1">
              {profile.destinations.map((destination) => (
                <li
                  key={destination}
                  className="micro-meta rounded-pill border border-line-control bg-card px-2 py-0.5 text-fg-muted"
                >
                  {destinationText(destination)}
                </li>
              ))}
            </ul>
            {showOwnStatus ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                <ConnectionStatusPill status={profile.status} size="sm" />
                <p className="micro-meta text-alert-ink">{statusReasonOf(profile.status, profile.statusReason)}</p>
              </div>
            ) : null}
          </div>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={toggle}
          disabled={setEnabled.isPending}
          label={
            <>
              Usar <span className="sr-only">{profile.name}</span> como destino
            </>
          }
          description={
            enabled ? 'Aparece na seleção de destinos.' : 'Desligado: não aparece na seleção de destinos.'
          }
          className="min-w-0"
        />
      </div>
    </li>
  );
}
