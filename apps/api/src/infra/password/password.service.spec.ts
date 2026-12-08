import { describe, expect, it } from 'vitest';
import { AppException } from '../../common/app-exception.js';
import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('gera hash Argon2id com os parâmetros atuais e confere a senha', async () => {
    const hash = await service.hash('Tentaculo-Forte-2026!');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await service.verify(hash, 'Tentaculo-Forte-2026!')).toBe(true);
    expect(await service.verify(hash, 'tentaculo-forte-2026!')).toBe(false);
    expect(service.needsRehash(hash)).toBe(false);
    // Cada hash tem o seu sal.
    expect(await service.hash('Tentaculo-Forte-2026!')).not.toBe(hash);
  });

  it('hash malformado nunca autentica; hash fraco ou de outro algoritmo pede regravação', async () => {
    expect(await service.verify('nao-e-um-hash', 'qualquer')).toBe(false);
    expect(await service.verify('', '')).toBe(false);
    expect(service.needsRehash('$argon2id$v=19$m=4096,t=2,p=1$c2FsdHNhbHQ$aGFzaA')).toBe(true);
    expect(service.needsRehash('$2b$10$abcdefghijklmnopqrstuv')).toBe(true);
  });

  it('usuário inexistente gasta uma verificação completa e nunca autentica', async () => {
    expect(await service.verifyOrPhantom(null, 'Tentaculo-Forte-2026!')).toBe(false);
    expect(await service.verifyOrPhantom(undefined, 'Tentaculo-Forte-2026!')).toBe(false);

    const hash = await service.hash('Tentaculo-Forte-2026!');
    const time = async (task: () => Promise<unknown>): Promise<number> => {
      const started = performance.now();
      await task();
      return performance.now() - started;
    };
    // Medições intercaladas: a carga da máquina (suíte em paralelo) pesa igual nas duas.
    let real = 0;
    let phantom = 0;
    for (let i = 0; i < 4; i += 1) {
      real += await time(() => service.verifyOrPhantom(hash, 'senha-errada'));
      phantom += await time(() => service.verifyOrPhantom(null, 'senha-errada'));
    }
    // O que importa: a "fantasma" executa o Argon2 inteiro. Sem ele seria ~1000x mais rápida que a real.
    expect(phantom).toBeGreaterThan(real / 8);
  });

  describe('política de senha nova', () => {
    const owner = { email: 'marina.costa@agencia.com.br', name: 'Marina Costa Júnior' };

    it('aceita senha longa e incomum', () => {
      expect(service.policyViolation('Tentaculo-Forte-2026!', owner)).toBeNull();
      expect(service.policyViolation('cavalo bateria grampo correto', owner)).toBeNull();
      expect(() => service.validatePolicy('Tentaculo-Forte-2026!', owner)).not.toThrow();
    });

    it('recusa senhas comuns, sem diferenciar maiúsculas', () => {
      for (const password of ['1234567890', 'Password123', 'QWERTYUIOP', 'senha12345678', 'aaaaaaaaaaaa']) {
        expect(service.policyViolation(password), password).not.toBeNull();
      }
    });

    it('recusa senha igual ao e-mail ou ao nome, ou que os contenha', () => {
      for (const password of [
        'marina.costa@agencia.com.br',
        'MARINA.COSTA@AGENCIA.COM.BR',
        'marina.costa2026',
        'Marina Costa Júnior',
        'marinacostajunior',
        'Senha-da-Marina-2026',
        'junior#2026#junior',
      ]) {
        expect(service.policyViolation(password, owner), password).not.toBeNull();
      }
      // Sem os dados do titular a mesma senha passa.
      expect(service.policyViolation('Senha-da-Marina-2026')).toBeNull();
    });

    it('recusa fora do tamanho', () => {
      expect(service.policyViolation('curta-9ch')).toMatch(/pelo menos 10/);
      expect(service.policyViolation('x1'.repeat(65))).toMatch(/no máximo 128/);
    });

    it('validatePolicy lança WEAK_PASSWORD (422)', () => {
      try {
        service.validatePolicy('1234567890');
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(AppException);
        expect((error as AppException).code).toBe('WEAK_PASSWORD');
        expect((error as AppException).getStatus()).toBe(422);
      }
    });
  });
});
