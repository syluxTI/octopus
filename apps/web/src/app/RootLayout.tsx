import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router';
import { clearSession } from '@/features/auth/session';
import { UNAUTHORIZED_EVENT } from '@/lib/api';
import { isPublicPath, loginPathWithNext, PATHS } from './paths';

/**
 * Raiz de todas as rotas. Trata o 401 global: qualquer rota autenticada que responda "sem sessão" limpa os
 * dados locais e leva ao login, guardando a tela em que a pessoa estava.
 */
export function RootLayout() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const onUnauthorized = () => {
      clearSession(client);
      // As páginas públicas (Privacidade, Termos, Exclusão de dados) nunca levam ao login.
      if (location.pathname === PATHS.login || isPublicPath(location.pathname)) return;
      void navigate(loginPathWithNext(location.pathname, location.search), { replace: true });
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [client, navigate, location.pathname, location.search]);

  return (
    <>
      <Outlet />
      <ScrollRestoration />
    </>
  );
}
