import { ChartNoAxesColumn, Library, Link2, MessageCircle, Send, Settings } from 'lucide-react';
import { pluralize, type PillNavItem } from '@/design-system';
import { PATHS } from './paths';

/**
 * As abas do Octopus: as cinco do documento de requisitos e, depois da Biblioteca, Comentários (Onda 6). O selo de
 * comentários pendentes é acrescentado pela casca (AppShell), que conhece a contagem.
 */
export const MAIN_NAV: readonly PillNavItem[] = [
  { to: PATHS.dashboard, label: 'Dashboard', icon: <ChartNoAxesColumn /> },
  { to: PATHS.publish, label: 'Publicar', icon: <Send /> },
  { to: PATHS.connections, label: 'Conexões', icon: <Link2 /> },
  { to: PATHS.library, label: 'Biblioteca', icon: <Library /> },
  { to: PATHS.comments, label: 'Comentários', icon: <MessageCircle /> },
  { to: PATHS.settings, label: 'Configurações', icon: <Settings /> },
];

/** Texto falado do selo da aba Comentários: "3 comentários pendentes". */
export function pendingCommentsText(count: number): string {
  return pluralize(count, 'comentário pendente', 'comentários pendentes');
}
