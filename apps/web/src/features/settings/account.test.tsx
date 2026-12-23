import { CSRF_HEADER, PHOTO_MAX_BYTES } from '@octopus/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountFixture, CSRF, sessionFixture } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';

const setupUser = (options: Parameters<typeof userEvent.setup>[0] = {}) => userEvent.setup({ pointerEventsCheck: 0, ...options });

const account = accountFixture({ role: 'CLIENT', name: 'Rafael Monteiro', email: 'rafael@exemplo.com.br' });
const accountCard = () => screen.getByRole('region', { name: 'Minha conta' });
const passwordCard = () => screen.getByRole('region', { name: 'Senha' });

/** Abre /configuracoes como CLIENT, com GET /me respondendo `account`. */
async function openSettings(overrides = account) {
  server.use(http.get(`*${API}/me`, () => HttpResponse.json(overrides)));
  const app = renderApp({ route: '/configuracoes', session: 'CLIENT' });
  await screen.findByRole('heading', { level: 2, name: 'Minha conta' });
  // "Último acesso" só aparece depois que GET /me respondeu.
  await within(accountCard()).findByText('Último acesso');
  return app;
}

/** Captura o corpo e os cabeçalhos de PATCH /me e responde com `reply`. */
function onPatch(reply: (body: Record<string, unknown>) => Response) {
  const calls: { body: Record<string, unknown>; csrf: string | null }[] = [];
  server.use(
    http.patch(`*${API}/me`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ body, csrf: request.headers.get(CSRF_HEADER) });
      return reply(body);
    }),
  );
  return calls;
}

afterEach(() => vi.restoreAllMocks());

