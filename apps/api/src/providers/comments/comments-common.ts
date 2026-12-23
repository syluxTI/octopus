import { COMMENT_TEXT_MAX } from '@octopus/shared';
import { readString } from '../http/json.js';
import type { NetworkComment } from './comment.types.js';

/** Código de `ProviderError` (tipo CONTENT) quando o comentário a responder não existe mais na rede. */
export const COMMENT_NOT_FOUND_CODE = 'COMMENT_NOT_FOUND';
/** Código de `ProviderError` (tipo PERMISSION) quando o vídeo está com os comentários desligados. */
export const COMMENTS_DISABLED_CODE = 'COMMENTS_DISABLED';

const AUTHOR_NAME_MAX = 200;
const URL_MAX = 2000;

/** Data ISO vinda da rede (a Meta manda o fuso como "+0000", sem dois-pontos); null quando não dá para ler. */
export function parseNetworkDate(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = new Date(value.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const sameId = (left: string | null | undefined, right: string | null | undefined): boolean =>
  typeof left === 'string' && typeof right === 'string' && left !== '' && left === right;

const sameHandle = (left: string | null | undefined, right: string | null | undefined): boolean => {
  const clean = (value: string | null | undefined): string =>
    (value ?? '').trim().replace(/^@/, '').toLowerCase();
  return clean(left) !== '' && clean(left) === clean(right);
};

/** O autor é o próprio perfil? (pelo identificador ou, quando informado, pelo nome de usuário) */
export function isOwnAuthor(
  author: { id: string | null; username?: string | null },
  own: { ids: readonly (string | null | undefined)[]; username?: string | null | undefined },
): boolean {
  return own.ids.some((id) => sameId(author.id, id)) || sameHandle(author.username, own.username);
}

/**
 * Monta o comentário normalizado; null quando falta o que não pode faltar (identificador, texto ou data).
 * Comentário só com imagem/figurinha (sem texto) não entra: não há o que responder por texto.
 */
export function buildComment(raw: {
  id: string | null;
  text: string | null;
  postedAt: Date | null;
  authorName: string | null;
  authorId: string | null;
  authorAvatarUrl?: string | null;
}): NetworkComment | null {
  const text = raw.text?.trim() ?? '';
  if (!raw.id || text === '' || !raw.postedAt) return null;
  const avatar = raw.authorAvatarUrl?.trim() ?? '';
  return {
    externalId: raw.id,
    text: text.slice(0, COMMENT_TEXT_MAX),
    postedAt: raw.postedAt,
    authorName: (raw.authorName?.trim() || 'Usuário').slice(0, AUTHOR_NAME_MAX),
    authorExternalId: raw.authorId,
    authorAvatarUrl: /^https:\/\//i.test(avatar) && avatar.length <= URL_MAX ? avatar : null,
  };
}

/** Cursor da próxima página no formato da Graph API (`paging.cursors.after`, só quando há `paging.next`). */
export function metaNextCursor(body: unknown): string | null {
  const paging = (body as { paging?: unknown } | null)?.paging;
  if (!readString(paging, 'next')) return null;
  return readString((paging as { cursors?: unknown }).cursors, 'after');
}
