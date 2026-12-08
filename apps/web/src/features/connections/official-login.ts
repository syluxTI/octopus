import { useCallback, useEffect, useState } from 'react';

/**
 * Saída do navegador para outro site. Fica num objeto para os testes poderem espioná-la: o jsdom não deixa
 * redefinir `window.location.assign`.
 */
export const externalNavigation = {
  assign(url: string): void {
    window.location.assign(url);
  },
};

/**
 * Leva o navegador ao login oficial da rede (RF-19). O endereço vem da API (`authorizeUrl`); por segurança só
 * seguimos endereços http(s) — nunca `javascript:` ou outro esquema. Devolve false quando o endereço é recusado.
 */
export function goToOfficialLogin(authorizeUrl: string): boolean {
  let target: URL;
  try {
    target = new URL(authorizeUrl, window.location.origin);
  } catch {
    return false;
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
  externalNavigation.assign(authorizeUrl);
  return true;
}

export const INVALID_LOGIN_ADDRESS_MESSAGE = 'O servidor devolveu um endereço de login inválido. Tente de novo.';

/** Ajustes da espera pela saída. Os testes reduzem o tempo; a tela não altera. */
export const officialLoginSettings = {
  /** Quanto esperar o navegador sair antes de concluir que a saída foi cancelada. */
  leaveGraceMs: 3000,
};

/**
 * "Saindo para o login oficial": enquanto o navegador vai para a rede, o botão fica em espera e não aceita outro
 * clique. A espera termina sozinha quando a pessoa continua (ou volta a estar) nesta página:
 *  - a página foi restaurada pelo navegador ao voltar do login da rede (`pageshow`);
 *  - a saída foi cancelada — com um rascunho em Publicar o navegador pergunta "sair do site?" — e a página segue
 *    visível depois de um tempo curto.
 * Devolve `[saindo, marcarSaída]`.
 */
export function useLeavingForLogin(): [boolean, () => void] {
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!leaving) return;
    const stay = (): void => setLeaving(false);
    const stayIfVisible = (): void => {
      if (document.visibilityState === 'visible') stay();
    };
    // Passado o prazo com a página escondida (outra aba em primeiro plano), a conferência fica para quando ela voltar.
    const timer = window.setTimeout(() => {
      stayIfVisible();
      document.addEventListener('visibilitychange', stayIfVisible);
    }, officialLoginSettings.leaveGraceMs);
    window.addEventListener('pageshow', stay);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', stay);
      document.removeEventListener('visibilitychange', stayIfVisible);
    };
  }, [leaving]);

  return [leaving, useCallback(() => setLeaving(true), [])];
}
