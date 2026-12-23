import { DESTINATION_FORMAT_LABELS, DESTINATION_LABELS, DESTINATIONS, NETWORK_LABELS, type Destination } from '@octopus/shared';
import { Link2 } from 'lucide-react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import {
  Button,
  Checkbox,
  ConnectionStatusPill,
  EmptyState,
  InlineAlert,
  NetworkBadge,
  pluralize,
  Skeleton,
  StatusPill,
  TogglePill,
} from '@/design-system';
import { destinationText, handleOf } from '@/features/connections/connection-view';
import type { PublishDraft, PublishDraftStore, TargetRef } from '../draft-store';
import {
  compatibilityProblems,
  compatibilityWarnings,
  hasShortDurationVideo,
  isBlockFull,
  isDestinationFull,
  selectAll,
  targetKey,
  toggleBlock,
  toggleDestination,
  toggleTarget,
  YOUTUBE_BOTH_SHORT_NOTICE,
  type ProfileEntry,
  type ProfileGroup,
  type ServerProblem,
  type ShortcutContext,
} from '../publish-model';
import { DestinationOptions } from './DestinationOptions';
import { StepCard } from './StepCard';
import { TiktokDraftNotice } from './TiktokDraftNotice';

function ConnectionsLink({ children = 'Abrir Conexões' }: { children?: string }) {
  return (
    <Link to={PATHS.connections} className="font-semibold text-fg underline">
      {children}
    </Link>
  );
}

interface ProfileTileProps {
  entry: ProfileEntry;
  /** Destinos efetivamente marcados neste perfil. */
  marked: ReadonlySet<Destination>;
  /** Destino sugerido para canal do YouTube, quando há vídeo pronto no lote. */
  suggestion: Destination | null;
  /** Há no lote vídeo com duração de Short (o YouTube o exibe como Short, qualquer que seja o destino). */
  shortVideo: boolean;
  /** Recusa do servidor para este perfil. */
  serverMessage: string | undefined;
  onToggle: (destination: Destination, on: boolean) => void;
}

/** Um perfil da grade: selo da rede, nome, situação e a caixa de cada destino que ele atende. */
function ProfileTile({ entry, marked, suggestion, shortVideo, serverMessage, onToggle }: ProfileTileProps) {
  const { profile } = entry;
  const disabled = entry.unavailable !== null;
  const network = NETWORK_LABELS[profile.network];
  const handle = handleOf(profile.username);
  const both = profile.destinations.length > 1 && profile.destinations.every((destination) => marked.has(destination));
  const [single] = profile.destinations;

  return (
    <li
      data-profile={profile.id}
      data-selected={marked.size > 0 || undefined}
      data-unavailable={disabled || undefined}
      className="flex min-w-0 flex-col gap-1 rounded-inner bg-card px-3 py-2.5"
    >
      <div className="flex min-w-0 items-start gap-3">
        <NetworkBadge network={profile.network} size="sm" alert={entry.status !== 'ACTIVE'} className="mt-1.5" />
        <div className="min-w-0 flex-1">
          {profile.destinations.length === 1 && single ? (
            <Checkbox
              checked={marked.has(single)}
              disabled={disabled}
              onCheckedChange={(on) => onToggle(single, on)}
              label={
                <>
                  <span className="sr-only">{network}: </span>
                  <span className="card-label break-words">{profile.name}</span>
                </>
              }
              description={[handle, destinationText(single)].filter(Boolean).join(' · ')}
            />
          ) : (
            <>
              <p className="card-label break-words pt-2 text-fg">{profile.name}</p>
              {handle ? <p className="micro-meta truncate text-fg-muted">{handle}</p> : null}
              <div role="group" aria-label={`Destinos de ${profile.name}`} className="flex flex-wrap gap-x-5">
                {profile.destinations.map((destination) => (
                  <Checkbox
                    key={destination}
                    checked={marked.has(destination)}
                    disabled={disabled}
                    onCheckedChange={(on) => onToggle(destination, on)}
                    label={
                      <>
                        <span className="sr-only">
                          {network}: {profile.name},{' '}
                        </span>
                        {DESTINATION_FORMAT_LABELS[destination]}
                        {suggestion === destination ? <span className="micro-meta text-fg-secondary"> · sugerido</span> : null}
                      </>
                    }
                  />
                ))}
              </div>
            </>
          )}
        </div>
        <div className="shrink-0 pt-2">
          {entry.status === 'ACTIVE' && !profile.enabled ? (
            <StatusPill tone="muted" size="sm">
              Desligado
            </StatusPill>
          ) : (
            <ConnectionStatusPill status={entry.status} size="sm" />
          )}
        </div>
      </div>

      {entry.unavailable !== null ? (
        <p className="micro-meta pl-10 text-fg-muted">
          {entry.unavailable} <ConnectionsLink>Resolver em Conexões</ConnectionsLink>
        </p>
      ) : null}
      {both && shortVideo ? (
        <p data-part="youtube-both" className="micro-meta pl-10 text-fg-muted">
          {YOUTUBE_BOTH_SHORT_NOTICE}
        </p>
      ) : null}
      {suggestion === 'YOUTUBE_SHORTS' && profile.destinations.includes('YOUTUBE_SHORTS') && !disabled && !both ? (
        <p className="micro-meta pl-10 text-fg-muted">
          Os vídeos do lote têm duração de Short: o YouTube os publica como Shorts, mesmo enviados como Vídeo.
        </p>
      ) : null}
      {serverMessage ? <p className="micro-meta pl-10 font-medium text-alert-ink">{serverMessage}</p> : null}
    </li>
  );
}

