import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfig } from '../../config/app-config.js';
import type { Env } from '../../config/env.js';
import {
  InMemoryIntegrationSettings,
  panelEntry,
} from '../integrations/testing/in-memory-integration-settings.js';
import { buildAdaptParams } from './adapt-prompt.js';
import { AI_MAX_RETRIES, AnthropicAiClient } from './ai-client.js';

/**
 * A SDK REAL contra um servidor HTTP local (porta aleatória): confere o que de fato vai pela rede — rota,
 * cabeçalhos, corpo — e como a SDK instalada trata nova tentativa e tempo esgotado. Nada sai para a internet.
 */
const API_KEY = 'chave-de-teste-local';
const PANEL_KEY = 'chave-gravada-no-painel';
const config = (env: Partial<Env>): AppConfig => new AppConfig({ AI_TIMEOUT_SECONDS: 60, ...env } as Env);
/** As chaves em uso, só com o ambiente (o painel entra com `settings.setPanel`). */
const settingsFor = (env: Partial<Env>): InMemoryIntegrationSettings =>
  new InMemoryIntegrationSettings(config(env).env);

const params = buildAdaptParams({ model: 'claude-opus-5-5', effort: 'medium', baseText: 'Texto-base' }, [
  'INSTAGRAM_REELS',
  'YOUTUBE_VIDEO',
]);

interface Received {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  /** null quando o pedido não tem corpo (GET). */
  body: Record<string, unknown> | null;
}

