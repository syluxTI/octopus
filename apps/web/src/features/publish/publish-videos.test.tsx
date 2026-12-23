import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupUser } from '@/features/connections/test-support';
import { apiError } from '@/test/server';
import { mediaFixture, mediaId, videoFile } from './fixtures';
import { fileInput, missingItems, openPublish, setupPublishTests, step, videoTile } from './test-support';
import { videoProbe } from './video-probe';

setupPublishTests();

/** Espera o campo de arquivos ficar liberado (depende de GET /config) e entrega os arquivos. */
async function choose(user: ReturnType<typeof setupUser>, ...files: File[]): Promise<void> {
  await waitFor(() => expect(fileInput()).toBeEnabled());
  await user.upload(fileInput(), files);
}

const tileWith = (name: string, status: string) =>
  waitFor(() => {
    const tile = videoTile(name);
    expect(tile).toHaveAttribute('data-status', status);
    return tile;
  });

describe('Publicar — passo 1: vídeos', () => {
  it('envia o vídeo em partes e mostra a prévia vertical, a duração e a miniatura quando o servidor aprova', async () => {
    const user = setupUser();
    const { state } = await openPublish();

    await choose(user, videoFile('lancamento.mp4', 10));

    const tile = await tileWith('lancamento.mp4', 'ready');
    const [upload] = state.uploads;
    expect(upload?.request).toEqual({ fileName: 'lancamento.mp4', sizeBytes: 10, mimeType: 'video/mp4' });
    expect(state.partCalls.map((call) => call.bytes.byteLength).sort()).toEqual([2, 4, 4]);
    expect(upload?.completeCalls).toBe(1);
    const preview = within(tile).getByLabelText('Prévia de lancamento.mp4');
    expect(preview.tagName).toBe('VIDEO');
    expect(preview).toHaveAttribute('src', `/api/v1/media/${upload?.id ?? ''}/content`);
    expect(preview).toHaveAttribute('poster', `/api/v1/media/${upload?.id ?? ''}/thumbnail?v=1`);
    expect(tile).toHaveTextContent('0:42');
    expect(tile).toHaveTextContent('1080 × 1920');
    expect(within(step('Vídeos')).getByText('1 de 20 vídeos no lote')).toBeInTheDocument();
  });

  it('mostra o progresso do envio e cancela no servidor quando a pessoa desiste', async () => {
    const user = setupUser();
    const { state } = await openPublish({ partSize: 2, partDelayMs: 250 });

    await choose(user, videoFile('lancamento.mp4', 10));

    const bar = await within(step('Vídeos')).findByRole('progressbar', { name: 'Envio de lancamento.mp4' });
    expect(bar).toBeInTheDocument();
    expect(missingItems()).toContain('Aguarde o envio de “lancamento.mp4” terminar.');
    await waitFor(() => expect(state.uploads).toHaveLength(1));

    await user.click(within(step('Vídeos')).getByRole('button', { name: 'Cancelar o envio de lancamento.mp4' }));

    expect(within(step('Vídeos')).queryByRole('list', { name: 'Vídeos do lote' })).not.toBeInTheDocument();
    await waitFor(() => expect(state.uploads[0]?.cancelled).toBe(true));
    // Dá tempo de qualquer parte em andamento terminar: a conclusão nunca é chamada.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(state.uploads[0]?.completeCalls).toBe(0);
  });

  it('recusa no navegador o arquivo acima do limite e o que não é vídeo, sem enviar nada', async () => {
    const user = setupUser();
    const { state } = await openPublish({ config: { mediaMaxBytes: 8 } });

    await choose(user, videoFile('grande.mp4', 10));
    const tile = await tileWith('grande.mp4', 'rejected');
    expect(tile).toHaveTextContent('O vídeo tem 10 B. O tamanho máximo é 8 B.');

    // Soltar na área não passa pelo filtro do seletor de arquivos.
    const dropzone = within(step('Vídeos')).getByRole('group', { name: 'Adicionar mais vídeos' });
    fireEvent.drop(dropzone, { dataTransfer: { files: [new File(['x'], 'foto.png', { type: 'image/png' })], types: ['Files'] } });
    expect(await tileWith('foto.png', 'rejected')).toHaveTextContent('Este arquivo não é um vídeo MP4 ou MOV.');

    expect(state.uploads).toHaveLength(0);
    expect(missingItems()).toContain('Remova os 2 vídeos recusados.');

    await user.click(within(tile).getByRole('button', { name: 'Remover grande.mp4' }));
    expect(missingItems()).toContain('Remova o vídeo recusado “foto.png”.');
  });

  it('avisa na hora quando o vídeo claramente não é vertical; quem decide é o servidor, e a recusa vem com o motivo', async () => {
    const user = setupUser();
    const reason = 'O vídeo precisa ser vertical (9:16). Este tem 1920 × 1080.';
    vi.mocked(videoProbe.read).mockResolvedValue({ width: 1920, height: 1080 });
    const { state } = await openPublish({ onComplete: () => apiError(422, 'MEDIA_NOT_VERTICAL', reason) });

    await choose(user, videoFile('deitado.mp4', 10));

    const waiting = await tileWith('deitado.mp4', 'confirm');
    expect(waiting).toHaveTextContent('Este vídeo parece não ser vertical (1920 × 1080).');
    expect(state.uploads).toHaveLength(0);

    await user.click(within(waiting).getByRole('button', { name: 'Enviar deitado.mp4 mesmo assim' }));

    const rejected = await tileWith('deitado.mp4', 'rejected');
    expect(rejected).toHaveTextContent(reason);
    expect(rejected).toHaveTextContent('Vídeo recusado');
    expect(state.uploads[0]?.completeCalls).toBe(1);

    await user.click(within(rejected).getByRole('button', { name: 'Remover deitado.mp4' }));
    expect(within(step('Vídeos')).queryByRole('list', { name: 'Vídeos do lote' })).not.toBeInTheDocument();
  });

  it('envio que falha pode ser tentado de novo', async () => {
    const user = setupUser();
    let broken = true;
    const { state } = await openPublish({
      onPart: () => (broken ? apiError(500, 'INTERNAL_ERROR', 'Erro interno ao receber a parte.') : undefined),
    });

    await choose(user, videoFile('lancamento.mp4', 10));

    const failed = await tileWith('lancamento.mp4', 'failed');
    expect(failed).toHaveTextContent('Erro interno ao receber a parte.');
    expect(missingItems()).toContain('O envio de “lancamento.mp4” falhou: tente de novo ou remova o vídeo.');

    broken = false;
    await user.click(within(failed).getByRole('button', { name: 'Tentar de novo o envio de lancamento.mp4' }));

    await tileWith('lancamento.mp4', 'ready');
    expect(state.uploads).toHaveLength(2);
    // O envio abandonado não fica aberto no servidor: a nova tentativa apaga o anterior.
    await waitFor(() => expect(state.uploads[0]?.cancelled).toBe(true));
    expect(state.uploads[1]?.cancelled).toBe(false);
  });

  it('falha do servidor ao conferir o vídeo (FAILED) não aparece como recusa: dá para tentar de novo', async () => {
    const user = setupUser();
    let broken = true;
    const { state } = await openPublish({
      onComplete: (upload) => {
        if (!broken) return undefined;
        // A conclusão não respondeu e, ao perguntar, o servidor diz que não conseguiu processar o vídeo.
        state.assets.set(upload.id, mediaFixture({ id: upload.id, status: 'FAILED' }));
        return apiError(503, 'SERVICE_UNAVAILABLE', 'Tempo esgotado.');
      },
    });

    await choose(user, videoFile('lancamento.mp4', 10));

    const failed = await tileWith('lancamento.mp4', 'failed');
    expect(failed).toHaveTextContent('O envio falhou');
    expect(failed).toHaveTextContent('O servidor não conseguiu conferir este vídeo. Tente enviar de novo.');
    expect(failed).not.toHaveTextContent('Vídeo recusado');
    expect(missingItems()).toContain('O envio de “lancamento.mp4” falhou: tente de novo ou remova o vídeo.');

    broken = false;
    await user.click(within(failed).getByRole('button', { name: 'Tentar de novo o envio de lancamento.mp4' }));

    await tileWith('lancamento.mp4', 'ready');
    expect(state.uploads).toHaveLength(2);
  });

  it('arquivo solto fora da área de envio não faz o navegador abrir o arquivo no lugar do Octopus', async () => {
    const { app, state } = await openPublish();
    const dropped = () => ({ dataTransfer: { files: [videoFile('solto.mp4', 10)], types: ['Files'], dropEffect: 'copy' } });
    const outside = screen.getByRole('heading', { level: 1, name: 'Publicar' });

    // `fireEvent` devolve false quando o evento foi cancelado: o navegador não segue o padrão (abrir o arquivo).
    const over = dropped();
    expect(fireEvent.dragOver(outside, over)).toBe(false);
    expect(over.dataTransfer.dropEffect).toBe('none');
    expect(fireEvent.drop(outside, dropped())).toBe(false);
    expect(fireEvent.drop(document.body, dropped())).toBe(false);
    // Nada entra no lote por ter sido solto fora da área.
    expect(within(step('Vídeos')).queryByRole('list', { name: 'Vídeos do lote' })).not.toBeInTheDocument();
    expect(state.uploads).toHaveLength(0);

    // Arrastar texto (para um campo, por exemplo) continua como no navegador.
    expect(fireEvent.dragOver(outside, { dataTransfer: { files: [], types: ['text/plain'] } })).toBe(true);

    // Na área de envio o arquivo continua entrando, e o cursor não é o de "proibido".
    await waitFor(() => expect(fileInput()).toBeEnabled());
    const dropzone = within(step('Vídeos')).getByRole('group', { name: 'Arraste os vídeos para cá' });
    const accepted = dropped();
    expect(fireEvent.dragOver(dropzone, accepted)).toBe(false);
    expect(accepted.dataTransfer.dropEffect).toBe('copy');
    fireEvent.drop(dropzone, dropped());
    await tileWith('solto.mp4', 'ready');

    // Fora da tela Publicar, nada é interceptado.
    await act(() => app.router.navigate('/conexoes'));
    await screen.findByRole('heading', { level: 1, name: 'Conexões' }, { timeout: 4000 });
    expect(fireEvent.drop(document.body, dropped())).toBe(true);
  });

  it('escolhe vídeos já enviados antes, sem subir de novo', async () => {
    const user = setupUser();
    const { state } = await openPublish({
      library: [mediaFixture(), mediaFixture({ id: mediaId(2), originalName: 'bastidores.mp4', durationMs: 95_000 })],
    });

    await user.click(within(step('Vídeos')).getByRole('button', { name: 'Vídeos já enviados' }));
    const dialog = await screen.findByRole('dialog', { name: 'Vídeos já enviados' });
    const list = await within(dialog).findByRole('list', { name: 'Vídeos disponíveis' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);

    await user.click(within(list).getByRole('button', { name: /bastidores\.mp4/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar 1 vídeo' }));

    const tile = await tileWith('bastidores.mp4', 'ready');
    expect(tile).toHaveTextContent('1:35');
    expect(screen.queryByRole('dialog', { name: 'Vídeos já enviados' })).not.toBeInTheDocument();
    expect(state.uploads).toHaveLength(0);
  });

  it('vídeo com o arquivo removido para liberar espaço (P6) aparece na lista, mas não pode ser escolhido', async () => {
    const user = setupUser();
    await openPublish({
      library: [
        mediaFixture({ originalName: 'antigo.mp4', purgedAt: '2026-11-30T03:00:00.000Z' }),
        mediaFixture({ id: mediaId(2), originalName: 'bastidores.mp4' }),
      ],
    });

    await user.click(within(step('Vídeos')).getByRole('button', { name: 'Vídeos já enviados' }));
    const dialog = await screen.findByRole('dialog', { name: 'Vídeos já enviados' });
    const list = await within(dialog).findByRole('list', { name: 'Vídeos disponíveis' });

    const purged = within(list).getByRole('button', { name: /antigo\.mp4/ });
    expect(purged).toBeDisabled();
    expect(purged).toHaveTextContent('Arquivo removido para liberar espaço: envie o vídeo de novo');
    expect(within(list).getByRole('button', { name: /bastidores\.mp4/ })).toBeEnabled();

    await user.click(purged);
    expect(within(dialog).getByRole('button', { name: 'Adicionar ao lote' })).toBeDisabled();
  });
});
