import {
  appDateTimeToUtc,
  BASE_TEXT_MAX,
  checkMediaCompatibility,
  connectionExpiredMetaSchema,
  DESTINATION_LABELS,
  DESTINATION_NETWORK,
  DESTINATION_RULES,
  DESTINATIONS,
  isShortDuration,
  MAX_STAGGER_MINUTES,
  MAX_TARGETS_PER_REQUEST,
  MEDIA_STATUS_LABELS,
  mediaInvalidMetaSchema,
  mediaNotReadyMetaSchema,
  NETWORK_LABELS,
  SHORTS_MAX_SECONDS,
  targetInvalidMetaSchema,
  textMissingMetaSchema,
  textTooLongMetaSchema,
  validateDestinationText,
  type Block,
  type ConnectionStatus,
  type CreatePublicationsRequest,
  type Destination,
  type Network,
  type Profile,
  type TargetInvalidReason,
  type TextIssue,
} from '@octopus/shared';
import { formatNumber } from '@/design-system';
import { statusReasonOf } from '@/features/connections/connection-view';
import { errorMessage, isApiError } from '@/lib/api';
import {
  countedVideos,
  isEdited,
  type DestinationDraftText,
  type DraftVideo,
  type PublishDraft,
  type TargetRef,
  type VideoText,
} from './draft-store';

/** Regras da aba Publicar que não dependem de componente: seleção, conferências, corpo do envio e erros. */

export type StepId = 'videos' | 'text' | 'profiles' | 'when';
/** id de cada cartão de passo na página (para levar a pessoa até o problema). */
export const STEP_DOM_ID: Record<StepId, string> = {
  videos: 'passo-videos',
  text: 'passo-texto',
  profiles: 'passo-perfis',
  when: 'passo-quando',
};

// ── Tempo ────────────────────────────────────────────────────────────────────
/** id do título de um passo: é para ele que o foco vai quando a tela leva a pessoa até um problema. */
export function stepTitleId(step: StepId): string {
  return `${STEP_DOM_ID[step]}-titulo`;
}