describe('AnthropicAiClient', () => {
  let server: Server;
  let baseURL: string;
  let received: Received[];
  let respond: (response: ServerResponse, attempt: number) => void;
  /** Cliente com as chaves do ambiente informado (sem nada no painel). */
  const clientFor = (env: Partial<Env>): AnthropicAiClient =>
    new AnthropicAiClient(settingsFor(env), config(env), { baseURL });

  const json = (
    response: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): void => {
    response.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_local', ...headers });
    response.end(JSON.stringify(body));
  };
  const okMessage = {
    id: 'msg_local',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: '{}' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        received.push({
          method: request.method,
          url: request.url,
          headers: request.headers,
          body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
        });
        respond(response, received.length);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    received = [];
    respond = (response) => json(response, 200, okMessage);
  });

  it('sem chave em uso não há cliente, mesmo com credenciais da Anthropic no ambiente da máquina', async () => {
    const previous = process.env['ANTHROPIC_API_KEY'];
    process.env['ANTHROPIC_API_KEY'] = 'chave-do-ambiente-que-nao-deve-ser-usada';
    try {
      const client = clientFor({});
      expect(client.available).toBe(false);
      await expect(client.createMessage(params, { timeoutMs: 1000 })).rejects.toThrow(/sem chave/);
      await expect(client.retrieveModel('claude-opus-5-5', { timeoutMs: 1000 })).rejects.toThrow(/sem chave/);
      expect(received).toHaveLength(0);
    } finally {
      if (previous === undefined) delete process.env['ANTHROPIC_API_KEY'];
      else process.env['ANTHROPIC_API_KEY'] = previous;
    }
  });

  it('envia o pedido com a chave e os betas no cabeçalho e o corpo como foi montado', async () => {
    const client = clientFor({ ANTHROPIC_API_KEY: API_KEY });
    expect(client.available).toBe(true);
    const message = await client.createMessage(params, { timeoutMs: 5000 });
    expect(message.stop_reason).toBe('end_turn');
    expect(message.model).toBe('claude-opus-5-5');

    expect(received).toHaveLength(1);
    const [request] = received as [Received];
    expect(request.url).toBe('/v1/messages');
    // A SDK 1.x envia a chave de API como credencial Bearer.
    expect(request.headers['authorization']).toBe(`Bearer ${API_KEY}`);
    expect(String(request.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
    // `betas` vira cabeçalho; o restante vai no corpo exatamente como o serviço montou.
    const { betas: _betas, ...body } = params;
    expect(request.body).toEqual(JSON.parse(JSON.stringify(body)));
    expect(request.body?.['fallbacks']).toBe('default');
    expect(request.body).not.toHaveProperty('thinking');
    expect(request.body).not.toHaveProperty('stream');
    expect(JSON.stringify(request.body)).not.toContain(API_KEY);
  });

  it('faz no máximo uma nova tentativa automática e sobe o erro tipado da SDK', async () => {
    respond = (response) =>
      json(
        response,
        429,
        { type: 'error', error: { type: 'rate_limit_error', message: 'limite' } },
        { 'retry-after-ms': '1' },
      );
    const client = clientFor({ ANTHROPIC_API_KEY: API_KEY });
    const error: unknown = await client
      .createMessage(params, { timeoutMs: 5000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Anthropic.RateLimitError);
    expect(received).toHaveLength(1 + AI_MAX_RETRIES);
    expect(AI_MAX_RETRIES).toBe(1);
  });

  it('a nova tentativa recupera uma falha passageira', async () => {
    respond = (response, attempt) =>
      attempt === 1
        ? json(
            response,
            529,
            { type: 'error', error: { type: 'overloaded_error', message: 'cheio' } },
            { 'retry-after-ms': '1' },
          )
        : json(response, 200, okMessage);
    const client = clientFor({ ANTHROPIC_API_KEY: API_KEY });
    await expect(client.createMessage(params, { timeoutMs: 5000 })).resolves.toMatchObject({
      id: 'msg_local',
    });
    expect(received).toHaveLength(2);
  });

  it('corta a chamada inteira no teto recebido, sem somar o tempo da nova tentativa', async () => {
    respond = () => undefined; // o servidor nunca responde
    const client = clientFor({ ANTHROPIC_API_KEY: API_KEY });
    const startedAt = Date.now();
    const error: unknown = await client
      .createMessage(params, { timeoutMs: 300 })
      .catch((caught: unknown) => caught);
    const elapsed = Date.now() - startedAt;
    // Conforme a corrida entre o tempo da tentativa e o sinal, a SDK relata tempo esgotado ou cancelamento.
    expect(
      error instanceof Anthropic.APIConnectionTimeoutError || error instanceof Anthropic.APIUserAbortError,
    ).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(250);
    // Sem o sinal seriam ao menos dois tetos mais a espera entre tentativas (bem acima de 800 ms).
    expect(elapsed).toBeLessThan(800);
  });

  describe('chave vinda do painel, lida a cada chamada', () => {
    const okModel = {
      id: 'claude-opus-5-5',
      type: 'model',
      display_name: 'Claude Opus 5.5',
      created_at: '2026-01-01T00:00:00Z',
      lifecycle: 'active',
      deprecated_at: null,
    };

    it('a chave do painel tem precedência sobre a do ambiente e a troca vale na chamada seguinte, sem recriar nada', async () => {
      const settings = settingsFor({ ANTHROPIC_API_KEY: API_KEY });
      const client = new AnthropicAiClient(settings, config({}), { baseURL });

      await client.createMessage(params, { timeoutMs: 5000 });
      settings.setPanel([panelEntry('AI', { secret: PANEL_KEY })]);
      await client.createMessage(params, { timeoutMs: 5000 });
      // O Admin apagou o que gravou: volta a valer o ambiente.
      settings.setPanel([]);
      await client.createMessage(params, { timeoutMs: 5000 });

      expect(received.map((request) => request.headers['authorization'])).toEqual([
        `Bearer ${API_KEY}`,
        `Bearer ${PANEL_KEY}`,
        `Bearer ${API_KEY}`,
      ]);
    });

    it('fica disponível assim que o painel grava a chave, e indisponível quando ela é apagada', () => {
      const settings = settingsFor({});
      const client = new AnthropicAiClient(settings, config({}), { baseURL });
      expect(client.available).toBe(false);
      settings.setPanel([panelEntry('AI', { secret: PANEL_KEY })]);
      expect(client.available).toBe(true);
      settings.setPanel([panelEntry('AI', { model: 'claude-haiku-5-5' })]); // só o modelo, sem chave
      expect(client.available).toBe(false);
    });

    it('reaproveita o cliente da SDK enquanto a chave for a mesma', async () => {
      const settings = settingsFor({ ANTHROPIC_API_KEY: API_KEY });
      const client = new AnthropicAiClient(settings, config({}), { baseURL });
      const sdkClients = (): unknown =>
        (client as unknown as { cached: { client: unknown } | null }).cached?.client;

      await client.createMessage(params, { timeoutMs: 5000 });
      const first = sdkClients();
      // Mudou só o modelo (a versão do retrato sobe), não a chave: o cliente é o mesmo.
      settings.setPanel([panelEntry('AI', { model: 'claude-haiku-5-5' })]);
      await client.createMessage(params, { timeoutMs: 5000 });
      expect(sdkClients()).toBe(first);

      settings.setPanel([panelEntry('AI', { secret: PANEL_KEY })]);
      await client.createMessage(params, { timeoutMs: 5000 });
      expect(sdkClients()).not.toBe(first);
    });

    it('retrieveModel consulta a ficha do modelo (GET, sem corpo): confere a chave sem gerar texto', async () => {
      respond = (response) => json(response, 200, okModel);
      const settings = settingsFor({});
      settings.setPanel([panelEntry('AI', { secret: PANEL_KEY })]);
      const client = new AnthropicAiClient(settings, config({}), { baseURL });

      const info = await client.retrieveModel('claude-opus-5-5', { timeoutMs: 5000 });
      expect(info).toMatchObject({ id: 'claude-opus-5-5', lifecycle: 'active' });
      expect(received).toHaveLength(1);
      const [request] = received as [Received];
      expect(request.method).toBe('GET');
      expect(request.url).toBe('/v1/models/claude-opus-5-5');
      expect(request.body).toBeNull();
      expect(request.headers['authorization']).toBe(`Bearer ${PANEL_KEY}`);
    });

    it('retrieveModel não tenta de novo e sobe o erro tipado da SDK', async () => {
      respond = (response) =>
        json(
          response,
          429,
          { type: 'error', error: { type: 'rate_limit_error', message: 'limite' } },
          { 'retry-after-ms': '1' },
        );
      const client = clientFor({ ANTHROPIC_API_KEY: API_KEY });
      const error: unknown = await client
        .retrieveModel('claude-opus-5-5', { timeoutMs: 5000 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Anthropic.RateLimitError);
      expect(received).toHaveLength(1);
    });

    it('retrieveModel corta a consulta no teto recebido', async () => {
      respond = () => undefined; // o servidor nunca responde
      const client = clientFor({ ANTHROPIC_API_KEY: API_KEY });
      const startedAt = Date.now();
      const error: unknown = await client
        .retrieveModel('claude-opus-5-5', { timeoutMs: 300 })
        .catch((caught: unknown) => caught);
      expect(
        error instanceof Anthropic.APIConnectionTimeoutError || error instanceof Anthropic.APIUserAbortError,
      ).toBe(true);
      expect(Date.now() - startedAt).toBeLessThan(800);
    });
  });
});