describe('Configurações — Minha conta', () => {
  it('abre preenchida com os dados da conta; CLIENT não vê as seções de administração', async () => {
    await openSettings();
    expect(screen.getByRole('heading', { level: 1, name: 'Configurações' })).toBeInTheDocument();
    const card = within(accountCard());
    expect(card.getByLabelText(/^Nome/)).toHaveValue('Rafael Monteiro');
    expect(card.getByLabelText(/^E-mail/)).toHaveValue('rafael@exemplo.com.br');
    expect(card.getByText('Cliente')).toBeInTheDocument();
    expect(card.getByText('ClickLab')).toBeInTheDocument();
    expect(card.queryByLabelText(/Senha atual/)).not.toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled();
    expect(screen.queryByRole('navigation', { name: 'Seções das configurações' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Usuários' })).not.toBeInTheDocument();
  });

  it('primeiro acesso registrado aparece como tal', async () => {
    await openSettings({ ...account, lastLoginAt: null });
    expect(within(accountCard()).getByText('Este é o primeiro')).toBeInTheDocument();
  });

  it('salva só o que mudou e atualiza o cabeçalho', async () => {
    const user = setupUser();
    const calls = onPatch((body) => HttpResponse.json({ ...account, ...body }));
    await openSettings();
    const card = within(accountCard());
    const name = card.getByLabelText(/^Nome/);
    await user.clear(name);
    await user.type(name, 'Rafael M. Monteiro');
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await screen.findByText('Conta atualizada')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { name: 'Rafael M. Monteiro' }, csrf: CSRF }]);
    expect(await screen.findByRole('button', { name: 'Perfil de Rafael M. Monteiro' })).toBeInTheDocument();
    await waitFor(() => expect(card.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled());
  });

  it('valida nome e e-mail com os schemas do contrato', async () => {
    const user = setupUser();
    const calls = onPatch(() => HttpResponse.json(account));
    await openSettings();
    const card = within(accountCard());
    await user.clear(card.getByLabelText(/^Nome/));
    await user.type(card.getByLabelText(/^Nome/), 'R');
    await user.clear(card.getByLabelText(/^E-mail/));
    await user.type(card.getByLabelText(/^E-mail/), 'rafael@');
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await card.findByText('Informe o nome')).toBeInTheDocument();
    expect(card.getByText('E-mail inválido')).toBeInTheDocument();
    expect(card.getByLabelText(/^Nome/)).toHaveAttribute('aria-invalid', 'true');
    expect(calls).toHaveLength(0);
  });

  it('trocar o e-mail pede a senha atual e envia os dois', async () => {
    const user = setupUser();
    const calls = onPatch((body) => HttpResponse.json({ ...account, email: String(body['email']) }));
    await openSettings();
    const card = within(accountCard());
    const email = card.getByLabelText(/^E-mail/);
    await user.clear(email);
    await user.type(email, 'Rafael.Novo@Exemplo.com.br');
    const currentPassword = await card.findByLabelText(/Senha atual/);
    expect(currentPassword).toHaveAccessibleDescription('Necessária para confirmar a troca de e-mail.');

    // sem a senha não envia
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await card.findByText('Informe a senha atual para trocar o e-mail')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    await user.type(currentPassword, 'Octopus#Local2026!');
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await screen.findByText('Conta atualizada')).toBeInTheDocument();
    expect(calls[0]?.body).toEqual({ email: 'rafael.novo@exemplo.com.br', currentPassword: 'Octopus#Local2026!' });
    // salvo: o campo da senha some de novo
    await waitFor(() => expect(card.queryByLabelText(/Senha atual/)).not.toBeInTheDocument());
    expect(card.getByLabelText(/^E-mail/)).toHaveValue('rafael.novo@exemplo.com.br');
  });

  it('EMAIL_IN_USE aparece no campo de e-mail', async () => {
    const user = setupUser();
    onPatch(() => apiError(409, 'EMAIL_IN_USE', 'Este e-mail já está em uso.'));
    await openSettings();
    const card = within(accountCard());
    await user.clear(card.getByLabelText(/^E-mail/));
    await user.type(card.getByLabelText(/^E-mail/), 'marina@exemplo.com.br');
    await user.type(await card.findByLabelText(/Senha atual/), 'Octopus#Local2026!');
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await card.findByText('Este e-mail já está em uso.')).toBeInTheDocument();
    expect(card.getByLabelText(/^E-mail/)).toHaveAttribute('aria-invalid', 'true');
    expect(card.getByLabelText(/^E-mail/)).toHaveFocus();
    expect(screen.queryByText('Conta atualizada')).not.toBeInTheDocument();
  });

  it('CURRENT_PASSWORD_INVALID aparece no campo da senha atual', async () => {
    const user = setupUser();
    onPatch(() => apiError(400, 'CURRENT_PASSWORD_INVALID', 'A senha atual não confere.'));
    await openSettings();
    const card = within(accountCard());
    await user.clear(card.getByLabelText(/^E-mail/));
    await user.type(card.getByLabelText(/^E-mail/), 'novo@exemplo.com.br');
    await user.type(await card.findByLabelText(/Senha atual/), 'errada');
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await card.findByText('A senha atual não confere.')).toBeInTheDocument();
    expect(card.getByLabelText(/Senha atual/)).toHaveAttribute('aria-invalid', 'true');
  });

  it('VALIDATION_ERROR da API vai para o campo indicado; outros erros viram aviso geral', async () => {
    const user = setupUser();
    let calls = 0;
    onPatch(() => {
      calls += 1;
      return calls === 1
        ? apiError(422, 'VALIDATION_ERROR', 'Confira os campos.', { details: [{ path: 'name', message: 'Nome não permitido' }] })
        : apiError(500, 'INTERNAL_ERROR', 'Erro interno. Tente de novo.');
    });
    await openSettings();
    const card = within(accountCard());
    await user.type(card.getByLabelText(/^Nome/), ' Jr');
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await card.findByText('Nome não permitido')).toBeInTheDocument();
    expect(card.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(card.getByRole('button', { name: 'Salvar alterações' }));
    expect(await card.findByRole('alert')).toHaveTextContent('Erro interno. Tente de novo.');
  });

  it('Desfazer volta aos dados salvos', async () => {
    const user = setupUser();
    await openSettings();
    const card = within(accountCard());
    await user.type(card.getByLabelText(/^Nome/), ' editado');
    await user.click(card.getByRole('button', { name: 'Desfazer' }));
    expect(card.getByLabelText(/^Nome/)).toHaveValue('Rafael Monteiro');
    expect(card.queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled();
  });
});

