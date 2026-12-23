import { type Destination, DESTINATION_NETWORK, DESTINATIONS, type Network } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { asDraftTracker } from './draft-tracking.js';
import {
  simulationAccessToken,
  simulationFailureMarker,
  simulationPageToken,
} from '../simulation/simulation.codec.js';
import { providerRejection } from '../testing/fake-fetch.js';
import {
  SIMULATION_CHECK_SECONDS,
  SIMULATION_DRAFT_TO_POST_SECONDS,
  SIMULATION_PUBLISH_ADAPTER,
  SIMULATION_RATE_LIMIT_SECONDS,
  SIMULATION_TEXT_MARKERS,
  SimulationPublishAdapter,
} from './simulation.publish.js';
import { fakeMedia, PublishSession, type SessionOptions } from './testing/publish-harness.js';

const NOW = new Date('2026-12-02T15:00:00.000Z');
const IN_ONE_HOUR = new Date('2026-12-02T16:00:00.000Z');
const now = (): Date => NOW;

function adapterFor(destination: Destination): SimulationPublishAdapter {
  const network = DESTINATION_NETWORK[destination];
  return new SimulationPublishAdapter(
    network,
    DESTINATIONS.filter((candidate) => DESTINATION_NETWORK[candidate] === network),
    now,
  );
}

function credentialsFor(network: Network, accountId = `sim-conta-${network.toLowerCase()}`) {
  return network === 'FACEBOOK'
    ? {
        accessToken: simulationPageToken(accountId, 1),
        profileExternalId: `${accountId}-pagina-1`,
        accountExternalId: accountId,
      }
    : {
        accessToken: simulationAccessToken(network, accountId, IN_ONE_HOUR, 1),
        profileExternalId: accountId,
        accountExternalId: accountId,
      };
}

const TEXT = { title: 'Título do vídeo', body: 'Legenda do vídeo #octopus' };
/** Opções antigas do TikTok (Direct Post): ignoradas. */
const TIKTOK_OPTIONS = { privacyLevel: 'SELF_ONLY' };

function sessionFor(destination: Destination, overrides: Partial<SessionOptions> = {}): PublishSession {
  const network = DESTINATION_NETWORK[destination];
  return new PublishSession({
    destination,
    credentials: credentialsFor(network),
    text: TEXT,
    options: network === 'TIKTOK' ? TIKTOK_OPTIONS : {},
    // Armazenamento local: na simulação nem o Instagram precisa de endereço público.
    media: fakeMedia({ publicUrl: null }),
    ...overrides,
  });
}

/** Chama até publicar (ou entregar o rascunho, no TikTok); devolve o resultado e quantas vezes veio `pending`. */
async function publishToEnd(adapter: SimulationPublishAdapter, session: PublishSession) {
  let pendings = 0;
  for (let call = 0; call < 10; call += 1) {
    const outcome = await session.call(adapter);
    if (outcome.status !== 'pending') return { outcome, pendings };
    expect(outcome.checkAfterSeconds).toBe(SIMULATION_CHECK_SECONDS);
    pendings += 1;
  }
  throw new Error('a simulação não publicou em 10 chamadas');
}

