import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

export type TokenCipherErrorCode = 'INVALID_KEYS' | 'MALFORMED' | 'UNKNOWN_KEY' | 'TAMPERED';

/** Falha do cofre de tokens. A mensagem nunca contém o texto em claro nem a chave. */
export class TokenCipherError extends Error {
  constructor(
    readonly code: TokenCipherErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TokenCipherError';
  }
}

export interface TokenKey {
  id: string;
  key: Buffer;
}

/**
 * Lê TOKEN_ENCRYPTION_KEYS: "<id>:<32 bytes em base64>", separadas por vírgula. A PRIMEIRA cifra; todas
 * decifram. O id entra no envelope, então só pode ter letras, números, "_" e "-".
 */
export function parseTokenKeys(raw: string): TokenKey[] {
  const keys: TokenKey[] = [];
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    const separator = trimmed.indexOf(':');
    const id = separator < 0 ? '' : trimmed.slice(0, separator);
    const key = separator < 0 ? Buffer.alloc(0) : Buffer.from(trimmed.slice(separator + 1), 'base64');
    if (!KEY_ID_PATTERN.test(id)) {
      throw new TokenCipherError(
        'INVALID_KEYS',
        'TOKEN_ENCRYPTION_KEYS: o id de cada chave deve ter de 1 a 32 letras, números, "_" ou "-"',
      );
    }
    if (key.length !== KEY_BYTES) {
      throw new TokenCipherError(
        'INVALID_KEYS',
        `TOKEN_ENCRYPTION_KEYS: a chave "${id}" não tem 32 bytes em base64`,
      );
    }
    if (keys.some((existing) => existing.id === id)) {
      throw new TokenCipherError('INVALID_KEYS', `TOKEN_ENCRYPTION_KEYS: id de chave repetido ("${id}")`);
    }
    keys.push({ id, key });
  }
  if (keys.length === 0) throw new TokenCipherError('INVALID_KEYS', 'TOKEN_ENCRYPTION_KEYS: nenhuma chave');
  return keys;
}

/**
 * Cofre dos tokens das redes: o banco só guarda o envelope devolvido por `encrypt`.
 *
 * Envelope: `v1.<idDaChave>.<iv>.<cifrado>.<tag>` — AES-256-GCM, IV aleatório de 12 bytes, tudo em base64url.
 * A versão e o id da chave entram como dado autenticado (AAD): trocar o cabeçalho do envelope invalida a tag.
 *
 * Troca de chave: coloque a chave nova em PRIMEIRO lugar em TOKEN_ENCRYPTION_KEYS e mantenha a antiga na lista;
 * `needsRotation` indica os envelopes que ainda usam a antiga (recifre com `encrypt(decrypt(envelope))`).
 * O texto em claro nunca é registrado em log nem incluído em mensagens de erro.
 */
@Injectable()
export class TokenCipher {
  private readonly keys: Map<string, Buffer>;
  private readonly primary: TokenKey;

  constructor(config: AppConfig) {
    const parsed = parseTokenKeys(config.env.TOKEN_ENCRYPTION_KEYS);
    this.primary = parsed[0] as TokenKey;
    this.keys = new Map(parsed.map(({ id, key }) => [id, key]));
  }

  /** Id da chave que cifra (a primeira de TOKEN_ENCRYPTION_KEYS). */
  get primaryKeyId(): string {
    return this.primary.id;
  }

  encrypt(plain: string): string {
    if (typeof plain !== 'string') throw new TypeError('TokenCipher.encrypt espera um texto');
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.primary.key, iv);
    cipher.setAAD(aad(this.primary.id));
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [
      VERSION,
      this.primary.id,
      iv.toString('base64url'),
      data.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
    ].join('.');
  }

  /** Decifra com a chave indicada no envelope. Lança `TokenCipherError` (MALFORMED, UNKNOWN_KEY ou TAMPERED). */
  decrypt(envelope: string): string {
    const { keyId, iv, data, tag } = parseEnvelope(envelope);
    const key = this.keys.get(keyId);
    if (!key) {
      throw new TokenCipherError(
        'UNKNOWN_KEY',
        `A chave "${keyId}" não está em TOKEN_ENCRYPTION_KEYS: não é possível decifrar este token`,
      );
    }
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(aad(keyId));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
      throw new TokenCipherError('TAMPERED', 'Token cifrado adulterado ou cifrado com outra chave');
    }
  }

  /** true se o envelope NÃO foi cifrado com a chave atual (a primeira): deve ser recifrado. */
  needsRotation(envelope: string): boolean {
    return parseEnvelope(envelope).keyId !== this.primary.id;
  }
}

function aad(keyId: string): Buffer {
  return Buffer.from(`${VERSION}.${keyId}`, 'utf8');
}

function parseEnvelope(envelope: string): { keyId: string; iv: Buffer; data: Buffer; tag: Buffer } {
  const malformed = (): TokenCipherError =>
    new TokenCipherError('MALFORMED', 'Token cifrado em formato inválido');
  if (typeof envelope !== 'string') throw malformed();
  const parts = envelope.split('.');
  if (parts.length !== 5) throw malformed();
  const [version, keyId, ivText, dataText, tagText] = parts as [string, string, string, string, string];
  if (version !== VERSION || !KEY_ID_PATTERN.test(keyId)) throw malformed();
  if (![ivText, dataText, tagText].every((part) => BASE64URL_PATTERN.test(part))) throw malformed();
  const iv = Buffer.from(ivText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw malformed();
  return { keyId, iv, data: Buffer.from(dataText, 'base64url'), tag };
}
