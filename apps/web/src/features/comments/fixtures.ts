import type { Comment, CommentListResponse, Profile } from '@octopus/shared';

/** Perfil resumido que acompanha cada comentário (o contrato exporta só o schema). */
export type CommentProfile = Comment['profile'];

/**
 * Dados de exemplo dos testes de Comentários, sempre no formato do contrato (contracts/comments.ts).
 * Os testes usam "agora" = 22/12/2026 às 12:00 em Brasília (15:00 UTC).
 */
export const NOW = '2026-12-22T15:00:00.000Z';

export const commentId = (index: number): string => `c0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const id = (prefix: string, index: number): string => `${prefix}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

export const AURORA_INSTAGRAM: CommentProfile = {
  id: id('a', 1),
  network: 'INSTAGRAM',
  name: 'Clínica Aurora',
  username: 'clinicaaurora',
  avatarUrl: null,
};
export const CENTRO_FACEBOOK: CommentProfile = {
  id: id('a', 2),
  network: 'FACEBOOK',
  name: 'Loja Centro',
  username: null,
  avatarUrl: null,
};
export const AURORA_YOUTUBE: CommentProfile = {
  id: id('a', 3),
  network: 'YOUTUBE',
  name: 'Canal Aurora',
  username: 'canalaurora',
  avatarUrl: null,
};

export const POST_URL = 'https://www.instagram.com/reel/CxAmPlE123/';

const DESTINATION = {
  INSTAGRAM: 'INSTAGRAM_REELS',
  FACEBOOK: 'FACEBOOK_REELS',
  YOUTUBE: 'YOUTUBE_SHORTS',
  TIKTOK: 'TIKTOK_VIDEO',
} as const;

export function commentFixture(overrides: Partial<Comment> = {}): Comment {
  const profile = overrides.profile ?? AURORA_INSTAGRAM;
  return {
    id: commentId(1),
    network: profile.network,
    destination: DESTINATION[profile.network],
    targetId: id('b', 1),
    profile,
    publication: { id: id('d', 1), baseTextExcerpt: 'Promoção de dezembro: avaliação gratuita', thumbnailUrl: null },
    postPermalink: POST_URL,
    authorName: 'Joana Prado',
    authorAvatarUrl: null,
    text: 'Qual o valor da avaliação?',
    postedAt: '2026-12-22T14:10:00.000Z',
    status: 'SUGGESTED',
    suggestion: 'Oi, Joana! A avaliação é gratuita neste mês. Quer agendar?',
    suggestionModel: 'claude-opus-5-6',
    blockedTerm: null,
    replyText: null,
    repliedAt: null,
    repliedByName: null,
    errorMessage: null,
    createdAt: '2026-12-22T14:12:00.000Z',
    ...overrides,
  };
}

/** Um comentário em cada situação, do mais recente para o mais antigo. */
export function everyStatusComments(): Comment[] {
  return [
    commentFixture(),
    commentFixture({
      id: commentId(2),
      authorName: 'Pedro Lima',
      text: 'Vocês atendem aos sábados?',
      status: 'NEW',
      suggestion: null,
      suggestionModel: null,
      profile: CENTRO_FACEBOOK,
      postedAt: '2026-12-22T13:00:00.000Z',
    }),
    commentFixture({
      id: commentId(3),
      authorName: 'Carla Souza',
      text: 'Adorei o vídeo!',
      status: 'FAILED',
      replyText: 'Obrigada, Carla!',
      errorMessage: 'O comentário foi apagado na rede.',
      profile: AURORA_YOUTUBE,
      postedAt: '2026-12-21T20:00:00.000Z',
    }),
    commentFixture({
      id: commentId(4),
      authorName: 'Rui Alves',
      text: 'Onde fica a clínica?',
      status: 'SENDING',
      replyText: 'Ficamos na Rua das Flores, 100.',
      postedAt: '2026-12-21T18:00:00.000Z',
    }),
    commentFixture({
      id: commentId(5),
      authorName: 'Bia Nunes',
      text: 'Tem estacionamento?',
      status: 'REPLIED',
      replyText: 'Tem sim, Bia! Gratuito para clientes.',
      repliedAt: '2026-12-21T16:30:00.000Z',
      repliedByName: 'Rafael Monteiro',
      postedAt: '2026-12-21T15:00:00.000Z',
    }),
    commentFixture({
      id: commentId(6),
      authorName: 'Leo Dias',
      text: 'kkkk',
      status: 'IGNORED',
      suggestion: null,
      postedAt: '2026-12-20T15:00:00.000Z',
    }),
    commentFixture({
      id: commentId(7),
      authorName: 'Conta Estranha',
      text: 'Ganhe dinheiro fácil no meu perfil',
      status: 'BLOCKED',
      suggestion: null,
      blockedTerm: 'dinheiro fácil',
      profile: CENTRO_FACEBOOK,
      postedAt: '2026-12-20T12:00:00.000Z',
    }),
  ];
}

/** Vários comentários pendentes, para paginar. */
export function manyComments(count: number): Comment[] {
  return Array.from({ length: count }, (_, index) =>
    commentFixture({
      id: commentId(100 + index),
      authorName: `Pessoa ${index + 1}`,
      text: `Comentário número ${index + 1}`,
      postedAt: new Date(Date.parse('2026-12-22T14:00:00.000Z') - index * 60_000).toISOString(),
    }),
  );
}

export function commentListResponse(items: Comment[], page = 1, pageSize = 10, total = items.length): CommentListResponse {
  return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Perfil completo (GET /profiles) a partir do perfil resumido do comentário. */
export function fullProfile(profile: CommentProfile, overrides: Partial<Profile> = {}): Profile {
  const kind = { INSTAGRAM: 'INSTAGRAM_ACCOUNT', FACEBOOK: 'FACEBOOK_PAGE', YOUTUBE: 'YOUTUBE_CHANNEL', TIKTOK: 'TIKTOK_ACCOUNT' } as const;
  return {
    ...profile,
    blockId: id('e', 1),
    blockName: 'Clínica Aurora',
    connectionId: id('f', 1),
    kind: kind[profile.network],
    url: null,
    status: 'ACTIVE',
    statusReason: null,
    enabled: true,
    connected: true,
    followerCount: null,
    destinations: [DESTINATION[profile.network]],
    ...overrides,
  };
}