describe('Configurações — foto de perfil', () => {
  const png = (size = 8) => new File([new Uint8Array(size)], 'rosto.png', { type: 'image/png' });
  const fileInput = () => screen.getByLabelText('Foto de perfil: escolher arquivo');

  it('envia a foto escolhida (PUT multipart, campo "file") e mostra a nova foto', async () => {
    const user = setupUser();
    const appended = vi.spyOn(FormData.prototype, 'append');
    let request: { contentType: string | null; csrf: string | null } | null = null;
    server.use(
      http.put(`*${API}/me/photo`, ({ request: received }) => {
        request = { contentType: received.headers.get('content-type'), csrf: received.headers.get(CSRF_HEADER) };
        return HttpResponse.json({ ...account, photoUrl: `/api/v1/users/${account.id}/photo?v=2` });
      }),
    );
    await openSettings();
    const file = png();
    await user.upload(fileInput(), file);
    const card = within(accountCard());
    expect(card.getByText('Prévia: rosto.png (8 B)')).toBeInTheDocument();
    await user.click(card.getByRole('button', { name: 'Enviar foto' }));
    expect(await screen.findByText('Foto atualizada')).toBeInTheDocument();
    expect(appended).toHaveBeenCalledWith('file', file);
    expect(request!.contentType).toMatch(/^multipart\/form-data/);
    expect(request!.csrf).toBe(CSRF);
    await waitFor(() => expect(accountCard().querySelector('img')).toHaveAttribute('src', `/api/v1/users/${account.id}/photo?v=2`));
    // o cabeçalho passa a mostrar a foto
    expect(screen.getByRole('button', { name: 'Perfil de Rafael Monteiro' }).querySelector('img')).toHaveAttribute(
      'src',
      `/api/v1/users/${account.id}/photo?v=2`,
    );
    expect(card.getByRole('button', { name: 'Trocar foto' })).toBeInTheDocument();
  });

  it.each([
    ['FILE_TOO_LARGE', 413, 'A foto passa de 2 MB.'],
    ['FILE_TYPE_NOT_ALLOWED', 415, 'Envie uma imagem JPEG, PNG ou WebP.'],
  ])('%s da API aparece junto da foto e a prévia fica para nova tentativa', async (code, status, message) => {
    const user = setupUser();
    server.use(http.put(`*${API}/me/photo`, () => apiError(status, code, message)));
    await openSettings();
    await user.upload(fileInput(), png());
    const card = within(accountCard());
    await user.click(card.getByRole('button', { name: 'Enviar foto' }));
    expect(await card.findByText(message)).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Enviar foto' })).toBeEnabled();
    expect(screen.queryByText('Foto atualizada')).not.toBeInTheDocument();
  });

  it('recusa no navegador o que o contrato não aceita, sem chamar a API', async () => {
    const user = setupUser({ applyAccept: false });
    let calls = 0;
    server.use(
      http.put(`*${API}/me/photo`, () => {
        calls += 1;
        return HttpResponse.json(account);
      }),
    );
    await openSettings();
    await user.upload(fileInput(), new File(['x'], 'doc.pdf', { type: 'application/pdf' }));
    expect(within(accountCard()).getByText('Formato não aceito. Use JPEG, PNG ou WebP.')).toBeInTheDocument();
    await user.upload(fileInput(), png(PHOTO_MAX_BYTES + 1));
    expect(within(accountCard()).getByText(/O limite é 2 MB\./)).toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it('remove a foto salva', async () => {
    const user = setupUser();
    let csrf: string | null = null;
    server.use(
      http.delete(`*${API}/me/photo`, ({ request }) => {
        csrf = request.headers.get(CSRF_HEADER);
        return HttpResponse.json({ ...account, photoUrl: null });
      }),
    );
    const withPhoto = { ...account, photoUrl: `/api/v1/users/${account.id}/photo?v=1` };
    await openSettings(withPhoto);
    const card = within(accountCard());
    await waitFor(() => expect(accountCard().querySelector('img')).toHaveAttribute('src', withPhoto.photoUrl));
    await user.click(card.getByRole('button', { name: 'Remover' }));
    expect(await screen.findByText('Foto removida')).toBeInTheDocument();
    expect(csrf).toBe(CSRF);
    await waitFor(() => expect(accountCard().querySelector('img')).toBeNull());
    expect(card.getByRole('button', { name: 'Escolher foto' })).toBeInTheDocument();
    expect(card.queryByRole('button', { name: 'Remover' })).not.toBeInTheDocument();
  });
});

describe('Configurações — Senha', () => {
  const CURRENT = 'Octopus#Local2026!';
  const NEXT = 'Octopus#Local2026!x';

  async function fill(user: ReturnType<typeof setupUser>, current: string, next: string, confirm = next) {
    const card = within(passwordCard());
    await user.type(card.getByLabelText(/^Senha atual/), current);
    await user.type(card.getByLabelText(/^Nova senha/), next);
    await user.type(card.getByLabelText(/Repita a nova senha/), confirm);
    await user.click(card.getByRole('button', { name: 'Trocar senha' }));
  }

  it('valida com o schema do contrato', async () => {
    const user = setupUser();
    await openSettings();
    const card = within(passwordCard());
    await user.click(card.getByRole('button', { name: 'Trocar senha' }));
    expect(await card.findByText('Informe a senha')).toBeInTheDocument();
    expect(card.getByText('A senha precisa ter pelo menos 10 caracteres')).toBeInTheDocument();
    await fill(user, CURRENT, 'curta', 'curta');
    expect(card.getByText('A senha precisa ter pelo menos 10 caracteres')).toBeInTheDocument();
  });

  it('troca a senha, guarda o novo CSRF e limpa o formulário', async () => {
    const user = setupUser();
    let body: unknown;
    server.use(
      http.post(`*${API}/me/password`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...sessionFixture('CLIENT'), csrfToken: 'csrf-depois-da-troca' });
      }),
      http.patch(`*${API}/me`, ({ request }) =>
        request.headers.get(CSRF_HEADER) === 'csrf-depois-da-troca'
          ? HttpResponse.json({ ...account, name: 'Rafael Monteiro Jr' })
          : apiError(403, 'CSRF_INVALID', 'Token inválido.'),
      ),
    );
    await openSettings();
    await fill(user, CURRENT, NEXT);
    expect(await screen.findByText('Senha alterada')).toBeInTheDocument();
    expect(screen.getByText('As outras sessões foram encerradas.')).toBeInTheDocument();
    expect(body).toEqual({ currentPassword: CURRENT, newPassword: NEXT });
    const card = within(passwordCard());
    await waitFor(() => expect(card.getByLabelText(/^Senha atual/)).toHaveValue(''));
    expect(card.getByLabelText(/^Nova senha/)).toHaveValue('');
    // a sessão continua valendo, agora com o CSRF novo
    await user.type(within(accountCard()).getByLabelText(/^Nome/), ' Jr');
    await user.click(within(accountCard()).getByRole('button', { name: 'Salvar alterações' }));
    expect(await screen.findByText('Conta atualizada')).toBeInTheDocument();
  });

  it('CURRENT_PASSWORD_INVALID e WEAK_PASSWORD vão para os campos certos', async () => {
    const user = setupUser();
    let calls = 0;
    server.use(
      http.post(`*${API}/me/password`, () => {
        calls += 1;
        return calls === 1
          ? apiError(400, 'CURRENT_PASSWORD_INVALID', 'A senha atual não confere.')
          : apiError(422, 'WEAK_PASSWORD', 'Senha muito comum. Escolha outra.');
      }),
    );
    await openSettings();
    await fill(user, 'errada', NEXT);
    const card = within(passwordCard());
    expect(await card.findByText('A senha atual não confere.')).toBeInTheDocument();
    expect(card.getByLabelText(/^Senha atual/)).toHaveAttribute('aria-invalid', 'true');
    await user.click(card.getByRole('button', { name: 'Trocar senha' }));
    expect(await card.findByText('Senha muito comum. Escolha outra.')).toBeInTheDocument();
    expect(card.getByLabelText(/^Nova senha/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Senha alterada')).not.toBeInTheDocument();
  });
});
