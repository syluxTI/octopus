import { useEffect } from 'react';

/**
 * O rascunho de Publicar vive só na memória da página (draft-store.ts): trocar de aba dentro do Octopus não perde
 * nada, mas recarregar, fechar ou sair para outro site perde os vídeos enviados e o texto. Enquanto houver trabalho
 * no rascunho, o navegador pede confirmação antes de sair.
 *
 * Este arquivo não importa o rascunho de propósito: a casca do sistema usa o gancho sem carregar o código da tela
 * Publicar; é o rascunho que se apresenta aqui quando a tela é aberta pela primeira vez.
 */
let probe: (() => boolean) | null = null;

/** O rascunho informa como saber se há trabalho pendente (null desfaz). */
export function setPendingDraftProbe(next: (() => boolean) | null): void {
  probe = next;
}

/** Há trabalho no rascunho que se perderia ao sair da página? */
export function hasPendingDraft(): boolean {
  return probe?.() ?? false;
}

let discarder: (() => void) | null = null;

/** O rascunho informa como ser descartado (null desfaz). Registrado do mesmo jeito que a sonda acima. */
export function setDraftDiscarder(next: (() => void) | null): void {
  discarder = next;
}

/**
 * A sessão terminou (Sair ou 401): o rascunho deixa de existir e os envios em andamento são interrompidos, para
 * que nada de uma pessoa continue na memória, ou subindo, quando outra entrar neste navegador. Sem a tela
 * Publicar carregada não há rascunho e nada acontece.
 */
export function discardDraft(): void {
  discarder?.();
}

/** Pede a confirmação do navegador ao recarregar, fechar ou sair do site com um rascunho em andamento. */
export function useDraftUnloadGuard(): void {
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!hasPendingDraft()) return;
      event.preventDefault();
      // Navegadores antigos só mostram a confirmação com returnValue preenchido; o texto é o do próprio navegador.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);
}
