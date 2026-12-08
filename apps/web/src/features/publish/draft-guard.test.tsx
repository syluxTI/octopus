import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { hasPendingDraft, useDraftUnloadGuard } from './draft-guard';
import { getDraftStore, resetDraftStores, SPARE_TEXT } from './draft-store';
import { mediaFixture } from './fixtures';

/** Dispara o evento de saída da página e diz se o navegador pediria a confirmação. */
function leavingAsksConfirmation(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

afterEach(() => resetDraftStores());

describe('aviso antes de sair com um rascunho de Publicar em andamento', () => {
  it('sem rascunho, ou com rascunho vazio, sai sem perguntar', () => {
    renderHook(() => useDraftUnloadGuard());
    expect(hasPendingDraft()).toBe(false);
    expect(leavingAsksConfirmation()).toBe(false);

    // Marcar perfis ou mudar o horário não é trabalho que se perde.
    const store = getDraftStore('usuario:area');
    store.setSchedule({ mode: 'SCHEDULED' });
    expect(leavingAsksConfirmation()).toBe(false);
  });

  it('com texto escrito, pede confirmação; apagado o texto, deixa de pedir', () => {
    renderHook(() => useDraftUnloadGuard());
    const store = getDraftStore('usuario:area');
    store.setBaseText(SPARE_TEXT, 'Promoção de sábado');
    expect(leavingAsksConfirmation()).toBe(true);

    store.setBaseText(SPARE_TEXT, '   ');
    expect(leavingAsksConfirmation()).toBe(false);
  });

  it('com vídeo no lote, pede confirmação; depois de publicar (rascunho zerado), não pede', () => {
    renderHook(() => useDraftUnloadGuard());
    const store = getDraftStore('usuario:area');
    store.addAssets([mediaFixture()]);
    expect(hasPendingDraft()).toBe(true);
    expect(leavingAsksConfirmation()).toBe(true);

    store.reset();
    expect(leavingAsksConfirmation()).toBe(false);
  });

  it('fora da área autenticada (gancho desmontado) não pergunta nada', () => {
    const { unmount } = renderHook(() => useDraftUnloadGuard());
    getDraftStore('usuario:area').setBaseText(SPARE_TEXT, 'Texto que ficou para trás');
    unmount();
    expect(leavingAsksConfirmation()).toBe(false);
  });
});