export interface ProfilesStepProps {
  store: PublishDraftStore;
  draft: PublishDraft;
  /** Situação de GET /blocks. */
  loading: boolean;
  loadError: string | null;
  onRetryLoad: () => void;
  groups: readonly ProfileGroup[];
  context: ShortcutContext;
  /** Alvos efetivos (os que vão no envio). */
  targets: readonly TargetRef[];
  destinations: readonly Destination[];
  /** Vídeos do lote (cada um vira um rascunho em cada conta do TikTok marcada). */
  videoCount: number;
  problems: readonly ServerProblem[];
  onDismissProblems: () => void;
}

/**
 * Passo 3 — perfis (RF-11): grade por bloco com atalhos (rede inteira, bloco, todos, limpar), avisos de vídeo que
 * um destino não aceita, aviso do TikTok (vai como rascunho) e opções por destino do YouTube e do Instagram.
 */
export function ProfilesStep({
  store,
  draft,
  loading,
  loadError,
  onRetryLoad,
  groups,
  context,
  targets,
  destinations,
  videoCount,
  problems,
  onDismissProblems,
}: ProfilesStepProps) {
  const marked = new Map<string, Set<Destination>>();
  for (const target of targets) {
    const set = marked.get(target.profileId) ?? new Set<Destination>();
    set.add(target.destination);
    marked.set(target.profileId, set);
  }
  const available = DESTINATIONS.filter((destination) =>
    groups.some((group) => group.entries.some((entry) => entry.unavailable === null && entry.profile.destinations.includes(destination))),
  );
  const anySelectable = available.length > 0;
  const hasReadyVideo = draft.videos.some((video) => video.status === 'ready');
  const incompatible = compatibilityProblems(draft.videos, destinations);
  const warnings = compatibilityWarnings(draft.videos, destinations).filter(
    // O aviso de Short do YouTube já aparece no próprio canal.
    (note) => note.destination !== 'YOUTUBE_VIDEO' || !note.messages.every((message) => message.includes('Short')),
  );
  const shortVideo = hasShortDurationVideo(draft.videos);
  const hasTiktok = destinations.includes('TIKTOK_VIDEO');
  const serverMessages = new Map(problems.flatMap((problem) => problem.profiles ?? []).map((item) => [item.profileId, item.message]));
  const selectedProfiles = new Set(targets.map((target) => target.profileId)).size;

  return (
    <StepCard
      step="profiles"
      number={3}
      title="Perfis"
      description="Marque onde este lote vai ser publicado. Só entram perfis conectados, ligados e com a conexão ativa."
      problems={problems}
      onDismissProblems={onDismissProblems}
    >
      {loadError && groups.length === 0 ? (
        <InlineAlert title="Não foi possível carregar os perfis">
          {loadError}{' '}
          <button type="button" className="font-semibold underline" onClick={onRetryLoad}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : loading ? (
        <div aria-busy="true" className="flex flex-col gap-3">
          <span role="status" className="sr-only">
            Carregando os perfis
          </span>
          <Skeleton className="h-pill-sm w-2/3" />
          <Skeleton shape="block" className="h-40" />
        </div>
      ) : groups.length === 0 ? (
        <EmptyState
          as="h3"
          icon={<Link2 />}
          title="Nenhum perfil conectado"
          description="Para publicar, conecte ao menos uma conta de Instagram, TikTok, Facebook ou YouTube pelo login oficial da rede. Isso é feito na aba Conexões."
          action={
            <Button asChild variant="primary">
              <Link to={PATHS.connections}>Abrir Conexões</Link>
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-4">
          {!anySelectable ? (
            <InlineAlert tone="info" title="Nenhum perfil pode receber publicação agora">
              Os perfis abaixo estão desligados ou com a conexão pendente. <ConnectionsLink>Resolver em Conexões</ConnectionsLink>
            </InlineAlert>
          ) : (
            <div role="group" aria-label="Atalhos de seleção" className="flex flex-wrap items-center gap-1.5">
              <span className="micro-meta mr-1 text-fg-secondary">Rede inteira</span>
              {available.map((destination) => (
                <TogglePill
                  key={destination}
                  pressed={isDestinationFull(targets, context, destination)}
                  onPressedChange={(on) => store.setTargets((current) => toggleDestination(current, context, destination, on))}
                >
                  {DESTINATION_LABELS[destination]}
                </TogglePill>
              ))}
              <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
              <Button size="sm" onClick={() => store.setTargets((current) => selectAll(current, context))}>
                Todos
              </Button>
              <Button size="sm" variant="ghost" disabled={draft.targets.length === 0} onClick={() => store.setTargets(() => [])}>
                Limpar
              </Button>
            </div>
          )}

          <p role="status" className="micro-meta tabular text-fg-secondary">
            {targets.length === 0
              ? 'Nenhum perfil marcado'
              : `${pluralize(selectedProfiles, 'perfil marcado', 'perfis marcados')}${
                  targets.length !== selectedProfiles ? ` · ${targets.length} destinos` : ''
                }`}
          </p>

          <div className="grid items-start gap-3 @3xl:grid-cols-2">
            {groups.map((group) => {
              const selectableHere = group.entries.some((entry) => entry.unavailable === null);
              return (
                <section key={group.blockId} aria-label={`Bloco ${group.blockName}`} className="min-w-0 rounded-inner bg-canvas p-2.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
                    <h3 className="card-label min-w-0 break-words text-fg">{group.blockName}</h3>
                    <TogglePill
                      size="xs"
                      disabled={!selectableHere}
                      aria-label={`Bloco inteiro: ${group.blockName}`}
                      pressed={isBlockFull(targets, context, group.blockId)}
                      onPressedChange={(on) => store.setTargets((current) => toggleBlock(current, context, group.blockId, on))}
                    >
                      Bloco inteiro
                    </TogglePill>
                  </div>
                  <ul className="flex list-none flex-col gap-1.5">
                    {group.entries.map((entry) => (
                      <ProfileTile
                        key={entry.profile.id}
                        entry={entry}
                        marked={marked.get(entry.profile.id) ?? new Set()}
                        suggestion={hasReadyVideo && entry.profile.destinations.length > 1 ? context.youtube : null}
                        shortVideo={shortVideo}
                        serverMessage={serverMessages.get(entry.profile.id)}
                        onToggle={(destination, on) =>
                          store.setTargets((current) => toggleTarget(current, { profileId: entry.profile.id, destination }, on))
                        }
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>

          {incompatible.length > 0 ? (
            <InlineAlert title="Há vídeo que um destino marcado não aceita">
              <ul className="list-disc pl-4">
                {incompatible.map((note) => (
                  <li key={targetKey(note.videoKey, note.destination)}>
                    “{note.videoName}” não pode ir para {DESTINATION_LABELS[note.destination]}: {note.messages.join('; ')}.{' '}
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={() => store.setTargets((current) => toggleDestination(current, context, note.destination, false))}
                    >
                      Desmarcar {DESTINATION_LABELS[note.destination]}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-1">Desmarque o destino ou tire o vídeo do lote para poder publicar.</p>
            </InlineAlert>
          ) : null}

          {warnings.length > 0 ? (
            <InlineAlert tone="info" title="Antes de publicar">
              <ul className="list-disc pl-4">
                {warnings.map((note) => (
                  <li key={targetKey(note.videoKey, note.destination)}>
                    “{note.videoName}” em {DESTINATION_LABELS[note.destination]}: {note.messages.join('; ')}.
                  </li>
                ))}
              </ul>
            </InlineAlert>
          ) : null}

          {hasTiktok ? <TiktokDraftNotice videoCount={videoCount} boxed /> : null}

          {destinations.some((destination) => destination !== 'TIKTOK_VIDEO' && destination !== 'FACEBOOK_REELS') ? (
            <div className="flex flex-col gap-3 border-t border-line pt-4">
              <h3 className="card-label text-fg">Opções de publicação</h3>
              <div className="grid items-start gap-3 @3xl:grid-cols-2">
                <DestinationOptions
                  destinations={destinations}
                  youtube={draft.youtube}
                  instagram={draft.instagram}
                  onYoutubeChange={(patch) => store.setYoutubeOptions(patch)}
                  onInstagramChange={(patch) => store.setInstagramOptions(patch)}
                />
              </div>
            </div>
          ) : null}
        </div>
      )}
    </StepCard>
  );
}
