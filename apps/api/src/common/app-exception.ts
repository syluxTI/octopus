import { HttpException } from '@nestjs/common';
import type { ErrorCode, FieldError } from '@octopus/shared';

export interface AppExceptionExtras {
  /** Erros por campo (validação). */
  details?: FieldError[];
  /** Segundos até poder tentar de novo (RATE_LIMITED, ACCOUNT_LOCKED...). Vira também o cabeçalho Retry-After. */
  retryAfterSeconds?: number;
  /** Dados extras específicos do código (ex.: attemptsRemaining). Nunca coloque segredo aqui. */
  meta?: Record<string, unknown>;
}

/**
 * Erro de negócio da API: o filtro global o converte em `ApiErrorBody` (packages/shared/src/errors.ts).
 * O front decide pelo `code`; `message` é pt-BR, pronta para exibição.
 */
export class AppException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    status: number,
    message: string,
    readonly extras: AppExceptionExtras = {},
  ) {
    super(message, status);
  }
}
