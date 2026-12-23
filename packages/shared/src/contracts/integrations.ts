import { z } from 'zod';
import { type Network, networkSchema } from '../enums.js';
import { idSchema, isoDateTimeSchema } from '../fields.js';

/**
 * INTEGRAÇÕES — chaves dos aplicativos das redes e da IA, gravadas pelo Admin (seção "Integrações" da aba
 * Configurações). Valem para o sistema inteiro: não pertencem a uma área de trabalho.
 *
 *   GET    /integrations                     ADMIN → IntegrationsResponse
 *   PUT    /integrations/networks/:network   ADMIN → NetworkIntegration   (grava o aplicativo da rede)
 *   DELETE /integrations/networks/:network   ADMIN → NetworkIntegration   (apaga o que o painel gravou)
 *   PUT    /integrations/ai                  ADMIN → AiIntegration        (chave e/ou modelo da IA)
 *   DELETE /integrations/ai                  ADMIN → AiIntegration        (apaga o que o painel gravou)
 *   POST   /integrations/ai/test             ADMIN → AiTestResponse       (confere a chave e o modelo em uso)
 *
 * `:network` aceita o nome da rede em maiúsculas ou minúsculas ("FACEBOOK" ou "facebook"), como nas conexões.
 *
 * De onde vem cada chave (`source`): o que o Admin grava no painel (PANEL) tem precedência sobre o ambiente do
 * servidor (ENV, variáveis como META_APP_ID); sem nenhum dos dois, NONE. Apagar o que o painel gravou faz o
 * ambiente voltar a valer, se ele definir a chave (`envFallback`).
 *
 * SEGREDOS: o segredo do aplicativo e a chave da IA ficam cifrados no banco (mesmo cofre dos tokens das redes) e
 * NUNCA voltam em resposta, log ou auditoria, nem em parte; a API só informa se existem (`secretSet`, `keySet`).
 * O identificador do aplicativo (App ID, Client Key, Client ID) é público (aparece no endereço do login oficial)
 * e volta inteiro.
 *
 * PUT de rede: `clientSecret` é obrigatório quando o painel ainda não tem segredo para a rede ou quando o
 * `clientId` muda; senão pode ser omitido, e o segredo gravado é mantido. Faltando, 422 VALIDATION_ERROR com
 * `details` no campo `clientSecret`.
 *
 * `configId` é o ID da configuração de login da Meta, usado só no Instagram (`usesLoginConfig`): público, volta inteiro.
 * Obrigatório nas mesmas condições do segredo (primeira gravação ou troca do `clientId`); omitido, o gravado é mantido.
 * Nas outras redes, 422.
 *
 * PUT da IA: os dois campos são independentes. `apiKey` omitida mantém a chave gravada; `model` omitido mantém o
 * modelo gravado, e `model: null` volta ao modelo do ambiente ou ao padrão do sistema.
 *
 * As mudanças valem sem reiniciar o servidor, na API e no worker, em poucos segundos. Não há evento de tempo real
 * para elas: a tela que gravou invalida `GET /config`; as outras veem a mudança na consulta seguinte. Trocar ou apagar o
 * aplicativo de uma rede não desconecta as contas na hora, mas os tokens delas pertencem ao aplicativo antigo:
 * na próxima renovação elas passam a pedir "Reconectar" (`connectedAccounts` diz quantas são).
 *
 * Com a simulação das redes ligada (`simulation`), as chaves das redes ficam gravadas mas não são usadas até a
 * simulação ser desligada no servidor. A chave da IA vale sempre.
 *
 * POST /integrations/ai/test: sem chave em uso, 409 PROVIDER_NOT_CONFIGURED. Com chave, sempre 200: `ok` diz se a
 * Anthropic aceitou a chave e conhece o modelo; `message` é a frase pronta para a tela. No máximo 6 testes por
 * minuto por Admin (429 RATE_LIMITED).
 *
 * Auditoria: `integration.updated`, `integration.cleared` e `integration.ai_tested`, com o nome da integração e
 * os campos alterados (nunca os valores dos segredos).
 */

export const integrationSourceSchema = z.enum(['PANEL', 'ENV', 'NONE']);
export type IntegrationSource = z.infer<typeof integrationSourceSchema>;

export const INTEGRATION_SOURCE_LABELS: Record<IntegrationSource, string> = {
  PANEL: 'Configurada aqui',
  ENV: 'Configurada no servidor',
  NONE: 'Não configurada',
};

/** Como cada rede chama o identificador e o segredo do aplicativo (rótulos dos campos na tela). */
export const NETWORK_APP_FIELD_LABELS: Record<
  Network,
  { app: string; clientId: string; clientSecret: string; configId?: string }
> = {
  FACEBOOK: {
    app: 'Aplicativo da Meta (login do Facebook)',
    clientId: 'ID do aplicativo (App ID)',
    clientSecret: 'Chave secreta do aplicativo (App Secret)',
  },
  INSTAGRAM: {
    app: 'Aplicativo da Meta (login do Instagram)',
    clientId: 'ID do aplicativo (App ID)',
    clientSecret: 'Chave secreta do aplicativo (App Secret)',
    configId: 'ID da configuração de login (Configuration ID)',
  },
  TIKTOK: {
    app: 'Aplicativo do TikTok for Developers',
    clientId: 'Client Key',
    clientSecret: 'Client Secret',
  },
  YOUTUBE: {
    app: 'Cliente OAuth do Google Cloud',
    clientId: 'ID do cliente (Client ID)',
    clientSecret: 'Chave secreta do cliente (Client Secret)',
  },
};

