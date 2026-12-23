import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@octopus/shared';
import { AppException } from '../../common/app-exception.js';
import { COMMON_PASSWORDS } from './common-passwords.js';

/**
 * Parâmetros mínimos da OWASP Password Storage Cheat Sheet para Argon2id: m=19456 KiB (19 MiB), t=2, p=1.
 * `Algorithm` é um `const enum` no .d.ts da biblioteca e não pode ser importado com isolatedModules: 2 = Argon2id.
 */
const ARGON2ID = 2;
export const ARGON2_OPTIONS = {
  algorithm: ARGON2ID,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** Dados do titular: a senha não pode ser igual a eles nem contê-los. */
export interface PasswordPolicyContext {
  email?: string | null;
  name?: string | null;
}

/** Minúsculas, sem acentos e só letras e números: "José da Silva" -> "josedasilva". */
function compact(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

@Injectable()
export class PasswordService {
  /** Hash de uma senha aleatória: gasta o mesmo tempo quando o usuário não existe. */
  private phantomHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false; // hash malformado nunca autentica
    }
  }

  /** true quando o hash foi gerado com parâmetros mais fracos que os atuais (regrava no próximo login). */
  needsRehash(passwordHash: string): boolean {
    const match = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(passwordHash);
    if (!match) return true;
    const [, memory, time, parallelism] = match.map(Number);
    return (
      (memory ?? 0) < ARGON2_OPTIONS.memoryCost ||
      (time ?? 0) < ARGON2_OPTIONS.timeCost ||
      (parallelism ?? 0) < ARGON2_OPTIONS.parallelism
    );
  }

  /**
   * Verificação "fantasma": executa uma verificação Argon2 completa contra um hash descartável, para que
   * "usuário inexistente" leve o mesmo tempo que "senha errada". Sempre devolve false.
   */
  async verifyPhantom(password: string): Promise<false> {
    this.phantomHash ??= this.hash(`fantasma-${Math.random().toString(36)}-${Date.now()}`);
    await this.verify(await this.phantomHash, password);
    return false;
  }

  /**
   * Confere a senha contra o hash do usuário ou, se ele não existir, contra o hash fantasma: o tempo de resposta
   * é o mesmo nos dois casos.
   */
  verifyOrPhantom(passwordHash: string | null | undefined, password: string): Promise<boolean> {
    return passwordHash ? this.verify(passwordHash, password) : this.verifyPhantom(password);
  }

  /**
   * Política de senha nova: PASSWORD_MIN_LENGTH a PASSWORD_MAX_LENGTH caracteres, sem regras de composição;
   * recusa senhas comuns e senhas iguais ao e-mail/nome do titular (ou que os contenham). Lança WEAK_PASSWORD (422).
   */
  validatePolicy(password: string, context: PasswordPolicyContext = {}): void {
    const reason = this.policyViolation(password, context);
    if (reason) throw new AppException('WEAK_PASSWORD', 422, reason);
  }

  /** Motivo da recusa (pt-BR) ou null quando a senha é aceita. */
  policyViolation(password: string, context: PasswordPolicyContext = {}): string | null {
    if (password.length < PASSWORD_MIN_LENGTH)
      return `A senha precisa ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`;
    if (password.length > PASSWORD_MAX_LENGTH)
      return `A senha pode ter no máximo ${PASSWORD_MAX_LENGTH} caracteres.`;

    const lowered = password.toLowerCase();
    if (COMMON_PASSWORDS.has(lowered) || COMMON_PASSWORDS.has(lowered.replace(/\s+/g, ''))) {
      return 'Esta senha é muito comum. Escolha uma senha mais difícil de adivinhar.';
    }
    if (/^(.)\1+$/.test(password)) return 'A senha não pode repetir o mesmo caractere.';

    const compactPassword = compact(password);
    if (context.email) {
      const email = context.email.trim().toLowerCase();
      const local = email.split('@')[0] ?? '';
      if (
        lowered.includes(email) ||
        (compact(local).length >= 5 && compactPassword.includes(compact(local)))
      ) {
        return 'A senha não pode conter o seu e-mail.';
      }
    }
    if (context.name) {
      const full = compact(context.name);
      const parts = context.name
        .split(/\s+/)
        .map(compact)
        .filter((part) => part.length >= 5);
      if (
        (full.length >= 5 && compactPassword.includes(full)) ||
        parts.some((part) => compactPassword.includes(part))
      ) {
        return 'A senha não pode conter o seu nome.';
      }
    }
    return null;
  }
}
