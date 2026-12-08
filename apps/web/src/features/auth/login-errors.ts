import { isApiError, type ApiError } from '@/lib/api';

export interface LoginErrorView {
  /** Texto curto para a pessoa, em pt-BR. */
  message: string;
  /** Segundos de bloqueio temporário (ACCOUNT_LOCKED): a tela mostra a contagem e trava o botão. */
  lockSeconds?: number;
}

/** O comportamento sai do `code` do contrato; o texto de `message` da API só é usado para códigos não previstos. */
export function describeLoginError(error: unknown): LoginErrorView {
  if (!isApiError(error)) return { message: 'Não foi possível entrar. Tente de novo.' };
  const apiError: ApiError = error;
  switch (apiError.code) {
    case 'INVALID_CREDENTIALS':
      return { message: 'E-mail ou senha incorretos.' };
    case 'ACCOUNT_LOCKED':
    case 'RATE_LIMITED':
      return {
        message: 'Muitas tentativas seguidas. Por segurança, o acesso ficou bloqueado por um tempo.',
        lockSeconds: apiError.retryAfterSeconds ?? 60,
      };
    case 'ACCOUNT_BLOCKED':
      return { message: 'Seu acesso está bloqueado. Fale com o administrador.' };
    case 'WORKSPACE_INACTIVE':
      return { message: 'Sua área de trabalho está desativada. Fale com o administrador.' };
    case 'VALIDATION_ERROR':
      return { message: 'Confira o e-mail e a senha informados.' };
    default:
      return { message: apiError.message };
  }
}
