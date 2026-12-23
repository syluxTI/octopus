import { Injectable } from '@nestjs/common';
import { DESTINATION_LABELS, DESTINATION_RULES, type Destination, type Network } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { PrismaService, type TxClient } from '../../infra/prisma/prisma.service.js';
import { PublishingTuning } from './publishing.tuning.js';
import {
  addSeconds,
  formatAppDateTime,
  rollingWindowRelease,
  YOUTUBE_QUOTA_TIMEZONE,
  zonedDayBounds,
} from './publishing.utils.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Linhas lidas da janela do perfil (os limites reais são de dezenas por dia). */
const WINDOW_SCAN_MAX = 1_000;

export interface LimitSubject {
  id: string;
  workspaceId: string;
  profileId: string;
  destination: Destination;
  network: Network;
}

/** Um limite sem vaga para a entrega. */
export interface LimitBlock {
  /** PROFILE_DAILY_LIMIT | YOUTUBE_PROJECT_QUOTA (vai para `errorCode`). */
  code: string;
  /** Quando conferir de novo: a liberação prevista, ou em instantes se o que ocupa as vagas ainda está saindo. */
  releaseAt: Date;
  /** Motivo em pt-BR, já com a hora da liberação em horário de Brasília. */
  message: string;
  /** Nome do limite, para compor motivos: "limite de 15 publicações em 24 horas do TikTok neste perfil". */
  rule: string;
}

/**
 * LIMITES DAS PLATAFORMAS (RNF-04), conferidos ANTES de começar um envio:
 *
 *  - limite diário do perfil naquele destino (`DESTINATION_RULES[destino].dailyLimitPerProfile`), em janela móvel
 *    de 24 horas, contado pelas entregas publicadas e pelos rascunhos entregues (TikTok);
 *  - teto diário de envios de TODO o projeto no YouTube (todos os canais de todas as áreas), cujo dia vira à
 *    meia-noite do Pacífico (docs/integracoes.md §4.4).
 *
 * CORRIDA: a conferência roda em uma transação que primeiro pega uma trava consultiva do PostgreSQL por limite
 * (`pg_advisory_xact_lock`), então dois consumidores do mesmo perfil conferem um depois do outro. As entregas do
 * mesmo perfil que já estão PUBLISHING contam como vaga ocupada; e quem fica sem vaga muda de situação DENTRO da
 * mesma transação (`onBlocked`), de modo que o próximo da fila já enxerga a vaga devolvida. Assim, com uma vaga e
 * dois envios simultâneos, exatamente um passa.
 */
