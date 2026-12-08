import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_RETENTION_DAYS, SessionCleanupService } from '../src/modules/auth/session-cleanup.service.js';
import { createTestApp, createUser, type TestApp } from './helpers/index.js';

const DAY_MS = 86_400_000;

describe('limpeza de sessões antigas', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('apaga só as vencidas ou revogadas há mais tempo que a retenção', async () => {
    const { user } = await createUser(ctx);
    const now = new Date();
    const old = new Date(now.getTime() - (SESSION_RETENTION_DAYS + 1) * DAY_MS);
    const recent = new Date(now.getTime() - DAY_MS);
    const future = new Date(now.getTime() + DAY_MS);
    const session = (tokenHash: string, expiresAt: Date, revokedAt: Date | null) =>
      ctx.prisma.session.create({ data: { userId: user.id, tokenHash, expiresAt, revokedAt, lastSeenAt: recent } });

    const alive = await session('viva'.padEnd(64, '0'), future, null);
    const revokedRecently = await session('revogada-recente'.padEnd(64, '0'), future, recent);
    const expiredRecently = await session('vencida-recente'.padEnd(64, '0'), recent, null);
    await session('revogada-antiga'.padEnd(64, '0'), future, old);
    await session('vencida-antiga'.padEnd(64, '0'), old, null);

    expect(await ctx.app.get(SessionCleanupService).removeStale(now)).toBe(2);
    const left = await ctx.prisma.session.findMany({ where: { userId: user.id }, select: { id: true } });
    expect(left.map((row) => row.id).sort()).toEqual([alive.id, revokedRecently.id, expiredRecently.id].sort());
  });
});
