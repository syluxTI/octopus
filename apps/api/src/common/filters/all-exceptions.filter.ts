import { randomUUID } from 'node:crypto';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { ApiErrorBody, ErrorCode, FieldError } from '@octopus/shared';
import type { Request, Response } from 'express';
import { ZodSerializationException, ZodValidationException } from 'nestjs-zod';
import { ZodError } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { AppException } from '../app-exception.js';
import { getRequestId } from '../http/client-info.js';

/** Erro do body-parser/http-errors (JSON malformado, corpo grande demais). */
interface HttpLikeError {
  status?: number;
  statusCode?: number;
  type?: string;
  expose?: boolean;
}

export const GENERIC_ERROR_MESSAGE = 'Algo deu errado do nosso lado. Tente novamente em instantes.';

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'VALIDATION_ERROR',
  422: 'VALIDATION_ERROR',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};

const DEFAULT_MESSAGES: Partial<Record<ErrorCode, string>> = {
  VALIDATION_ERROR: 'Dados inválidos. Verifique as informações e tente novamente.',
  UNAUTHENTICATED: 'Sessão ausente ou expirada. Entre novamente.',
  FORBIDDEN: 'Você não tem permissão para acessar este recurso.',
  NOT_FOUND: 'Recurso não encontrado.',
  CONFLICT: 'Não foi possível concluir: já existe um registro com estes dados.',
  PAYLOAD_TOO_LARGE: 'O conteúdo enviado é grande demais.',
  RATE_LIMITED: 'Muitas requisições. Aguarde um instante e tente novamente.',
  SERVICE_UNAVAILABLE: 'Serviço temporariamente indisponível. Tente novamente em instantes.',
  INTERNAL_ERROR: GENERIC_ERROR_MESSAGE,
};

/**
 * Filtro GLOBAL: TODA resposta de erro sai como `ApiErrorBody` (packages/shared/src/errors.ts), com requestId.
 * Erros inesperados viram INTERNAL_ERROR com mensagem genérica: stack e mensagem interna ficam só no log.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { id?: unknown }>();
    const res = http.getResponse<Response>();
    // Erros do body-parser acontecem antes do middleware do pino: sem id ainda, gera um aqui.
    const header = res.getHeader('x-request-id');
    const requestId = getRequestId(req) ?? (typeof header === 'string' ? header : randomUUID());

    const body = this.toBody(exception, res);
    body.requestId = requestId;
    if (res.headersSent) return; // resposta já iniciada (download, fluxo SSE): nada a reescrever
    if (!res.getHeader('x-request-id')) res.setHeader('x-request-id', requestId);
    if (body.retryAfterSeconds !== undefined && !res.getHeader('Retry-After')) {
      res.setHeader('Retry-After', String(body.retryAfterSeconds));
    }
    res.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown, res: Response): ApiErrorBody {
    if (exception instanceof AppException) {
      const { details, retryAfterSeconds, meta } = exception.extras;
      return {
        statusCode: exception.getStatus(),
        code: exception.code,
        message: exception.message,
        ...(details ? { details } : {}),
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        ...(meta ? { meta } : {}),
      };
    }

    if (exception instanceof ZodValidationException) {
      const zodError = exception.getZodError();
      const details: FieldError[] =
        zodError instanceof ZodError
          ? zodError.issues.map((issue) => ({
              path: issue.path.map(String).join('.'),
              message: issue.message,
            }))
          : [];
      return {
        statusCode: 422,
        code: 'VALIDATION_ERROR',
        message: DEFAULT_MESSAGES.VALIDATION_ERROR as string,
        details,
      };
    }

    if (exception instanceof ZodSerializationException) {
      // Resposta fora do contrato = defeito nosso. Detalhe só no log, nunca para o cliente.
      const zodError = exception.getZodError();
      this.logger.error(
        `Resposta fora do schema do contrato: ${zodError instanceof ZodError ? zodError.message : String(zodError)}`,
      );
      return this.internal();
    }

    if (exception instanceof ThrottlerException) {
      const header = Number(res.getHeader('Retry-After'));
      const retryAfterSeconds = Number.isFinite(header) && header > 0 ? Math.ceil(header) : 60;
      return {
        statusCode: 429,
        code: 'RATE_LIMITED',
        message: DEFAULT_MESSAGES.RATE_LIMITED as string,
        retryAfterSeconds,
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') return this.fromStatus(409);
      if (exception.code === 'P2025') return this.fromStatus(404);
      this.logger.error(`Erro do Prisma ${exception.code}: ${exception.message}`);
      return this.internal();
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500 && status !== 503) this.logger.error(exception.stack ?? exception.message);
      return this.fromStatus(status);
    }

    const httpLike = exception as HttpLikeError | null;
    const status = httpLike?.status ?? httpLike?.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500 && httpLike?.expose !== false) {
      if (httpLike?.type === 'entity.parse.failed') {
        return {
          statusCode: 422,
          code: 'VALIDATION_ERROR',
          message: 'O corpo da requisição não é um JSON válido.',
        };
      }
      return this.fromStatus(status);
    }

    this.logger.error(
      exception instanceof Error ? (exception.stack ?? exception.message) : String(exception),
    );
    return this.internal();
  }

  private fromStatus(status: number): ApiErrorBody {
    const code = STATUS_TO_CODE[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'FORBIDDEN');
    if (code === 'INTERNAL_ERROR') return this.internal();
    const message = DEFAULT_MESSAGES[code] ?? GENERIC_ERROR_MESSAGE;
    // VALIDATION_ERROR é sempre 422 no contrato (o 400 do Nest/body-parser e o 415 entram aqui).
    return { statusCode: code === 'VALIDATION_ERROR' ? 422 : status, code, message };
  }

  private internal(): ApiErrorBody {
    return { statusCode: 500, code: 'INTERNAL_ERROR', message: GENERIC_ERROR_MESSAGE };
  }
}
