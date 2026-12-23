import {
  DESTINATIONS,
  instagramOptionsSchema,
  MAX_ITEMS_PER_REQUEST,
  MAX_STAGGER_MINUTES,
  MEDIA_MIME_TYPES,
  youtubeOptionsSchema,
  type Destination,
  type InstagramOptions,
  type MediaAsset,
  type PublicationMode,
  type YoutubeOptions,
} from '@octopus/shared';
import { formatBytes } from '@/design-system';
import { errorMessage, getCsrfToken, isApiError } from '@/lib/api';
import { getSelectedWorkspaceId } from '@/lib/workspace';
import { setDraftDiscarder, setPendingDraftProbe } from './draft-guard';
import { discardUpload, isAbortError, uploadVideo, type UploadMimeType } from './upload-manager';
import { isClearlyNotVertical, videoProbe } from './video-probe';

/**
 * RASCUNHO DA ABA PUBLICAR — vídeos (com os envios em andamento), textos, perfis marcados, opções e horário.
 * Vive fora da árvore do React: sair para outra aba e voltar não perde nada, e os envios continuam enquanto isso.
 * Fica só na memória desta janela (recarregar a página começa do zero; por isso o navegador pede confirmação antes
 * de sair enquanto houver vídeo ou texto: draft-guard.ts) e vale para um usuário em uma área de
 * trabalho: trocou um ou outro, ou a sessão terminou, o rascunho anterior é descartado e seus envios, interrompidos.
 */

// ── Formato ──────────────────────────────────────────────────────────────────
/**
 * checking = lendo as dimensões no navegador; confirm = parece não ser vertical, aguarda a pessoa decidir;
 * queued = na fila de envio; uploading = partes subindo; finishing = o servidor está conferindo;
 * ready = aprovado; rejected = recusado (pelo navegador ou pelo servidor); failed = o envio falhou.
 */
export type VideoStatus = 'checking' | 'confirm' | 'queued' | 'uploading' | 'finishing' | 'ready' | 'rejected' | 'failed';

export interface DestinationDraftText {
  title: string;
  body: string;
  /** O texto veio da IA (true) ou foi copiado/escrito à mão (false). */
  aiGenerated: boolean;
  /** O texto como chegou (da IA ou da cópia do texto-base); null = escrito à mão. "Editado" = diferente disto. */
  generated: { title: string; body: string } | null;
}

export interface VideoText {
  baseText: string;
  /** Texto-base usado na última adaptação (para avisar quando ele mudou depois). */
  adaptedFrom: string | null;
  byDestination: Partial<Record<Destination, DestinationDraftText>>;
}

export interface DraftVideo {
  /** Identificador local (o do servidor só existe depois que o envio abre). */
  key: string;
  name: string;
  sizeBytes: number;
  status: VideoStatus;
  uploadedBytes: number;
  /** Id do vídeo no servidor: conhecido ao abrir o envio. */
  mediaId: string | null;
  /** Vídeo aprovado (status ready). */
  asset: MediaAsset | null;
  /** Motivo da recusa ou da falha. */
  error: string | null;
  rejectedBy: 'browser' | 'server' | null;
  /** Aviso do navegador (o vídeo parece não ser vertical). */
  warning: string | null;
  /** O arquivo ainda está na memória: dá para tentar o envio de novo. */
  canRetry: boolean;
  text: VideoText;
}

export interface TargetRef {
  profileId: string;
  destination: Destination;
}

export interface PublishDraft {
  videos: DraftVideo[];
  /** Vídeo cujo texto está aberto no passo 2. */
  activeVideoKey: string | null;
  /** Texto escrito antes de existir um vídeo: o primeiro vídeo que entrar fica com ele. */
  spareText: VideoText;
  /** Orientação de tom para a IA (vale para todo o lote). */
  guidance: string;
  targets: TargetRef[];
  /** Opções do destino (vão em `texts[].options`): as do YouTube valem para Vídeo e para Shorts. */
  youtube: YoutubeOptions;
  instagram: InstagramOptions;
  mode: PublicationMode;
  /** Dia e hora de parede em Brasília ("2026-12-05", "17:30"). */
  scheduleDay: string;
  scheduleTime: string;
  /** Texto diferente em cada perfil, reescrito pela IA (decisão P2; desligado por padrão). */
  varyTextPerProfile: boolean;
  /** Minutos entre perfis da mesma rede (decisão P2; 0 = todos ao mesmo tempo). */
  staggerMinutes: number;
  /**
   * POST /publications deste rascunho a caminho. Fica aqui, e não na tela, para valer também quando a pessoa sai
   * da aba Publicar e volta antes da resposta: o mesmo lote nunca é criado duas vezes.
   */
  publishing: boolean;
}

