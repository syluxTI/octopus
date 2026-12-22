import type { DraftCheck, ProfileCredentials, PublishAdapter } from '../provider.types.js';

/**
 * IDENTIFICAÇÃO DO POST DE UM RASCUNHO (TikTok; docs/integracoes.md §8.11) — capacidades a mais do adaptador de
 * publicação, além de `checkDraft` (a interface `PublishAdapter` é da coordenação e não muda). Quem acompanha o
 * rascunho (coleta de métricas e webhook) descobre o post por três caminhos:
 *   a) `inspectDraft`     a consulta de situação; traz o id público quando a rede o informa e diz se a pessoa já
 *                         CONCLUIU o post mesmo sem id (`completed`);
 *   b) webhook            o TikTok avisa `post.publish.publicly_available` com o `post_id` (modules/webhooks);
 *                         `fetchPostLink` busca o link do post;
 *   c) `listRecentPosts`  reserva: vídeos públicos recentes da conta, para casar com a entrega de forma
 *                         conservadora (quem decide o casamento é `DraftPromotionService`).
 */
export type DraftInspection =
  | Exclude<DraftCheck, { status: 'draft' }>
  /** `completed`: a rede informou que a pessoa concluiu o post, mas ainda sem o id público. */
  | { status: 'draft'; completed: boolean };

export interface DraftPostCandidate {
  /** Id público do vídeo na rede. */
  id: string;
  /** Quando o vídeo foi postado. */
  createdAt: Date;
  permalink: string | null;
  /** Duração em segundos, quando a rede informa. */
  durationSeconds: number | null;
}

export interface DraftTracker {
  inspectDraft(input: {
    credentials: ProfileCredentials;
    /** Identificador do envio (`publish_id`). */
    externalId: string;
    signal?: AbortSignal;
  }): Promise<DraftInspection>;

  /**
   * Vídeos públicos mais recentes da conta (os mais novos primeiro). `draftExternalId` identifica o rascunho que
   * motivou a consulta: a rede real o ignora; a simulação o usa para montar a lista sem estado global.
   */
  listRecentPosts(input: {
    credentials: ProfileCredentials;
    draftExternalId: string;
    signal?: AbortSignal;
  }): Promise<DraftPostCandidate[]>;

  /** Link público de um post, em melhor esforço (null quando a rede não fornece). Nunca lança. */
  fetchPostLink(input: {
    credentials: ProfileCredentials;
    postId: string;
    signal?: AbortSignal;
  }): Promise<string | null>;
}

export function asDraftTracker(adapter: PublishAdapter): DraftTracker | null {
  const candidate = adapter as PublishAdapter & Partial<DraftTracker>;
  return typeof candidate.inspectDraft === 'function' &&
    typeof candidate.listRecentPosts === 'function' &&
    typeof candidate.fetchPostLink === 'function'
    ? (candidate as DraftTracker)
    : null;
}