/** A rede entra por uma configuração de login criada no painel dela (Instagram, login unificado da Meta). */
export function usesLoginConfig(network: Network): boolean {
  return NETWORK_APP_FIELD_LABELS[network].configId !== undefined;
}

export const INTEGRATION_CLIENT_ID_MAX = 200;
export const INTEGRATION_SECRET_MAX = 500;
export const AI_MODEL_MAX = 100;

/** Chaves são coladas: espaços e quebras de linha nas pontas saem; no meio, são erro de cópia. */
const pastedKey = (emptyMessage: string, max: number) =>
  z
    .string({ error: emptyMessage })
    .trim()
    .min(1, emptyMessage)
    .max(max, 'Valor muito longo')
    .regex(/^\S+$/, 'O valor não pode ter espaços nem quebras de linha');

const updatedBySchema = z.object({ id: idSchema, name: z.string() });

// ── Redes ───────────────────────────────────────────────────────────────────
export const networkIntegrationSchema = z.object({
  network: networkSchema,
  /** Identificador público do aplicativo em uso (do painel ou do ambiente). */
  clientId: z.string().nullable(),
  /** Há segredo para o aplicativo em uso. O segredo nunca é devolvido. */
  secretSet: z.boolean(),
  /** Configuração de login em uso (só Instagram; nas demais, null). */
  configId: z.string().nullable(),
  source: integrationSourceSchema,
  /** O ambiente do servidor também define este aplicativo (volta a valer se o painel for apagado). */
  envFallback: z.boolean(),
  /** Identificador e segredo (e configuração de login, no Instagram) presentes: a rede pode ser conectada (com a simulação desligada). */
  configured: z.boolean(),
  /** Endereço de retorno do login oficial, a cadastrar no aplicativo da rede. */
  redirectUri: z.string(),
  /** Contas desta rede ligadas a blocos, em todas as áreas de trabalho e em qualquer situação (ativa, expirada ou com erro). */
  connectedAccounts: z.number().int(),
  /** Quando e por quem o painel gravou (null se a origem não é o painel; `updatedBy` null se o usuário saiu). */
  updatedAt: isoDateTimeSchema.nullable(),
  updatedBy: updatedBySchema.nullable(),
});
export type NetworkIntegration = z.infer<typeof networkIntegrationSchema>;

export const saveNetworkIntegrationRequestSchema = z.object({
  clientId: pastedKey('Informe o identificador do aplicativo', INTEGRATION_CLIENT_ID_MAX),
  clientSecret: pastedKey('Informe a chave secreta do aplicativo', INTEGRATION_SECRET_MAX).optional(),
  configId: pastedKey('Informe o ID da configuração de login', INTEGRATION_CLIENT_ID_MAX).optional(),
});
export type SaveNetworkIntegrationRequest = z.infer<typeof saveNetworkIntegrationRequestSchema>;

// ── IA ──────────────────────────────────────────────────────────────────────
export const aiModelSourceSchema = z.enum(['PANEL', 'ENV', 'DEFAULT']);
export type AiModelSource = z.infer<typeof aiModelSourceSchema>;

export const aiIntegrationSchema = z.object({
  /** Há chave da IA em uso. A chave nunca é devolvida. */
  keySet: z.boolean(),
  source: integrationSourceSchema,
  /** O ambiente do servidor também define a chave. */
  envFallback: z.boolean(),
  /** Modelo em uso na adaptação de texto. */
  model: z.string(),
  modelSource: aiModelSourceSchema,
  /** Modelo usado quando nem o painel nem o ambiente escolhem um. */
  defaultModel: z.string(),
  updatedAt: isoDateTimeSchema.nullable(),
  updatedBy: updatedBySchema.nullable(),
});
export type AiIntegration = z.infer<typeof aiIntegrationSchema>;

export const saveAiIntegrationRequestSchema = z
  .object({
    apiKey: pastedKey('Informe a chave da IA', INTEGRATION_SECRET_MAX).optional(),
    model: pastedKey('Informe o modelo', AI_MODEL_MAX).nullable().optional(),
  })
  .refine((value) => value.apiKey !== undefined || value.model !== undefined, {
    error: 'Informe a chave ou o modelo',
  });
export type SaveAiIntegrationRequest = z.infer<typeof saveAiIntegrationRequestSchema>;

export const aiTestResponseSchema = z.object({
  ok: z.boolean(),
  /** Modelo conferido (o que está em uso). */
  model: z.string(),
  /** Frase pronta para a tela: o que deu certo ou o motivo da recusa. */
  message: z.string(),
});
export type AiTestResponse = z.infer<typeof aiTestResponseSchema>;

// ── Tela ────────────────────────────────────────────────────────────────────
export const integrationsResponseSchema = z.object({
  /** Simulação das redes ligada neste servidor: as chaves das redes só passam a valer com ela desligada. */
  simulation: z.boolean(),
  /** As quatro redes, na ordem de NETWORKS. */
  networks: z.array(networkIntegrationSchema),
  ai: aiIntegrationSchema,
});
export type IntegrationsResponse = z.infer<typeof integrationsResponseSchema>;
