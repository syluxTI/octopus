import {
  type PublicationMode,
  type PublicationStatus,
  TARGET_STATUS_GROUP,
  type TargetStatus,
} from '@octopus/shared';

/**
 * MÁQUINA DE ESTADOS DAS ENTREGAS — regras compartilhadas pela API (criar, alterar, cancelar, reenviar) e pelo
 * worker (agendador e consumidores das filas `publicar.*`). Pertence à coordenação: quem precisar de outra
 * transição relata em vez de inventar.
 *
 * O banco é a fonte da verdade (a mensagem da fila só carrega o id da entrega). TODA transição é um UPDATE
 * CONDICIONAL pela situação atual (`updateMany({ where: { id, status: <de> } ... })`): quem não alterou nenhuma
 * linha perdeu a corrida e não faz mais nada com a entrega.
 *
 *   DE                            PARA           QUEM          QUANDO / O QUE GRAVA
 *   (criação)                     SCHEDULED      API           dueAt = agora (NOW) ou scheduledAt (SCHEDULED), mais
 *                                                              staggerIndex × staggerMinutes (intervalo entre perfis)
 *   (criação)                     SKIPPED        API           não enviada de propósito (skippedReason); hoje nenhuma
 *                                                              regra cria (a D4 do YouTube foi substituída pela P1)
 *   SCHEDULED | WAITING_LIMIT     QUEUED         agendador     dueAt <= agora: publica a mensagem; queuedAt = agora;
 *                                                              dueAt = agora + QUEUE_LEASE_SECONDS
 *   QUEUED | PUBLISHING           QUEUED         agendador     dueAt <= agora (mensagem perdida, consumidor caiu ou
 *                                                              conferência pendente): publica de novo; novo dueAt
 *   QUEUED                        PUBLISHING     consumidor    assume a entrega: startedAt (se vazio);
 *                                                              dueAt = agora + PUBLISH_LEASE_SECONDS, renovado
 *                                                              enquanto trabalha
 *   PUBLISHING                    PUBLISHED      consumidor    publishedAt, finishedAt, externalId, permalink,
 *                                                              nextMetricsAt = agora + FIRST_METRICS_DELAY_SECONDS
 *   PUBLISHING                    DRAFT_SENT     consumidor    TikTok (D15): rascunho na caixa de entrada da conta;
 *                                                              finishedAt, externalId = publish_id, publishedAt NULO,
 *                                                              nextMetricsAt = agora + 1ª consulta do acompanhamento
 *   DRAFT_SENT                    PUBLISHED      coleta        o acompanhamento viu o post público: publishedAt = agora,
 *                                                              externalId = id público, permalink, métricas começam
 *   PUBLISHING                    PUBLISHING     consumidor    a rede ainda processa (`pending`): platformState;
 *                                                              dueAt = agora + checkAfterSeconds; NÃO conta tentativa
 *   PUBLISHING                    SCHEDULED      consumidor    falha passageira com tentativas sobrando:
 *                                                              attempts + 1; dueAt = agora + espera crescente;
 *                                                              errorKind/errorMessage do último erro
 *   PUBLISHING                    WAITING_LIMIT  consumidor    limite da plataforma: dueAt = quando libera
 *   PUBLISHING                    FAILED         consumidor    erro definitivo ou tentativas esgotadas: errorKind,
 *                                                              errorCode, errorMessage, finishedAt
 *   SCHEDULED|QUEUED|WAITING_LIMIT CANCELED      API           cancelar (PUBLISHING não pode: já está saindo)
 *   FAILED                        SCHEDULED      API           reenviar: dueAt = agora; attempts = 0; erro limpo;
 *                                                              platformState MANTIDO (o adaptador retoma ou recomeça)
 *
 * `finishedAt` é gravado em TODA situação final: PUBLISHED, DRAFT_SENT, FAILED, CANCELED e SKIPPED (esta já na
 * criação). DRAFT_SENT não é cancelável nem reenviável e conta como publicada nos contadores e na situação geral.
 * Rascunho que o TikTok informa como FAILED depois de entregue continua DRAFT_SENT (o Octopus entregou): o motivo vai
 * para `errorCode`/`errorMessage` (sem `errorKind`) e o acompanhamento para.
 *
 * PERFIL NO ENVIO: desconectado (ou conexão fora de ACTIVE) → FAILED com errorKind AUTH; DESLIGADO na aba Conexões
 * depois da criação → FAILED com errorKind PERMISSION e o motivo ("ligue o perfil e reenvie"). Desligar um perfil
 * não cancela o que já estava agendado: quem decide cancelar é o usuário.
 *
 * COMPLEMENTOS ACEITOS (como o worker os aplica):
 *  - ao publicar (PUBLISHED) o erro da tentativa anterior é limpo (errorKind, errorCode, errorMessage);
 *  - em WAITING_LIMIT, `errorMessage` traz o motivo da espera (não é falha: a tela mostra como aviso);
 *  - QUEUED cuja trava ainda está ocupada (a execução anterior está terminando) ou devolvida no encerramento do
 *    processo continua QUEUED, só com `dueAt` adiantado para o agendador publicar a mensagem de novo logo;
 *  - "esperando limite desde" e "processando na rede desde" ficam no Redis (tetos de `PublishingTuning`); se o
 *    Redis for esvaziado, a contagem recomeça e a entrega apenas ganha mais prazo;
 *  - erro de PERMISSÃO vindo da rede falha só a entrega e NÃO muda a situação da conexão: boa parte desses erros
 *    é do conteúdo ou da conta (privacidade não permitida, canal sem verificação), não do login. Erro de
 *    AUTENTICAÇÃO passa por `ProfileCredentialsService.reportAuthFailure`, que renova o token ou marca a conexão;
 *  - os limites diários contam só o que o Octopus publicou por aquele perfil; o que foi postado direto na rede
 *    aparece quando ela recusa (RATE_LIMIT → WAITING_LIMIT).
 *
 * Uma mensagem repetida ou atrasada na fila é inofensiva: o consumidor só assume entregas QUEUED.
 * Depois de qualquer mudança confirmada, chame `PublicationStateService.recompute(publicationId)`.
 */

