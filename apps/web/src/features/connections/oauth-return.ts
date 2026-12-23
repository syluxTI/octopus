import { errorCodeSchema, NETWORK_LABELS, networkParamSchema, type ErrorCode, type Network } from '@octopus/shared';

/**
 * Retorno do login oficial (contracts/connections.ts): a API redireciona o navegador para
 *   /conexoes?bloco=<blockId>&rede=<network>&resultado=ok
 *   /conexoes?bloco=<blockId>&rede=<network>&resultado=erro&codigo=<ErrorCode>
 */
export const OAUTH_RETURN_PARAMS = ['bloco', 'rede', 'resultado', 'codigo'] as const;

export interface OAuthReturn {
  ok: boolean;
  blockId: string | null;
  network: Network | null;
  /** Código de erro do contrato; null quando deu certo ou quando o código não é conhecido. */
  code: ErrorCode | null;
}

/** Lê os parâmetros do retorno; devolve null quando a URL não é um retorno de login. */
export function parseOAuthReturn(params: URLSearchParams): OAuthReturn | null {
  const result = params.get('resultado');
  if (result !== 'ok' && result !== 'erro') return null;
  const network = networkParamSchema.safeParse(params.get('rede') ?? '');
  const code = errorCodeSchema.safeParse(params.get('codigo'));
  return {
    ok: result === 'ok',
    blockId: params.get('bloco') || null,
    network: network.success ? network.data : null,
    code: result === 'erro' && code.success ? code.data : null,
  };
}

/** A mesma query string sem os parâmetros do retorno (os demais ficam). */
export function withoutOAuthReturn(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const name of OAUTH_RETURN_PARAMS) next.delete(name);
  return next;
}

export interface OAuthNotice {
  title: string;
  message: string;
}

export function oauthSuccessNotice(network: Network | null): OAuthNotice {
  if (!network) return { title: 'Conta conectada', message: 'A conta já aparece no bloco.' };
  return {
    title: `${NETWORK_LABELS[network]} conectado`,
    message: network === 'FACEBOOK' ? 'Agora escolha as fanpages deste bloco.' : 'A conta já aparece no bloco.',
  };
}

/**
 * Mensagem em pt-BR para cada código que o retorno do login pode trazer (a lista está no cabeçalho de
 * contracts/connections.ts); genérica para qualquer outro.
 */
export function oauthErrorNotice(code: ErrorCode | null, network: Network | null, isAdmin = false): OAuthNotice {
  const label = network ? NETWORK_LABELS[network] : null;
  const of = label ? `do ${label}` : 'da rede';
  const title = label ? `Não foi possível conectar o ${label}` : 'Não foi possível conectar a conta';
  const message = (() => {
    switch (code) {
      case 'OAUTH_DENIED':
        return `Você não autorizou o acesso na página ${of}, então nada foi conectado. Para conectar, tente de novo e aceite as permissões pedidas.`;
      case 'OAUTH_STATE_INVALID':
        return 'O retorno do login não é válido, venceu ou chegou por outro navegador. O login precisa ser concluído em até 10 minutos, no mesmo navegador em que começou. Tente de novo.';
      case 'ACCOUNT_IN_ANOTHER_BLOCK':
        return `Esta conta ${of} já está conectada em outro bloco desta área. A mesma conta não entra em dois blocos: desconecte-a do outro bloco ou entre com outra conta.`;
      case 'SINGLE_ACCOUNT_REQUIRED':
        return `O login precisa liberar exatamente uma conta ${of} para este bloco, e liberou nenhuma ou mais de uma. Tente de novo e, na página de autorização, marque só a conta deste bloco.`;
      case 'NETWORK_ALREADY_CONNECTED':
        return `Este bloco já tem uma conta ${of}. Para trocar de conta, desconecte a atual primeiro.`;
      case 'CONFLICT':
        return 'A conta usada no login não é a que estava conectada. Para reconectar, entre com a mesma conta de antes.';
      case 'PROVIDER_NOT_CONFIGURED':
        // O ADMIN resolve sozinho: a tela acrescenta o link para Configurações → Integrações.
        return `${label ? `O ${label} não está configurado` : 'Esta rede não está configurada'} neste servidor. ${
          isAdmin ? 'Cadastre o aplicativo em Configurações → Integrações.' : 'Fale com o administrador do Octopus.'
        }`;
      case 'PROVIDER_ERROR':
        return `${label ? `O ${label}` : 'A rede'} respondeu com erro e a conexão não foi concluída. Tente de novo em alguns minutos.`;
      case 'NOT_FOUND':
        return 'O bloco ou a conexão foi apagado enquanto o login acontecia, então nada foi conectado. Confira os blocos e tente de novo.';
      case 'CONNECTION_EXPIRED':
        return `${label ? `O ${label}` : 'A rede'} recusou a autorização que acabou de ser concedida. Basta tentar de novo.`;
      default:
        return 'A conexão não foi concluída. Tente de novo; se o problema continuar, fale com o administrador do Octopus.';
    }
  })();
  return { title, message };
}