@Injectable()
export class PublishLimitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tuning: PublishingTuning,
    private readonly config: AppConfig,
  ) {}

  /** A entrega tem algum limite a conferir? (evita abrir transação à toa) */
  applies(subject: Pick<LimitSubject, 'destination' | 'network'>): boolean {
    return (
      DESTINATION_RULES[subject.destination].dailyLimitPerProfile !== null || subject.network === 'YOUTUBE'
    );
  }

  /**
   * Confere os limites da entrega. Com vaga: devolve null (e a entrega segue PUBLISHING, ocupando a vaga).
   * Sem vaga: chama `onBlocked` dentro da transação — é lá que a entrega deve mudar de situação — e devolve o
   * que ele devolver.
   */
  async reserve<T>(
    subject: LimitSubject,
    now: Date,
    onBlocked: (tx: TxClient, block: LimitBlock) => Promise<T>,
  ): Promise<T | null> {
    if (!this.applies(subject)) return null;
    return this.prisma.$transaction(
      async (tx) => {
        const blocks: LimitBlock[] = [];
        // Travas sempre na mesma ordem (perfil, depois projeto): sem risco de impasse.
        const profile = await this.checkProfileWindow(tx, subject, now);
        if (profile) blocks.push(profile);
        const project = await this.checkYoutubeProject(tx, subject, now);
        if (project) blocks.push(project);
        if (blocks.length === 0) return null;
        // Vale o limite que libera por último.
        const block = blocks.reduce((worst, item) => (item.releaseAt > worst.releaseAt ? item : worst));
        return onBlocked(tx, block);
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }

  private async checkProfileWindow(
    tx: TxClient,
    subject: LimitSubject,
    now: Date,
  ): Promise<LimitBlock | null> {
    const limit = DESTINATION_RULES[subject.destination].dailyLimitPerProfile;
    if (limit === null) return null;
    await lock(tx, `publish-limit:profile:${subject.profileId}:${subject.destination}`);

    // Conta o que SAIU para a rede na janela: publicado, ou entregue como rascunho (TikTok, D15 — o limite do
    // TikTok é de rascunhos pendentes por conta). O instante do envio é `finishedAt`; um rascunho que virou post
    // depois tem `publishedAt` posterior, e vale o mais antigo dos dois.
    const since = new Date(now.getTime() - DAY_MS);
    const rows = await tx.publicationTarget.findMany({
      where: {
        workspaceId: subject.workspaceId,
        profileId: subject.profileId,
        destination: subject.destination,
        status: { in: ['PUBLISHED', 'DRAFT_SENT'] },
        OR: [{ publishedAt: { gt: since } }, { finishedAt: { gt: since } }],
      },
      select: { publishedAt: true, finishedAt: true },
      take: WINDOW_SCAN_MAX,
    });
    const sentAt = rows
      .map((row) => earliest(row.publishedAt, row.finishedAt))
      .filter((date): date is Date => date !== null && date > since)
      .sort((a, b) => a.getTime() - b.getTime());
    const inFlight = await tx.publicationTarget.count({
      where: {
        workspaceId: subject.workspaceId,
        profileId: subject.profileId,
        destination: subject.destination,
        status: 'PUBLISHING',
        id: { not: subject.id },
      },
    });
    if (sentAt.length + inFlight < limit) return null;

    const label = DESTINATION_LABELS[subject.destination];
    const rule = `limite de ${limit} publicações em 24 horas do ${label} neste perfil`;
    const release = rollingWindowRelease(sentAt, limit, DAY_MS);
    return release
      ? this.block(
          'PROFILE_DAILY_LIMIT',
          rule,
          addSeconds(release, this.tuning.limitReleaseMarginSeconds),
          now,
        )
      : this.busy('PROFILE_DAILY_LIMIT', rule, now);
  }

  private async checkYoutubeProject(
    tx: TxClient,
    subject: LimitSubject,
    now: Date,
  ): Promise<LimitBlock | null> {
    if (subject.network !== 'YOUTUBE') return null;
    const cap = this.tuning.youtubeDailyUploadCap ?? this.config.env.YOUTUBE_DAILY_UPLOAD_CAP;
    await lock(tx, 'publish-limit:youtube-project');

    // De propósito sem filtro de área: a cota é do projeto do servidor, somando todos os canais. Só conta.
    const day = zonedDayBounds(now, YOUTUBE_QUOTA_TIMEZONE);
    const published = await tx.publicationTarget.count({
      where: { network: 'YOUTUBE', status: 'PUBLISHED', publishedAt: { gte: day.start } },
    });
    const inFlight = await tx.publicationTarget.count({
      where: { network: 'YOUTUBE', status: 'PUBLISHING', id: { not: subject.id } },
    });
    if (published + inFlight < cap) return null;

    const rule = `limite diário de ${cap} envios do Octopus ao YouTube`;
    return published >= cap
      ? this.block(
          'YOUTUBE_PROJECT_QUOTA',
          rule,
          addSeconds(day.end, this.tuning.limitReleaseMarginSeconds),
          now,
        )
      : this.busy('YOUTUBE_PROJECT_QUOTA', rule, now);
  }

  /** Sem vaga até um momento conhecido. */
  private block(code: string, rule: string, releaseAt: Date, now: Date): LimitBlock {
    const when = releaseAt > now ? releaseAt : addSeconds(now, this.tuning.limitReleaseMarginSeconds);
    return {
      code,
      rule,
      releaseAt: when,
      message: `O ${rule} foi atingido. A entrega volta para a fila sozinha em ${formatAppDateTime(when)}.`,
    };
  }

  /** As vagas que restam estão ocupadas por envios ainda em andamento: confere de novo em instantes. */
  private busy(code: string, rule: string, now: Date): LimitBlock {
    const releaseAt = addSeconds(now, this.tuning.limitRecheckSeconds);
    return {
      code,
      rule,
      releaseAt,
      message:
        `As últimas vagas do ${rule} estão com envios em andamento. ` +
        `Nova conferência em ${formatAppDateTime(releaseAt)}.`,
    };
  }
}

function earliest(a: Date | null, b: Date | null): Date | null {
  if (a && b) return a < b ? a : b;
  return a ?? b;
}

/** Trava consultiva válida até o fim da transação (quem chega depois espera a vez). */
async function lock(tx: TxClient, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`octopus:${key}`}, 0))`;
}
