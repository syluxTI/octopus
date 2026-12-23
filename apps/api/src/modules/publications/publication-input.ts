import {
  type CreatePublicationsRequest,
  createPublicationsRequestSchema,
  type Destination,
  DESTINATION_LABELS,
  DESTINATION_OPTIONS_SCHEMAS,
  DESTINATION_RULES,
  destinationSchema,
  type FieldError,
  type UpdatePublicationRequest,
  updatePublicationRequestSchema,
  validateDestinationText,
} from '@octopus/shared';
import { ZodValidationException } from 'nestjs-zod';
import type { ZodError } from 'zod';
import { AppException } from '../../common/app-exception.js';

/**
 * ENTRADA DE CRIAR E ALTERAR — leitura do corpo e regras que não dependem do banco.
 *
 * Os dois corpos são validados aqui (e não pelo DTO) para que as respostas usem os códigos do contrato:
 * "nenhum perfil" = NO_TARGETS e texto acima do limite = TEXT_TOO_LONG; o resto segue o schema (VALIDATION_ERROR).
 */

type OptionsRecord = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let value = root;
  for (const key of path) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

export function parseCreateBody(body: unknown): CreatePublicationsRequest {
  if (isRecord(body)) {
    const { targets } = body;
    if (targets === undefined || targets === null || (Array.isArray(targets) && targets.length === 0)) {
      throw new AppException('NO_TARGETS', 422, 'Selecione ao menos um perfil para publicar.');
    }
  }
  const parsed = createPublicationsRequestSchema.safeParse(body);
  if (!parsed.success) throw schemaFailure(parsed.error, body);
  return parsed.data;
}

export function parseUpdateBody(body: unknown): UpdatePublicationRequest {
  const parsed = updatePublicationRequestSchema.safeParse(body);
  if (!parsed.success) throw schemaFailure(parsed.error, body);
  return parsed.data;
}

/**
 * O schema corta textos absurdos (10 mil caracteres) antes de a API olhar o limite de cada rede: quando é esse o
 * problema, a resposta continua sendo TEXT_TOO_LONG, com o destino e o limite da rede.
 */
function schemaFailure(error: ZodError, body: unknown): Error {
  for (const issue of error.issues) {
    const field = issue.path.at(-1);
    if (issue.code !== 'too_big' || (field !== 'body' && field !== 'title')) continue;
    if (issue.path.at(-3) !== 'texts') continue;
    const text = valueAt(body, issue.path.slice(0, -1));
    if (!isRecord(text)) continue;
    const destination = destinationSchema.safeParse(text['destination']);
    if (!destination.success || typeof text['body'] !== 'string') continue;
    const tooLong = textTooLong(destination.data, {
      title: typeof text['title'] === 'string' ? text['title'] : null,
      body: text['body'].trim(),
    });
    if (tooLong) return tooLong;
  }
  return new ZodValidationException(error);
}

function textTooLong(
  destination: Destination,
  text: { title: string | null; body: string },
): AppException | null {
  const issue = validateDestinationText(destination, text).find(
    (entry) => entry.code === 'BODY_TOO_LONG' || entry.code === 'TITLE_TOO_LONG',
  );
  if (!issue) return null;
  const rules = DESTINATION_RULES[destination];
  return new AppException('TEXT_TOO_LONG', 422, issue.message, {
    meta: {
      destination,
      field: issue.field,
      limit: issue.field === 'title' ? rules.titleMax : rules.bodyMax,
      unit: issue.field === 'title' ? 'chars' : rules.bodyUnit,
    },
  });
}

/**
 * Confere o texto final de um destino contra as regras da rede (platforms.ts). Acima do limite: TEXT_TOO_LONG
 * (`meta.destination`, `meta.limit`); os demais problemas (título obrigatório, hashtags ou menções demais):
 * VALIDATION_ERROR apontando o campo em `path`.
 */
export function assertTextWithinLimits(
  destination: Destination,
  text: { title: string | null; body: string },
  path: string,
): void {
  const tooLong = textTooLong(destination, text);
  if (tooLong) throw tooLong;
  const issues = validateDestinationText(destination, text);
  if (issues.length === 0) return;
  throw validationError(issues.map((issue) => ({ path: `${path}.${issue.field}`, message: issue.message })));
}

/** 422 VALIDATION_ERROR com os campos; a mensagem principal é a do primeiro problema. */
export function validationError(details: FieldError[]): AppException {
  return new AppException('VALIDATION_ERROR', 422, details[0]?.message ?? 'Dados inválidos.', { details });
}

/** O título só existe nos destinos que têm título (YouTube e Shorts); nos demais não é guardado. */
export function titleFor(destination: Destination, title: string | null): string | null {
  const trimmed = title?.trim() ?? '';
  return DESTINATION_RULES[destination].titleMax !== null && trimmed !== '' ? trimmed : null;
}

/**
 * Só as chaves que o destino conhece (o schema da entrada confere os valores, mas deixa passar chaves a mais):
 * é o que vai para `PublicationText.options` (do destino) e `PublicationTarget.options` (só do alvo).
 */
export function knownOptions(
  destination: Destination,
  options: OptionsRecord | null | undefined,
): OptionsRecord {
  if (!options) return {};
  const known = new Set(Object.keys(DESTINATION_OPTIONS_SCHEMAS[destination].shape));
  return Object.fromEntries(
    Object.entries(options).filter(([key, value]) => known.has(key) && value !== undefined),
  );
}

export function assertFutureSchedule(scheduledAt: Date, now: Date): void {
  if (scheduledAt.getTime() > now.getTime()) return;
  throw new AppException('SCHEDULE_IN_PAST', 422, 'Escolha uma data e hora no futuro para o agendamento.');
}

// ── Alvos recusados (TARGET_INVALID) ────────────────────────────────────────
export type TargetProblemReason =
  /** Perfil inexistente ou de outra área de trabalho. */
  | 'NOT_FOUND'
  /** A conta foi desconectada: o perfil ficou só para o histórico. */
  | 'DISCONNECTED'
  /** Desligado pelo usuário na aba Conexões. */
  | 'DISABLED'
  /** Conexão ou perfil expirado/com erro: reconectar. */
  | 'CONNECTION_INACTIVE'
  /** O tipo do perfil não publica neste destino. */
  | 'DESTINATION_NOT_SUPPORTED'
  /** TikTok: a privacidade escolhida não está entre as que a conta aceita. */
  | 'PRIVACY_NOT_ALLOWED';

export interface TargetProblem {
  profileId: string;
  destination: Destination;
  reason: TargetProblemReason;
  /** pt-BR, pronto para exibição. */
  message: string;
  profileName?: string;
  /** PRIVACY_NOT_ALLOWED: o que a conta aceita agora. */
  allowed?: string[];
}

export function targetInvalid(problems: readonly TargetProblem[]): AppException {
  const message =
    problems.length === 1 && problems[0]
      ? problems[0].message
      : `${problems.length} dos perfis selecionados não podem receber esta publicação.`;
  return new AppException('TARGET_INVALID', 422, message, { meta: { targets: [...problems] } });
}

export function destinationLabels(destinations: readonly Destination[]): string {
  return destinations.map((destination) => DESTINATION_LABELS[destination]).join(', ');
}

/** Executa `task` para cada item, com no máximo `limit` em andamento, e devolve os resultados na mesma ordem. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (let index = cursor++; index < items.length; index = cursor++) {
      results[index] = await task(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
