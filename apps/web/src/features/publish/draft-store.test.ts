import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { setCsrfToken } from '@/lib/api';
import { setSelectedWorkspaceId } from '@/lib/workspace';
import { CSRF, WS_OTHER } from '@/test/fixtures';
import { discardDraft, hasPendingDraft } from './draft-guard';
import { getDraftStore, SPARE_TEXT } from './draft-store';
import { mediaFixture, videoFile } from './fixtures';
import { mockPublishApi, setupPublishTests } from './test-support';

setupPublishTests();
beforeEach(() => setCsrfToken(CSRF));

const MAX_BYTES = 1024;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('rascunho de Publicar — publicação a caminho', () => {
  it('a trava vive no rascunho: só a primeira chamada começa a publicar, até o sucesso ou o erro', () => {
    const store = getDraftStore('usuario:area');
    store.addAssets([mediaFixture()]);
    expect(store.getState().publishing).toBe(false);

    expect(store.beginPublish()).toBe(true);
    expect(store.getState().publishing).toBe(true);
    // Quem pega o rascunho de novo (a tela, ao voltar para a aba) encontra a mesma trava.
    expect(getDraftStore('usuario:area').beginPublish()).toBe(false);

    // Erro: o rascunho continua como estava e volta a aceitar.
    store.endPublish();
    expect(store.getState().publishing).toBe(false);
    expect(store.getState().videos).toHaveLength(1);
    expect(store.beginPublish()).toBe(true);

    // Sucesso: rascunho zerado, trava solta.
    store.reset();
    expect(store.getState().publishing).toBe(false);
    expect(store.getState().videos).toHaveLength(0);
  });
});

describe('rascunho de Publicar — envios abandonados', () => {
  it('rascunho que deixa de valer (outra área): interrompe os envios e apaga no servidor os abertos, na área em que foram abertos', async () => {
    const state = mockPublishApi({ partSize: 2, partDelayMs: 150 });
    // ADMIN operando em outra área: o rascunho e o envio nascem lá.
    setSelectedWorkspaceId(WS_OTHER.id);
    const store = getDraftStore('admin:outra-area');
    store.addFiles([videoFile('lancamento.mp4', 10)], MAX_BYTES);
    await waitFor(() => expect(store.getState().videos[0]?.mediaId).not.toBeNull());

    // Ele volta para a própria área e abre Publicar: o rascunho anterior é descartado.
    setSelectedWorkspaceId(null);
    const fresh = getDraftStore('admin:propria-area');

    expect(fresh).not.toBe(store);
    await waitFor(() => expect(state.uploads[0]?.cancelled).toBe(true));
    expect(state.uploads[0]?.cancelWorkspace).toBe(WS_OTHER.id);
    // Nenhuma parte nova depois disso, e a conclusão nunca é chamada.
    const sent = state.partCalls.length;
    await pause(250);
    expect(state.partCalls).toHaveLength(sent);
    expect(state.uploads[0]?.completeCalls).toBe(0);
  });

  it('envio parado em falha também é apagado no servidor quando o rascunho é descartado', async () => {
    const state = mockPublishApi({ onPart: () => new Response(null, { status: 413 }) });
    const store = getDraftStore('usuario:area');
    store.addFiles([videoFile('lancamento.mp4', 10)], MAX_BYTES);
    await waitFor(() => expect(store.getState().videos[0]?.status).toBe('failed'));
    expect(state.uploads[0]?.cancelled).toBe(false);

    getDraftStore('usuario:outra-area');

    await waitFor(() => expect(state.uploads[0]?.cancelled).toBe(true));
  });
});

describe('rascunho de Publicar — fim da sessão', () => {
  it('descartar (Sair ou 401) interrompe os envios e esvazia o rascunho; sem sessão, não chama o servidor', async () => {
    const state = mockPublishApi({ partSize: 2, partDelayMs: 150 });
    const store = getDraftStore('usuario:area');
    store.setBaseText(SPARE_TEXT, 'Texto de quem estava usando o navegador');
    store.addFiles([videoFile('lancamento.mp4', 10)], MAX_BYTES);
    await waitFor(() => expect(state.partCalls.length).toBeGreaterThan(0));
    expect(hasPendingDraft()).toBe(true);

    // A sessão caiu (401): o CSRF já não existe quando a casca manda descartar.
    setCsrfToken(null);
    discardDraft();

    expect(hasPendingDraft()).toBe(false);
    const next = getDraftStore('usuario:area');
    expect(next).not.toBe(store);
    expect(next.getState().videos).toHaveLength(0);
    expect(next.getState().spareText.baseText).toBe('');
    // O envio parou onde estava: nenhuma parte nova, sem conclusão e sem pedido de apagar (não há sessão para isso).
    const sent = state.partCalls.length;
    await pause(250);
    expect(state.partCalls).toHaveLength(sent);
    expect(state.uploads[0]?.completeCalls).toBe(0);
    expect(state.uploads[0]?.cancelled).toBe(false);
    // O rascunho descartado não aceita mais nada.
    expect(store.beginPublish()).toBe(false);
  });

  it('com a sessão ainda válida (Sair), os envios abertos são apagados no servidor', async () => {
    const state = mockPublishApi({ partSize: 2, partDelayMs: 150 });
    const store = getDraftStore('usuario:area');
    store.addFiles([videoFile('lancamento.mp4', 10)], MAX_BYTES);
    await waitFor(() => expect(store.getState().videos[0]?.mediaId).not.toBeNull());

    discardDraft();

    await waitFor(() => expect(state.uploads[0]?.cancelled).toBe(true));
    expect(hasPendingDraft()).toBe(false);
  });
});

describe('rascunho de Publicar — opções do envio (P2)', () => {
  it('nascem desligadas, ficam no rascunho e voltam ao padrão depois de publicar', () => {
    const store = getDraftStore('usuario:area');
    expect(store.getState()).toMatchObject({ varyTextPerProfile: false, staggerMinutes: 0 });

    store.setPublishOptions({ varyTextPerProfile: true });
    store.setPublishOptions({ staggerMinutes: 10 });
    // Quem pega o rascunho de novo (a tela, ao voltar para a aba) encontra as mesmas escolhas.
    expect(getDraftStore('usuario:area').getState()).toMatchObject({ varyTextPerProfile: true, staggerMinutes: 10 });

    store.reset();
    expect(store.getState()).toMatchObject({ varyTextPerProfile: false, staggerMinutes: 0 });
  });

  it('o intervalo fica inteiro e dentro do teto do contrato; valor inválido não muda nada', () => {
    const store = getDraftStore('usuario:area');
    store.setPublishOptions({ staggerMinutes: 999 });
    expect(store.getState().staggerMinutes).toBe(120);
    store.setPublishOptions({ staggerMinutes: -5 });
    expect(store.getState().staggerMinutes).toBe(0);
    store.setPublishOptions({ staggerMinutes: 4.6 });
    expect(store.getState().staggerMinutes).toBe(5);
    const before = store.getState();
    store.setPublishOptions({ staggerMinutes: Number.NaN });
    expect(store.getState()).toBe(before);
  });
});
