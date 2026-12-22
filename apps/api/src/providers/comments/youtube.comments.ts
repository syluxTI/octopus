import { classifyYouTubeError, isYouTubeError } from '../errors/youtube.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { asRecord, type JsonRecord, readArray, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient, ProviderHttpResponse } from '../http/provider-http.js';
import { postNotFoundError } from '../metrics/metrics-common.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import { ProviderError } from '../provider.types.js';
import {
  type CommentsAdapter,
  type CommentsPage,
  type ListCommentsInput,
  type ReplyCommentInput,
  sameReplyText,
} from './comment.types.js';
import {
  buildComment,
  COMMENT_NOT_FOUND_CODE,
  COMMENTS_DISABLED_CODE,
  isOwnAuthor,
  parseNetworkDate,
} from './comments-common.js';

/**
 * COMENTÁRIOS DO YOUTUBE (vídeo e Shorts) — docs/integracoes.md §4.7. Escopo: `youtube.force-ssl`.
 *
 * LER        GET  /youtube/v3/commentThreads?part=snippet&videoId=<ID>&maxResults=100&order=time
 *                 &textFormat=plainText[&pageToken=<cursor>]          (1 unidade de cota)
 *            Cada item é uma conversa; o comentário de primeiro nível está em `snippet.topLevelComment`
 *            (`id`, `snippet.authorDisplayName`, `authorProfileImageUrl`, `authorChannelId.value`,
 *            `textOriginal`/`textDisplay`, `publishedAt`). `order=time` = mais recentes primeiro.
 * RESPONDER  POST /youtube/v3/comments?part=snippet com
 *            `{"snippet":{"parentId":"<ID DO COMENTÁRIO>","textOriginal":"..."}}` → recurso com `id` (50 unidades)
 * CONFERIR   GET  /youtube/v3/comments?part=snippet&parentId=<ID>&maxResults=100&textFormat=plainText
 *            (respostas do comentário; usado antes de reenviar uma resposta)
 *
 * ERROS próprios dos comentários, traduzidos aqui (o classificador geral cuida de cota, token e permissão):
 *   commentsDisabled (403)                      PERMISSION, código COMMENTS_DISABLED
 *   videoNotFound (404)                         CONTENT, código POST_NOT_FOUND (a coleta daquela entrega para)
 *   parentCommentNotFound (404)                 CONTENT, código COMMENT_NOT_FOUND
 *   commentTextTooLong / commentTextRequired    CONTENT
 *   operationNotSupported / parentCommentIsPrivate   CONTENT (o comentário não aceita resposta)
 *   processingFailure                           TRANSIENT
 *   ineligibleAccount                           PERMISSION
 *
 * NÃO VERIFICADO: a borda `comments.list` com `parentId` (a conferência) não está em docs/integracoes.md; os
 * nomes dos campos seguem o mesmo recurso Comment de `commentThreads`.
 */
const NETWORK = 'YOUTUBE' as const;
const DEFAULT_API_BASE_URL = 'https://www.googleapis.com';
export const YOUTUBE_COMMENTS_PAGE_SIZE = 100;

const content = (message: string, code: string, httpStatus: number): ProviderError =>
  new ProviderError('CONTENT', message, { code, httpStatus });

export interface YouTubeCommentsOptions {
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  apiBaseUrl?: string;
  now?: Clock;
}

export class YouTubeCommentsAdapter implements CommentsAdapter {
  readonly network = NETWORK;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly api: string;

  constructor(options: YouTubeCommentsOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.api = `${options.apiBaseUrl ?? DEFAULT_API_BASE_URL}/youtube/v3`;
  }

