import type { Network } from '@octopus/shared';

/**
 * Onde o Admin encontra as chaves de cada aplicativo, em linguagem simples. Os endereços são só os guias oficiais
 * citados em docs/integracoes.md (fontes de cada rede); o portal é citado pelo nome, sem endereço inventado.
 */
export interface IntegrationGuide {
  /** Nome do portal onde o aplicativo é criado. */
  portal: string;
  /** Caminho até as chaves, um passo por item. */
  steps: readonly string[];
  /** Onde o endereço de retorno é cadastrado no aplicativo. */
  redirectHint: string;
  /** Guia oficial (docs/integracoes.md). */
  link: { label: string; href: string };
}

export const NETWORK_GUIDES: Record<Network, IntegrationGuide> = {
  FACEBOOK: {
    portal: 'Meta for Developers (painel de aplicativos da Meta)',
    steps: [
      'Entre no portal com a conta de desenvolvedor da Meta e abra o aplicativo usado para o login do Facebook.',
      'Nas configurações básicas do aplicativo ficam o ID do aplicativo e a chave secreta (é preciso pedir para mostrar a chave).',
      'Copie os dois e cole nos campos deste cartão.',
    ],
    redirectHint:
      'No mesmo aplicativo, nas configurações do login do Facebook, inclua este endereço na lista de endereços de retorno permitidos.',
    link: {
      label: 'Guia oficial da Meta sobre o login do Facebook',
      href: 'https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow',
    },
  },
  INSTAGRAM: {
    portal: 'Meta for Developers (painel de aplicativos da Meta)',
    steps: [
      'Entre no portal com a conta de desenvolvedor da Meta e abra o aplicativo que tem o caso de uso do Instagram. Pode ser o mesmo do cartão do Facebook.',
      'Nas configurações básicas ficam o ID do aplicativo e a chave secreta: são eles que vão neste cartão, não os do "app do Instagram".',
      'No caso de uso do Instagram, abra a configuração da API com login unificado e crie uma configuração de login com as permissões de publicar, ler métricas e responder comentários.',
      'Copie o ID dessa configuração (Configuration ID) e cole no campo deste cartão.',
    ],
    redirectHint:
      'Na mesma tela do login unificado, inclua este endereço na lista de endereços de retorno permitidos.',
    link: {
      label: 'Guia oficial da Meta sobre o login unificado do Instagram',
      href: 'https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started',
    },
  },
  TIKTOK: {
    portal: 'TikTok for Developers',
    steps: [
      'Entre no portal do TikTok for Developers e abra o aplicativo que tem o Login Kit e a Content Posting API.',
      'Na página do aplicativo ficam as credenciais: Client Key e Client Secret.',
      'Copie os dois e cole nos campos deste cartão.',
    ],
    redirectHint:
      'No mesmo aplicativo, na configuração do Login Kit, inclua este endereço entre os endereços de retorno (Redirect URI).',
    link: {
      label: 'Guia oficial do TikTok sobre o Login Kit',
      href: 'https://developers.tiktok.com/doc/login-kit-web',
    },
  },
  YOUTUBE: {
    portal: 'Google Cloud',
    steps: [
      'Entre no Google Cloud e abra o projeto que tem a YouTube Data API v3 e a YouTube Analytics API ativadas.',
      'Na área de credenciais, abra o cliente OAuth do tipo "Aplicativo da Web" (Web application).',
      'Na página do cliente ficam o ID do cliente e a chave secreta. As mesmas chaves valem para YouTube e YouTube Shorts.',
    ],
    redirectHint:
      'Na página do mesmo cliente OAuth, inclua este endereço entre os endereços de redirecionamento autorizados.',
    link: {
      label: 'Guia oficial do Google sobre o login de aplicativos da web',
      href: 'https://developers.google.com/identity/protocols/oauth2/web-server',
    },
  },
};