export const SPARE_TEXT = '__sem-video__';

export function emptyText(baseText = ''): VideoText {
  return { baseText, adaptedFrom: null, byDestination: {} };
}

function emptyDraft(): PublishDraft {
  return {
    videos: [],
    activeVideoKey: null,
    spareText: emptyText(),
    guidance: '',
    targets: [],
    // Padrões do contrato (publications.ts).
    youtube: youtubeOptionsSchema.parse({}),
    instagram: instagramOptionsSchema.parse({}),
    mode: 'NOW',
    scheduleDay: '',
    scheduleTime: '',
    varyTextPerProfile: false,
    staggerMinutes: 0,
    publishing: false,
  };
}

export function hasTextContent(text: VideoText): boolean {
  return text.baseText.trim() !== '' || Object.keys(text.byDestination).length > 0;
}

/** O usuário alterou o texto depois de gerado (ou copiado)? */
export function isEdited(text: DestinationDraftText): boolean {
  if (text.generated === null) return false;
  // Compara o que seria enviado (sem espaços nas pontas), como o contrato guarda.
  return text.generated.body.trim() !== text.body.trim() || text.generated.title.trim() !== text.title.trim();
}

/** Texto em edição no passo 2: o do vídeo ativo, ou o avulso enquanto não há vídeo. */
export function activeTextOf(draft: PublishDraft): { key: string; text: VideoText } {
  const video = draft.videos.find((item) => item.key === draft.activeVideoKey) ?? draft.videos[0];
  return video ? { key: video.key, text: video.text } : { key: SPARE_TEXT, text: draft.spareText };
}

/** Vídeos que contam para o lote (os recusados ficam na tela só até serem removidos). */
export function countedVideos(draft: PublishDraft): DraftVideo[] {
  return draft.videos.filter((video) => video.status !== 'rejected');
}

// ── Conferência no navegador ─────────────────────────────────────────────────
const EXTENSION_MIME: Record<string, UploadMimeType> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime' };

/** Tipo do arquivo para o contrato: o informado pelo navegador ou, na falta, o da extensão. null = não é MP4/MOV. */
export function mimeTypeOf(file: Pick<File, 'name' | 'type'>): UploadMimeType | null {
  const known = MEDIA_MIME_TYPES.find((type) => type === file.type);
  if (known) return known;
  const extension = /\.[^.]+$/.exec(file.name)?.[0].toLowerCase() ?? '';
  // Tipo vazio é comum em .mov; tipo de outra coisa (imagem, texto) não é salvo pela extensão.
  if (file.type !== '' && !file.type.startsWith('video/')) return null;
  return EXTENSION_MIME[extension] ?? null;
}

/** Motivo para recusar o arquivo sem enviar, ou null se pode seguir para o servidor. */
export function localRejection(file: Pick<File, 'name' | 'type' | 'size'>, maxBytes: number): string | null {
  if (!mimeTypeOf(file)) return 'Este arquivo não é um vídeo MP4 ou MOV.';
  if (file.size === 0) return 'O arquivo está vazio.';
  if (file.size > maxBytes) {
    return `O vídeo tem ${formatBytes(file.size)}. O tamanho máximo é ${formatBytes(maxBytes)}.`;
  }
  return null;
}

const SERVER_REJECTIONS = new Set(['MEDIA_NOT_VERTICAL', 'MEDIA_INVALID', 'MEDIA_TOO_LARGE', 'FILE_TYPE_NOT_ALLOWED']);

/** Quantos vídeos sobem ao mesmo tempo (cada um com as suas partes em paralelo). */
const FILE_CONCURRENCY = 2;

export interface AddResult {
  added: number;
  /** Ficaram de fora porque o lote já tem o máximo de vídeos. */
  overLimit: number;
  /** Já estavam no lote (vídeos da biblioteca). */
  duplicated: number;
}

type Listener = () => void;

