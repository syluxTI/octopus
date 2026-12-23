import { describe, expect, it } from 'vitest';
import { DEV_APP_SECRET, DEV_TOKEN_ENCRYPTION_KEYS, EnvValidationError, loadEnv } from './env.js';

const DATABASE_URL = 'postgresql://octopus:octopus@127.0.0.1:1/x';
const STRONG_KEY = `k1:${Buffer.alloc(32, 7).toString('base64')}`;
/** Um ambiente de produção válido; cada teste estraga uma coisa. */
const PRODUCTION = {
  DATABASE_URL,
  NODE_ENV: 'production',
  APP_ENV: 'production',
  APP_URL: 'https://octopus.example.com',
  TRUST_PROXY: '1',
  COOKIE_SECURE: 'true',
  APP_SECRET: 'um-segredo-de-teste-bem-comprido-com-mais-de-32',
  TOKEN_ENCRYPTION_KEYS: STRONG_KEY,
  STORAGE_DRIVER: 's3',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'a',
  S3_SECRET_ACCESS_KEY: 's',
};

function issuesOf(source: Record<string, string | undefined>): string[] {
  try {
    loadEnv(source);
    return [];
  } catch (error) {
    if (error instanceof EnvValidationError) return error.issues;
    throw error;
  }
}

describe('variáveis de ambiente: travas de produção', () => {
  it('aceita um ambiente de produção completo', () => {
    expect(issuesOf(PRODUCTION)).toEqual([]);
    expect(loadEnv(PRODUCTION).MEDIA_MAX_OPEN_UPLOADS).toBe(30);
  });

  it('desenvolvimento continua subindo só com o banco (padrões locais)', () => {
    const env = loadEnv({ DATABASE_URL });
    expect(env.APP_ENV).toBe('local');
    expect(env.APP_SECRET).toBe(DEV_APP_SECRET);
  });

  it('imagem de produção (NODE_ENV=production) sem APP_ENV não sobe: não assume "local" em silêncio', () => {
    const { APP_ENV: _omitted, ...withoutAppEnv } = PRODUCTION;
    expect(issuesOf(withoutAppEnv).join('\n')).toMatch(/APP_ENV: obrigatória com NODE_ENV=production/);
    expect(issuesOf({ ...PRODUCTION, APP_ENV: '  ' }).join('\n')).toMatch(/APP_ENV: obrigatória/);
    // Só os segredos em branco, sem APP_ENV: é o esquecimento que poria no ar os valores do repositório.
    expect(issuesOf({ DATABASE_URL, NODE_ENV: 'production', APP_SECRET: '', TOKEN_ENCRYPTION_KEYS: '' })).not.toEqual([]);
  });

  it('pilha de demonstração: NODE_ENV=production com APP_ENV=local DECLARADO sobe com os padrões locais', () => {
    expect(issuesOf({ DATABASE_URL, NODE_ENV: 'production', APP_ENV: 'local' })).toEqual([]);
  });

  it('em produção recusa os segredos de desenvolvimento', () => {
    expect(issuesOf({ ...PRODUCTION, APP_SECRET: '' }).join('\n')).toMatch(/APP_SECRET/);
    expect(issuesOf({ ...PRODUCTION, TOKEN_ENCRYPTION_KEYS: '' }).join('\n')).toMatch(/TOKEN_ENCRYPTION_KEYS/);
  });

  it('em produção recusa a chave de desenvolvimento em qualquer posição da lista, mesmo com outro id', () => {
    const devBytes = DEV_TOKEN_ENCRYPTION_KEYS.split(':')[1];
    for (const keys of [
      `${DEV_TOKEN_ENCRYPTION_KEYS},${STRONG_KEY}`,
      `${STRONG_KEY}, ${DEV_TOKEN_ENCRYPTION_KEYS}`,
      `outro:${devBytes},${STRONG_KEY}`,
    ]) {
      expect(issuesOf({ ...PRODUCTION, TOKEN_ENCRYPTION_KEYS: keys }).join('\n')).toMatch(
        /TOKEN_ENCRYPTION_KEYS: em produção não pode conter a chave de desenvolvimento/,
      );
    }
    expect(issuesOf({ ...PRODUCTION, TOKEN_ENCRYPTION_KEYS: `${STRONG_KEY},k2:${Buffer.alloc(32, 9).toString('base64')}` })).toEqual([]);
  });

  it('em produção exige TRUST_PROXY declarado no processo que atende HTTP; o worker dispensa', () => {
    const { TRUST_PROXY: _omitted, ...withoutProxy } = PRODUCTION;
    expect(issuesOf(withoutProxy).join('\n')).toMatch(/TRUST_PROXY: obrigatória em produção/);
    expect(issuesOf({ ...withoutProxy, PROCESS_ROLE: 'api' }).join('\n')).toMatch(/TRUST_PROXY: obrigatória/);
    expect(issuesOf({ ...withoutProxy, PROCESS_ROLE: 'worker' })).toEqual([]);
    expect(issuesOf({ ...PRODUCTION, TRUST_PROXY: '0' })).toEqual([]);
  });

  it('em produção recusa simulação das redes, cookie sem Secure e endereço sem https', () => {
    expect(issuesOf({ ...PRODUCTION, PROVIDERS_SIMULATION: 'true' }).join('\n')).toMatch(/PROVIDERS_SIMULATION/);
    expect(issuesOf({ ...PRODUCTION, COOKIE_SECURE: 'false' }).join('\n')).toMatch(/COOKIE_SECURE/);
    expect(issuesOf({ ...PRODUCTION, APP_URL: 'http://octopus.example.com' }).join('\n')).toMatch(/APP_URL/);
  });
});
