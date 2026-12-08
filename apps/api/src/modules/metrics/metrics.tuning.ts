import { Injectable } from '@nestjs/common';
import type { MetricsCadenceStep } from './metrics.utils.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * TEMPOS E TETOS DA COLETA DE MÉTRICAS — um único objeto, lido na hora do uso, para que os testes rodem em
 * segundos e possam avançar o relógio:
 *
 *   createTestApp(env, { configure: (b) => b.overrideProvider(MetricsTuning).useValue(ajustesDeTeste) })
 *   ctx.app.get(MetricsTuning).now = () => amanha;
 *
 * Em produção valem os padrões abaixo. `schedulerIntervalSeconds` é lido uma vez, na subida do módulo.
 */
@Injectable()
export class MetricsTuning {
  /** Relógio da coleta: define o "agora" do agendador, o dia de Brasília da medição e a idade do post. */
  now: () => Date = () => new Date();

  // ── Agendador ─────────────────────────────────────────────────────────────
  /** Intervalo do job que coloca na fila as coletas vencidas. */
  schedulerIntervalSeconds = 30;
  /** Entregas (e perfis) lidos por vez. */
  batchSize = 200;
  /** Lotes de entregas em cada passada (o resto fica para a próxima). */
  maxBatchesPerTick = 5;
  /** Itens de um lote colocados na fila ao mesmo tempo. */
  dispatchConcurrency = 10;
  /**
   * Prazo de uma coleta enfileirada: o agendador empurra `nextMetricsAt` para daqui a este tempo. Se nada for
   * gravado até lá (mensagem perdida, worker caiu), a entrega volta a ser enfileirada.
   */
  queueLeaseSeconds = 15 * MINUTE;

  // ── Cadência das entregas (por idade do post) ─────────────────────────────
  /**
   * De hora em hora no primeiro dia, a cada 6 h até o 7º dia e diária depois, até METRICS_COLLECT_DAYS.
   * Os horários são múltiplos do intervalo contados a partir da publicação (não acumulam atraso).
   */
  cadence: MetricsCadenceStep[] = [
    { untilAgeSeconds: DAY, everySeconds: HOUR },
    { untilAgeSeconds: 7 * DAY, everySeconds: 6 * HOUR },
    { untilAgeSeconds: Number.POSITIVE_INFINITY, everySeconds: DAY },
  ];
  /**
   * TikTok (D15): acompanhamento do rascunho entregue (DRAFT_SENT) até virar post, contado a partir do envio
   * (`finishedAt`): a cada 10 min na primeira hora, de hora em hora no primeiro dia e a cada 6 h até
   * METRICS_COLLECT_DAYS. Bem abaixo do teto da consulta de status (30 por minuto por token).
   */
  draftCadence: MetricsCadenceStep[] = [
    { untilAgeSeconds: HOUR, everySeconds: 10 * MINUTE },
    { untilAgeSeconds: DAY, everySeconds: HOUR },
    { untilAgeSeconds: Number.POSITIVE_INFINITY, everySeconds: 6 * HOUR },
  ];
  /** Se o próximo horário cair a menos desta fração do intervalo, pula para o seguinte (coleta atrasada). */
  minGapRatio = 0.5;
  /** Dias de coleta depois de publicado. null = METRICS_COLLECT_DAYS. */
  collectDays: number | null = null;
  /** Mensagem repetida: entrega medida há menos que isto não é medida de novo. */
  minRecollectSeconds = MINUTE;

  // ── Perfis (seguidores) ───────────────────────────────────────────────────
  /**
   * O perfil é medido de novo quando a linha do dia tem mais que isto (e sempre que ainda não há linha no dia).
   * Várias medições no dia sobrescrevem a mesma linha: a última fica perto do fim do dia, e o ganho do dia
   * reflete o próprio dia em vez do anterior.
   */
  profileRefreshSeconds = 6 * HOUR;
  /** Prazo de uma medição de perfil enfileirada (marca no Redis); vencido sem medição, entra na fila de novo. */
  profileLeaseSeconds = 15 * MINUTE;

  // ── Erros da rede ─────────────────────────────────────────────────────────
  /** Falha passageira: espera crescente (base × fator^(tentativa − 1), até o teto). */
  retryBaseSeconds = 5 * MINUTE;
  retryFactor = 2;
  retryMaxSeconds = 6 * HOUR;
  /** Folga aleatória somada à espera (0.2 = até +20%). */
  retryJitterRatio = 0.2;
  /** Limite da rede sem prazo informado. */
  rateLimitDefaultSeconds = 15 * MINUTE;
  rateLimitMinSeconds = MINUTE;
  rateLimitMaxSeconds = 25 * HOUR;
  /** Erro definitivo que não é "post apagado" (permissão, rede não configurada, resposta desconhecida). */
  errorRetrySeconds = 6 * HOUR;

  // ── Aviso à tela ──────────────────────────────────────────────────────────
  /** Janela que junta as coletas de uma área em um único `metrics.updated` (e uma única derrubada do cache). */
  notifyWindowSeconds = 3;
}
