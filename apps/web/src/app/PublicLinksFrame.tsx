import { Outlet } from 'react-router';
import { LegalLinks } from '@/features/legal/components/LegalLinks';

/**
 * Moldura das telas públicas fora da casca (login): a tela ocupa a altura toda e, sobre a base dela, fica o rodapé
 * discreto com Política de Privacidade, Termos de Uso e Exclusão de dados — links que as plataformas exigem visíveis.
 */
export function PublicLinksFrame() {
  return (
    <div className="relative">
      <Outlet />
      <footer className="absolute inset-x-0 bottom-0 px-page pb-3">
        <LegalLinks />
      </footer>
    </div>
  );
}
