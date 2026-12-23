import { COMMENT_NETWORKS, type CommentNetwork, type Network, supportsComments } from '@octopus/shared';

/**
 * PERMISSÕES DE COMENTÁRIOS por rede, conferidas contra as que a conta concedeu no login (`SocialAccount.scopes`).
 *
 *   Instagram  `instagram_business_manage_comments`  (ler e responder — docs/integracoes.md §1.7)
 *   Facebook   `pages_read_user_content` (ler) e `pages_manage_engagement` (responder como Página — §2.1, §2.7)
 *   YouTube    `https://www.googleapis.com/auth/youtube.force-ssl` (`commentThreads.list` e `comments.insert` — §4.7)
 *
 * Conexão antiga, feita antes da Onda 6, não tem essas permissões: continua publicando, mas para comentários
 * conta como "sem permissão" até reconectar. Lista vazia = permissões desconhecidas = SEM permissão.
 */
export const COMMENT_SCOPES: Record<CommentNetwork, readonly string[]> = {
  INSTAGRAM: ['instagram_business_manage_comments'],
  FACEBOOK: ['pages_read_user_content', 'pages_manage_engagement'],
  YOUTUBE: ['https://www.googleapis.com/auth/youtube.force-ssl'],
};

/** A conta concedeu tudo o que a rede exige para ler e responder comentários? */
export function hasCommentScopes(network: Network, granted: readonly string[] | null | undefined): boolean {
  if (!supportsComments(network) || !granted || granted.length === 0) return false;
  return COMMENT_SCOPES[network].every((scope) => granted.includes(scope));
}

/** Filtro do Prisma (sobre `SocialAccount`) das contas com a permissão de comentários, uma alternativa por rede. */
export function commentScopeAccountFilters(): { network: CommentNetwork; scopes: { hasEvery: string[] } }[] {
  return COMMENT_NETWORKS.map((network) => ({ network, scopes: { hasEvery: [...COMMENT_SCOPES[network]] } }));
}