// ── Rascunho + fila de envios ────────────────────────────────────────────────
export class PublishDraftStore {
  private state: PublishDraft = emptyDraft();
  private readonly listeners = new Set<Listener>();
  private readonly files = new Map<string, { file: File; mimeType: UploadMimeType }>();
  private readonly controllers = new Map<string, AbortController>();
  private running = 0;
  private sequence = 0;
  private disposed = false;
  /** Área de trabalho escolhida quando o rascunho nasceu: os envios só valem para ela. */
  private readonly workspace = getSelectedWorkspaceId();

  getState = (): PublishDraft => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(recipe: (draft: PublishDraft) => PublishDraft): void {
    const next = recipe(this.state);
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private patchVideo(key: string, patch: Partial<DraftVideo>): void {
    this.update((draft) =>
      draft.videos.some((video) => video.key === key)
        ? { ...draft, videos: draft.videos.map((video) => (video.key === key ? { ...video, ...patch } : video)) }
        : draft,
    );
  }

  private video(key: string): DraftVideo | undefined {
    return this.state.videos.find((item) => item.key === key);
  }

  private newKey(): string {
    this.sequence += 1;
    return `video-${this.sequence}`;
  }

  /** Acrescenta vídeos ao lote; o primeiro de um lote vazio herda o texto que já estava escrito. */
  private append(videos: DraftVideo[]): void {
    if (videos.length === 0) return;
    this.update((draft) => {
      const wasEmpty = draft.videos.length === 0;
      // Quem herda o texto avulso: o primeiro que não nasceu recusado (ou o primeiro, se todos nasceram).
      const heir = videos.find((video) => video.status !== 'rejected') ?? videos[0];
      const adopted =
        wasEmpty && heir && !hasTextContent(heir.text)
          ? videos.map((video) => (video === heir ? { ...video, text: draft.spareText } : video))
          : videos;
      return {
        ...draft,
        videos: [...draft.videos, ...adopted],
        activeVideoKey: draft.activeVideoKey ?? adopted.find((video) => video.status !== 'rejected')?.key ?? null,
        spareText: wasEmpty ? emptyText() : draft.spareText,
      };
    });
  }

  private room(): number {
    return Math.max(0, MAX_ITEMS_PER_REQUEST - countedVideos(this.state).length);
  }

  // ── Vídeos ─────────────────────────────────────────────────────────────────
  /** Arquivos soltos ou escolhidos: confere no navegador o que dá e põe o resto na fila de envio. */
  addFiles(files: readonly File[], maxBytes: number): AddResult {
    let room = this.room();
    const result: AddResult = { added: 0, overLimit: 0, duplicated: 0 };
    const created: DraftVideo[] = [];
    for (const file of files) {
      const reason = localRejection(file, maxBytes);
      if (!reason && room === 0) {
        result.overLimit += 1;
        continue;
      }
      const key = this.newKey();
      const mimeType = mimeTypeOf(file);
      if (!reason && mimeType) {
        room -= 1;
        this.files.set(key, { file, mimeType });
      }
      created.push({
        key,
        name: file.name,
        sizeBytes: file.size,
        status: reason ? 'rejected' : 'checking',
        uploadedBytes: 0,
        mediaId: null,
        asset: null,
        error: reason,
        rejectedBy: reason ? 'browser' : null,
        warning: null,
        canRetry: false,
        text: emptyText(),
      });
      result.added += 1;
    }
    this.append(created);
    for (const video of created) if (video.status === 'checking') void this.check(video.key);
    return result;
  }

  /** Lê as dimensões no navegador: vídeo deitado ou quadrado espera a confirmação antes de subir. */
  private async check(key: string): Promise<void> {
    const entry = this.files.get(key);
    if (!entry) return;
    let warning: string | null = null;
    try {
      const dimensions = await videoProbe.read(entry.file);
      if (dimensions && isClearlyNotVertical(dimensions)) {
        warning = `Este vídeo parece não ser vertical (${dimensions.width} × ${dimensions.height}). O Octopus só publica vídeos verticais em 9:16, e o servidor confere ao receber o arquivo.`;
      }
    } catch {
      // Sem leitura no navegador não há aviso: o servidor decide.
    }
    if (this.disposed || this.video(key)?.status !== 'checking') return;
    this.patchVideo(key, warning ? { status: 'confirm', warning } : { status: 'queued' });
    this.pump();
  }

  /** "Enviar mesmo assim": a pessoa viu o aviso de vídeo não vertical e quer que o servidor decida. */
  confirmUpload(key: string): void {
    if (this.video(key)?.status !== 'confirm') return;
    this.patchVideo(key, { status: 'queued' });
    this.pump();
  }

  /** Recomeça um envio que falhou (o arquivo ainda está na memória). O envio anterior é apagado no servidor. */
  retryUpload(key: string): void {
    const video = this.video(key);
    if (!video || video.status !== 'failed' || !this.files.has(key)) return;
    if (video.mediaId) void discardUpload(video.mediaId, this.workspace);
    this.patchVideo(key, { status: 'queued', error: null, uploadedBytes: 0, mediaId: null, canRetry: false });
    this.pump();
  }

  private pump(): void {
    while (!this.disposed && this.running < FILE_CONCURRENCY) {
      const next = this.state.videos.find((video) => video.status === 'queued');
      if (!next) return;
      this.start(next.key);
    }
  }

  private start(key: string): void {
    const entry = this.files.get(key);
    if (!entry) {
      this.patchVideo(key, { status: 'failed', error: 'O arquivo não está mais disponível. Escolha o vídeo de novo.' });
      return;
    }
    // Sessão encerrada ou outra área de trabalho escolhida: nada deste rascunho sobe para o servidor.
    if (getCsrfToken() === null || getSelectedWorkspaceId() !== this.workspace) {
      this.patchVideo(key, {
        status: 'failed',
        error: 'O envio foi interrompido porque a sessão ou a área de trabalho mudou.',
        canRetry: false,
      });
      return;
    }
    const controller = new AbortController();
    this.controllers.set(key, controller);
    this.running += 1;
    this.patchVideo(key, { status: 'uploading', uploadedBytes: 0, error: null });

    uploadVideo(entry.file, entry.mimeType, controller.signal, {
      onSession: (session) => this.patchVideo(key, { mediaId: session.id }),
      onProgress: (uploadedBytes) => this.patchVideo(key, { uploadedBytes }),
      onFinishing: () => this.patchVideo(key, { status: 'finishing' }),
    })
      .then((asset) => {
        this.files.delete(key);
        this.patchVideo(key, {
          status: 'ready',
          asset,
          mediaId: asset.id,
          uploadedBytes: entry.file.size,
          warning: null,
          canRetry: false,
        });
      })
      .catch((error: unknown) => {
        // Cancelado: quem cancelou já tirou o vídeo do lote.
        if (isAbortError(error) || controller.signal.aborted) return;
        if (isApiError(error) && SERVER_REJECTIONS.has(error.code)) {
          // RN-01: recusado com aviso. O motivo é o que o servidor devolveu.
          this.files.delete(key);
          this.patchVideo(key, { status: 'rejected', rejectedBy: 'server', error: error.message, warning: null });
          return;
        }
        this.patchVideo(key, { status: 'failed', error: errorMessage(error), canRetry: true });
      })
      .finally(() => {
        this.running -= 1;
        this.controllers.delete(key);
        this.pump();
      });
  }

  /** Tira o vídeo do lote. Envio em andamento é cancelado aqui e no servidor; vídeo já aprovado fica na biblioteca. */
  removeVideo(key: string): void {
    const video = this.video(key);
    if (!video) return;
    const controller = this.controllers.get(key);
    // Sem `mediaId` o envio ainda está abrindo: `uploadVideo` apaga-o no servidor assim que a abertura responder.
    if (controller) {
      controller.abort();
      if (video.mediaId) void discardUpload(video.mediaId, this.workspace);
    } else if (video.status === 'failed' && video.mediaId) {
      void discardUpload(video.mediaId, this.workspace);
    }
    this.files.delete(key);
    this.update((draft) => {
      const videos = draft.videos.filter((item) => item.key !== key);
      const stillActive = videos.some((item) => item.key === draft.activeVideoKey);
      return {
        ...draft,
        videos,
        activeVideoKey: stillActive ? draft.activeVideoKey : (videos.find((item) => item.status !== 'rejected')?.key ?? null),
        // O texto do último vídeo não se perde: fica esperando o próximo.
        spareText: videos.length === 0 && hasTextContent(video.text) ? video.text : draft.spareText,
      };
    });
    this.pump();
  }

  /** Vídeos já enviados antes (biblioteca) ou o vídeo de uma publicação reutilizada. */
  addAssets(assets: readonly MediaAsset[], baseText?: string): AddResult {
    const result: AddResult = { added: 0, overLimit: 0, duplicated: 0 };
    let room = this.room();
    const present = new Set(this.state.videos.map((video) => video.mediaId));
    const created: DraftVideo[] = [];
    for (const asset of assets) {
      if (present.has(asset.id)) {
        result.duplicated += 1;
        continue;
      }
      if (room === 0) {
        result.overLimit += 1;
        continue;
      }
      room -= 1;
      present.add(asset.id);
      created.push({
        key: this.newKey(),
        name: asset.originalName,
        sizeBytes: asset.sizeBytes,
        status: 'ready',
        uploadedBytes: asset.sizeBytes,
        mediaId: asset.id,
        asset,
        error: null,
        rejectedBy: null,
        warning: null,
        canRetry: false,
        text: emptyText(baseText ?? ''),
      });
      result.added += 1;
    }
    this.append(created);
    const [first] = created;
    // Reutilizar: o vídeo que acabou de entrar é o que fica aberto no passo do texto.
    if (first && baseText !== undefined) this.update((draft) => ({ ...draft, activeVideoKey: first.key }));
    return result;
  }

  setActiveVideo(key: string): void {
    this.update((draft) => (draft.videos.some((video) => video.key === key) ? { ...draft, activeVideoKey: key } : draft));
  }

  // ── Textos ─────────────────────────────────────────────────────────────────
  /** Altera o texto de um vídeo (ou o avulso, com SPARE_TEXT). */
  updateText(key: string, recipe: (text: VideoText) => VideoText): void {
    this.update((draft) =>
      key === SPARE_TEXT
        ? { ...draft, spareText: recipe(draft.spareText) }
        : { ...draft, videos: draft.videos.map((video) => (video.key === key ? { ...video, text: recipe(video.text) } : video)) },
    );
  }

  setBaseText(key: string, baseText: string): void {
    this.updateText(key, (text) => ({ ...text, baseText }));
  }

  /** Edição à mão do título ou do corpo de um destino. */
  editDestinationText(key: string, destination: Destination, patch: { title?: string; body?: string }): void {
    this.updateText(key, (text) => {
      const current = text.byDestination[destination] ?? { title: '', body: '', aiGenerated: false, generated: null };
      return { ...text, byDestination: { ...text.byDestination, [destination]: { ...current, ...patch } } };
    });
  }

  /**
   * Textos que chegaram da adaptação (IA) ou da cópia do texto-base: substituem o que havia nesses destinos.
   * Cada texto diz se veio da IA; sem essa informação vale `aiGenerated` da resposta inteira (contrato:
   * a IA pode deixar de entregar um destino, que então recebe a cópia do texto-base).
   */
  applyGeneratedTexts(
    key: string,
    baseText: string,
    texts: readonly { destination: Destination; title: string | null; body: string; aiGenerated?: boolean | undefined }[],
    aiGenerated: boolean,
  ): void {
    this.updateText(key, (text) => {
      const byDestination = { ...text.byDestination };
      for (const item of texts) {
        const generated = { title: item.title ?? '', body: item.body };
        byDestination[item.destination] = { ...generated, aiGenerated: item.aiGenerated ?? aiGenerated, generated };
      }
      return { ...text, adaptedFrom: baseText, byDestination };
    });
  }

  /** "Usar este texto em todos": o texto-base e as versões de cada rede deste vídeo vão para os demais. */
  copyTextToAll(fromKey: string): void {
    const source = this.video(fromKey);
    if (!source) return;
    this.update((draft) => ({
      ...draft,
      videos: draft.videos.map((video) =>
        video.key === fromKey ? video : { ...video, text: { ...source.text, byDestination: { ...source.text.byDestination } } },
      ),
    }));
  }

  setGuidance(guidance: string): void {
    this.update((draft) => ({ ...draft, guidance }));
  }

  // ── Perfis e opções ────────────────────────────────────────────────────────
  setTargets(recipe: (targets: TargetRef[]) => TargetRef[]): void {
    this.update((draft) => {
      const targets = recipe(draft.targets);
      return targets === draft.targets ? draft : { ...draft, targets: sortTargets(targets) };
    });
  }

  setYoutubeOptions(patch: Partial<YoutubeOptions>): void {
    this.update((draft) => ({ ...draft, youtube: { ...draft.youtube, ...patch } }));
  }

  setInstagramOptions(patch: Partial<InstagramOptions>): void {
    this.update((draft) => ({ ...draft, instagram: { ...draft.instagram, ...patch } }));
  }

  // ── Quando ─────────────────────────────────────────────────────────────────
  setSchedule(patch: Partial<Pick<PublishDraft, 'mode' | 'scheduleDay' | 'scheduleTime'>>): void {
    this.update((draft) => ({ ...draft, ...patch }));
  }

  /** Opções do envio (decisão P2). O intervalo fica sempre inteiro, entre 0 e o teto do contrato. */
  setPublishOptions(patch: Partial<Pick<PublishDraft, 'varyTextPerProfile' | 'staggerMinutes'>>): void {
    this.update((draft) => {
      const staggerMinutes =
        patch.staggerMinutes === undefined || !Number.isFinite(patch.staggerMinutes)
          ? draft.staggerMinutes
          : Math.min(MAX_STAGGER_MINUTES, Math.max(0, Math.round(patch.staggerMinutes)));
      const varyTextPerProfile = patch.varyTextPerProfile ?? draft.varyTextPerProfile;
      return staggerMinutes === draft.staggerMinutes && varyTextPerProfile === draft.varyTextPerProfile
        ? draft
        : { ...draft, varyTextPerProfile, staggerMinutes };
    });
  }

  // ── Publicar ───────────────────────────────────────────────────────────────
  /** Começa a publicar. false = já há uma publicação deste rascunho a caminho (não se envia de novo). */
  beginPublish(): boolean {
    if (this.disposed || this.state.publishing) return false;
    this.update((draft) => ({ ...draft, publishing: true }));
    return true;
  }

  /** A publicação foi recusada ou falhou: o rascunho continua como estava e volta a aceitar o botão. */
  endPublish(): void {
    this.update((draft) => (draft.publishing ? { ...draft, publishing: false } : draft));
  }

  // ── Ciclo de vida ──────────────────────────────────────────────────────────
  /** Publicado: o rascunho começa de novo. */
  reset(): void {
    this.abortAll(true);
    this.update(() => emptyDraft());
  }

  /**
   * O rascunho deixou de valer (outro usuário, outra área ou sessão encerrada): interrompe os envios, pede ao
   * servidor que apague os que ficaram abertos e não aceita mais nada. `discardOnServer: false` só interrompe.
   */
  dispose(options: { discardOnServer?: boolean } = {}): void {
    this.disposed = true;
    this.abortAll(options.discardOnServer ?? true);
  }

  private abortAll(discardOnServer: boolean): void {
    // Envios abertos no servidor: em andamento ou parados em falha. Sem sessão não há como apagar (expiram lá).
    if (discardOnServer && getCsrfToken() !== null) {
      for (const video of this.state.videos) {
        const open = video.status === 'uploading' || video.status === 'finishing' || video.status === 'failed';
        if (open && video.mediaId) void discardUpload(video.mediaId, this.workspace);
      }
    }
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    this.files.clear();
  }
}

function sortTargets(targets: TargetRef[]): TargetRef[] {
  const seen = new Set<string>();
  const unique = targets.filter((target) => {
    const key = `${target.profileId}:${target.destination}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.sort(
    (a, b) => DESTINATIONS.indexOf(a.destination) - DESTINATIONS.indexOf(b.destination) || a.profileId.localeCompare(b.profileId),
  );
}

// ── Um rascunho por usuário e área de trabalho ───────────────────────────────
let current: { scope: string; store: PublishDraftStore } | null = null;

/** Rascunho de `scope` ("usuário:área"). Mudou o escopo, o rascunho anterior é descartado. */
export function getDraftStore(scope: string): PublishDraftStore {
  if (current?.scope !== scope) {
    current?.store.dispose();
    current = { scope, store: new PublishDraftStore() };
  }
  return current.store;
}

/** Só para testes: nenhum rascunho passa de um teste para o outro (sem chamar o servidor). */
export function resetDraftStores(): void {
  current?.store.dispose({ discardOnServer: false });
  current = null;
}

// Vídeos no lote ou texto já escrito: é o que se perde ao recarregar ou fechar a página (ver draft-guard.ts).
setPendingDraftProbe(() => {
  if (!current) return false;
  const draft = current.store.getState();
  return countedVideos(draft).length > 0 || hasTextContent(draft.spareText);
});

// A sessão terminou (Sair ou 401): o rascunho some da memória e os envios param (ver draft-guard.ts).
setDraftDiscarder(() => {
  current?.store.dispose();
  current = null;
});
