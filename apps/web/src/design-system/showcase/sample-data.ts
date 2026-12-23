import type { User } from '@octopus/shared';
import type { HistoryBarsPoint } from '../charts/HistoryBars';
import { formatShortDate } from '../utils/format';

/**
 * Dados de EXEMPLO da vitrine do design system (plausíveis para o Octopus). Não são dados reais nem aparecem
 * em nenhuma tela do sistema: só existem para mostrar os componentes preenchidos.
 */

/** Visualizações por dia em novembro/dezembro (exemplo). */
const DAILY_VIEWS = [
  3120, 2890, 3410, 4020, 3760, 5180, 6240, 4310, 3980, 4470, 5020, 4890, 6130, 7420, 5210, 4760, 4980, 5340, 6010,
  7240, 8310, 6120, 5480, 5730, 6190, 6870, 8020, 9140, 7260, 6480,
];

export const sampleDailyViews: HistoryBarsPoint[] = DAILY_VIEWS.map((value, index) => {
  const day = new Date(Date.UTC(2026, 10, 3 + index, 15));
  return { key: day.toISOString().slice(0, 10), label: formatShortDate(day), value };
});

export interface SampleTopVideo {
  id: string;
  title: string;
  publishedAt: string;
  views: number;
  engagements: number;
  profiles: number;
}

export const sampleTopVideos: SampleTopVideo[] = [
  { id: 'v1', title: 'Três erros ao gravar na vertical', publishedAt: '2026-11-24T21:00:00.000Z', views: 41280, engagements: 3912, profiles: 18 },
  { id: 'v2', title: 'Bastidores do estúdio em 30 segundos', publishedAt: '2026-11-18T15:30:00.000Z', views: 28740, engagements: 2105, profiles: 18 },
  { id: 'v3', title: 'Como escolher o gancho do vídeo', publishedAt: '2026-11-29T12:00:00.000Z', views: 22110, engagements: 1873, profiles: 16 },
  { id: 'v4', title: 'Checklist antes de publicar', publishedAt: '2026-12-01T20:15:00.000Z', views: 14960, engagements: 1204, profiles: 18 },
];

const WORKSPACE = { id: '7c1f0c9e-58d1-4d0a-9d55-0f2f6a3b1a01', name: 'ClickLab' };

export const sampleUsers: User[] = [
  {
    id: '0b0e2a52-6f0e-4d8f-9a53-0e6c2d1f7a11',
    role: 'ADMIN',
    status: 'ACTIVE',
    name: 'Marina Duarte',
    email: 'marina@exemplo.com.br',
    photoUrl: null,
    mustChangePassword: false,
    workspace: WORKSPACE,
    lastLoginAt: '2026-12-02T12:10:00.000Z',
    createdAt: '2026-10-01T13:00:00.000Z',
  },
  {
    id: '0b0e2a52-6f0e-4d8f-9a53-0e6c2d1f7a12',
    role: 'CLIENT',
    status: 'ACTIVE',
    name: 'Rafael Monteiro',
    email: 'rafael@exemplo.com.br',
    photoUrl: null,
    mustChangePassword: true,
    workspace: { id: '7c1f0c9e-58d1-4d0a-9d55-0f2f6a3b1a02', name: 'Estúdio Aurora' },
    lastLoginAt: null,
    createdAt: '2026-11-20T18:40:00.000Z',
  },
  {
    id: '0b0e2a52-6f0e-4d8f-9a53-0e6c2d1f7a13',
    role: 'CLIENT',
    status: 'BLOCKED',
    name: 'Beatriz Nogueira',
    email: 'beatriz@exemplo.com.br',
    photoUrl: null,
    mustChangePassword: false,
    workspace: WORKSPACE,
    lastLoginAt: '2026-11-11T22:05:00.000Z',
    createdAt: '2026-10-14T11:20:00.000Z',
  },
];
