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
 * COMENTÁRIOS DO INSTAGRAM (API com Instagram Login, host `graph.instagram.com`) — docs/integracoes.md §1.7.
 * Permissões: `instagram_business_basic` e `instagram_business_manage_comments`.
 *
 * LER        GET  /<IG_MEDIA_ID>/comments?fields=id,text,timestamp,username,from&limit=50[&after=<cursor>]
 *            Só comentários de primeiro nível, dos mais recentes para os mais antigos, até 50 por consulta.
 * RESPONDER  POST /<IG_COMMENT_ID>/replies com `message` → `{"id":"..."}`. Só a comentário de primeiro nível;
 *            a rede recusa comentário oculto.
 * CONFERIR   GET  /<IG_COMMENT_ID>/replies?fields=id,text,username,from  (antes de reenviar uma resposta)
 *
 * NÃO VERIFICADO na referência oficial (ela mostra só `timestamp`, `text` e `id` no exemplo): os campos
 * `username` e `from{id,username}` nesta borda e o formato da paginação (`paging.cursors.after` / `paging.next`,
 * o padrão da Graph API). A leitura é defensiva: campo ausente vira null, autor sem nome vira "Usuário", e sem
 * `paging.next` a leitura termina. A conferir com uma conta real na homologação.
 */
const NETWORK = 'INSTAGRAM' as const;
const DEFAULT_GRAPH_BASE_URL = 'https://graph.instagram.com';
const COMMENT_FIELDS = 'id,text,timestamp,username,from';
const REPLY_FIELDS = 'id,text,username,from';
export const INSTAGRAM_COMMENTS_PAGE_SIZE = 50;

export interface InstagramCommentsOptions {
  graphVersion: string;
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  graphBaseUrl?: string;
  now?: Clock;
}

export class InstagramCommentsAdapter implements CommentsAdapter {
  readonly network = NETWORK;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly base: string;

  constructor(options: InstagramCommentsOptions) {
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
          limit: INSTAGRAM_COMMENTS_PAGE_SIZE,
          after: input.cursor ?? undefined,
        },
        bearerToken: input.credentials.accessToken,
        signal: input.signal,
      }),
      this.now(),
    );
    const items = readArray(body, 'data');
    const own = this.ownOf(input);
    const comments = items.flatMap((item) => {
      const author = this.authorOf(item);
      if (isOwnAuthor(author, own)) return [];
      const comment = buildComment({
        id: readString(item, 'id'),
        text: readString(item, 'text'),
        postedAt: parseNetworkDate(readString(item, 'timestamp')),
        authorName: author.username,
        authorId: author.id,
      });
      return comment ? [comment] : [];
    });
    return { comments, received: items.length, nextCursor: metaNextCursor(body) };
  }

  async replyToComment(input: ReplyCommentInput): Promise<{ externalId: string }> {
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.base}/${encodeURIComponent(input.commentExternalId)}/replies`,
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
        url: `${this.base}/${encodeURIComponent(input.commentExternalId)}/replies`,
        query: { fields: REPLY_FIELDS, limit: INSTAGRAM_COMMENTS_PAGE_SIZE },
        bearerToken: input.credentials.accessToken,
        signal: input.signal,
      }),
      this.now(),
    );
    const own = this.ownOf(input);
    for (const item of readArray(body, 'data')) {
      const id = readString(item, 'id');
      const text = readString(item, 'text');
      if (!id || text === null || !sameReplyText(text, input.text)) continue;
      const author = this.authorOf(item);
      // Sem autor informado pela rede, o texto idêntico basta (é melhor não repetir a resposta).
      if ((author.id === null && author.username === null) || isOwnAuthor(author, own))
        return { externalId: id };
    }
    return null;
  }

  private authorOf(item: unknown): { id: string | null; username: string | null } {
    const from = readRecord(item, 'from');
    return {
      id: readString(from, 'id'),
      username: readString(from, 'username') ?? readString(item, 'username'),
    };
  }

  private ownOf(input: ListCommentsInput | ReplyCommentInput) {
    return {
      ids: [input.credentials.profileExternalId, input.credentials.accountExternalId],
      username: input.profileUsername,
    };
  }
}
