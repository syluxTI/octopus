import { Injectable } from '@nestjs/common';

const MINUTE = 60;
const HOUR = 60 * MINUTE;

/**
 * TEMPOS E TETOS DOS COMENTÁRIOS (Onda 6) — um único objeto, lido na hora do uso, para os testes rodarem em
 * segundos e controlarem o relógio:
 *
 *   createTestApp(env, { configure: (b) => b.overrideProvider(CommentsTuning).useValue(ajustesDeTeste) })
 *
 * A cadência da coleta (`COMMENTS_POLL_MINUTES`) e a janela (`COMMENTS_COLLECT_DAYS`) vêm do ambiente.
 * `schedulerIntervalSeconds` é lido uma vez, na subida do módulo.
 */
@Injectable()
export class CommentsTuning {
  /** Relógio da coleta: "agora" do agendador, vencimentos e janela de coleta. */
  now: () => Date = () => new Date();

  // ── Agendador ─────────────────────────────────────────────────────────────
  schedulerIntervalSeconds = 60;
  /** Entregas lidas por vez e lotes por passada. */
  batchSize = 200;
  maxBatchesPerTick = 5;
  dispatchConcurrency = 10;
  /**
   * Prazo de uma coleta enfileirada: `nextCommentsAt` é empurrado para daqui a este tempo. Se nada for gravado
   * até lá (mensagem perdida, worker caiu), a entrega volta a ser enfileirada.
   */
  queueLeaseSeconds = 10 * MINUTE;

  // ── Coleta ────────────────────────────────────────────────────────────────
  /** Páginas lidas por coleta de uma entrega (o que sobrar fica para as próximas coletas). */
  maxPagesPerCollect = 5;
  /** Uma coleta por vez para a mesma entrega: prazo da trava (renovada enquanto roda). */
  collectLockSeconds = 2 * MINUTE;
  /** Espera quando a rede limita as requisições e não diz por quanto tempo. */
  rateLimitDefaultSeconds = 15 * MINUTE;
  /** Entregas enfileiradas por um pedido de `POST /comments/sync`. */
  syncMaxTargets = 300;

  // ── Sugestão automática ───────────────────────────────────────────────────
  /** Sugestões pedidas à IA por coleta de uma entrega (protege a cota; o resto fica para a próxima coleta). */
  maxSuggestionsPerCollect = 20;
  /** Comentário NEW sem sugestão há mais tempo que isto não é mais mandado à IA sozinho (a pessoa pode pedir). */
  suggestLookbackSeconds = 24 * HOUR;

  // ── Envio da resposta ─────────────────────────────────────────────────────
  /** Teto de tentativas de envio de uma resposta aprovada; depois disso, FAILED. */
  replyMaxAttempts = 5;
  /** Espera entre tentativas: base × fator^(tentativas − 1), até o máximo. */
  replyRetryBaseSeconds = 30;
  replyRetryFactor = 2;
  replyRetryMaxSeconds = 10 * MINUTE;
  /** Um envio por vez para o mesmo comentário: prazo da trava (renovada enquanto roda). */
  replyLockSeconds = 60;
  /** Respostas paradas em SENDING reenfileiradas por passada do agendador. */
  replySweepBatch = 100;
}