  async listComments(input: ListCommentsInput): Promise<CommentsPage> {
    const body = this.ok(
      await this.http.request({
        network: NETWORK,
        url: `${this.api}/commentThreads`,
        query: {
          part: 'snippet',
          videoId: input.postExternalId,
          maxResults: YOUTUBE_COMMENTS_PAGE_SIZE,
          order: 'time',
          textFormat: 'plainText',
          pageToken: input.cursor ?? undefined,
        },
        bearerToken: input.credentials.accessToken,
        signal: input.signal,
      }),
    );
    const items = readArray(body, 'items');
    const own = { ids: [input.credentials.profileExternalId] };
    const comments = items.flatMap((item) => {
      const top = readRecord(readRecord(item, 'snippet'), 'topLevelComment');
      const snippet = readRecord(top, 'snippet');
      const authorId = readString(readRecord(snippet, 'authorChannelId'), 'value');
      if (isOwnAuthor({ id: authorId }, own)) return [];
      const comment = buildComment({
        id: readString(top, 'id'),
        text: readString(snippet, 'textOriginal') ?? readString(snippet, 'textDisplay'),
        postedAt: parseNetworkDate(readString(snippet, 'publishedAt')),
        authorName: readString(snippet, 'authorDisplayName'),
        authorId,
        authorAvatarUrl: readString(snippet, 'authorProfileImageUrl'),
      });
      return comment ? [comment] : [];
    });
    return { comments, received: items.length, nextCursor: readString(body, 'nextPageToken') };
  }

  async replyToComment(input: ReplyCommentInput): Promise<{ externalId: string }> {
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.api}/comments`,
      query: { part: 'snippet' },
      bearerToken: input.credentials.accessToken,
      json: { snippet: { parentId: input.commentExternalId, textOriginal: input.text } },
      signal: input.signal,
    });
    const id = readString(this.ok(response), 'id');
    if (!id) throw unexpectedResponseError(NETWORK, response.status);
    return { externalId: id };
  }

  async findReply(input: ReplyCommentInput): Promise<{ externalId: string } | null> {
    const body = this.ok(
      await this.http.request({
        network: NETWORK,
        url: `${this.api}/comments`,
        query: {
          part: 'snippet',
          parentId: input.commentExternalId,
          maxResults: YOUTUBE_COMMENTS_PAGE_SIZE,
          textFormat: 'plainText',
        },
        bearerToken: input.credentials.accessToken,
        signal: input.signal,
      }),
    );
    for (const item of readArray(body, 'items')) {
      const id = readString(item, 'id');
      const snippet = readRecord(item, 'snippet');
      const text = readString(snippet, 'textOriginal') ?? readString(snippet, 'textDisplay');
      if (!id || text === null || !sameReplyText(text, input.text)) continue;
      const authorId = readString(readRecord(snippet, 'authorChannelId'), 'value');
      if (authorId === null || authorId === input.credentials.profileExternalId) return { externalId: id };
    }
    return null;
  }

  private ok(response: ProviderHttpResponse): JsonRecord {
    if (isYouTubeError(response)) throw this.classify(response);
    const body = asRecord(response.body);
    if (!body) throw unexpectedResponseError(NETWORK, response.status);
    return body;
  }

  private classify(response: ProviderHttpResponse): ProviderError {
    const error = classifyYouTubeError(response, this.now());
    const { status } = response;
    switch (error.code) {
      case 'commentsDisabled':
        return new ProviderError('PERMISSION', 'Este vídeo está com os comentários desligados no YouTube.', {
          code: COMMENTS_DISABLED_CODE,
          httpStatus: status,
        });
      case 'videoNotFound':
        return postNotFoundError(NETWORK, status);
      case 'parentCommentNotFound':
      case 'commentThreadNotFound':
        return content('O comentário não existe mais no YouTube.', COMMENT_NOT_FOUND_CODE, status);
      case 'commentTextTooLong':
        return content('O YouTube recusou a resposta: o texto é longo demais.', error.code, status);
      case 'commentTextRequired':
        return content('O YouTube recusou a resposta: o texto está vazio.', error.code, status);
      case 'operationNotSupported':
      case 'parentCommentIsPrivate':
        return content('Este comentário não aceita respostas no YouTube.', error.code, status);
      case 'processingFailure':
        return new ProviderError('TRANSIENT', 'O YouTube não conseguiu processar o pedido agora.', {
          code: error.code,
          httpStatus: status,
        });
      case 'ineligibleAccount':
        return new ProviderError(
          'PERMISSION',
          'Esta conta do YouTube não pode comentar (a conta Google precisa estar unida ao canal).',
          { code: error.code, httpStatus: status },
        );
      default:
        return error;
    }
  }
}
