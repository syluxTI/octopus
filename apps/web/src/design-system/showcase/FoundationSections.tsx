import { Heart } from 'lucide-react';
import { ArcGauge } from '../charts/ArcGauge';
import { DotMatrix } from '../charts/DotMatrix';
import { DotScale } from '../charts/DotScale';
import { HistoryBars } from '../charts/HistoryBars';
import { MiniBars } from '../charts/MiniBars';
import { PeakCurve } from '../charts/PeakCurve';
import { TimelineChart, type TimelineChartPoint } from '../charts/TimelineChart';
import { KpiValue } from '../data/KpiValue';
import { AtmosphericBackground } from '../surfaces/AtmosphericBackground';
import { Card, GlassCard } from '../surfaces/Card';
import { DarkPanel } from '../surfaces/DarkPanel';
import { cn } from '../utils/cn';
import {
  formatBytes,
  formatCompact,
  formatDateTime,
  formatLongDate,
  formatRelativeDateTime,
  formatShortDate,
  splitCompact,
  splitNumber,
  splitPercent,
} from '../utils/format';
import { sampleDailyViews } from './sample-data';
import { ShowcaseSection, Specimen } from './ShowcaseSection';

const COLORS = [
  { token: '--surface-canvas', hex: '#F3F3F1', role: 'Fundo base da aplicação', swatch: 'bg-canvas border border-line' },
  { token: '--surface-card', hex: '#FFFFFF', role: 'Superfície padrão de cartão', swatch: 'bg-card border border-line' },
  { token: '--surface-dark', hex: '#0D0D0D', role: 'Zonas escuras, aba ativa e botões de ação', swatch: 'bg-dark' },
  { token: '--ink-primary', hex: '#111111', role: 'Títulos, números inteiros e texto principal', swatch: 'bg-ink' },
  { token: '--ink-secondary', hex: '#767676', role: 'Rótulos curtos, frações e unidades', swatch: 'bg-ink-secondary' },
  { token: '--accent-warm', hex: '#D99B38', role: 'Luz atmosférica quente (só fundo e destaque)', swatch: 'bg-warm' },
  { token: '--accent-slate', hex: '#4B748A', role: 'Luz atmosférica fria (só fundo e destaque)', swatch: 'bg-slate' },
  { token: '--semantic-alert', hex: '#E84E1B', role: 'Alerta de pendência real', swatch: 'bg-alert' },
] as const;

const DERIVED = [
  { token: '--ink-muted', hex: '#5C5C5C', role: 'Texto de apoio corrido (6:1 sobre o fundo)', swatch: 'bg-ink-muted' },
  { token: '--semantic-alert-ink', hex: '#B93A10', role: 'Texto de erro (5,7:1 sobre o cartão)', swatch: 'bg-alert-ink' },
  { token: '--accent-warm-deep', hex: '#8F5F1A', role: 'Base do gradiente de destaque', swatch: 'bg-warm-deep' },
  { token: '--accent-slate-deep', hex: '#3A5C6F', role: 'Base do gradiente de destaque', swatch: 'bg-slate-deep' },
] as const;

const TYPE_SCALE = [
  { name: 'display-score', spec: '56–64px · 600 · −0.04em · tabular', sample: '832', className: 'display-score' },
  { name: 'page-title', spec: '28–32px · 500 · −0.02em', sample: 'Dashboard', className: 'page-title' },
  { name: 'section-title', spec: '18–20px · 500 · −0.02em (derivada)', sample: 'Minha conta', className: 'section-title' },
  { name: 'kpi-integer', spec: '26–32px · 600 · −0.03em · tabular', sample: '137', className: 'kpi-integer' },
  { name: 'kpi-fraction', spec: '14–16px · 400 · 0em · cor secundária', sample: ',0 mil', className: 'kpi-fraction text-fg-secondary' },
  { name: 'card-label', spec: '13–14px · 500 · −0.01em', sample: 'Seguidores ganhos', className: 'card-label' },
  { name: 'body-text', spec: '15px · 400 (derivada)', sample: 'Texto corrido de descrições e formulários.', className: 'body-text' },
  { name: 'micro-meta', spec: '11–12px · 400 · +0.01em', sample: '+12% em relação a novembro', className: 'micro-meta' },
] as const;

