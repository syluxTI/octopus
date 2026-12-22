import { describe, expect, it } from 'vitest';
import type { ProfileCredentials } from '../provider.types.js';
import { simulationAccessToken, simulationFailureMarker } from './simulation.codec.js';
import {
  SIMULATION_COMMENTS_OPERATION,
  SIMULATION_COMMENTS_PAGE_SIZE,
  SIMULATION_REPLY_OPERATION,
  SimulationCommentsAdapter,
  simulatedComments,
  simulatedReplyId,
} from './simulation.comments.js';

const credentials = (accountId = 'sim-ig-conta'): ProfileCredentials => ({
  accessToken: simulationAccessToken('INSTAGRAM', accountId, new Date(Date.now() + 3_600_000), 0),
  profileExternalId: accountId,
  accountExternalId: accountId,
});

describe('simulação dos comentários', () => {
  const adapter = new SimulationCommentsAdapter('INSTAGRAM');

  it('o mesmo post tem sempre os mesmos comentários (2 a 5), dos mais recentes para os mais antigos', () => {
    const first = simulatedComments('INSTAGRAM', 'post-1');
    expect(first).toEqual(simulatedComments('INSTAGRAM', 'post-1'));
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first.length).toBeLessThanOrEqual(5);
    expect(new Set(first.map((comment) => comment.externalId)).size).toBe(first.length);
    const times = first.map((comment) => comment.postedAt.getTime());
    expect(times).toEqual([...times].sort((left, right) => right - left));
    expect(simulatedComments('INSTAGRAM', 'post-2')[0]?.externalId).not.toBe(first[0]?.externalId);
  });

  it('lê em páginas, com cursor, até acabar', async () => {
    const all = simulatedComments('INSTAGRAM', 'post-paginado-7');
    const read = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const result = await adapter.listComments({
        destination: 'INSTAGRAM_REELS',
        credentials: credentials(),
        postExternalId: 'post-paginado-7',
        cursor,
      });
      expect(result.comments.length).toBeLessThanOrEqual(SIMULATION_COMMENTS_PAGE_SIZE);
      read.push(...result.comments);
      cursor = result.nextCursor;
      if (cursor === null) break;
    }
    expect(read).toEqual(all);
  });

  it('a mesma resposta ao mesmo comentário devolve o mesmo identificador', async () => {
    const input = {
      credentials: credentials(),
      postExternalId: 'post-1',
      commentExternalId: 'sim-comentario-1',
      text: 'Obrigado!',
    };
    const reply = await adapter.replyToComment(input);
    expect(reply).toEqual({ externalId: simulatedReplyId('sim-comentario-1', 'Obrigado!') });
    await expect(adapter.replyToComment(input)).resolves.toEqual(reply);
    await expect(adapter.findReply(input)).resolves.toBeNull();
    await expect(adapter.replyToComment({ ...input, text: '  ' })).rejects.toMatchObject({ kind: 'CONTENT' });
  });

  it('falhas provocadas pelo identificador da conta; token de outra rede é AUTH', async () => {
    const reading = credentials(
      `sim-ig-${simulationFailureMarker(SIMULATION_COMMENTS_OPERATION, 'PERMISSION')}`,
    );
    await expect(
      adapter.listComments({ destination: 'INSTAGRAM_REELS', credentials: reading, postExternalId: 'p' }),
    ).rejects.toMatchObject({ kind: 'PERMISSION' });

    const replying = credentials(
      `sim-ig-${simulationFailureMarker(SIMULATION_REPLY_OPERATION, 'TRANSIENT')}`,
    );
    await expect(
      adapter.listComments({ destination: 'INSTAGRAM_REELS', credentials: replying, postExternalId: 'p' }),
    ).resolves.toBeDefined();
    await expect(
      adapter.replyToComment({
        credentials: replying,
        postExternalId: 'p',
        commentExternalId: 'c',
        text: 'Oi',
      }),
    ).rejects.toMatchObject({ kind: 'TRANSIENT' });

    const other = {
      ...credentials(),
      accessToken: simulationAccessToken('YOUTUBE', 'sim-yt-x', new Date(Date.now() + 3_600_000), 0),
    };
    await expect(
      adapter.listComments({ destination: 'INSTAGRAM_REELS', credentials: other, postExternalId: 'p' }),
    ).rejects.toMatchObject({ kind: 'AUTH' });
  });
});
