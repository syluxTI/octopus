import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CSRF_HEADER, type SessionResponse, STREAM_WORKSPACE_PARAM } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RealtimeBus } from '../src/infra/realtime/realtime-bus.js';
import { STREAM_MAX_CONNECTIONS_PER_USER, StreamService } from '../src/modules/system/stream.service.js';
import {
  anonymous,
  createLoggedUser,
  createTestApp,
  createUser,
  createWorkspace,
  type TestApp,
} from './helpers/index.js';

/**
 * Tempo real x sessão: o fluxo SSE aberto por uma sessão é encerrado quando ela deixa de valer (logout, bloqueio
 * do usuário), pela conferência periódica do StreamService — que vale para qualquer instância da API.
 */
interface OpenStream {
  status: number;
  text(): string;
  closed(): boolean;
  destroy(): void;
}

function openStream(port: number, cookie: string, query = ''): Promise<OpenStream> {
  return new Promise((resolve, reject) => {
    let closed = false;
    const chunks: string[] = [];
    const req = http.get(
      { host: '127.0.0.1', port, path: `/api/v1/stream${query}`, headers: { accept: 'text/event-stream', cookie } },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => chunks.push(chunk));
        res.on('close', () => (closed = true));
        resolve({
          status: res.statusCode ?? 0,
          text: () => chunks.join(''),
          closed: () => closed,
          destroy: () => req.destroy(),
        });
      },
    );
    req.on('error', reject);
  });
}

