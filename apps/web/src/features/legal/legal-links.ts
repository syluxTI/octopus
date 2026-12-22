/** Endereços oficiais citados nas páginas públicas (declarações exigidas pelas plataformas). */
export const GOOGLE_LINKS = {
  youtubeTerms: 'https://www.youtube.com/t/terms',
  privacy: 'https://policies.google.com/privacy',
  /** Página de segurança da Conta do Google onde o acesso de aplicativos é revogado. */
  permissions: 'https://myaccount.google.com/permissions',
  userDataPolicy: 'https://developers.google.com/terms/api-services-user-data-policy',
} as const;

/** Onde cada rede deixa remover o acesso de um aplicativo. */
export const REVOKE_LINKS = {
  facebook: 'https://www.facebook.com/settings?tab=business_tools',
  instagram: 'https://www.instagram.com/accounts/manage_access/',
  google: GOOGLE_LINKS.permissions,
} as const;
