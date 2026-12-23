import {
  saveAiIntegrationRequestSchema,
  saveNetworkIntegrationRequestSchema,
  type AiIntegration,
  type IntegrationSource,
  type NetworkIntegration,
  type SaveAiIntegrationRequest,
  type SaveNetworkIntegrationRequest,
  usesLoginConfig,
} from '@octopus/shared';
import { formatDateTime, formatNumber, pluralize, type StatusTone } from '@/design-system';
import { errorMessage, isApiError } from '@/lib/api';

/** Regras de tela comuns aos cartões de Configurações → Integrações (redes e IA). */

export const SOURCE_TONE: Record<IntegrationSource, StatusTone> = {
  PANEL: 'success',
  ENV: 'neutral',
  NONE: 'muted',
};

/** "Gravada em 02/12/2026 às 14:30 por Marina Duarte." (horário de Brasília; sem nome se o usuário saiu). */
export function panelSavedText(updatedAt: string | null, updatedBy: { name: string } | null): string {
  if (!updatedAt) return 'Gravada aqui.';
  return `Gravada em ${formatDateTime(updatedAt)}${updatedBy ? ` por ${updatedBy.name}` : ''}.`;
}

/** Aviso de troca ou apagamento do aplicativo de uma rede que tem contas conectadas. */
export function reconnectWarning(label: string, connectedAccounts: number): string {
  return connectedAccounts === 1
    ? `A conta do ${label} conectada hoje vai pedir "Reconectar": ela pertence ao aplicativo antigo.`
    : `As ${formatNumber(connectedAccounts)} contas do ${label} conectadas hoje vão pedir "Reconectar": elas pertencem ao aplicativo antigo.`;
}

/** "45 segundos", "2 minutos": espera pedida pelo servidor (RATE_LIMITED). */
export function waitText(seconds: number): string {
  const safe = Math.max(1, Math.ceil(seconds));
  return safe < 60 ? pluralize(safe, 'segundo', 'segundos') : pluralize(Math.ceil(safe / 60), 'minuto', 'minutos');
}

/**
 * Separa um erro da API em erros por campo (422 com `details` cujo `path` é um campo do formulário) e a mensagem
 * que não coube em campo nenhum (aviso geral). Mesma regra de `applyApiError`, para formulários sem react-hook-form.
 */
export function splitApiError<F extends string>(
  error: unknown,
  fields: readonly F[],
): { fieldErrors: Partial<Record<F, string>>; message: string | null } {
  const fieldErrors: Partial<Record<F, string>> = {};
  if (!isApiError(error) || error.code !== 'VALIDATION_ERROR' || error.details.length === 0) {
    return { fieldErrors, message: errorMessage(error) };
  }
  let placed = 0;
  for (const detail of error.details) {
    const field = fields.find((name) => name === detail.path);
    if (!field) continue;
    fieldErrors[field] ??= detail.message;
    placed += 1;
  }
  return { fieldErrors, message: placed === error.details.length ? null : error.message };
}

/** Primeiro erro de cada campo a partir das falhas de um schema do contrato. */
export function issuesByField<F extends string>(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  fields: readonly F[],
): Partial<Record<F, string>> {
  const errors: Partial<Record<F, string>> = {};
  for (const issue of issues) {
    const field = fields.find((name) => name === issue.path[0]);
    if (field) errors[field] ??= issue.message;
  }
  return errors;
}

// ── Redes ────────────────────────────────────────────────────────────────────
export const NETWORK_FORM_FIELDS = ['clientId', 'configId', 'clientSecret'] as const;
export type NetworkFieldErrors = Partial<Record<(typeof NETWORK_FORM_FIELDS)[number], string>>;

export interface NetworkFormCheck {
  /** Corpo pronto para o PUT (já sem espaços nas pontas), ou null enquanto houver erro. */
  body: SaveNetworkIntegrationRequest | null;
  errors: NetworkFieldErrors;
  idChanged: boolean;
  /** A configuração de login (só Instagram) mudou. */
  configChanged: boolean;
  /** O painel já guarda um segredo para o identificador em uso. */
  panelHasSecret: boolean;
  secretRequired: boolean;
}

/**
 * Confere o formulário de uma rede com o schema do contrato e com a regra do PUT: a chave secreta é obrigatória
 * na primeira gravação pelo painel ou quando o identificador muda; senão, em branco mantém a gravada.
 */
export function checkNetworkForm(
  integration: NetworkIntegration,
  clientId: string,
  clientSecret: string,
  configId = '',
): NetworkFormCheck {
  const needsConfig = usesLoginConfig(integration.network);
  const configChanged = needsConfig && configId.trim() !== (integration.configId ?? '');
  const idChanged = clientId.trim() !== (integration.clientId ?? '');
  const panelHasSecret = integration.source === 'PANEL' && integration.secretSet;
  const secretRequired = !panelHasSecret || idChanged;
  const hasSecret = clientSecret.trim() !== '';
  const parsed = saveNetworkIntegrationRequestSchema.safeParse({
    clientId,
    ...(hasSecret ? { clientSecret } : {}),
    ...(needsConfig ? { configId } : {}),
  });
  const errors: NetworkFieldErrors = parsed.success ? {} : issuesByField(parsed.error.issues, NETWORK_FORM_FIELDS);
  if (secretRequired && !hasSecret) {
    errors.clientSecret =
      panelHasSecret && idChanged
        ? 'Você trocou o identificador: informe a chave secreta do novo aplicativo'
        : 'Informe a chave secreta do aplicativo';
  }
  const valid = parsed.success && !errors.clientId && !errors.configId && !errors.clientSecret;
  return { body: valid ? parsed.data : null, errors, idChanged, configChanged, panelHasSecret, secretRequired };
}

// ── IA ───────────────────────────────────────────────────────────────────────
export const AI_FORM_FIELDS = ['apiKey', 'model'] as const;
export type AiFieldErrors = Partial<Record<(typeof AI_FORM_FIELDS)[number], string>>;

export interface AiFormCheck {
  /** Só o que mudou (chave e/ou modelo), já conferido pelo schema do contrato; null se há erro ou nada mudou. */
  body: SaveAiIntegrationRequest | null;
  errors: AiFieldErrors;
  hasKey: boolean;
  modelChanged: boolean;
}

/** Os dois campos são independentes: chave em branco mantém a gravada; modelo igual ao em uso não é enviado. */
export function checkAiForm(ai: AiIntegration, apiKey: string, model: string): AiFormCheck {
  const hasKey = apiKey.trim() !== '';
  const modelChanged = model.trim() !== ai.model;
  if (!hasKey && !modelChanged) return { body: null, errors: {}, hasKey, modelChanged };
  const parsed = saveAiIntegrationRequestSchema.safeParse({
    ...(hasKey ? { apiKey } : {}),
    ...(modelChanged ? { model } : {}),
  });
  if (parsed.success) return { body: parsed.data, errors: {}, hasKey, modelChanged };
  return { body: null, errors: issuesByField(parsed.error.issues, AI_FORM_FIELDS), hasKey, modelChanged };
}
