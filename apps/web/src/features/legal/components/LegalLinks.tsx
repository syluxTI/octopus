import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { cn } from '@/design-system';

const LEGAL_LINKS = [
  { to: PATHS.privacy, label: 'Política de Privacidade' },
  { to: PATHS.terms, label: 'Termos de Uso' },
  { to: PATHS.dataDeletion, label: 'Exclusão de dados' },
] as const;

/** Os três links públicos exigidos pelas plataformas, em linha discreta (rodapé do login e das páginas legais). */
export function LegalLinks({ className }: { className?: string }) {
  return (
    <nav aria-label="Privacidade e termos" className={className}>
      <ul className="micro-meta flex list-none flex-wrap items-center justify-center gap-x-4 gap-y-1 text-fg-muted">
        {LEGAL_LINKS.map((link) => (
          <li key={link.to}>
            <Link
              to={link.to}
              className={cn(
                'touch-target inline-flex items-center rounded-pill underline-offset-2 transition-colors duration-(--duration-fast)',
                'hover:text-fg hover:underline',
              )}
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
