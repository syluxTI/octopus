import { Injectable } from '@nestjs/common';
import {
  FIRST_METRICS_DELAY_SECONDS,
  PUBLISH_LEASE_SECONDS,
  QUEUE_LEASE_SECONDS,
} from '../publications/publication-state.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;

/**
 * TEMPOS E TETOS DO ENVIO — um único objeto, lido na hora do uso, para que os testes rodem em segundos:
 *
 *   createTestApp(env, { configure: (b) => b.overrideProvider(PublishingTuning).useValue(tuningRapido) })
 *   ctx.app.get(PublishingTuning).retryBaseSeconds = 0.2;      // ou ajuste em um teste e restaure depois
 *
 * Em produção valem os padrões abaixo. `schedulerIntervalSeconds` é lido uma vez, na subida do módulo.
 */
@Injectable()
export class PublishingTuning {
  // ── Agendador ─────────────────────────────────────────────────────────────
  /** Intervalo do job que coloca as entregas vencidas na fila. null = SCHEDULER_INTERVAL_SECONDS. */
  schedulerIntervalSeconds: number | null = null;
  /** Entregas lidas por vez, por rede. */
  batchSize = 100;
  /** Lotes por rede em cada passada (o resto fica para a próxima; cada rede tem a sua vez em paralelo). */
  maxBatchesPerTick = 5;
  /** Teto de entregas na fila de uma rede esperando consumidor: acima disso a passada não coloca mais. */
  maxQueuedPerNetwork = 300;
  /** Entregas de um lote colocadas na fila ao mesmo tempo. */
  dispatchConcurrency = 10;
  /** Sem consumidor assumir neste prazo, a mensagem é publicada de novo. */
  queueLeaseSeconds = QUEUE_LEASE_SECONDS;

  // ── Consumidor ────────────────────────────────────────────────────────────
  /** Prazo de quem assumiu a entrega; renovado a cada `heartbeatSeconds` enquanto o envio anda. */
  publishLeaseSeconds = PUBLISH_LEASE_SECONDS;
  /** De quanto em quanto tempo o consumidor renova a trava da entrega e o prazo no banco. */
  heartbeatSeconds = 30;
  /** Prazo da trava (Redis) da entrega: se o processo morrer, ela vence sozinha neste tempo. */
  lockTtlSeconds = 120;
  /**
   * A mensagem chegou com a trava da entrega ainda ocupada (a execução anterior está terminando): em quanto
   * tempo o agendador publica de novo, em vez de esperar o prazo inteiro da fila.
   */
  busyRetrySeconds = 5;
  /** Teto de UMA chamada ao adaptador; estourou, o envio é interrompido e conta como falha passageira. */
  callTimeoutSeconds = HOUR;
  /** Primeira coleta de métricas depois de publicado. */
  firstMetricsDelaySeconds = FIRST_METRICS_DELAY_SECONDS;
  /**
   * TikTok (D15): primeira consulta do acompanhamento do rascunho entregue (DRAFT_SENT), feita pela coleta de
   * métricas por `nextMetricsAt`. As seguintes seguem `MetricsTuning.draftCadence`.
   */
  firstDraftCheckSeconds = FIRST_METRICS_DELAY_SECONDS;
  /** No encerramento do processo: espera pelos envios interrompidos devolverem as entregas. */
  shutdownWaitMs = 10_000;

  // ── Falha passageira: espera crescente (base × fator^(tentativa − 1), até o teto) ─────────────────────────
  retryBaseSeconds = 30;
  retryFactor = 3;
  retryMaxSeconds = 15 * MINUTE;
  /** Folga aleatória somada à espera (0.2 = até +20%), para as novas tentativas não baterem juntas. */
  retryJitterRatio = 0.2;

  // ── Rede ainda processando (`pending`) ────────────────────────────────────
  pendingCheckMinSeconds = 5;
  pendingCheckMaxSeconds = 15 * MINUTE;
  /** Teto do tempo total de processamento na rede; depois a entrega falha com o motivo. */
  maxProcessingSeconds = 2 * HOUR;

  // ── Limites das plataformas ───────────────────────────────────────────────
  /** Espera quando a rede acusa limite (RATE_LIMIT) sem dizer por quanto tempo. */
  rateLimitDefaultSeconds = 15 * MINUTE;
  rateLimitMinSeconds = 30;
  rateLimitMaxSeconds = 25 * HOUR;
  /** Nova conferência quando o limite só está cheio por causa de envios ainda em andamento. */
  limitRecheckSeconds = MINUTE;
  /** Folga somada ao momento da liberação (relógios diferentes entre o Octopus e a rede). */
  limitReleaseMarginSeconds = 5;
  /** Teto da espera total por liberação de limite; depois a entrega falha com o motivo. */
  maxLimitWaitSeconds = 48 * HOUR;
  /** Envios por dia (do Pacífico) de todo o projeto no YouTube. null = YOUTUBE_DAILY_UPLOAD_CAP. */
  youtubeDailyUploadCap: number | null = null;
}
