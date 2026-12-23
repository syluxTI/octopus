/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { myAccountSchema, PHOTO_MAX_BYTES, sessionResponseSchema } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CURRENT_PASSWORD_GUARD } from '../src/modules/me/me.service.js';
import {
  anonymous,
  createLoggedUser,
  createTestApp,
  createUser,
  DEFAULT_TEST_PASSWORD,
  loginAs,
  type TestApp,
  type TestClient,
} from './helpers/index.js';

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (size = 256): Buffer => Buffer.concat([PNG_HEADER, Buffer.alloc(size - PNG_HEADER.length, 7)]);
const jpeg = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const webp = (): Buffer =>
  Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x40, 0, 0, 0]),
    Buffer.from('WEBPVP8 '),
    Buffer.alloc(64, 2),
  ]);

const NEW_PASSWORD = 'Outra-Senha-Bem-Longa-77';

describe('minha conta (RF-26, RF-27)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  describe('GET e PATCH /me', () => {
    it('devolve a conta no formato do contrato, sem campos internos', async () => {
      const { client, user, workspaceId } = await createLoggedUser(ctx, 'CLIENT', { name: 'Bianca Prado' });
      const response = await client.get('/me').expect(200);
      const body = myAccountSchema.parse(response.body);
      expect(body).toMatchObject({
        id: user.id,
        role: 'CLIENT',
        name: 'Bianca Prado',
        email: user.email,
        photoUrl: null,
      });
      expect(body.workspace.id).toBe(workspaceId);
      expect(body.lastLoginAt).not.toBeNull();
      expect(Object.keys(response.body as object).sort()).toEqual(Object.keys(myAccountSchema.shape).sort());
      await anonymous(ctx).get('/me').expect(401);
    });

    it('troca o nome sem pedir senha', async () => {
      const { client, user } = await createLoggedUser(ctx);
      const response = await client.patch('/me').send({ name: '  Novo Nome Completo ' }).expect(200);
      expect(response.body.name).toBe('Novo Nome Completo');
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'me.updated', userId: user.id },
      });
      expect(audit.meta).toEqual({ fields: ['name'] });
    });

    it('trocar o e-mail exige a senha atual', async () => {
      const { client, user, password } = await createLoggedUser(ctx);
      const missing = await client.patch('/me').send({ email: 'novo.endereco@exemplo.test' }).expect(422);
      expect(missing.body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ path: 'currentPassword', message: expect.any(String) as string }],
      });
      const wrong = await client
        .patch('/me')
        .send({ email: 'novo.endereco@exemplo.test', currentPassword: 'senha-errada-000' })
        .expect(400);
      expect(wrong.body.code).toBe('CURRENT_PASSWORD_INVALID');
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email).toBe(user.email);

      const ok = await client
        .patch('/me')
        .send({ email: ' Novo.Endereco@Exemplo.Test ', currentPassword: password })
        .expect(200);
      expect(ok.body.email).toBe('novo.endereco@exemplo.test');
      await loginAs(ctx, { email: 'novo.endereco@exemplo.test', password });
      // Reenviar o mesmo e-mail não é troca: não pede senha.
      await client.patch('/me').send({ email: 'novo.endereco@exemplo.test' }).expect(200);
    });

    it('e-mail de outro usuário: EMAIL_IN_USE', async () => {
      const other = await createUser(ctx);
      const { client, password } = await createLoggedUser(ctx);
      const response = await client
        .patch('/me')
        .send({ email: other.user.email.toUpperCase(), currentPassword: password })
        .expect(409);
      expect(response.body.code).toBe('EMAIL_IN_USE');
    });

    it('corpo vazio ou inválido: VALIDATION_ERROR', async () => {
      const { client } = await createLoggedUser(ctx);
      expect((await client.patch('/me').send({}).expect(422)).body.code).toBe('VALIDATION_ERROR');
      expect((await client.patch('/me').send({ name: 'A' }).expect(422)).body.details[0].path).toBe('name');
    });
  });

  describe('foto', () => {
    it('recusa arquivo que não é imagem, mesmo com nome e tipo de imagem (confere o conteúdo)', async () => {
      const { client, user } = await createLoggedUser(ctx);
      const response = await client
        .put('/me/photo')
        .attach('file', Buffer.from('<html><script>alert(1)</script></html>'), {
          filename: 'foto.png',
          contentType: 'image/png',
        })
        .expect(415);
      expect(response.body.code).toBe('FILE_TYPE_NOT_ALLOWED');
      const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32)]);
      const gifResponse = await client.put('/me/photo').attach('file', gif, 'animacao.gif').expect(415);
      expect(gifResponse.body.code).toBe('FILE_TYPE_NOT_ALLOWED');
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).photo).toBeNull();
    });

    it('recusa arquivo acima de PHOTO_MAX_BYTES', async () => {
      const { client, user } = await createLoggedUser(ctx);
      const response = await client
        .put('/me/photo')
        .attach('file', png(PHOTO_MAX_BYTES + 1), { filename: 'grande.png', contentType: 'image/png' })
        .expect(413);
      expect(response.body.code).toBe('FILE_TOO_LARGE');
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).photo).toBeNull();
      // No limite exato passa.
      await client.put('/me/photo').attach('file', png(PHOTO_MAX_BYTES), 'limite.png').expect(200);
    });

    it('sem arquivo: VALIDATION_ERROR', async () => {
      const { client } = await createLoggedUser(ctx);
      const response = await client.put('/me/photo').field('outro', 'campo').expect(422);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect((await client.put('/me/photo').send({ file: 'texto' }).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );
    });

    it('envia, serve os bytes com cache privado e ETag, troca e remove', async () => {
      const { client, user } = await createLoggedUser(ctx);
      const image = png(2048);
      const uploaded = await client
        .put('/me/photo')
        .attach('file', image, { filename: 'eu.png', contentType: 'image/png' })
        .expect(200);
      const account = myAccountSchema.parse(uploaded.body);
      expect(account.photoUrl).toMatch(new RegExp(`^/api/v1/users/${user.id}/photo\\?v=\\w+$`));
      expect((await client.get('/auth/session').expect(200)).body.user.photoUrl).toBe(account.photoUrl);

      const served = await client
        .get(account.photoUrl as string)
        .buffer(true)
        .expect(200);
      expect(served.headers['content-type']).toBe('image/png');
      expect(served.headers['cache-control']).toMatch(/^private, max-age=\d+$/);
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(served.headers['etag']).toBeDefined();
      expect(Buffer.compare(served.body as Buffer, image)).toBe(0);

      await client
        .get(account.photoUrl as string)
        .set('If-None-Match', served.headers['etag'] as string)
        .expect(304);

      // O tipo vem do conteúdo, não do que o navegador declarou; trocar a foto muda o endereço e a ETag.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const replaced = await client
        .put('/me/photo')
        .attach('file', jpeg(), { filename: 'eu.txt', contentType: 'text/plain' })
        .expect(200);
      expect(replaced.body.photoUrl).not.toBe(account.photoUrl);
      const servedAgain = await client.get(replaced.body.photoUrl as string).expect(200);
      expect(servedAgain.headers['content-type']).toBe('image/jpeg');
      expect(servedAgain.headers['etag']).not.toBe(served.headers['etag']);
      await client.put('/me/photo').attach('file', webp(), 'eu.webp').expect(200);
      expect((await client.get(`/users/${user.id}/photo`).expect(200)).headers['content-type']).toBe(
        'image/webp',
      );

      const removed = await client.delete('/me/photo').expect(200);
      expect(myAccountSchema.parse(removed.body).photoUrl).toBeNull();
      expect((await client.get(`/users/${user.id}/photo`).expect(404)).body.code).toBe('NOT_FOUND');
      const stored = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect([stored.photo, stored.photoMime, stored.photoUpdatedAt]).toEqual([null, null, null]);
      // Remover de novo não é erro.
      await client.delete('/me/photo').expect(200);
    });

    it('CLIENT só vê fotos da própria área; ADMIN vê todas; anônimo não vê nenhuma', async () => {
      const owner = await createLoggedUser(ctx, 'CLIENT');
      await owner.client.put('/me/photo').attach('file', png(), 'eu.png').expect(200);
      const url = `/users/${owner.user.id}/photo`;

      const colleague = await createLoggedUser(ctx, 'CLIENT', { workspace: { id: owner.workspaceId } });
      await colleague.client.get(url).expect(200);

      const outsider = await createLoggedUser(ctx, 'CLIENT');
      expect((await outsider.client.get(url).expect(404)).body.code).toBe('NOT_FOUND');
      // Nem o cabeçalho de área muda isso para CLIENT.
      await outsider.client.inWorkspace(owner.workspaceId).get(url).expect(404);

      const admin = await createLoggedUser(ctx, 'ADMIN');
      await admin.client.get(url).expect(200);

      await anonymous(ctx).get(url).expect(401);
      await owner.client.get('/users/nao-e-uuid/photo').expect(422);
    });
  });

  describe('POST /me/password', () => {
    it('senha atual errada: CURRENT_PASSWORD_INVALID', async () => {
      const { client } = await createLoggedUser(ctx);
      const response = await client
        .post('/me/password')
        .send({ currentPassword: 'senha-errada-000', newPassword: NEW_PASSWORD })
        .expect(400);
      expect(response.body.code).toBe('CURRENT_PASSWORD_INVALID');
    });

    it('senha fraca: comum, igual ao e-mail/nome ou igual à atual (WEAK_PASSWORD); curta demais é validação', async () => {
      const { client, user, password } = await createLoggedUser(ctx, 'CLIENT', {
        name: 'Fernanda Albuquerque',
        email: 'fernanda.albuquerque@exemplo.test',
      });
      const attempt = (newPassword: string) =>
        client.post('/me/password').send({ currentPassword: password, newPassword });

      for (const weak of [
        '1234567890',
        'Password123',
        user.email,
        'Fernanda Albuquerque',
        'albuquerque2026',
        password,
      ]) {
        const response = await attempt(weak);
        expect(response.status, weak).toBe(422);
        expect(response.body.code, weak).toBe('WEAK_PASSWORD');
      }
      const short = await attempt('curta').expect(422);
      expect(short.body.code).toBe('VALIDATION_ERROR');
      // Nada mudou: a senha antiga continua valendo.
      await loginAs(ctx, { email: user.email, password });
    });

    it('troca a senha, derruba as OUTRAS sessões e mantém a atual', async () => {
      const { user, password } = await createUser(ctx);
      const credentials = { email: user.email, password };
      const current = await loginAs(ctx, credentials);
      const otherDevice = await loginAs(ctx, credentials);
      await otherDevice.get('/me').expect(200);

      const response = await current
        .post('/me/password')
        .send({ currentPassword: password, newPassword: NEW_PASSWORD })
        .expect(200);
      const body = sessionResponseSchema.parse(response.body);
      expect(body.user.mustChangePassword).toBe(false);
      expect(body.csrfToken).toBe(current.csrfToken);

      await current.get('/me').expect(200);
      await otherDevice.get('/me').expect(401);
      await anonymous(ctx).post('/auth/login').send(credentials).expect(401);
      await loginAs(ctx, { email: user.email, password: NEW_PASSWORD });

      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'me.password_changed', userId: user.id },
      });
      expect(audit.meta).toEqual({ revokedSessions: 1, wasRequired: false });
      const dump = JSON.stringify(audit.meta);
      expect(dump).not.toContain(NEW_PASSWORD);
      expect(dump).not.toContain(DEFAULT_TEST_PASSWORD);
    });
  });

  describe('limite de tentativas da senha atual', () => {
    const WRONG = 'palpite-errado-000';
    const guessPassword = (client: TestClient, currentPassword: string) =>
      client.post('/me/password').send({ currentPassword, newPassword: NEW_PASSWORD });
    const guessEmail = (client: TestClient, currentPassword: string, email: string) =>
      client.patch('/me').send({ email, currentPassword });
    const audits = (action: string, userId: string) =>
      ctx.prisma.auditLog.findMany({ where: { action, userId }, orderBy: { id: 'asc' } });

    it('cinco senhas erradas em 15 minutos: a sessão é revogada, a auditoria registra e nada mais é conferido', async () => {
      expect(CURRENT_PASSWORD_GUARD).toEqual({ maxAttempts: 5, windowSeconds: 900 });
      const { user, password } = await createUser(ctx);
      const credentials = { email: user.email, password };
      const stolen = await loginAs(ctx, credentials);
      const owner = await loginAs(ctx, credentials);

      // Troca de senha e troca de e-mail somam no MESMO contador.
      for (const attempt of [
        guessPassword(stolen, `${WRONG}-1`),
        guessEmail(stolen, `${WRONG}-2`, 'tomada.1@exemplo.test'),
        guessPassword(stolen, `${WRONG}-3`),
        guessEmail(stolen, `${WRONG}-4`, 'tomada.2@exemplo.test'),
      ]) {
        const response = await attempt.expect(400);
        expect(response.body.code).toBe('CURRENT_PASSWORD_INVALID');
      }
      await stolen.get('/me').expect(200);

      const locked = await guessPassword(stolen, `${WRONG}-5`).expect(401);
      expect(locked.body.code).toBe('UNAUTHENTICATED');
      expect(locked.body.message).toMatch(/tentativas/);
      // O cookie da sessão é apagado na resposta, como no logout.
      expect(String(locked.headers['set-cookie'])).toMatch(/Expires=Thu, 01 Jan 1970/);

      const sessions = await ctx.prisma.session.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'asc' },
        select: { id: true, revokedAt: true },
      });
      expect(sessions).toHaveLength(2);
      expect(sessions[0]?.revokedAt).toBeInstanceOf(Date);
      expect(sessions[1]?.revokedAt).toBeNull();
      await stolen.get('/me').expect(401);
      // Nem com a senha certa: a sessão revogada não chega mais a conferir senha nenhuma.
      await guessPassword(stolen, password).expect(401);

      expect(await audits('me.password_check_failed', user.id)).toHaveLength(5);
      const lockAudit = await audits('me.password_check_locked', user.id);
      expect(lockAudit).toHaveLength(1);
      expect(lockAudit[0]).toMatchObject({
        entity: 'user',
        entityId: user.id,
        meta: { sessionId: sessions[0]?.id, attempts: 5, windowSeconds: 900 },
      });
      expect(JSON.stringify(lockAudit.map((row) => row.meta))).not.toContain(WRONG);

      // A outra sessão do dono continua aberta, mas com o limite esgotado nenhuma senha é conferida (nem a certa).
      await owner.get('/me').expect(200);
      const waiting = await guessPassword(owner, password).expect(429);
      expect(waiting.body.code).toBe('RATE_LIMITED');
      expect(waiting.body.retryAfterSeconds).toBeGreaterThan(0);
      expect(waiting.body.retryAfterSeconds).toBeLessThanOrEqual(900);
      expect(waiting.headers['retry-after']).toBe(String(waiting.body.retryAfterSeconds));
      await owner.get('/me').expect(200);
      expect(await audits('me.password_check_failed', user.id)).toHaveLength(5);

      // Nada mudou na conta: a senha e o e-mail continuam os mesmos.
      await loginAs(ctx, credentials);
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email).toBe(user.email);
    });

    it('acerto zera o contador', async () => {
      const { client, user, password } = await createLoggedUser(ctx);
      for (let i = 0; i < 4; i += 1) await guessPassword(client, `${WRONG}-${i}`).expect(400);
      await guessEmail(client, password, 'email.novo.certo@exemplo.test').expect(200);
      // Com o contador zerado cabem outras quatro erradas sem perder a sessão.
      for (let i = 0; i < 4; i += 1) await guessPassword(client, `${WRONG}-${i}`).expect(400);
      await client.get('/me').expect(200);
      const changed = await guessPassword(client, password).expect(200);
      expect(sessionResponseSchema.parse(changed.body).user.id).toBe(user.id);
      expect(await audits('me.password_check_locked', user.id)).toHaveLength(0);
    });

    it('tentativas em paralelo não rendem palpites além do limite', async () => {
      const { client, user, password } = await createLoggedUser(ctx);
      const burst = await Promise.all(
        Array.from({ length: 12 }, (_item, index) => guessPassword(client, `${WRONG}-${index}`)),
      );
      const statuses = burst.map((response) => response.status);
      // Só as cinco primeiras chegaram a ser conferidas; as demais nem tocaram na senha.
      expect(statuses.filter((status) => status === 400)).toHaveLength(4);
      expect(statuses.filter((status) => status === 401).length).toBeGreaterThanOrEqual(1);
      expect(statuses.every((status) => [400, 401, 429].includes(status))).toBe(true);
      expect(await audits('me.password_check_failed', user.id)).toHaveLength(5);
      expect(await audits('me.password_check_locked', user.id)).toHaveLength(1);
      await client.get('/me').expect(401);
      await loginAs(ctx, { email: user.email, password });
    });

    it('a janela desliza: passado o prazo, as tentativas voltam a ser conferidas', async () => {
      const original = { ...CURRENT_PASSWORD_GUARD };
      Object.assign(CURRENT_PASSWORD_GUARD, { maxAttempts: 2, windowSeconds: 1 });
      try {
        const { user, password } = await createUser(ctx);
        const credentials = { email: user.email, password };
        const first = await loginAs(ctx, credentials);
        await guessPassword(first, `${WRONG}-1`).expect(400);
        await guessPassword(first, `${WRONG}-2`).expect(401);

        const second = await loginAs(ctx, credentials);
        await guessPassword(second, password).expect(429);
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        await guessPassword(second, password).expect(200);
      } finally {
        Object.assign(CURRENT_PASSWORD_GUARD, original);
      }
    });
  });
});
