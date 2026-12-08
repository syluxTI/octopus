import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { errorMessage, isApiError, type ApiErrorCode } from './api';

/**
 * Leva um erro da API para o formulário (react-hook-form):
 *  - VALIDATION_ERROR: cada `details[].path` que for um campo do formulário recebe a mensagem;
 *  - códigos mapeados em `byCode` (ex.: EMAIL_IN_USE → "email") vão para o campo indicado.
 * Devolve a mensagem que NÃO coube em campo nenhum (para um aviso geral), ou `null` se tudo foi para campos.
 */
export function applyApiError<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: readonly Path<T>[],
  byCode: Partial<Record<ApiErrorCode, Path<T>>> = {},
): string | null {
  if (!isApiError(error)) return errorMessage(error);
  const target = byCode[error.code];
  if (target) {
    setError(target, { type: 'server', message: error.message }, { shouldFocus: true });
    return null;
  }
  if (error.code === 'VALIDATION_ERROR' && error.details.length > 0) {
    let placed = 0;
    for (const detail of error.details) {
      const field = fields.find((name) => name === detail.path);
      if (!field) continue;
      setError(field, { type: 'server', message: detail.message }, { shouldFocus: placed === 0 });
      placed += 1;
    }
    if (placed === error.details.length) return null;
  }
  return error.message;
}
