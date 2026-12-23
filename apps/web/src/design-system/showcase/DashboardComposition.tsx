import {
  Bell,
  Clapperboard,
  Film,
  Heart,
  Menu as MenuIcon,
  MonitorPlay,
  Music2,
  Camera,
  ThumbsUp,
  UserPlus,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '../actions/IconButton';
import { Logo } from '../brand/Logo';
import { ArcGauge } from '../charts/ArcGauge';
import { DotMatrix } from '../charts/DotMatrix';
import { DotScale } from '../charts/DotScale';
import { HistoryBars } from '../charts/HistoryBars';
import { MiniBars } from '../charts/MiniBars';
import { PeakCurve } from '../charts/PeakCurve';
import { Avatar } from '../data/Avatar';
import { Carousel } from '../data/Carousel';
import { KpiCard } from '../data/KpiCard';
import { KpiGrid, type KpiGridItem } from '../data/KpiGrid';
import { KpiValue } from '../data/KpiValue';
import { notify } from '../feedback/notify';
import { AppHeader } from '../navigation/AppHeader';
import { PillSelector } from '../navigation/PillSelector';
import { AtmosphericBackground } from '../surfaces/AtmosphericBackground';
import { DarkPanel } from '../surfaces/DarkPanel';
import { formatCompact, formatShortDate, splitCompact, splitNumber } from '../utils/format';
import { sampleDailyViews, sampleTopVideos } from './sample-data';

const TABS = [
  { value: 'dashboard', label: 'Dashboard' },
  { value: 'publicar', label: 'Publicar' },
  { value: 'conexoes', label: 'Conexões' },
  { value: 'biblioteca', label: 'Biblioteca' },
  { value: 'configuracoes', label: 'Configurações' },
] as const;

const PERIODS = [
  { value: 'month', label: 'Este mês' },
  { value: '30d', label: '30 dias' },
  { value: '90d', label: '90 dias' },
] as const;

const RANGES = [
  { value: '7', label: '7 dias' },
  { value: '30', label: '30 dias' },
  { value: '90', label: '90 dias' },
] as const;

const demoAction = (what: string) => ({
  label: `Ver detalhes de ${what}`,
  onClick: () => notify.info('Exemplo da vitrine', `Aqui abriria o detalhe de ${what}.`),
});

const GRID: KpiGridItem[] = [
  {
    id: 'instagram',
    icon: <Camera />,
    label: 'Instagram',
    hint: 'Reels · 5 perfis',
    value: splitCompact(52340),
    chart: <DotScale active={4} values={[2, 4, 3, 3, 9]} label="Instagram concentra a maior faixa de visualizações" />,
    action: demoAction('Instagram'),
  },
  {
    id: 'tiktok',
    icon: <Music2 />,
    label: 'TikTok',
    alert: '1 conexão expirada',
    value: splitCompact(38120),
    chart: <MiniBars values={[4, 6, 5, 8, 7, 9, 3, 2]} label="TikTok: visualizações dos últimos 8 dias, em queda" />,
    action: demoAction('TikTok'),
  },
  {
    id: 'facebook',
    icon: <ThumbsUp />,
    label: 'Facebook',
    hint: 'Reels · 31 páginas',
    value: splitCompact(21710),
    chart: <PeakCurve values={[3, 5, 4, 8, 5, 6, 9, 6, 7]} label="Facebook: evolução com dois picos na última semana" />,
    action: demoAction('Facebook'),
  },
  {
    id: 'youtube',
    icon: <MonitorPlay />,
    label: 'YouTube',
    hint: 'Vídeo · 5 canais',
    value: splitCompact(9760),
    chart: <MiniBars values={[2, 3, 3, 4, 3, 5, 6]} highlight="last" label="YouTube: visualizações dos últimos 7 dias" />,
    action: demoAction('YouTube'),
  },
  {
    id: 'shorts',
    icon: <Zap />,
    label: 'YouTube Shorts',
    hint: 'Shorts · 5 canais',
    value: splitCompact(15106),
    chart: <PeakCurve values={[2, 3, 6, 4, 5, 8, 7]} peaks={1} label="YouTube Shorts: pico no fim de semana" />,
    action: demoAction('YouTube Shorts'),
  },
  {
    id: 'publications',
    icon: <Clapperboard />,
    label: 'Publicações',
    hint: '46 de 48 entregues',
    value: splitNumber(48),
    chart: <DotMatrix active={23} total={24} label="46 de 48 publicações entregues" />,
    action: demoAction('publicações'),
  },
];

/**
 * Reprodução da Figura 1 do guia com dados de exemplo do Octopus: cabeçalho de três zonas, zona superior em
 * 4/8 colunas (número principal + medidor e dois cartões · grade 3×2) e zona inferior escura com o gráfico
 * histórico e o carrossel. É a referência visual da aba Dashboard.
 */
export function DashboardComposition() {
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('dashboard');
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['value']>('month');
  const [range, setRange] = useState<(typeof RANGES)[number]['value']>('30');
  const days = Number(range);
  const history = days >= 30 ? sampleDailyViews : sampleDailyViews.slice(-days);

  return (
    <div className="relative isolate overflow-hidden rounded-card border border-line bg-canvas">
      <AtmosphericBackground position="absolute" intensity="vivid" />

      <AppHeader
        className="static bg-transparent backdrop-blur-none"
        brand={
          <>
            <IconButton label="Menu (exemplo)" icon={<MenuIcon />} />
            <Logo />
          </>
        }
        nav={
          <PillSelector
            size="md"
            label="Abas (exemplo)"
            value={tab}
            onValueChange={setTab}
            options={TABS}
            scrollable
            className="max-lg:px-page"
          />
        }
        utilities={
          <>
            <IconButton label="Avisos (exemplo)" icon={<Bell />} />
            <Avatar name="Marina Duarte" />
          </>
        }
      />

      <div className="grid gap-cards px-page pb-8 pt-4 lg:grid-cols-12">
        {/* Zona superior, coluna esquerda (4): título, seletores, número principal + medidor, dois cartões */}
        <div className="flex min-w-0 flex-col gap-5 lg:col-span-4">
          <div className="flex flex-col gap-3">
            <h3 className="page-title text-fg">Dashboard</h3>
            <PillSelector label="Período (exemplo)" value={period} onValueChange={setPeriod} options={PERIODS} scrollable />
          </div>
          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0">
              <p className="micro-meta text-fg-muted">+12% em relação a novembro</p>
              <KpiValue size="display" value={splitCompact(137036)} />
              <p className="card-label mt-1 text-fg">Visualizações</p>
            </div>
            <ArcGauge value={68} variant="band" size={148} label="68% da melhor marca mensal de visualizações" />
          </div>
          <div className="mt-auto grid grid-cols-2 gap-cards">
            <KpiCard icon={<Heart />} label="Engajamentos" value={splitCompact(9412)} action={demoAction('engajamentos')} />
            <KpiCard
              icon={<UserPlus />}
              label="Seguidores ganhos"
              value={splitNumber(1286)}
              action={demoAction('seguidores')}
            />
          </div>
        </div>

        {/* Zona superior, coluna direita (8): grade 3×2, um único destaque */}
        <KpiGrid className="lg:col-span-8" label="Resultados por destino (exemplo)" items={GRID} featuredId="instagram" />
      </div>

      {/* Zona inferior escura, com transição curva */}
      <DarkPanel curve="top" className="grid gap-x-8 gap-y-8 px-page pb-8 pt-7 lg:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="section-title">Evolução diária</h3>
            <PillSelector size="xs" label="Janela do gráfico (exemplo)" value={range} onValueChange={setRange} options={RANGES} />
          </div>
          <HistoryBars label="Visualizações por dia (exemplo)" data={history} formatValue={formatCompact} />
        </div>
        <Carousel
          className="lg:col-span-7"
          label="Vídeos de melhor desempenho (exemplo)"
          header={
            <h3 className="section-title flex items-baseline gap-2">
              Melhores vídeos <span className="micro-meta text-fg-secondary">{sampleTopVideos.length} no período</span>
            </h3>
          }
        >
          {sampleTopVideos.map((video) => (
            <article key={video.id} className="flex h-full flex-col overflow-hidden rounded-card bg-dark-raised">
              <div data-surface="featured" className="surface-featured flex items-start justify-between gap-3 p-4">
                <span className="inline-grid size-circle place-items-center rounded-pill border border-line">
                  <Film aria-hidden="true" className="size-4 stroke-[1.5]" />
                </span>
                <span className="micro-meta text-fg-secondary">{formatShortDate(video.publishedAt)}</span>
              </div>
              <div className="flex flex-1 flex-col gap-3 p-4">
                <p className="card-label">{video.title}</p>
                <div className="mt-auto flex items-end justify-between gap-2">
                  <div>
                    <p className="micro-meta text-fg-secondary">Visualizações</p>
                    <KpiValue value={splitCompact(video.views)} />
                  </div>
                  <div className="text-right">
                    <p className="micro-meta text-fg-secondary">Perfis</p>
                    <KpiValue value={splitNumber(video.profiles)} />
                  </div>
                </div>
              </div>
            </article>
          ))}
        </Carousel>
      </DarkPanel>
    </div>
  );
}
