import { forwardRef, type ElementType, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../utils/cn';

export type CardTone = 'card' | 'glass' | 'featured' | 'dark' | 'canvas';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  /**
   * card = branco (padrão); glass = translúcido fosco, só sobre o fundo atmosférico; featured = gradiente
   * âmbar + ardósia com texto branco (um por grade); dark = preto; canvas = cor do fundo, com borda.
   */
  tone?: CardTone;
  /** Respiro interno de 20–24px (padrão) ou nenhum (quando o conteúdo cuida disso). */
  padding?: 'card' | 'none';
  /** Elemento HTML (padrão div; use "section", "article", "li"...). */
  as?: ElementType;
}

const TONES: Record<CardTone, string> = {
  card: 'bg-card shadow-card',
  glass: 'surface-glass',
  featured: 'surface-featured',
  dark: 'bg-dark',
  canvas: 'bg-canvas border border-line',
};

/** Superfície de canto fortemente arredondado (24–28px): o "objeto físico" do guia. */
export const Card = forwardRef<HTMLElement, CardProps>(function Card(
  { tone = 'card', padding = 'card', as, className, ...rest },
  ref,
) {
  const Comp: ElementType = as ?? 'div';
  return (
    <Comp
      ref={ref}
      data-surface={tone}
      className={cn('rounded-card text-fg', TONES[tone], padding === 'card' && 'p-card', className)}
      {...rest}
    />
  );
});

/** Cartão translúcido fosco (glassmorphism). Use só sobre <AtmosphericBackground>. */
export const GlassCard = forwardRef<HTMLElement, Omit<CardProps, 'tone'>>(function GlassCard(props, ref) {
  return <Card ref={ref} tone="glass" {...props} />;
});

export interface CardHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Ações à direita do título (botões, seletores). */
  actions?: ReactNode;
  /** Nível do título (padrão h2). */
  as?: 'h2' | 'h3' | 'h4';
  /** id do título, para aria-labelledby da seção. */
  titleId?: string;
  className?: string;
}

/** Cabeçalho de cartão: título de seção, descrição opcional e ações à direita. */
export function CardHeader({ title, description, actions, as: Heading = 'h2', titleId, className }: CardHeaderProps) {
  return (
    <div className={cn('mb-5 flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0 flex-1">
        <Heading id={titleId} className="section-title text-fg">
          {title}
        </Heading>
        {description ? <p className="body-text mt-1 text-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
