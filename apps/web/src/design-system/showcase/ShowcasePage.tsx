import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '../actions/Button';
import { Logo } from '../brand/Logo';
import { AtmosphericBackground } from '../surfaces/AtmosphericBackground';
import {
  ActionsSection,
  FeedbackSection,
  FormsSection,
  KpiSection,
  NavigationSection,
} from './ComponentSections';
import { DashboardComposition } from './DashboardComposition';
import {
  ChartsSection,
  FormattingSection,
  GeometrySection,
  TokensSection,
  TypographySection,
} from './FoundationSections';
import { ShowcaseSection } from './ShowcaseSection';

const SECTIONS = [
  { id: 'composicao', label: 'Composição' },
  { id: 'tokens', label: 'Cores' },
  { id: 'tipografia', label: 'Tipografia' },
  { id: 'geometria', label: 'Superfícies' },
  { id: 'kpi', label: 'Indicadores' },
  { id: 'micrograficos', label: 'Micrográficos' },
  { id: 'navegacao', label: 'Navegação' },
  { id: 'acoes', label: 'Ações' },
  { id: 'formularios', label: 'Formulários' },
  { id: 'retorno', label: 'Retorno e dados' },
  { id: 'formatacao', label: 'Formatação' },
] as const;

/**
 * /design-system — vitrine do design system do Octopus: todos os componentes e variações, com dados de exemplo.
 * Disponível em desenvolvimento ou para ADMIN. É aqui que o visual é aprovado antes de as abas serem montadas.
 */
export default function ShowcasePage() {
  return (
    <div className="relative min-h-dvh">
      <AtmosphericBackground />
      <header className="sticky top-0 z-(--z-header) bg-canvas/85 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-shell flex-wrap items-center justify-between gap-3 px-page py-3">
          <div className="flex items-center gap-3">
            <Logo />
            <span className="card-label text-fg-muted">Design system</span>
          </div>
          <Button asChild variant="secondary" size="sm" leftIcon={<ArrowLeft />}>
            <Link to="/">Voltar ao sistema</Link>
          </Button>
        </div>
        <nav aria-label="Seções da vitrine" className="scroll-pills mx-auto w-full max-w-shell px-page pb-3">
          <ul className="flex w-max list-none gap-1.5">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  className="micro-meta inline-flex h-pill-sm items-center rounded-pill border border-line-control px-3.5 font-medium text-fg transition-colors duration-(--duration-fast) hover:bg-hover"
                >
                  {section.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-shell flex-col gap-16 px-page pb-24 pt-6">
        <div className="max-w-prose-box">
          <h1 className="display-score text-fg">Design system</h1>
          <p className="body-text mt-3 text-fg-muted">
            O guia visual do Octopus em código: tokens, tipografia, superfícies e componentes que montam as cinco abas.
            Tudo aqui usa dados de exemplo.
          </p>
        </div>

        <ShowcaseSection
          id="composicao"
          title="Composição de referência"
          description="Figura 1 do guia com dados de exemplo do Octopus: zona superior em 4/8 colunas (número principal com medidor e dois cartões · grade 3×2 com um destaque) e zona inferior escura com o gráfico histórico e o carrossel. Estreite a janela para ver a adaptação ao celular."
        >
          <DashboardComposition />
        </ShowcaseSection>

        <TokensSection />
        <TypographySection />
        <GeometrySection />
        <KpiSection />
        <ChartsSection />
        <NavigationSection />
        <ActionsSection />
        <FormsSection />
        <FeedbackSection />
        <FormattingSection />
      </main>
    </div>
  );
}
