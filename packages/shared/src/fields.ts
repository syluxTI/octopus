import { z } from 'zod';

/** Blocos de validação reutilizados pelos contratos (mensagens em pt-BR, exibidas nos formulários). */

export const idSchema = z.uuid({ error: 'Identificador inválido' });

/** Data/hora ISO 8601 em UTC ("2026-12-02T20:00:00.000Z") — formato de TODAS as datas nas respostas da API. */
export const isoDateTimeSchema = z.iso.datetime({ error: 'Data inválida' });

/** Data/hora recebida do cliente: aceita também deslocamento de fuso ("2026-12-02T17:00:00-03:00"). */
export const isoDateTimeInputSchema = z.iso.datetime({ offset: true, error: 'Data inválida' });

/** Dia no calendário de Brasília: "2026-12-02". */
export const dateOnlySchema = z.iso.date({ error: 'Data inválida' });

export const emailSchema = z
  .string({ error: 'Informe o e-mail' })
  .trim()
  .toLowerCase()
  .min(1, 'Informe o e-mail')
  .max(254, 'E-mail inválido')
  .pipe(z.email({ error: 'E-mail inválido' }));

export const personNameSchema = z
  .string({ error: 'Informe o nome' })
  .trim()
  .min(2, 'Informe o nome')
  .max(120, 'Nome muito longo');

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Senha nova: tamanho conferido aqui; senhas comuns/vazadas são recusadas pela API (WEAK_PASSWORD). */
export const newPasswordSchema = z
  .string({ error: 'Informe a nova senha' })
  .min(PASSWORD_MIN_LENGTH, `A senha precisa ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres`)
  .max(PASSWORD_MAX_LENGTH, 'Senha muito longa');

/** Senha informada para conferência (login, senha atual): sem regra de força. */
export const currentPasswordSchema = z
  .string({ error: 'Informe a senha' })
  .min(1, 'Informe a senha')
  .max(PASSWORD_MAX_LENGTH, 'Senha inválida');
