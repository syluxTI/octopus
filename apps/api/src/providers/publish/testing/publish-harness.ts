import { Readable } from 'node:stream';
import type { Destination, DestinationOptions } from '@octopus/shared';
import { parseJsonSafe } from '../../http/json.js';
import { type FetchLike, ProviderHttpClient } from '../../http/provider-http.js';
import type {
  ProfileCredentials,
  ProviderError,
  PublishAdapter,
  PublishInput,
  PublishMedia,
  PublishOutcome,
} from '../../provider.types.js';
import { type FakeReply, fakeFetch, type RecordedCall } from '../../testing/fake-fetch.js';

/**
 * Apoio aos testes dos adaptadores de publicação: vídeo falso (bytes previsíveis, sem arquivo), sessão que faz o
 * papel do worker (guarda o estado entre as chamadas) e uma rede falsa que também registra corpos binários.
 * Nenhum teste fala com a internet.
 */
export const TEST_TOKEN = 'token-secreto-da-conta-abcdef-1234567890';

/** Byte da posição `index` do vídeo falso: qualquer intervalo pode ser conferido sem guardar o arquivo. */
export function fakeBytes(start: number, end: number): Buffer {
  const buffer = Buffer.alloc(Math.max(0, end - start + 1));
  for (let index = 0; index < buffer.length; index += 1) buffer[index] = ((start + index) * 31 + 7) % 251;
  return buffer;
}

export interface FakeMediaOptions {
  sizeBytes?: number;
  durationMs?: number;
  width?: number;
  height?: number;
  mimeType?: string;
  /** null = armazenamento local (não oferece endereço público). */
  publicUrl?: string | null;
}

export type FakeMedia = PublishMedia & {
  /** Intervalos pedidos a `openStream` (`end` inclusivo), na ordem. */
  ranges: { start: number; end: number }[];
  publicUrlTtls: number[];
};

/** Vídeo vertical de 30 s e 1000 bytes, salvo o que for informado. */
export function fakeMedia(options: FakeMediaOptions = {}): FakeMedia {
  const sizeBytes = options.sizeBytes ?? 1000;
  const ranges: { start: number; end: number }[] = [];
  const publicUrlTtls: number[] = [];
  return {
    fileName: 'video.mp4',
    mimeType: options.mimeType ?? 'video/mp4',
    sizeBytes,
    durationMs: options.durationMs ?? 30_000,
    width: options.width ?? 1080,
    height: options.height ?? 1920,
    ranges,
    publicUrlTtls,
    openStream: (range) => {
      const start = range?.start ?? 0;
      const end = range?.end ?? sizeBytes - 1;
      ranges.push({ start, end });
      // Em pedaços pequenos, como um arquivo de verdade.
      const pieces: Buffer[] = [];
      for (let at = start; at <= end; at += 4096) pieces.push(fakeBytes(at, Math.min(end, at + 4095)));
      return Promise.resolve(Readable.from(pieces));
    },
    getPublicUrl: (ttlSeconds) => {
      publicUrlTtls.push(ttlSeconds);
      return Promise.resolve(
        options.publicUrl === undefined
          ? 'https://arquivos.octopus.teste/videos/abc.mp4?assinatura=xyz'
          : options.publicUrl,
      );
    },
  };
}

export interface SessionOptions {
  destination: Destination;
  media?: FakeMedia;
  text?: { title: string | null; body: string };
  options?: Record<string, unknown>;
  credentials?: Partial<ProfileCredentials>;
  state?: Record<string, unknown> | null;
}

/**
 * Uma entrega vista pelo adaptador, com o papel do worker: guarda o que `saveState` grava e o estado devolvido em
 * `pending`, e entrega esse estado na chamada seguinte.
 */
export class PublishSession {
  /** Tudo que foi gravado com `saveState`, na ordem. */
  readonly saved: Record<string, unknown>[] = [];
  readonly controller = new AbortController();
  readonly media: FakeMedia;
  current: Record<string, unknown> | null;

  constructor(private readonly base: SessionOptions) {
    this.media = base.media ?? fakeMedia();
    this.current = base.state ?? null;
  }