/** "0:42", "3:05", "1:02:10". */
export function formatDuration(durationMs: number): string {
  const total = Math.max(0, Math.round(durationMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

/** "90 segundos", "3 minutos", "1 minuto". */
export function formatLimit(seconds: number): string {
  if (seconds < 60 || seconds % 60 !== 0) return `${formatNumber(seconds)} segundos`;
  const minutes = seconds / 60;
  return minutes === 1 ? '1 minuto' : `${formatNumber(minutes)} minutos`;
}

/** Instante (UTC) de um dia e hora de parede em Brasília, ou null se algum dos dois está incompleto. */
export function scheduledInstant(day: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const instant = appDateTimeToUtc(day, time);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

// ── Perfis ───────────────────────────────────────────────────────────────────
export interface ProfileEntry {
  profile: Profile;
  /** Situação que vale para publicar: a do perfil ou, se ele está ativo, a da conexão por trás. */
  status: ConnectionStatus;
  /** Por que não pode receber publicação agora (null = pode ser marcado). */
  unavailable: string | null;
}

export interface ProfileGroup {
  blockId: string;
  blockName: string;
  entries: ProfileEntry[];
}

/** Ordem das redes na tela: a mesma dos destinos (Instagram, TikTok, Facebook, YouTube). */
const NETWORK_ORDER: Network[] = [...new Set(DESTINATIONS.map((destination) => DESTINATION_NETWORK[destination]))];

/**
 * Grade do passo 3: um grupo por bloco (na ordem de `position`), com os perfis que têm conta conectada.
 * Só pode ser marcado o perfil conectado, ligado e com conexão ativa; os demais levam o motivo.
 */
export function profileGroups(blocks: readonly Block[]): ProfileGroup[] {
  return [...blocks]
    .sort((a, b) => a.position - b.position)
    .map((block) => ({
      blockId: block.id,
      blockName: block.name,
      entries: [...block.connections]
        .sort((a, b) => NETWORK_ORDER.indexOf(a.network) - NETWORK_ORDER.indexOf(b.network))
        .flatMap((connection) =>
          connection.profiles
            .filter((profile) => profile.connected)
            .map((profile): ProfileEntry => {
              const status = profile.status !== 'ACTIVE' ? profile.status : connection.status;
              const reason = profile.status !== 'ACTIVE' ? profile.statusReason : connection.statusReason;
              if (status !== 'ACTIVE') return { profile, status, unavailable: statusReasonOf(status, reason) };
              if (!profile.enabled) return { profile, status, unavailable: 'Desligado na aba Conexões.' };
              return { profile, status, unavailable: null };
            }),
        ),
    }))
    .filter((group) => group.entries.length > 0);
}

export function targetKey(profileId: string, destination: Destination): string {
  return `${profileId}:${destination}`;
}

/** Destinos presentes nos alvos, na ordem das telas. */
export function destinationsOf(targets: readonly TargetRef[]): Destination[] {
  const present = new Set(targets.map((target) => target.destination));
  return DESTINATIONS.filter((destination) => present.has(destination));
}

export type YoutubeDestination = 'YOUTUBE_VIDEO' | 'YOUTUBE_SHORTS';

/**
 * Destino sugerido para um canal do YouTube: Shorts quando todos os vídeos prontos do lote têm duração de Short
 * (o YouTube os classifica assim de qualquer jeito); senão, Vídeo.
 */
export function suggestedYoutubeDestination(videos: readonly DraftVideo[]): YoutubeDestination {
  const durations = videos.flatMap((video) => (video.asset?.durationMs != null ? [video.asset.durationMs] : []));
  return durations.length > 0 && durations.every((duration) => isShortDuration(duration)) ? 'YOUTUBE_SHORTS' : 'YOUTUBE_VIDEO';
}

/** Destinos que um atalho marca em um perfil: o único que ele tem ou, no canal do YouTube, o sugerido. */
function shortcutDestinations(profile: Profile, current: readonly TargetRef[], youtube: YoutubeDestination): Destination[] {
  if (profile.destinations.length <= 1) return [...profile.destinations];
  // Canal que já tem destino marcado fica como está.
  if (current.some((target) => target.profileId === profile.id)) return [];
  return profile.destinations.includes(youtube) ? [youtube] : profile.destinations.slice(0, 1);
}

function selectable(groups: readonly ProfileGroup[]): Profile[] {
  return groups.flatMap((group) => group.entries.filter((entry) => entry.unavailable === null).map((entry) => entry.profile));
}

/** Tudo o que os atalhos precisam saber: a grade e a sugestão do YouTube. */
export interface ShortcutContext {
  groups: readonly ProfileGroup[];
  youtube: YoutubeDestination;
}

/** Liga ou desliga UM alvo. */
export function toggleTarget(targets: TargetRef[], ref: TargetRef, on: boolean): TargetRef[] {
  const without = targets.filter((target) => targetKey(target.profileId, target.destination) !== targetKey(ref.profileId, ref.destination));
  return on ? [...without, ref] : without;
}

/** Atalho "rede inteira": todos os perfis que atendem aquele destino. */
export function toggleDestination(targets: TargetRef[], context: ShortcutContext, destination: Destination, on: boolean): TargetRef[] {
  const without = targets.filter((target) => target.destination !== destination);
  if (!on) return without;
  const added = selectable(context.groups)
    .filter((profile) => profile.destinations.includes(destination))
    .map((profile) => ({ profileId: profile.id, destination }));
  return [...without, ...added];
}

/** Atalho "bloco inteiro". */
export function toggleBlock(targets: TargetRef[], context: ShortcutContext, blockId: string, on: boolean): TargetRef[] {
  const group = context.groups.find((item) => item.blockId === blockId);
  if (!group) return targets;
  const ids = new Set(group.entries.map((entry) => entry.profile.id));
  if (!on) return targets.filter((target) => !ids.has(target.profileId));
  const added = selectable([group]).flatMap((profile) =>
    shortcutDestinations(profile, targets, context.youtube).map((destination) => ({ profileId: profile.id, destination })),
  );
  return [...targets, ...added];
}

/** Atalho "todos". */
export function selectAll(targets: TargetRef[], context: ShortcutContext): TargetRef[] {
  const added = selectable(context.groups).flatMap((profile) =>
    shortcutDestinations(profile, targets, context.youtube).map((destination) => ({ profileId: profile.id, destination })),
  );
  return [...targets, ...added];
}

/** O destino está marcado em todos os perfis que o atendem? */
export function isDestinationFull(targets: readonly TargetRef[], context: ShortcutContext, destination: Destination): boolean {
  const profiles = selectable(context.groups).filter((profile) => profile.destinations.includes(destination));
  const marked = new Set(targets.filter((target) => target.destination === destination).map((target) => target.profileId));
  return profiles.length > 0 && profiles.every((profile) => marked.has(profile.id));
}

/** Todos os perfis marcáveis do bloco têm ao menos um destino marcado? */
export function isBlockFull(targets: readonly TargetRef[], context: ShortcutContext, blockId: string): boolean {
  const group = context.groups.find((item) => item.blockId === blockId);
  const profiles = group ? selectable([group]) : [];
  const marked = new Set(targets.map((target) => target.profileId));
  return profiles.length > 0 && profiles.every((profile) => marked.has(profile.id));
}

/**
 * Alvos que realmente vão no envio: os marcados que continuam podendo receber publicação. Perfil que expirou ou
 * foi desligado depois de marcado fica de fora (a tela mostra o motivo no próprio perfil) e volta sozinho quando o
 * impedimento some.
 */
export function effectiveTargets(targets: readonly TargetRef[], context: Pick<ShortcutContext, 'groups'>): TargetRef[] {
  const allowed = new Map(selectable(context.groups).map((profile) => [profile.id, profile]));
  return targets.filter((target) => allowed.get(target.profileId)?.destinations.includes(target.destination) ?? false);
}

// ── TikTok como rascunho (decisão D15) ───────────────────────────────────────
/** Rascunhos pendentes que cada conta do TikTok aceita em 24 horas (limite do contrato). */
export const TIKTOK_DRAFT_LIMIT = DESTINATION_RULES.TIKTOK_VIDEO.dailyLimitPerProfile;

export const TIKTOK_DRAFT_TITLE = 'TikTok: o vídeo vai como rascunho';

/** Como o TikTok recebe o vídeo: rascunho na caixa de entrada, e a pessoa conclui o post no aplicativo. */
export const TIKTOK_DRAFT_NOTICE =
  'No TikTok, o vídeo chega como rascunho na caixa de entrada de cada conta. Abra a notificação no app do TikTok para escolher quem vê e publicar. A legenda sugerida pode ser copiada depois, no acompanhamento da publicação.';

export const TIKTOK_DRAFT_LIMIT_NOTICE =
  TIKTOK_DRAFT_LIMIT !== null
    ? `Cada conta do TikTok aceita até ${formatNumber(TIKTOK_DRAFT_LIMIT)} rascunhos pendentes em 24 horas.`
    : null;

/** Lote com mais vídeos do que o limite de rascunhos: o que passa do limite aguarda a liberação. */
export function tiktokOverLimitNote(videoCount: number): string | null {
  if (TIKTOK_DRAFT_LIMIT === null || videoCount <= TIKTOK_DRAFT_LIMIT) return null;
  return `Este lote manda ${formatNumber(videoCount)} rascunhos para cada conta do TikTok marcada: os que passarem de ${formatNumber(TIKTOK_DRAFT_LIMIT)} ficam aguardando a liberação do limite.`;
}

export const TIKTOK_CAPTION_LABEL = 'Legenda sugerida (você cola no app do TikTok)';
export const TIKTOK_CAPTION_HINT =
  'O TikTok recebe só o vídeo, como rascunho. Copie esta legenda no acompanhamento da publicação e cole no app ao concluir o post.';

// ── Vídeo com o arquivo removido (decisão P6) ────────────────────────────────
/** O arquivo saiu do armazenamento para liberar espaço; histórico, miniatura e números continuam. */
export const MEDIA_PURGED_NOTICE = 'O arquivo deste vídeo foi removido para liberar espaço.';

/** O arquivo deste vídeo foi removido (`purgedAt` preenchido)? */
export function isPurged(media: { purgedAt?: string | null | undefined }): boolean {
  return media.purgedAt != null;
}

// ── Vídeo × destino ──────────────────────────────────────────────────────────
export interface CompatibilityNote {
  videoKey: string;
  videoName: string;
  destination: Destination;
  messages: string[];
}

/** Destinos marcados que NÃO aceitam algum vídeo do lote, com o motivo dado pelo servidor (`compatibility`). */
export function compatibilityProblems(videos: readonly DraftVideo[], destinations: readonly Destination[]): CompatibilityNote[] {
  const notes: CompatibilityNote[] = [];
  for (const video of videos) {
    const asset = video.asset;
    if (!asset) continue;
    for (const destination of destinations) {
      const fromServer = asset.compatibility.find((item) => item.destination === destination);
      let messages: string[] = [];
      if (fromServer) {
        if (!fromServer.ok) {
          messages = fromServer.reasons.length > 0 ? fromServer.reasons : [`${DESTINATION_LABELS[destination]} não aceita este vídeo.`];
        }
      } else if (asset.durationMs !== null) {
        // O servidor não informou este destino: confere com as mesmas regras do contrato.
        messages = checkMediaCompatibility(destination, { durationMs: asset.durationMs, sizeBytes: asset.sizeBytes }).reasons;
      }
      if (messages.length > 0) notes.push({ videoKey: video.key, videoName: video.name, destination, messages });
    }
  }
  return notes;
}

/** Avisos que não impedem publicar (o resultado depende da conta ou muda de formato). */
export function compatibilityWarnings(videos: readonly DraftVideo[], destinations: readonly Destination[]): CompatibilityNote[] {
  const notes: CompatibilityNote[] = [];
  for (const video of videos) {
    const asset = video.asset;
    if (!asset || asset.durationMs === null) continue;
    for (const destination of destinations) {
      const check = checkMediaCompatibility(destination, { durationMs: asset.durationMs, sizeBytes: asset.sizeBytes });
      if (check.ok && check.warnings.length > 0) {
        notes.push({ videoKey: video.key, videoName: video.name, destination, messages: check.warnings });
      }
    }
  }
  return notes;
}

/**
 * Canal com Vídeo e Shorts marcados ao mesmo tempo: são dois envios, um para cada destino (decisão P1). Aviso
 * informativo de quando há vídeo com duração de Short: o YouTube exibe os dois como Shorts no canal.
 */
export const YOUTUBE_BOTH_SHORT_NOTICE = `Vídeo e Shorts marcados: serão dois envios neste canal. Como o vídeo tem até ${formatLimit(SHORTS_MAX_SECONDS)}, o YouTube exibe os dois como Shorts.`;

/** Há no lote algum vídeo pronto com duração de Short? */
export function hasShortDurationVideo(videos: readonly DraftVideo[]): boolean {
  return videos.some((video) => video.asset?.durationMs != null && isShortDuration(video.asset.durationMs));
}

// ── Opções do envio (decisão P2) ─────────────────────────────────────────────
/** Intervalos oferecidos entre perfis da mesma rede, em minutos (0 = todos ao mesmo tempo), até o teto do contrato. */
export const STAGGER_CHOICES: readonly number[] = [0, 1, 2, 5, 10, 15, 30, 60, 120].filter(
  (minutes) => minutes <= MAX_STAGGER_MINUTES,
);

/** "5 min", "1 h", "1 h 30 min" — rótulo curto de um intervalo. */
export function staggerLabel(minutes: number): string {
  if (minutes <= 0) return 'Todos ao mesmo tempo';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours > 0 ? `${formatNumber(hours)} h` : null, rest > 0 ? `${formatNumber(rest)} min` : null].filter(Boolean).join(' ');
}

/** "5 minutos", "1 hora", "1 hora e 30 minutos". */
export function formatMinutesSpan(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts = [
    hours > 0 ? (hours === 1 ? '1 hora' : `${formatNumber(hours)} horas`) : null,
    rest > 0 ? (rest === 1 ? '1 minuto' : `${formatNumber(rest)} minutos`) : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' e ') : '0 minutos';
}

export interface StaggerForecast {
  network: Network;
  /** Entregas marcadas nessa rede (a que tem mais; vídeo e Shorts do mesmo canal contam como duas). */
  profiles: number;
  /** Minutos entre o primeiro e o último perfil dessa rede. */
  lastAfterMinutes: number;
  /** "O último perfil de Instagram sai cerca de 20 minutos depois do primeiro." */
  text: string;
}

/**
 * Previsão do intervalo entre perfis: o 1º perfil de cada rede sai no horário da publicação, o 2º N minutos
 * depois, o 3º 2N... Vale a rede com mais perfis marcados (as redes andam em paralelo). null = nada a escalonar
 * (intervalo zero, ou nenhuma rede com mais de um perfil).
 */
export function staggerForecast(targets: readonly TargetRef[], staggerMinutes: number): StaggerForecast | null {
  if (staggerMinutes <= 0) return null;
  const byNetwork = new Map<Network, Set<string>>();
  for (const target of targets) {
    const network = DESTINATION_NETWORK[target.destination];
    const profiles = byNetwork.get(network) ?? new Set<string>();
    // A API escalona por ENTREGA: vídeo e Shorts do mesmo canal ocupam duas posições seguidas do YouTube.
    profiles.add(`${target.profileId}:${target.destination}`);
    byNetwork.set(network, profiles);
  }
  let best: { network: Network; profiles: number } | null = null;
  for (const network of NETWORK_ORDER) {
    const profiles = byNetwork.get(network)?.size ?? 0;
    if (profiles > (best?.profiles ?? 1)) best = { network, profiles };
  }
  if (!best) return null;
  const lastAfterMinutes = (best.profiles - 1) * staggerMinutes;
  return {
    ...best,
    lastAfterMinutes,
    text: `O último perfil de ${NETWORK_LABELS[best.network]} sai cerca de ${formatMinutesSpan(lastAfterMinutes)} depois do primeiro.`,
  };
}

/** Por que "Texto diferente em cada perfil" não pode ser ligado sem a IA. */
export const VARY_TEXT_NEEDS_AI = 'Precisa da IA, que não está configurada neste servidor.';
export const VARY_TEXT_DESCRIPTION = 'A IA reescreve o texto de cada rede para cada perfil, mantendo a mensagem.';

// ── Texto ────────────────────────────────────────────────────────────────────
export interface DestinationTextState {
  destination: Destination;
  /** Não há texto para este destino. */
  missing: boolean;
  issues: TextIssue[];
}

/** Confere o texto de um destino como ele seria enviado (sem espaços nas pontas). */
export function destinationTextState(destination: Destination, text: DestinationDraftText | undefined): DestinationTextState {
  const title = text?.title.trim() ?? '';
  const body = text?.body.trim() ?? '';
  const hasTitle = DESTINATION_RULES[destination].titleMax !== null;
  // Com título (YouTube) a descrição pode ficar vazia; sem título, o texto é a legenda.
  const missing = !text || (hasTitle ? title === '' && body === '' : body === '');
  return {
    destination,
    missing,
    issues: missing ? [] : validateDestinationText(destination, { title: hasTitle ? title : null, body }),
  };
}

export function textStates(text: VideoText, destinations: readonly Destination[]): DestinationTextState[] {
  return destinations.map((destination) => destinationTextState(destination, text.byDestination[destination]));
}

/** De onde veio o texto de um destino e se foi alterado depois (os indicadores `aiGenerated` e `edited`). */
export function originLabel(text: DestinationDraftText | undefined): string {
  if (!text) return 'Sem texto ainda';
  const edited = isEdited(text);
  if (text.aiGenerated) return edited ? 'Gerado pela IA · editado' : 'Gerado pela IA';
  if (text.generated) return edited ? 'Cópia do texto-base · editada' : 'Cópia do texto-base';
  return 'Escrito à mão';
}

// ── O que falta para publicar ────────────────────────────────────────────────
export interface PublishIssue {
  id: string;
  step: StepId;
  message: string;
  videoKey?: string;
  destination?: Destination;
}

export interface IssueContext {
  draft: PublishDraft;
  /** Alvos efetivos (ver `effectiveTargets`). */
  targets: readonly TargetRef[];
  /** Agora, em milissegundos (o agendamento precisa estar no futuro). */
  now: number;
}

const BUSY_STATUSES = new Set(['checking', 'queued', 'uploading', 'finishing']);

/** Tudo o que impede publicar agora, na ordem dos passos. Lista vazia = pode publicar. */
export function collectIssues({ draft, targets, now }: IssueContext): PublishIssue[] {
  const issues: PublishIssue[] = [];
  const videos = countedVideos(draft);
  const many = videos.length > 1;
  const of = (video: DraftVideo) => (many ? ` de “${video.name}”` : '');
  const destinations = destinationsOf(targets);

  // 1. Vídeos
  if (videos.length === 0) issues.push({ id: 'videos-none', step: 'videos', message: 'Envie ou escolha ao menos um vídeo.' });
  const rejected = draft.videos.filter((video) => video.status === 'rejected');
  if (rejected.length > 0) {
    issues.push({
      id: 'videos-rejected',
      step: 'videos',
      message: rejected.length === 1 ? `Remova o vídeo recusado “${rejected[0]?.name ?? ''}”.` : `Remova os ${rejected.length} vídeos recusados.`,
    });
  }
  for (const video of videos) {
    if (video.status === 'confirm') {
      issues.push({ id: `video-confirm-${video.key}`, step: 'videos', videoKey: video.key, message: `Decida se “${video.name}” deve ser enviado mesmo assim ou removido.` });
    } else if (video.status === 'failed') {
      issues.push({ id: `video-failed-${video.key}`, step: 'videos', videoKey: video.key, message: `O envio de “${video.name}” falhou: tente de novo ou remova o vídeo.` });
    }
  }
  const busy = videos.filter((video) => BUSY_STATUSES.has(video.status));
  if (busy.length > 0) {
    issues.push({
      id: 'videos-busy',
      step: 'videos',
      message: busy.length === 1 ? `Aguarde o envio de “${busy[0]?.name ?? ''}” terminar.` : `Aguarde o envio de ${busy.length} vídeos terminar.`,
    });
  }

  // 2. Texto
  if (videos.length === 0 && draft.spareText.baseText.trim() === '') {
    issues.push({ id: 'text-base', step: 'text', message: 'Escreva o texto-base.' });
  }
  for (const video of videos) {
    const base = video.text.baseText.trim();
    if (base === '') {
      issues.push({ id: `text-base-${video.key}`, step: 'text', videoKey: video.key, message: `Escreva o texto-base${of(video)}.` });
    } else if (base.length > BASE_TEXT_MAX) {
      issues.push({
        id: `text-base-long-${video.key}`,
        step: 'text',
        videoKey: video.key,
        message: `O texto-base${of(video)} pode ter até ${formatNumber(BASE_TEXT_MAX)} caracteres (tem ${formatNumber(base.length)}).`,
      });
    }
    for (const state of textStates(video.text, destinations)) {
      const label = DESTINATION_LABELS[state.destination];
      if (state.missing) {
        issues.push({
          id: `text-missing-${video.key}-${state.destination}`,
          step: 'text',
          videoKey: video.key,
          destination: state.destination,
          message: `Falta o texto de ${label}${of(video)}.`,
        });
      }
      for (const issue of state.issues) {
        issues.push({
          id: `text-${issue.code}-${video.key}-${state.destination}`,
          step: 'text',
          videoKey: video.key,
          destination: state.destination,
          message: many ? `${issue.message} (vídeo “${video.name}”).` : `${issue.message}.`,
        });
      }
    }
  }

  // 3. Perfis
  if (targets.length === 0) {
    issues.push({ id: 'profiles-none', step: 'profiles', message: 'Marque ao menos um perfil.' });
  } else if (targets.length > MAX_TARGETS_PER_REQUEST) {
    issues.push({
      id: 'profiles-many',
      step: 'profiles',
      message: `Dá para publicar em até ${formatNumber(MAX_TARGETS_PER_REQUEST)} destinos por vez (há ${formatNumber(targets.length)} marcados).`,
    });
  }
  for (const note of compatibilityProblems(videos, destinations)) {
    issues.push({
      id: `media-${note.videoKey}-${note.destination}`,
      step: 'profiles',
      videoKey: note.videoKey,
      destination: note.destination,
      message: `“${note.videoName}” não pode ir para ${DESTINATION_LABELS[note.destination]}: ${note.messages.join('; ')}.`,
    });
  }

  // 4. Quando
  if (draft.mode === 'SCHEDULED') {
    const instant = scheduledInstant(draft.scheduleDay, draft.scheduleTime);
    if (!instant) {
      issues.push({ id: 'when-missing', step: 'when', message: 'Informe a data e a hora do agendamento.' });
    } else if (instant.getTime() <= now) {
      issues.push({ id: 'when-past', step: 'when', message: 'O agendamento precisa ser em um horário futuro (horário de Brasília).' });
    }
  }
  return issues;
}

// ── Corpo de POST /publications ──────────────────────────────────────────────
/** Opções do destino (`texts[].options`), para todos os perfis dele. */
function destinationOptions(draft: PublishDraft, destination: Destination): Record<string, unknown> | undefined {
  if (destination === 'INSTAGRAM_REELS') return { ...draft.instagram };
  if (destination === 'YOUTUBE_VIDEO' || destination === 'YOUTUBE_SHORTS') return { ...draft.youtube };
  return undefined;
}

/**
 * Monta o corpo exatamente como o contrato pede (`createPublicationsRequestSchema`): um item por vídeo pronto,
 * com o texto FINAL de cada destino marcado (RN-03: vale o que está na tela), e os alvos do lote.
 */
export function buildRequest(draft: PublishDraft, targets: readonly TargetRef[]): CreatePublicationsRequest {
  const destinations = destinationsOf(targets);
  const instant = draft.mode === 'SCHEDULED' ? scheduledInstant(draft.scheduleDay, draft.scheduleTime) : null;
  return {
    items: countedVideos(draft).flatMap((video) =>
      video.mediaId && video.status === 'ready'
        ? [
            {
              mediaAssetId: video.mediaId,
              baseText: video.text.baseText.trim(),
              texts: destinations.flatMap((destination) => {
                const text = video.text.byDestination[destination];
                if (!text) return [];
                const options = destinationOptions(draft, destination);
                const title = text.title.trim();
                return [
                  {
                    destination,
                    title: DESTINATION_RULES[destination].titleMax !== null && title !== '' ? title : null,
                    body: text.body.trim(),
                    ...(options ? { options } : {}),
                    aiGenerated: text.aiGenerated,
                    edited: isEdited(text),
                  },
                ];
              }),
            },
          ]
        : [],
    ),
    // O TikTok recebe o vídeo como rascunho (D15): nenhum alvo leva opções próprias.
    targets: targets.map((target) => ({ profileId: target.profileId, destination: target.destination })),
    mode: draft.mode,
    ...(instant ? { scheduledAt: instant.toISOString() } : {}),
    varyTextPerProfile: draft.varyTextPerProfile,
    staggerMinutes: draft.staggerMinutes,
  };
}

export interface PublishSummary {
  videos: number;
  targets: number;
  deliveries: number;
  /** "2 vídeos × 5 perfis = 10 publicações". */
  text: string;
}

/** Resumo do envio. Canal do YouTube com Vídeo e Shorts conta duas vezes: aí a conta fala em "destinos". */
export function publishSummary(videoCount: number, targets: readonly TargetRef[]): PublishSummary {
  const profiles = new Set(targets.map((target) => target.profileId)).size;
  const count = targets.length;
  const unit = count === profiles ? (count === 1 ? 'perfil' : 'perfis') : count === 1 ? 'destino' : 'destinos';
  const deliveries = videoCount * count;
  return {
    videos: videoCount,
    targets: count,
    deliveries,
    text: `${formatNumber(videoCount)} ${videoCount === 1 ? 'vídeo' : 'vídeos'} × ${formatNumber(count)} ${unit} = ${formatNumber(deliveries)} ${deliveries === 1 ? 'publicação' : 'publicações'}`,
  };
}

// ── Erros do servidor no lugar certo ─────────────────────────────────────────
export interface ServerProblem {
  /** Passo em que a mensagem aparece; 'general' = junto do botão de publicar. */
  step: StepId | 'general';
  title: string;
  messages: string[];
  /** O conserto é na aba Conexões. */
  connections?: boolean;
  /** Vídeo e destino a abrir no passo do texto. */
  videoKey?: string;
  destination?: Destination;
  /** Campo do texto recusado (a mensagem aparece nele). */
  field?: 'title' | 'body';
  /** Perfis recusados, com o motivo de cada um (a mensagem aparece no próprio perfil). */
  profiles?: { profileId: string; message: string }[];
  /** A recusa veio da variação por perfil (IA): a tela oferece publicar sem ela. */
  withoutVariation?: boolean;
}

/** Motivos de TARGET_INVALID que se resolvem na aba Conexões. */
const CONNECTION_REASONS: readonly TargetInvalidReason[] = ['DISCONNECTED', 'DISABLED', 'CONNECTION_INACTIVE'];

export interface ErrorContext {
  /** O corpo que foi enviado: `items[n]` e `targets[n]` dos erros apontam para ele. */
  request: CreatePublicationsRequest;
  videos: readonly DraftVideo[];
  profiles: ReadonlyMap<string, Profile>;
}

const GENERIC_TITLE = 'Não foi possível publicar';

/**
 * Traduz a recusa de POST /publications em mensagens por passo. O `code` decide; o texto vem do servidor; o `meta`
 * (schemas de contracts/publications.ts) aponta o vídeo, o destino ou o perfil. Se o `meta` não vier no formato
 * do contrato, fica só a mensagem do erro.
 */
export function mapPublishError(error: unknown, context: ErrorContext): ServerProblem[] {
  if (!isApiError(error)) return [{ step: 'general', title: GENERIC_TITLE, messages: [errorMessage(error)] }];
  const message = error.message;
  const many = context.request.items.length > 1;
  const videoOf = (mediaAssetId: string | undefined) =>
    mediaAssetId ? context.videos.find((video) => video.mediaId === mediaAssetId) : undefined;
  const nameOf = (profileId: string, fallback?: string) => fallback ?? context.profiles.get(profileId)?.name ?? 'Perfil';

  switch (error.code) {
    case 'TARGET_INVALID': {
      const title = 'Alguns perfis não podem receber esta publicação';
      const meta = targetInvalidMetaSchema.safeParse(error.meta);
      if (!meta.success || meta.data.targets.length === 0) {
        return [{ step: 'profiles', title, messages: [message], connections: true }];
      }
      const { targets } = meta.data;
      return [
        {
          step: 'profiles',
          title,
          messages: targets.map(
            (target) => `${nameOf(target.profileId, target.profileName)} (${DESTINATION_LABELS[target.destination]}): ${target.message}`,
          ),
          connections: targets.some((target) => CONNECTION_REASONS.includes(target.reason)),
          profiles: targets.map((target) => ({ profileId: target.profileId, message: target.message })),
        },
      ];
    }
    case 'NO_TARGETS':
      return [{ step: 'profiles', title: 'Nenhum perfil marcado', messages: [message] }];
    case 'CONNECTION_EXPIRED': {
      const meta = connectionExpiredMetaSchema.safeParse(error.meta);
      return [
        {
          step: 'profiles',
          title: 'Conexão expirada',
          messages: [message],
          connections: true,
          ...(meta.success ? { profiles: meta.data.profiles.map((profile) => ({ profileId: profile.id, message: profile.reason })) } : {}),
        },
      ];
    }
    case 'TEXT_MISSING': {
      const title = 'Falta o texto de uma rede';
      const meta = textMissingMetaSchema.safeParse(error.meta);
      if (!meta.success) return [{ step: 'text', title, messages: [message] }];
      const [firstItem] = meta.data.items;
      const firstVideo = videoOf(firstItem?.mediaAssetId);
      const firstDestination = firstItem?.destinations[0] ?? meta.data.destinations[0];
      const list = (destinations: readonly Destination[]) => destinations.map((destination) => DESTINATION_LABELS[destination]).join(', ');
      const lines = meta.data.items.map((item) => {
        const video = videoOf(item.mediaAssetId);
        return many && video ? `“${video.name}”: falta o texto de ${list(item.destinations)}.` : `Falta o texto de ${list(item.destinations)}.`;
      });
      return [
        {
          step: 'text',
          title,
          messages: lines.length > 0 ? [...new Set(lines)] : [message],
          ...(firstVideo ? { videoKey: firstVideo.key } : {}),
          ...(firstDestination ? { destination: firstDestination } : {}),
        },
      ];
    }
    case 'TEXT_TOO_LONG': {
      const meta = textTooLongMetaSchema.safeParse(error.meta);
      return [
        {
          step: 'text',
          title: 'Texto acima do limite da rede',
          messages: [message],
          ...(meta.success ? { destination: meta.data.destination, field: meta.data.field } : {}),
        },
      ];
    }
    case 'MEDIA_NOT_READY': {
      const meta = mediaNotReadyMetaSchema.safeParse(error.meta);
      const lines = meta.success
        ? meta.data.media.flatMap((item) => {
            const video = videoOf(item.mediaAssetId);
            if (!video) return [];
            // Vídeo pronto que a API recusa: o arquivo foi removido para liberar espaço (decisão P6).
            if (item.status === 'READY') return [`${MEDIA_PURGED_NOTICE.replace('deste vídeo', `de “${video.name}”`)} Remova-o do lote e envie o vídeo de novo.`];
            return [`“${video.name}” está como “${MEDIA_STATUS_LABELS[item.status]}”: remova-o do lote ou envie de novo.`];
          })
        : [];
      return [{ step: 'videos', title: 'Um dos vídeos não está pronto', messages: lines.length > 0 ? lines : [message] }];
    }
    case 'MEDIA_INVALID': {
      // O vídeo não cabe nas regras de um destino: conserta-se desmarcando o destino ou tirando o vídeo.
      const meta = mediaInvalidMetaSchema.safeParse(error.meta);
      const lines = meta.success
        ? meta.data.media.map((item) => {
            const video = videoOf(item.mediaAssetId);
            const reasons = item.reasons.length > 0 ? `: ${item.reasons.join('; ')}` : '';
            return `${video ? `“${video.name}”` : 'Um vídeo'} não pode ir para ${DESTINATION_LABELS[item.destination]}${reasons}.`;
          })
        : [];
      return [{ step: 'profiles', title: 'Um destino não aceita um dos vídeos', messages: lines.length > 0 ? lines : [message] }];
    }
    case 'MEDIA_PURGED':
      return [{ step: 'videos', title: 'O arquivo de um vídeo foi removido', messages: [message, 'Remova-o do lote e envie o vídeo de novo.'] }];
    case 'MEDIA_NOT_VERTICAL':
    case 'MEDIA_TOO_LARGE':
      return [{ step: 'videos', title: 'Um dos vídeos não pode ser publicado', messages: [message] }];
    case 'SCHEDULE_IN_PAST':
      return [{ step: 'when', title: 'Horário no passado', messages: [message] }];
    case 'PROVIDER_NOT_CONFIGURED':
    case 'AI_UNAVAILABLE': {
      // Só a variação por perfil usa a IA ao criar: sem ela, a publicação sai com o texto de cada rede.
      if (!context.request.varyTextPerProfile) break;
      const missingKey = error.code === 'PROVIDER_NOT_CONFIGURED';
      return [
        {
          step: 'when',
          title: missingKey ? 'A IA não está configurada' : 'A IA não respondeu',
          messages: [
            missingKey
              ? 'O texto diferente em cada perfil precisa da IA, e este servidor está sem a chave dela. Nada foi publicado.'
              : 'A IA não conseguiu escrever o texto de cada perfil agora. Nada foi publicado: tente de novo em instantes.',
            'Você também pode publicar sem a variação: todos os perfis de uma rede saem com o mesmo texto.',
          ],
          withoutVariation: true,
        },
      ];
    }
    case 'VALIDATION_ERROR': {
      if (error.details.length === 0) break;
      const byStep = new Map<StepId | 'general', ServerProblem>();
      const add = (step: StepId | 'general', line: string, extra: Partial<ServerProblem> = {}) => {
        const current = byStep.get(step) ?? { step, title: 'O servidor recusou alguns dados', messages: [] };
        if (!current.messages.includes(line)) current.messages.push(line);
        // O primeiro problema de cada passo decide para onde a tela leva a pessoa.
        byStep.set(step, { ...extra, ...current, profiles: [...(current.profiles ?? []), ...(extra.profiles ?? [])] });
      };
      for (const detail of error.details) {
        const [root, index, section, sectionIndex, field] = detail.path.split('.');
        const position = Number(index);
        if (root === 'items') {
          const item = context.request.items[position];
          const video = videoOf(item?.mediaAssetId);
          const where = many && video ? ` (vídeo “${video.name}”)` : '';
          if (section === 'mediaAssetId') {
            add('videos', `${detail.message}${where}`);
            continue;
          }
          // "items.0.texts.2.title": o texto nº 2 daquele vídeo, no campo indicado.
          const destination = section === 'texts' ? item?.texts[Number(sectionIndex)]?.destination : undefined;
          add('text', `${destination ? `${DESTINATION_LABELS[destination]}: ` : ''}${detail.message}${where}`, {
            ...(video ? { videoKey: video.key } : {}),
            ...(destination ? { destination } : {}),
            ...(field === 'title' || field === 'body' ? { field } : {}),
          });
        } else if (root === 'targets') {
          const target = context.request.targets[position];
          add('profiles', target ? `${nameOf(target.profileId)}: ${detail.message}` : detail.message, {
            ...(target ? { profiles: [{ profileId: target.profileId, message: detail.message }] } : {}),
          });
        } else if (root === 'scheduledAt' || root === 'mode') {
          add('when', detail.message);
        } else {
          add('general', detail.message);
        }
      }
      return [...byStep.values()];
    }
    default:
      break;
  }
  return [{ step: 'general', title: GENERIC_TITLE, messages: [message] }];
}
