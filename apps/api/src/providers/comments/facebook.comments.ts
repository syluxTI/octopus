import { ensureMetaOk } from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { readArray, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import {
  type CommentsAdapter,
  type CommentsPage,
  type ListCommentsInput,
  type ReplyCommentInput,
  sameReplyText,
} from './comment.types.js';
import { buildComment, isOwnAuthor, metaNextCursor, parseNetworkDate } from './comments-common.js';

/**
 * COMENTÁRIOS DO FACEBOOK (Reels de Página) — docs/integracoes.md §2.1 e §2.7. Token: o DA PÁGINA (com token de
 * usuário a borda devolve dados vazios, e comentar como usuário dá o erro 1705). Permissões:
 * `pages_read_user_content` (ler), `pages_manage_engagement` (responder) e `pages_read_engagement`; quem
 * conectou precisa da tarefa MODERATE na Página.
 *
 * LER        GET  /{video-id}/comments?fields=id,from,message,created_time&filter=toplevel
 *                 &order=reverse_chronological&limit=100[&after=<cursor>]
 *            `filter=toplevel` (o padrão da borda) traz só os comentários de primeiro nível.
 * RESPONDER  POST /{comment-id}/comments com `message` → `{"id":"..."}` (a resposta sai como a Página).
 * CONFERIR   GET  /{comment-id}/comments?fields=id,from,message  (antes de reenviar uma resposta)
 *
 * NÃO VERIFICADO por exemplo oficial: (1) responder por `POST /{comment-id}/comments` — a referência diz que o
 * comentário tem a borda `/comments` ("respostas"), com a mesma estrutura, mas não traz o exemplo; (2) os campos
 * do comentário (`from{id,name}`, `message`, `created_time`) e a paginação (`paging.cursors.after`), que vêm da
 * referência do objeto Comment, não da página da borda. `from` pode vir ausente quando a Página não tem acesso
 * ao autor: o comentário entra como "Usuário". A conferir com uma Página real na homologação.
 */
const NETWORK = 'FACEBOOK' as const;
const DEFAULT_GRAPH_BASE_URL = 'https://graph.facebook.com';
const COMMENT_FIELDS = 'id,from,message,created_time';
export const FACEBOOK_COMMENTS_PAGE_SIZE = 100;

export interface FacebookCommentsOptions {
  graphVersion: string;
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  graphBaseUrl?: string;
  now?: Clock;
}

export class FacebookCommentsAdapter implements CommentsAdapter {
  readonly network = NETWORK;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly base: string;

  constructor(options: FacebookCommentsOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.base = `${options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL}/${options.graphVersion}`;
  }

  async listComments(input: ListCommentsInput): Promise<CommentsPage> {
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        url: `${this.base}/${encodeURIComponent(input.postExternalId)}/comments`,
        query: {
          fields: COMMENT_FIELDS,
          filter: 'toplevel',
          order: 'reverse_chronological',
          limit: FACEBOOK_COMMENTS_PAGE_SIZE,
          after: input.cursor ?? undefined,
        },
        bearerToken: input.credentials.accessToken,
        signal: input.signal,
      }),
      this.now(),
    );
    const items = readArray(body, 'data');
    const own = { ids: [input.credentials.profileExternalId] };
    const comments = items.flatMap((item) => {
      const from = readRecord(item, 'from');
      const authorId = readString(from, 'id');
      if (isOwnAuthor({ id: authorId }, own)) return [];
      const comment = buildComment({
        id: readString(item, 'id'),
        text: readString(item, 'message'),
        postedAt: parseNetworkDate(readString(item, 'created_time')),
        authorName: readString(from, 'name'),
        authorId,
      });
      return comment ? [comment] : [];
    });
    return { comments, received: items.length, nextCursor: metaNextCursor(body) };
  }

  async replyToComment(input: ReplyCommentInput): Promise<{ externalId: string }> {
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.base}/${encodeURIComponent(input.commentExternalId)}/comments`,
      bearerToken: input.credentials.accessToken,
      form: { message: input.text },
      signal: input.signal,
    });
    const id = readString(ensureMetaOk(NETWORK, response, this.now()), 'id');
    if (!id) throw unexpectedResponseError(NETWORK, response.status);
    return { externalId: id };
  }

  async findReply(input: ReplyCommentInput): Promise<{ externalId: string } | null> {
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        url: `${this.base}/${encodeURIComponent(input.commentExternalId)}/comments`,
        query: { fields: 'id,from,message', limit: FACEBOOK_COMMENTS_PAGE_SIZE },
        bearerToken: input.credentials.accessToken,
        signal: input.signal,
      }),
      this.now(),
    );
    for (const item of readArray(body, 'data')) {
      const id = readString(item, 'id');
      const message = readString(item, 'message');
      if (!id || message === null || !sameReplyText(message, input.text)) continue;
      const authorId = readString(readRecord(item, 'from'), 'id');
      if (authorId === null || authorId === input.credentials.profileExternalId) return { externalId: id };
    }
    return null;
  }
}