  get input(): PublishInput {
    return {
      destination: this.base.destination,
      credentials: {
        accessToken: TEST_TOKEN,
        profileExternalId: 'perfil-1',
        accountExternalId: 'conta-1',
        ...this.base.credentials,
      },
      media: this.media,
      text: this.base.text ?? { title: null, body: 'Legenda do vídeo #octopus' },
      options: (this.base.options ?? {}) as DestinationOptions,
      state: this.current === null ? null : structuredClone(this.current),
      saveState: (state) => {
        const copy = structuredClone(state);
        this.saved.push(copy);
        this.current = copy;
        return Promise.resolve();
      },
      signal: this.controller.signal,
    };
  }

  /** Chama o adaptador como o worker: o estado de um `pending` vale para a próxima chamada. */
  async call(adapter: PublishAdapter): Promise<PublishOutcome> {
    const outcome = await adapter.publish(this.input);
    if (outcome.status === 'pending') this.current = structuredClone(outcome.state);
    return outcome;
  }

  /** Passos (`step`) gravados, na ordem ("{}" para o estado vazio). */
  get steps(): string[] {
    return this.saved.map((state) => (typeof state['step'] === 'string' ? state['step'] : '{}'));
  }
}

/** Uma chamada à rede falsa: além do que `fakeFetch` registra, o corpo binário e o corpo JSON já lido. */
export interface NetCall extends RecordedCall {
  bytes: Buffer | null;
  /** Campos de texto de um corpo `multipart/form-data` (o arquivo fica em `bytes`); null nos demais corpos. */
  multipart: Record<string, string> | null;
  json: unknown;
  /** "POST /v27.0/123/media" */
  route: string;
}

/** Corpo multipart: os campos de texto e os bytes do (único) arquivo. */
async function multipartOf(body: FormData): Promise<{ fields: Record<string, string>; bytes: Buffer | null }> {
  const fields: Record<string, string> = {};
  let bytes: Buffer | null = null;
  for (const [key, value] of body.entries()) {
    if (typeof value === 'string') fields[key] = value;
    else bytes = Buffer.from(await value.arrayBuffer());
  }
  return { fields, bytes };
}

async function bytesOf(body: RequestInit['body']): Promise<Buffer | null> {
  if (body === undefined || body === null || typeof body === 'string') return null;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ReadableStream) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body as ReadableStream<Uint8Array>) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  throw new Error('corpo de requisição de tipo inesperado no teste');
}

/**
 * Rede falsa sobre `fakeFetch`: `handler` recebe cada chamada (com o corpo binário, se houver) e devolve a resposta
 * ou um erro. Chamada sem resposta (`undefined`) falha o teste com "chamada inesperada".
 */
export function fakeNetwork(handler: (call: NetCall, index: number) => FakeReply | Error | undefined): {
  http: ProviderHttpClient;
  calls: NetCall[];
  /** Rotas chamadas, na ordem. */
  routes: () => string[];
} {
  const calls: NetCall[] = [];
  let bytes: Buffer | null = null;
  let multipart: Record<string, string> | null = null;
  const fake = fakeFetch((call, index) => {
    const net: NetCall = {
      ...call,
      bytes,
      multipart,
      json: parseJsonSafe(call.body ?? ''),
      route: `${call.method} ${call.url.pathname}`,
    };
    calls.push(net);
    return handler(net, index) ?? new Error(`chamada inesperada no teste: ${net.route}`);
  });
  const fetchFn: FetchLike = async (input, init) => {
    multipart = null;
    if (init?.body instanceof FormData) {
      const parsed = await multipartOf(init.body);
      multipart = parsed.fields;
      bytes = parsed.bytes;
    } else {
      bytes = await bytesOf(init?.body);
    }
    return fake.fetch(input, init);
  };
  return { http: new ProviderHttpClient(fetchFn), calls, routes: () => calls.map((call) => call.route) };
}

/** Nada do erro (mensagem, código, causa) pode carregar o token nem o endereço assinado do vídeo. */
export function secretsIn(error: ProviderError, secrets: readonly string[] = [TEST_TOKEN]): string[] {
  const haystack = `${error.message}\n${error.code ?? ''}\n${JSON.stringify(error.cause ?? null)}\n${error.stack ?? ''}`;
  return secrets.filter((secret) => haystack.includes(secret));
}