/**
 * Podem ser canceladas pelo usuário — desde que o envio à rede não tenha começado (`platformState` vazio): a
 * entrega que voltou a uma destas situações no meio do envio (nova tentativa, rede processando, limite atingido
 * depois do upload) pode já existir na rede e segue até o fim (ver `PublicationActionsService.cancel`).
 */
export const CANCELABLE_TARGET_STATUSES = [
  'SCHEDULED',
  'QUEUED',
  'WAITING_LIMIT',
] as const satisfies readonly TargetStatus[];
/** Podem ser reenviadas pelo usuário (RF-15). */
export const RETRYABLE_TARGET_STATUSES = ['FAILED'] as const satisfies readonly TargetStatus[];
/** O agendador coloca (ou recoloca) na fila quando `dueAt <= agora`. */
export const DISPATCHABLE_TARGET_STATUSES = [
  'SCHEDULED',
  'WAITING_LIMIT',
  'QUEUED',
  'PUBLISHING',
] as const satisfies readonly TargetStatus[];
/** Ainda vão mudar sozinhas. */
export const OPEN_TARGET_STATUSES = [
  'SCHEDULED',
  'QUEUED',
  'PUBLISHING',
  'WAITING_LIMIT',
] as const satisfies readonly TargetStatus[];

/** Sem consumidor assumir neste prazo, o agendador publica a mensagem de novo. */
export const QUEUE_LEASE_SECONDS = 120;
/** Prazo do consumidor que assumiu a entrega; ele renova enquanto trabalha (envios longos). */
export const PUBLISH_LEASE_SECONDS = 300;
/** Primeira coleta de métricas depois de publicado (Onda 4). */
export const FIRST_METRICS_DELAY_SECONDS = 600;

export interface TargetStateInput {
  status: TargetStatus;
  /** Já foi para a fila alguma vez. */
  queuedAt: Date | null;
  publishedAt: Date | null;
}

export interface DerivedPublicationState {
  status: PublicationStatus;
  /** A situação é final: nenhuma entrega muda mais sozinha. */
  finished: boolean;
  targetsTotal: number;
  targetsPublished: number;
  targetsFailed: number;
  firstPublishedAt: Date | null;
}

const OPEN: ReadonlySet<TargetStatus> = new Set(OPEN_TARGET_STATUSES);

/**
 * Situação geral e contadores de uma publicação a partir das entregas.
 *
 * Entregas SKIPPED e CANCELED não contam para o resultado (mas entram no total):
 *  - nenhuma entrega ativa (todas canceladas/não enviadas)               → CANCELED
 *  - há entrega em aberto: todas as ativas ainda SCHEDULED, nunca foram
 *    para a fila e a publicação é agendada                               → SCHEDULED
 *  - há entrega em aberto, nos demais casos (inclui "publicar agora"
 *    recém-criada e reenvio de falhas)                                   → PROCESSING
 *  - todas as ativas terminaram: só publicadas → PUBLISHED; só com erro → FAILED; as duas coisas → PARTIAL
 */
export function derivePublicationState(
  mode: PublicationMode,
  targets: readonly TargetStateInput[],
): DerivedPublicationState {
  const active = targets.filter((target) => target.status !== 'SKIPPED' && target.status !== 'CANCELED');
  // Rascunho entregue (DRAFT_SENT) conta como sucesso do envio (TARGET_STATUS_GROUP).
  const published = active.filter((target) => TARGET_STATUS_GROUP[target.status] === 'PUBLISHED');
  const failed = active.filter((target) => target.status === 'FAILED');
  const open = active.filter((target) => OPEN.has(target.status));

  let firstPublishedAt: Date | null = null;
  for (const target of published) {
    if (target.publishedAt && (!firstPublishedAt || target.publishedAt < firstPublishedAt)) {
      firstPublishedAt = target.publishedAt;
    }
  }

  let status: PublicationStatus;
  if (active.length === 0) {
    status = 'CANCELED';
  } else if (open.length > 0) {
    const untouched = active.every((target) => target.status === 'SCHEDULED' && target.queuedAt === null);
    status = mode === 'SCHEDULED' && untouched ? 'SCHEDULED' : 'PROCESSING';
  } else if (failed.length === 0) {
    status = 'PUBLISHED';
  } else if (published.length === 0) {
    status = 'FAILED';
  } else {
    status = 'PARTIAL';
  }

  return {
    status,
    finished: open.length === 0,
    targetsTotal: targets.length,
    targetsPublished: published.length,
    targetsFailed: failed.length,
    firstPublishedAt,
  };
}
