import type { Publication, PublicationDetail } from '@octopus/shared';
import { formatNumber, pluralize } from '@/design-system';
import { isApiError } from '@/lib/api';

/** Regras de apresentação da Biblioteca que não dependem de componente. */

/** Trecho do texto-base para o cartão: uma linha só, sem espaços repetidos. */
export function excerptOf(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * A publicação tem um momento próprio além da criação (agendamento ou primeiro post)? Quando tem, a situação
 * mostra esse momento e o cartão traz a data de criação à parte; quando não, a situação já diz "Enviada ...".
 */
export function hasOwnMoment(
  publication: Pick<Publication, 'mode' | 'scheduledAt' | 'firstPublishedAt'>,
): boolean {
  return (
    Boolean(publication.firstPublishedAt) ||
    (publication.mode === 'SCHEDULED' && Boolean(publication.scheduledAt))
  );
}

/**
 * Dá para mudar a data? O contrato só aceita em publicação agendada que ainda não começou a sair
 * (PATCH /publications/:id); fora disso a API responde PUBLICATION_INVALID_STATE.
 */
export function canReschedule(publication: Pick<PublicationDetail, 'mode' | 'status'>): boolean {
  return publication.mode === 'SCHEDULED' && publication.status === 'SCHEDULED';
}

/** "12 publicações", "1 publicação encontrada", "3 publicações encontradas". */
export function resultCountText(total: number, filtered: boolean): string {
  if (!filtered) return pluralize(total, 'publicação', 'publicações');
  return total === 1 ? '1 publicação encontrada' : `${formatNumber(total)} publicações encontradas`;
}

/**
 * O item do endereço não existe: a API responde 404 para publicação removida ou de outra área de trabalho, e
 * 422 quando o que veio no endereço nem é um id.
 */
export function isMissingPublication(error: unknown): boolean {
  return isApiError(error) && (error.code === 'NOT_FOUND' || error.code === 'VALIDATION_ERROR');
}