describe('SimulationPublishAdapter', () => {
  it.each(DESTINATIONS.filter((destination) => destination !== 'TIKTOK_VIDEO'))(
    '%s: passa por "pending" uma ou duas vezes e publica com id e link de simulação',
    async (destination) => {
      const adapter = adapterFor(destination);
      const session = sessionFor(destination);
      const { outcome, pendings } = await publishToEnd(adapter, session);

      expect(pendings === 1 || pendings === 2).toBe(true);
      if (outcome.status !== 'published') throw new Error('esperava published');
      expect(outcome.externalId).toMatch(/^sim-(ig|fb|yt)-[0-9a-f]{12}$/);
      expect(outcome.permalink).toMatch(/^https:\/\/simulacao\.octopus\.invalid\//);
      expect(outcome.permalink).toContain(outcome.externalId);
      expect(session.current).toMatchObject({ adapter: SIMULATION_PUBLISH_ADAPTER, step: 'published' });
      // O arquivo não é lido nem exposto: nada sai para a internet.
      expect(session.media.ranges).toEqual([]);
      expect(session.media.publicUrlTtls).toEqual([]);
    },
  );

  describe('TikTok: rascunho (D15)', () => {
    it('termina como rascunho, com o id do envio; sem consulta de criador', async () => {
      const adapter = adapterFor('TIKTOK_VIDEO');
      expect(adapter).not.toHaveProperty('fetchCreatorInfo');
      const session = sessionFor('TIKTOK_VIDEO');
      const { outcome, pendings } = await publishToEnd(adapter, session);
      expect(pendings === 1 || pendings === 2).toBe(true);
      expect(outcome.status).toBe('draft_sent');
      expect(outcome).not.toHaveProperty('permalink');
      if (outcome.status !== 'draft_sent') throw new Error('esperava draft_sent');
      expect(outcome.externalId).toMatch(/^sim-tt-rascunho-[0-9a-f]{12}-[0-9a-z]+$/);
      expect(session.current).toMatchObject({ step: 'published', postId: outcome.externalId });
    });

    it('checkDraft: rascunho até 10 min depois do envio; depois vira post com id e link', async () => {
      let clock = NOW;
      const adapter = new SimulationPublishAdapter('TIKTOK', ['TIKTOK_VIDEO'], () => clock);
      const session = sessionFor('TIKTOK_VIDEO');
      const { outcome } = await publishToEnd(adapter, session);
      if (outcome.status !== 'draft_sent') throw new Error('esperava draft_sent');
      const credentials = credentialsFor('TIKTOK');
      const check = () => adapter.checkDraft!({ credentials, externalId: outcome.externalId });

      clock = new Date(NOW.getTime() + (SIMULATION_DRAFT_TO_POST_SECONDS - 1) * 1000);
      expect(await check()).toEqual({ status: 'draft' });

      clock = new Date(NOW.getTime() + SIMULATION_DRAFT_TO_POST_SECONDS * 1000);
      const published = await check();
      expect(published).toMatchObject({ status: 'published' });
      if (published.status !== 'published') throw new Error('esperava published');
      expect(published.externalId).toMatch(/^sim-tt-[0-9a-f]{12}$/);
      expect(published.permalink).toBe(
        `https://simulacao.octopus.invalid/tiktok/video/${published.externalId}`,
      );
      // Determinístico: a mesma consulta devolve o mesmo post.
      expect(await check()).toEqual(published);
    });

    it('#simular-rascunho-parado: o rascunho nunca vira post', async () => {
      let clock = NOW;
      const adapter = new SimulationPublishAdapter('TIKTOK', ['TIKTOK_VIDEO'], () => clock);
      const session = sessionFor('TIKTOK_VIDEO', {
        text: { title: null, body: `Teste ${SIMULATION_TEXT_MARKERS.draftStays}` },
      });
      const { outcome } = await publishToEnd(adapter, session);
      if (outcome.status !== 'draft_sent') throw new Error('esperava draft_sent');
      // Bem depois dos 10 min (o token simulado vale 1 h).
      clock = new Date(NOW.getTime() + 50 * 60 * 1000);
      expect(
        await adapter.checkDraft!({ credentials: credentialsFor('TIKTOK'), externalId: outcome.externalId }),
      ).toEqual({ status: 'draft' });
    });

    it('identificação do post: marcadores escolhem o caminho (lista de vídeos ou só o webhook)', async () => {
      let clock = NOW;
      const adapter = new SimulationPublishAdapter('TIKTOK', ['TIKTOK_VIDEO'], () => clock);
      const credentials = credentialsFor('TIKTOK');
      expect(asDraftTracker(adapter)).not.toBeNull();
      expect(asDraftTracker(adapterFor('INSTAGRAM_REELS'))).toBeNull();
      const send = async (marker: string) => {
        clock = NOW;
        const session = sessionFor('TIKTOK_VIDEO', { text: { title: null, body: `Teste ${marker}` } });
        const { outcome } = await publishToEnd(adapter, session);
        if (outcome.status !== 'draft_sent') throw new Error('esperava draft_sent');
        return outcome.externalId;
      };
      const later = new Date(NOW.getTime() + SIMULATION_DRAFT_TO_POST_SECONDS * 1000);

      // (c) lista de vídeos: a consulta diz "concluído, sem id" e a lista traz o post.
      const byList = await send(SIMULATION_TEXT_MARKERS.draftByList);
      expect(byList).toMatch(/^sim-tt-rascunho-lista-/);
      expect(await adapter.inspectDraft!({ credentials, externalId: byList })).toEqual({
        status: 'draft',
        completed: false,
      });
      expect(await adapter.listRecentPosts!({ credentials, draftExternalId: byList })).toEqual([]);
      clock = later;
      expect(await adapter.inspectDraft!({ credentials, externalId: byList })).toEqual({
        status: 'draft',
        completed: true,
      });
      expect(await adapter.checkDraft!({ credentials, externalId: byList })).toEqual({ status: 'draft' });
      const [post] = await adapter.listRecentPosts!({ credentials, draftExternalId: byList });
      expect(post).toMatchObject({ createdAt: later, durationSeconds: null });
      expect(post!.id).toMatch(/^sim-tt-[0-9a-f]{12}$/);
      expect(post!.permalink).toBe(`https://simulacao.octopus.invalid/tiktok/video/${post!.id}`);

      // (b) webhook: nem a consulta nem a lista identificam o post.
      const byWebhook = await send(SIMULATION_TEXT_MARKERS.draftByWebhook);
      clock = later;
      expect(await adapter.inspectDraft!({ credentials, externalId: byWebhook })).toEqual({
        status: 'draft',
        completed: true,
      });
      expect(await adapter.listRecentPosts!({ credentials, draftExternalId: byWebhook })).toEqual([]);
      expect(await adapter.fetchPostLink!({ credentials, postId: 'sim-tt-abc' })).toBe(
        'https://simulacao.octopus.invalid/tiktok/video/sim-tt-abc',
      );

      // (a) sem marcador: a própria consulta devolve o post.
      const byStatus = await send('');
      clock = later;
      expect(await adapter.inspectDraft!({ credentials, externalId: byStatus })).toMatchObject({
        status: 'published',
      });
    });

    it('checkDraft: id desconhecido → failed; marcador de falha da conta e token vencido seguem valendo', async () => {
      const adapter = adapterFor('TIKTOK_VIDEO');
      expect(
        await adapter.checkDraft!({ credentials: credentialsFor('TIKTOK'), externalId: 'v_inbox_file~1' }),
      ).toMatchObject({ status: 'failed', code: 'simulated_unknown_draft' });

      const marked = credentialsFor('TIKTOK', `sim-tt-${simulationFailureMarker('publicar', 'PERMISSION')}`);
      expect(
        (await providerRejection(adapter.checkDraft!({ credentials: marked, externalId: 'x' }))).kind,
      ).toBe('PERMISSION');

      const expired = simulationAccessToken('TIKTOK', 'sim-tt-1', new Date('2026-12-02T14:00:00.000Z'), 1);
      const credentials = {
        accessToken: expired,
        profileExternalId: 'sim-tt-1',
        accountExternalId: 'sim-tt-1',
      };
      expect((await providerRejection(adapter.checkDraft!({ credentials, externalId: 'x' }))).kind).toBe(
        'AUTH',
      );
    });

    it('só o adaptador do TikTok tem checkDraft', () => {
      expect(adapterFor('TIKTOK_VIDEO').checkDraft).toBeTypeOf('function');
      for (const destination of ['INSTAGRAM_REELS', 'FACEBOOK_REELS', 'YOUTUBE_VIDEO'] as const) {
        expect(adapterFor(destination).checkDraft).toBeUndefined();
      }
    });
  });

  it('os dois caminhos de espera acontecem (uma e duas conferências)', async () => {
    const seen = new Set<number>();
    for (let attempt = 0; attempt < 60 && seen.size < 2; attempt += 1) {
      seen.add((await publishToEnd(adapterFor('INSTAGRAM_REELS'), sessionFor('INSTAGRAM_REELS'))).pendings);
    }
    expect([...seen].sort()).toEqual([1, 2]);
  });

  it('é idempotente pelo estado: o post nasce na 1ª chamada e nunca muda', async () => {
    const adapter = adapterFor('TIKTOK_VIDEO');
    const session = sessionFor('TIKTOK_VIDEO');

    await session.call(adapter);
    const postId = session.current?.['postId'];
    expect(postId).toEqual(expect.any(String));
    // Gravado com saveState na hora (antes de responder), não só devolvido no "pending".
    expect(session.saved[0]).toMatchObject({ step: 'processing', postId });

    const { outcome } = await publishToEnd(adapter, session);
    expect(outcome).toMatchObject({ status: 'draft_sent', externalId: postId });
    // Chamadas repetidas depois de publicado (ex.: o worker caiu antes de gravar o resultado).
    expect(await session.call(adapter)).toEqual(outcome);
    expect(await session.call(adapter)).toEqual(outcome);

    // Outra entrega (sem estado) ganha outro post.
    const other = sessionFor('TIKTOK_VIDEO');
    await session.call(adapter);
    await other.call(adapter);
    expect(other.current?.['postId']).not.toBe(postId);
  });

  describe('marcadores no texto', () => {
    it('#simular-erro: CONTENT, sempre', async () => {
      const adapter = adapterFor('INSTAGRAM_REELS');
      const session = sessionFor('INSTAGRAM_REELS', {
        text: { title: null, body: `Promoção ${SIMULATION_TEXT_MARKERS.content}` },
      });
      for (let call = 0; call < 3; call += 1) {
        const error = await providerRejection(session.call(adapter));
        expect(error).toMatchObject({ kind: 'CONTENT', code: 'simulated_content' });
        expect(error.message).toContain('simulada');
      }
    });

    it('#simular-instavel: TRANSIENT duas vezes e depois publica', async () => {
      const adapter = adapterFor('FACEBOOK_REELS');
      const session = sessionFor('FACEBOOK_REELS', {
        text: { title: null, body: `Novidade ${SIMULATION_TEXT_MARKERS.transient}` },
      });
      for (const failures of [1, 2]) {
        expect(await providerRejection(session.call(adapter))).toMatchObject({ kind: 'TRANSIENT' });
        expect(session.current).toMatchObject({ transientFailures: failures });
      }
      const { outcome } = await publishToEnd(adapter, session);
      expect(outcome.status).toBe('published');
    });

    it('#simular-limite: RATE_LIMIT com espera na 1ª chamada e depois publica', async () => {
      const adapter = adapterFor('YOUTUBE_SHORTS');
      const session = sessionFor('YOUTUBE_SHORTS', {
        text: { title: `Oferta ${SIMULATION_TEXT_MARKERS.rateLimit}`, body: 'descrição' },
      });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'RATE_LIMIT', retryAfterSeconds: SIMULATION_RATE_LIMIT_SECONDS });
      const { outcome } = await publishToEnd(adapter, session);
      expect(outcome.status).toBe('published');
    });

    it('#simular-expirado: AUTH, sempre', async () => {
      const adapter = adapterFor('TIKTOK_VIDEO');
      const session = sessionFor('TIKTOK_VIDEO', {
        text: { title: null, body: `Teste ${SIMULATION_TEXT_MARKERS.auth.toUpperCase()}` },
      });
      for (let call = 0; call < 2; call += 1) {
        expect(await providerRejection(session.call(adapter))).toMatchObject({
          kind: 'AUTH',
          code: 'simulated_auth',
        });
      }
    });

    it('marcador não interrompe uma entrega que a rede já recebeu', async () => {
      const adapter = adapterFor('INSTAGRAM_REELS');
      const session = sessionFor('INSTAGRAM_REELS');
      await session.call(adapter);
      const state = session.current;
      // Mesmo estado, texto agora com o marcador de erro: o post segue até publicar.
      const marked = sessionFor('INSTAGRAM_REELS', {
        state,
        text: { title: null, body: SIMULATION_TEXT_MARKERS.content },
      });
      expect((await publishToEnd(adapter, marked)).outcome).toMatchObject({ externalId: state?.['postId'] });
    });
  });

  describe('marcador na conta (falha-publicar-<tipo>)', () => {
    it.each([
      ['RATE_LIMIT', 'INSTAGRAM_REELS'],
      ['PERMISSION', 'YOUTUBE_VIDEO'],
      ['TRANSIENT', 'TIKTOK_VIDEO'],
      ['AUTH', 'FACEBOOK_REELS'],
    ] as const)('%s em %s: toda publicação do perfil falha com o tipo pedido', async (kind, destination) => {
      const network = DESTINATION_NETWORK[destination];
      const accountId = `sim-conta-${simulationFailureMarker('publicar', kind)}`;
      const session = sessionFor(destination, { credentials: credentialsFor(network, accountId) });
      for (let call = 0; call < 2; call += 1) {
        const error = await providerRejection(session.call(adapterFor(destination)));
        expect(error.kind).toBe(kind);
        expect(error.code).toBe(`simulated_publicar_${kind.toLowerCase()}`);
      }
      expect(session.saved).toEqual([]);
    });

    it('marcador de outra operação (login) não afeta a publicação', async () => {
      const accountId = `sim-conta-${simulationFailureMarker('refresh', 'AUTH')}`;
      const session = sessionFor('INSTAGRAM_REELS', { credentials: credentialsFor('INSTAGRAM', accountId) });
      expect((await publishToEnd(adapterFor('INSTAGRAM_REELS'), session)).outcome.status).toBe('published');
    });
  });

  describe('tokens', () => {
    it('token da simulação de outra rede: AUTH', async () => {
      const session = sessionFor('INSTAGRAM_REELS', { credentials: credentialsFor('YOUTUBE') });
      expect(await providerRejection(session.call(adapterFor('INSTAGRAM_REELS')))).toMatchObject({
        kind: 'AUTH',
        code: 'simulated_invalid_token',
      });
    });

    it('token da simulação vencido: AUTH', async () => {
      const expired = simulationAccessToken('YOUTUBE', 'sim-conta', new Date('2026-12-02T14:59:59.000Z'), 1);
      const session = sessionFor('YOUTUBE_VIDEO', {
        credentials: { accessToken: expired, profileExternalId: 'sim-conta', accountExternalId: 'sim-conta' },
      });
      expect(await providerRejection(session.call(adapterFor('YOUTUBE_VIDEO')))).toMatchObject({
        kind: 'AUTH',
        code: 'simulated_token_expired',
      });
    });

    it('token que não é da simulação é aceito (não cabe à simulação julgá-lo)', async () => {
      const session = sessionFor('FACEBOOK_REELS', {
        credentials: {
          accessToken: 'at-facebook-1',
          profileExternalId: 'pagina-9',
          accountExternalId: 'conta-9',
        },
      });
      expect((await publishToEnd(adapterFor('FACEBOOK_REELS'), session)).outcome.status).toBe('published');
    });
  });

  describe('confere a entrega como a rede faria', () => {
    it('YouTube Shorts recusa vídeo horizontal; YouTube vídeo aceita', async () => {
      const media = fakeMedia({ width: 1920, height: 1080 });
      const shorts = sessionFor('YOUTUBE_SHORTS', { media });
      expect(await providerRejection(shorts.call(adapterFor('YOUTUBE_SHORTS')))).toMatchObject({
        kind: 'CONTENT',
        code: 'not_a_short',
      });
      expect(shorts.saved).toEqual([]);
      const video = sessionFor('YOUTUBE_VIDEO', { media });
      expect((await video.call(adapterFor('YOUTUBE_VIDEO'))).status).toBe('pending');
    });

    it('texto fora das regras do destino: CONTENT', async () => {
      const session = sessionFor('YOUTUBE_VIDEO', { text: { title: null, body: 'sem título' } });
      expect(await providerRejection(session.call(adapterFor('YOUTUBE_VIDEO')))).toMatchObject({
        kind: 'CONTENT',
        code: 'TITLE_REQUIRED',
      });
    });
  });

  it('sinal abortado interrompe', async () => {
    const session = sessionFor('INSTAGRAM_REELS');
    session.controller.abort();
    expect(await providerRejection(session.call(adapterFor('INSTAGRAM_REELS')))).toMatchObject({
      kind: 'TRANSIENT',
      code: 'request_aborted',
    });
  });

  it('estado de um adaptador real é ignorado (a simulação foi ligada depois): começa do zero', async () => {
    const session = sessionFor('INSTAGRAM_REELS', {
      state: { adapter: 'instagram-reels', step: 'publishing', containerId: '178' },
    });
    await session.call(adapterFor('INSTAGRAM_REELS'));
    expect(session.current).toMatchObject({ adapter: SIMULATION_PUBLISH_ADAPTER, step: 'processing' });
  });

  it('recusa destino de outra rede na construção', () => {
    expect(() => new SimulationPublishAdapter('TIKTOK', ['YOUTUBE_VIDEO'])).toThrow(/não é da rede/);
  });
});
