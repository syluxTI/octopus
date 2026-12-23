import { describe, expect, it } from 'vitest';
import { AppConfig } from '../../config/app-config.js';
import { loadEnv } from '../../config/env.js';
import { buildAllowedOrigins } from './csrf.guard.js';

const DATABASE_URL = 'postgresql://u:p@127.0.0.1:5432/db';

describe('origens aceitas na checagem de Origin (CSRF)', () => {
  it('em desenvolvimento: APP_URL, os apelidos de loopback e CORS_ORIGINS', () => {
    const config = new AppConfig(
      loadEnv({
        DATABASE_URL,
        APP_URL: 'http://127.0.0.1:5273/',
        CORS_ORIGINS: 'http://front.test:8080, http://b.test',
      }),
    );
    expect([...buildAllowedOrigins(config)].sort()).toEqual(
      [
        'http://127.0.0.1:5273',
        'http://localhost:5273',
        'http://[::1]:5273',
        'http://front.test:8080',
        'http://b.test',
      ].sort(),
    );
  });

  it('em produção: só a origem do sistema', () => {
    const config = new AppConfig(
      loadEnv({
        DATABASE_URL,
        APP_ENV: 'production',
        NODE_ENV: 'production',
        APP_URL: 'https://octopus.example.com',
        TRUST_PROXY: '1',
        COOKIE_SECURE: 'true',
        APP_SECRET: 'um-segredo-de-teste-bem-comprido-com-mais-de-32',
        TOKEN_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32, 7).toString('base64')}`,
        CORS_ORIGINS: 'http://front.test:8080',
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'b',
        S3_ACCESS_KEY_ID: 'a',
        S3_SECRET_ACCESS_KEY: 's',
      }),
    );
    expect([...buildAllowedOrigins(config)]).toEqual(['https://octopus.example.com']);
    expect(config.sessionCookieName).toBe('__Host-octopus_session');
  });
});