async function until(check: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Tempo esgotado aguardando: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('tempo real e validade da sessão', () => {
  let ctx: TestApp;
  let port: number;
  let streams: StreamService;

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.app.listen(0, '127.0.0.1');
    port = (ctx.server.address() as AddressInfo).port;
    streams = ctx.app.get(StreamService);
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function login(credentials: { email: string; password: string }): Promise<{ cookie: string; csrf: string }> {
    const response = await anonymous(ctx).post('/auth/login').send(credentials).expect(200);
    const cookies = response.headers['set-cookie'] as unknown as string[];
    return {
      cookie: cookies.map((item) => item.split(';')[0]).join('; '),
      csrf: (response.body as SessionResponse).csrfToken,
    };
  }

  it('sessão válida mantém o fluxo; depois do logout a conferência encerra', async () => {
    const { user, password } = await createUser(ctx, { role: 'CLIENT' });
    const { cookie, csrf } = await login({ email: user.email, password });
    const stream = await openStream(port, cookie);
    expect(stream.status).toBe(200);
    await until(() => streams.connectionCount === 1, 2_000, 'fluxo aberto');

    expect(await streams.closeDeadSessions()).toBe(0);
    expect(stream.closed()).toBe(false);

    await anonymous(ctx).post('/auth/logout').set('Cookie', cookie).set(CSRF_HEADER, csrf).expect(204);
    expect(await streams.closeDeadSessions()).toBe(1);
    await until(() => stream.closed(), 2_000, 'fluxo encerrado após o logout');
    expect(streams.connectionCount).toBe(0);
  });

  it('ADMIN escolhe a área do fluxo pelo parâmetro de consulta; para CLIENT o parâmetro é ignorado', async () => {
    const admin = await createLoggedUser(ctx, 'ADMIN');
    const other = await createWorkspace(ctx, { name: 'Cliente do fluxo' });
    const client = await createUser(ctx, { role: 'CLIENT' });
    const adminSession = await login({ email: admin.user.email, password: admin.password });
    const clientSession = await login({ email: client.user.email, password: client.password });
    const query = `?${STREAM_WORKSPACE_PARAM}=${other.id}`;

    const invalid = await openStream(port, adminSession.cookie, `?${STREAM_WORKSPACE_PARAM}=nao-e-uuid`);
    expect(invalid.status).toBe(422);
    const adminOnOther = await openStream(port, adminSession.cookie, query);
    const clientWithParam = await openStream(port, clientSession.cookie, query);
    expect(adminOnOther.status).toBe(200);
    expect(clientWithParam.status).toBe(200);
    await until(() => streams.connectionCount === 2, 2_000, 'dois fluxos abertos');

    const bus = ctx.app.get(RealtimeBus);
    await bus.whenSubscribed();
    const at = new Date().toISOString();
    await bus.publish({ type: 'metrics.updated', workspaceId: other.id, at });
    await until(() => adminOnOther.text().includes('event: metrics.updated'), 3_000, 'evento da área escolhida');
    await bus.publish({ type: 'metrics.updated', workspaceId: client.workspaceId, at });
    await until(() => clientWithParam.text().includes('event: metrics.updated'), 3_000, 'evento da área do CLIENT');
    // Cada um recebeu só o da própria área efetiva.
    expect(adminOnOther.text().split('event: metrics.updated').length - 1).toBe(1);
    expect(clientWithParam.text().split('event: metrics.updated').length - 1).toBe(1);
    expect(clientWithParam.text()).not.toContain(other.id);

    adminOnOther.destroy();
    clientWithParam.destroy();
    await until(() => streams.connectionCount === 0, 2_000, 'tudo liberado');
  });

  it('usuário bloqueado perde o fluxo sozinho, pela conferência periódica', async () => {
    const admin = await createLoggedUser(ctx, 'ADMIN');
    const { user, password } = await createUser(ctx, { role: 'CLIENT' });
    const { cookie } = await login({ email: user.email, password });
    const adminSession = await login({ email: admin.user.email, password: admin.password });

    streams.sessionCheckIntervalMs = 40;
    try {
      const blockedStream = await openStream(port, cookie);
      const adminStream = await openStream(port, adminSession.cookie);
      await until(() => streams.connectionCount === 2, 2_000, 'dois fluxos abertos');

      await admin.client.post(`/users/${user.id}/block`).expect(200);
      await until(() => blockedStream.closed(), 3_000, 'fluxo do usuário bloqueado encerrado');
      expect(adminStream.closed()).toBe(false);
      adminStream.destroy();
      await until(() => streams.connectionCount === 0, 2_000, 'tudo liberado');
    } finally {
      streams.sessionCheckIntervalMs = 15_000;
    }
  });

  describe('teto de fluxos abertos por usuário', () => {
    it('o padrão é 12 fluxos por usuário neste processo', () => {
      expect(STREAM_MAX_CONNECTIONS_PER_USER).toBe(12);
      expect(streams.maxConnectionsPerUser).toBe(12);
    });

    it('ao passar do teto encerra o fluxo MAIS ANTIGO do usuário, sem mexer nos dos outros e sem vazar registro', async () => {
      const first = await createUser(ctx, { role: 'CLIENT' });
      const other = await createUser(ctx, { role: 'CLIENT' });
      const session = await login({ email: first.user.email, password: first.password });
      // O teto é por USUÁRIO: uma segunda sessão do mesmo usuário (outro navegador) entra na mesma conta.
      const secondSession = await login({ email: first.user.email, password: first.password });
      const otherSession = await login({ email: other.user.email, password: other.password });

      streams.maxConnectionsPerUser = 3;
      const opened: OpenStream[] = [];
      try {
        const bystander = await openStream(port, otherSession.cookie);
        opened.push(bystander);
        await until(() => streams.connectionCount === 1, 2_000, 'fluxo do outro usuário aberto');

        // Um por vez, para a ordem de chegada ser conhecida.
        const mine: OpenStream[] = [];
        for (let index = 0; index < 3; index += 1) {
          mine.push(await openStream(port, index === 1 ? secondSession.cookie : session.cookie));
          await until(() => streams.connectionCount === index + 2, 2_000, `fluxo ${index + 1} aberto`);
        }
        opened.push(...mine);
        expect(mine.every((stream) => stream.status === 200 && !stream.closed())).toBe(true);

        // O quarto entra (200) e derruba o primeiro; o quinto derruba o segundo. Nunca passa de três.
        const fourth = await openStream(port, session.cookie);
        opened.push(fourth);
        expect(fourth.status).toBe(200);
        await until(() => mine[0]?.closed() === true, 2_000, 'fluxo mais antigo encerrado');
        expect(streams.connectionCount).toBe(4);
        const fifth = await openStream(port, secondSession.cookie);
        opened.push(fifth);
        await until(() => mine[1]?.closed() === true, 2_000, 'segundo mais antigo encerrado');
        expect(streams.connectionCount).toBe(4);
        expect([mine[2], fourth, fifth, bystander].every((stream) => stream?.closed() === false)).toBe(true);

        // Os que ficaram continuam recebendo eventos; o encerrado não recebe mais nada.
        const bus = ctx.app.get(RealtimeBus);
        await bus.whenSubscribed();
        await bus.publish({
          type: 'metrics.updated',
          workspaceId: first.workspaceId,
          at: new Date().toISOString(),
        });
        await until(() => fifth.text().includes('event: metrics.updated'), 3_000, 'evento no fluxo novo');
        await until(
          () => fourth.text().includes('event: metrics.updated'),
          3_000,
          'evento no fluxo que ficou',
        );
        expect(mine[0]?.text()).not.toContain('event: metrics.updated');
        expect(bystander.text()).not.toContain('event: metrics.updated');

        // Rajada: muitos de uma vez nunca deixam mais que o teto abertos para o usuário.
        const flood = await Promise.all(Array.from({ length: 10 }, () => openStream(port, session.cookie)));
        opened.push(...flood);
        expect(flood.every((stream) => stream.status === 200)).toBe(true);
        await until(
          () => opened.filter((stream) => !stream.closed()).length === 4,
          3_000,
          'só o teto do usuário (3) e o fluxo do outro usuário (1) seguem abertos',
        );
        expect(streams.connectionCount).toBe(4);
        expect(bystander.closed()).toBe(false);
      } finally {
        streams.maxConnectionsPerUser = STREAM_MAX_CONNECTIONS_PER_USER;
        for (const stream of opened) stream.destroy();
      }
      // Sem vazamento: tudo o que foi encerrado (pelo teto ou pelo cliente) saiu do registro.
      await until(() => streams.connectionCount === 0, 3_000, 'registro vazio');
      expect(streams.userCount).toBe(0);
    });
  });
});
