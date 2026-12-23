import type { CommentNetwork, Destination } from '@octopus/shared';
import type { ProfileCredentials } from '../provider.types.js';

/**
 * COMENTÁRIOS NAS REDES (Onda 6) — a costura entre o Octopus e as APIs de comentários de Instagram, Facebook e
 * YouTube (o TikTok não tem API de comentários). Dono: agente `api-comentarios`.
 *
 * REGRAS PARA QUEM IMPLEMENTA (as mesmas de ../provider.types.ts)
 *  - Só APIs oficiais, conforme docs/integracoes.md §1.7, §2.7 e §4.7.
 *  - Todo erro da rede vira `ProviderError` com o tipo certo.
 *  - Mensagens em pt-BR, sem tokens. Nunca registrar tokens em log.
 */

/** Um comentário de PRIMEIRO NÍVEL lido da rede. */
export interface NetworkComment {
  /** Identificador do comentário na rede (é a ele que a resposta é presa). */
  externalId: string;
  authorName: string;
  authorExternalId: string | null;
  authorAvatarUrl: string | null;
  text: string;
  postedAt: Date;
}

export interface CommentsPage {
  /** Comentários de primeiro nível, SEM os do próprio perfil/canal/página. */
  comments: NetworkComment[];
  /** Quantos itens a rede devolveu nesta página (antes de descartar os do próprio perfil e os sem texto). */
  received: number;
  /** Cursor da próxima página; null = acabou. */
  nextCursor: string | null;
}

export interface ListCommentsInput {
  destination: Destination;
  credentials: ProfileCredentials;
  /** Identificador do post na rede (`PublicationTarget.externalId`). */
  postExternalId: string;
  /** Nome de usuário do perfil no Octopus: ajuda a reconhecer os comentários do próprio perfil. */
  profileUsername?: string | null;
  cursor?: string | null;
  signal?: AbortSignal;
}

export interface ReplyCommentInput {
  credentials: ProfileCredentials;
  postExternalId: string;
  /** Comentário de primeiro nível a responder. */
  commentExternalId: string;
  text: string;
  profileUsername?: string | null;
  signal?: AbortSignal;
}

export interface CommentsAdapter {
  readonly network: CommentNetwork;
  /** Uma página de comentários de primeiro nível, dos mais recentes para os mais antigos quando a rede permite. */
  listComments(input: ListCommentsInput): Promise<CommentsPage>;
  /** Publica a resposta como o perfil/canal/página e devolve o identificador dela na rede. */
  replyToComment(input: ReplyCommentInput): Promise<{ externalId: string }>;
  /**
   * Procura, entre as respostas do comentário, uma resposta DO PRÓPRIO PERFIL com exatamente este texto e devolve
   * o identificador dela (null = não há). É a conferência feita antes de reenviar uma resposta cujo resultado
   * ficou desconhecido (queda do processo, tempo esgotado): evita publicar a mesma resposta duas vezes.
   */
  findReply(input: ReplyCommentInput): Promise<{ externalId: string } | null>;
}

/**
 * Registro injetável. `get` lança `ProviderError` UNKNOWN (código NOT_CONFIGURED, mensagem pt-BR) quando a rede não
 * tem aplicativo configurado neste servidor.
 */
export abstract class CommentAdapters {
  abstract get(network: CommentNetwork): CommentsAdapter;
}

/** Compara dois textos de resposta ignorando espaços nas pontas e diferenças de quebra de linha. */
export function sameReplyText(left: string, right: string): boolean {
  const normalize = (value: string): string => value.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
  return normalize(left) === normalize(right);
}