function Swatches({ items }: { items: readonly { token: string; hex: string; role: string; swatch: string }[] }) {
  return (
    <ul className="grid list-none grid-cols-1 gap-cards sm:grid-cols-2 lg:grid-cols-4">
      {items.map((color) => (
        <li key={color.token}>
          <Card className="flex h-full items-center gap-4">
            <span aria-hidden="true" className={cn('size-12 shrink-0 rounded-pill', color.swatch)} />
            <div className="min-w-0">
              <p className="card-label text-fg">
                <code>{color.token}</code>
              </p>
              <p className="micro-meta tabular text-fg-secondary">{color.hex}</p>
              <p className="micro-meta text-fg-muted">{color.role}</p>
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}

export function TokensSection() {
  return (
    <ShowcaseSection
      id="tokens"
      title="Cores"
      description="Guia §2. Os oito tokens do guia, com os mesmos nomes, e os derivados que garantem contraste. O texto principal fica acima de 12:1 sobre as superfícies claras. Cor saturada só em alerta."
    >
      <Swatches items={COLORS} />
      <h3 className="section-title text-fg">Derivados</h3>
      <Swatches items={DERIVED} />
    </ShowcaseSection>
  );
}

export function TypographySection() {
  return (
    <ShowcaseSection
      id="tipografia"
      title="Tipografia"
      description="Guia §3. Plus Jakarta Sans (auto-hospedada), com números tabulares. Cada estilo é uma classe com o nome do guia."
    >
      <Card padding="none">
        <ul className="list-none divide-y divide-line">
          {TYPE_SCALE.map((style) => (
            <li key={style.name} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-card py-4">
              <span className={cn('min-w-0 text-fg', style.className)}>{style.sample}</span>
              <span className="micro-meta text-fg-secondary">
                <code className="card-label text-fg">.{style.name}</code> · {style.spec}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </ShowcaseSection>
  );
}

export function GeometrySection() {
  return (
    <ShowcaseSection
      id="geometria"
      title="Geometria e superfícies"
      description="Guia §4. Cartões com raio de 24–28px e respiro de 20–24px, controles em pílula, círculos de 36px e 12–16px entre cartões. Nada de ângulo reto em contêiner interativo."
    >
      <div className="grid gap-cards sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <p className="card-label">Card</p>
          <p className="micro-meta text-fg-secondary">rounded-card · p-card · branco, sem sombra pesada</p>
        </Card>
        <Card tone="canvas">
          <p className="card-label">Card tone="canvas"</p>
          <p className="micro-meta text-fg-secondary">cor do fundo, com fio</p>
        </Card>
        <Card tone="featured">
          <p className="card-label">Card tone="featured"</p>
          <p className="micro-meta text-fg-secondary">âmbar + ardósia, texto branco; um por grade</p>
        </Card>
        <Card tone="dark">
          <p className="card-label">Card tone="dark"</p>
          <p className="micro-meta text-fg-secondary">#0D0D0D, texto branco</p>
        </Card>
      </div>

      <div className="relative isolate overflow-hidden rounded-card">
        <AtmosphericBackground position="absolute" intensity="vivid" />
        <div className="grid gap-cards p-card sm:grid-cols-2">
          <GlassCard>
            <p className="card-label">GlassCard</p>
            <p className="micro-meta text-fg-secondary">
              Translúcido fosco: só sobre o AtmosphericBackground (gradientes quente e frio com grão).
            </p>
            <div className="mt-4">
              <KpiValue value={splitCompact(64100)} />
            </div>
          </GlassCard>
          <div className="flex flex-col justify-end gap-1 p-2">
            <p className="card-label text-fg">AtmosphericBackground intensity="vivid"</p>
            <p className="micro-meta text-fg-muted">Pano de fundo. O conteúdo fica sempre em um cartão por cima.</p>
          </div>
        </div>
      </div>

      <DarkPanel>
        <p className="section-title">DarkPanel</p>
        <p className="body-text mt-1 text-fg-muted">
          Zona escura com canto curvo. Dentro dela textos, bordas, pílulas e botões invertem sozinhos.
        </p>
      </DarkPanel>

      <div className="flex flex-wrap items-end gap-6">
        <Specimen label="size-circle · 36px">
          <span className="inline-grid size-circle place-items-center rounded-pill border border-line">
            <Heart aria-hidden="true" className="size-4 stroke-[1.5]" />
          </span>
        </Specimen>
        <Specimen label="h-pill · 40px">
          <span className="card-label inline-flex h-pill items-center rounded-pill border border-line-control px-4">Aba</span>
        </Specimen>
        <Specimen label="h-pill-sm · 32px">
          <span className="micro-meta inline-flex h-pill-sm items-center rounded-pill border border-line-control px-3.5">
            Seletor
          </span>
        </Specimen>
        <Specimen label="h-pill-xs · 28px">
          <span className="micro-meta inline-flex h-pill-xs items-center rounded-pill border border-line-control px-3">
            Compacto
          </span>
        </Specimen>
        <Specimen label="gap-cards · 12–16px">
          <span className="flex gap-cards">
            <span className="size-10 rounded-inner bg-dark" />
            <span className="size-10 rounded-inner bg-dark" />
          </span>
        </Specimen>
      </div>
    </ShowcaseSection>
  );
}

/** Série longa de EXEMPLO (26 semanas) para mostrar o TimelineChart em linha: repete o mês de exemplo com variação. */
const sampleLongHistory: TimelineChartPoint[] = Array.from({ length: 182 }, (_, index) => {
  const day = new Date(Date.UTC(2026, 5, 4 + index, 15));
  const base = sampleDailyViews[index % sampleDailyViews.length]?.value ?? 0;
  return {
    key: day.toISOString().slice(0, 10),
    label: formatShortDate(day),
    value: Math.round(base * (0.45 + index / 240)),
  };
});

const CHART_TONES = [
  { name: 'Cartão', tone: 'card' },
  { name: 'Destaque', tone: 'featured' },
  { name: 'Escuro', tone: 'dark' },
] as const;

export function ChartsSection() {
  return (
    <ShowcaseSection
      id="micrograficos"
      title="Micrográficos"
      description="Guia §5.3. SVG puro, sem eixos nem rótulos, na cor do texto da superfície. Cada um exige um texto alternativo (label) que diz o que os dados mostram."
    >
      <div className="grid gap-cards lg:grid-cols-3">
        {CHART_TONES.map(({ name, tone }) => (
          <Card key={tone} tone={tone} className="flex flex-col gap-5">
            <p className="card-label">{name}</p>
            <Specimen label="ArcGauge · progress (arco 1.5px, ativo 4px, ponteiro)">
              <ArcGauge value={68} size={120} label={`Medidor em 68% (${name})`} />
            </Specimen>
            <Specimen label="ArcGauge · band (faixa ativa)">
              <ArcGauge value={82} variant="band" size={120} label={`Medidor na quinta faixa (${name})`} />
            </Specimen>
            <Specimen label="DotScale · 5 nós conectados">
              <DotScale active={3} values={[2, 5, 3, 8, 4]} label={`Escala no quarto nível (${name})`} />
              <DotScale active={1} label={`Escala no segundo nível (${name})`} />
            </Specimen>
            <Specimen label="MiniBars · 6 a 8 barras de 2.5px">
              <MiniBars values={[3, 5, 4, 7, 6, 9, 8, 10]} label={`Oito barras em alta (${name})`} />
              <MiniBars values={[4, 2, 5, 3]} highlight="last" label={`Quatro valores completados para seis barras (${name})`} />
            </Specimen>
            <Specimen label="PeakCurve · curva suavizada com picos">
              <PeakCurve values={[2, 4, 3, 8, 5, 6, 9, 5, 7]} label={`Curva com dois picos (${name})`} />
            </Specimen>
            <Specimen label="DotMatrix · 2 linhas">
              <DotMatrix active={7} total={12} label={`7 de 12 pontos ativos (${name})`} />
            </Specimen>
          </Card>
        ))}
      </div>

      <DarkPanel className="flex flex-col gap-3">
        <p className="card-label">HistoryBars · gráfico histórico com dica flutuante escura (passe o mouse ou use as setas)</p>
        <HistoryBars label="Visualizações por dia (exemplo)" data={sampleDailyViews} formatValue={formatCompact} />
      </DarkPanel>

      <div className="grid gap-cards lg:grid-cols-2">
        <DarkPanel className="flex min-w-0 flex-col gap-3">
          <p className="card-label">TimelineChart · um mês: barras, eixo em números redondos e dica (mouse, toque ou setas)</p>
          <TimelineChart
            label="Visualizações por dia em um mês (exemplo)"
            data={sampleDailyViews}
            defaultActiveKey={sampleDailyViews.at(-1)?.key}
          />
        </DarkPanel>
        <Card className="flex min-w-0 flex-col gap-3">
          <p className="card-label">TimelineChart · período longo: linha com área, na superfície clara</p>
          <TimelineChart label="Visualizações por dia em seis meses (exemplo)" data={sampleLongHistory} />
        </Card>
      </div>
    </ShowcaseSection>
  );
}

const EXAMPLE_INSTANT = '2026-12-02T20:30:00.000Z';

export function FormattingSection() {
  const numbers = [
    { call: 'splitCompact(137036)', value: splitCompact(137036) },
    { call: 'splitCompact(2400000)', value: splitCompact(2400000) },
    { call: 'splitNumber(832)', value: splitNumber(832) },
    { call: 'splitNumber(1286)', value: splitNumber(1286) },
    { call: 'splitPercent(9)', value: splitPercent(9) },
    { call: 'splitPercent(12.5, 1)', value: splitPercent(12.5, 1) },
    { call: "splitNumber(48, { unit: 'vídeos' })", value: splitNumber(48, { unit: 'vídeos' }) },
  ];
  const dates = [
    { call: 'formatDateTime', value: formatDateTime(EXAMPLE_INSTANT) },
    { call: 'formatShortDate', value: formatShortDate(EXAMPLE_INSTANT) },
    { call: 'formatLongDate', value: formatLongDate(EXAMPLE_INSTANT) },
    { call: 'formatRelativeDateTime', value: formatRelativeDateTime(EXAMPLE_INSTANT, '2026-12-03T12:00:00.000Z') },
    { call: 'formatBytes(2097152)', value: formatBytes(2097152) },
  ];
  return (
    <ShowcaseSection
      id="formatacao"
      title="Formatação"
      description="Números em pt-BR separados em parte inteira (grande) e fração ou unidade (pequena, cor secundária). Datas sempre no horário de Brasília, qualquer que seja o fuso do aparelho."
    >
      <div className="grid gap-cards lg:grid-cols-2">
        <Card>
          <p className="card-label mb-4">Números (KpiValue)</p>
          <ul className="flex list-none flex-col gap-3">
            {numbers.map((item) => (
              <li key={item.call} className="flex flex-wrap items-baseline justify-between gap-3">
                <KpiValue value={item.value} />
                <code className="micro-meta text-fg-secondary">{item.call}</code>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <p className="card-label mb-4">Datas e tamanhos (instante de exemplo: 02/12/2026 20:30 UTC)</p>
          <ul className="flex list-none flex-col gap-3">
            {dates.map((item) => (
              <li key={item.call} className="flex flex-wrap items-baseline justify-between gap-3">
                <span className="body-text tabular text-fg">{item.value}</span>
                <code className="micro-meta text-fg-secondary">{item.call}</code>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </ShowcaseSection>
  );
}
