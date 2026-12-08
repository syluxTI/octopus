import { ChartNoAxesColumn, Library, Link2, Send, Settings } from 'lucide-react';
import type { PillNavItem } from '@/design-system';
import { PATHS } from './paths';

/** As cinco abas do POLVO, na ordem do documento de requisitos. */
export const MAIN_NAV: readonly PillNavItem[] = [
  { to: PATHS.dashboard, label: 'Dashboard', icon: <ChartNoAxesColumn /> },
  { to: PATHS.publish, label: 'Publicar', icon: <Send /> },
  { to: PATHS.connections, label: 'Conexões', icon: <Link2 /> },
  { to: PATHS.library, label: 'Biblioteca', icon: <Library /> },
  { to: PATHS.settings, label: 'Configurações', icon: <Settings /> },
];
