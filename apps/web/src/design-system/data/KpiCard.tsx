import { ArrowUpRight } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { IconButton } from '../actions/IconButton';
import { Skeleton } from '../feedback/Skeleton';
import { Card } from '../surfaces/Card';
import { cn } from '../utils/cn';
import type { SplitNumber } from '../utils/format';
import { KpiValue } from './KpiValue';

export interface KpiCardAction {
  /** Nome acessível do botão (ex.: "Ver publicações do Instagram"). */
  label: string;
  /** Rota interna: o botão vira um link. */
  to?: string;
  onClick?: () => void;
}

export interface KpiCardProps {
  /** Ícone da categoria (lucide). Fica no círculo com borda fina, no topo esquerdo. */
  icon: ReactNode;
  /** Rótulo descritivo do cartão. */
  label: string;
  /** Valor já separado (splitNumber, splitCompact, splitPercent). `null` = métrica indisponível. */
  value: SplitNumber | null;
  /** Texto mostrado no lugar do número quando `value` é null (padrão "Não disponível"). */
  emptyText?: string;
  /** Linha auxiliar sob o rótulo (variação, período). */
  hint?: ReactNode;
  /**
   * Estado de alerta: triângulo laranja sobre o ícone. Passe o motivo em texto (ex.: "Conexão expirada")
   * para ele aparecer sob o rótulo; `true` mostra só o triângulo. Reservado a pendências reais.
   */
  alert?: boolean | string;
  /** Variante de destaque em gradiente, com texto branco. Só UM por grade: prefira <KpiGrid featuredId>. */
  featured?: boolean;
  /** Botão circular com seta diagonal, no topo direito. */
  action?: KpiCardAction;
  /** Micrográfico (ArcGauge, DotScale, MiniBars, PeakCurve, DotMatrix) no canto inferior direito. */
  chart?: ReactNode;
  /** Mostra o número como esqueleto enquanto os dados carregam. */
  loading?: boolean;
  /** card (padrão) ou glass, para grades sobre o fundo atmosférico. Ignorado quando `featured`. */
  tone?: 'card' | 'glass';
  className?: string;
}

/** Triângulo de alerta do guia §5.1: sobrepõe o quadrante superior direito do círculo do ícone. */
function AlertMark() {
  return (
    <svg
      viewBox="0 0 16 15"
      aria-hidden="true"
      data-part="alert"
      className="absolute -right-1.5 -top-1.5 size-4 text-alert"
    >
      <path
        d="M8 1.6 14.6 13H1.4L8 1.6Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M8 5.6v3.6" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.2" r="0.9" fill="#fff" />
    </svg>
  );
}

/**
 * Cartão de indicador (guia §5.1). Anatomia fixa: ícone circular no topo esquerdo, ação no topo direito,
 * rótulo ao centro-esquerda e, na base, o número (inteiro grande + fração pequena) com o micrográfico à
 * direita, alinhado à linha de base.
 */
export function KpiCard({
  icon,
  label,
  value,
  emptyText = 'Não disponível',
  hint,
  alert = false,
  featured = false,
  action,
  chart,
  loading = false,
  tone = 'card',
  className,
}: KpiCardProps) {
  const labelId = useId();
  const hasAlert = alert !== false;
  const alertText = typeof alert === 'string' ? alert : null;
  return (
    <Card
      as="article"
      tone={featured ? 'featured' : tone}
      aria-labelledby={labelId}
      aria-busy={loading || undefined}
      data-featured={featured || undefined}
      data-alert={hasAlert || undefined}
      className={cn('flex min-h-40 min-w-0 flex-col', className)}
    >
      <div className="flex items-start justify-between gap-3">
        <span
          data-part="icon"
          className="relative inline-grid size-circle shrink-0 place-items-center rounded-pill border border-line text-fg [&>svg:first-child]:size-4 [&>svg:first-child]:stroke-[1.5]"
        >
          {icon}
          {hasAlert ? <AlertMark /> : null}
        </span>
        {action ? (
          action.to ? (
            <IconButton asChild variant="solid" label={action.label} icon={null}>
              <Link to={action.to} {...(action.onClick ? { onClick: action.onClick } : {})}>
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </IconButton>
          ) : (
            <IconButton
              variant="solid"
              label={action.label}
              icon={<ArrowUpRight />}
              {...(action.onClick ? { onClick: action.onClick } : {})}
            />
          )
        ) : null}
      </div>

      <div className="mt-4 min-w-0">
        <h3 id={labelId} className="card-label text-fg">
          {label}
        </h3>
        {alertText ? (
          <p className={cn('micro-meta mt-0.5', featured ? 'text-fg' : 'text-alert-ink')}>
            <span className="sr-only">Atenção: </span>
            {alertText}
          </p>
        ) : hasAlert ? (
          <span className="sr-only">Requer atenção</span>
        ) : null}
        {hint ? <p className="micro-meta mt-0.5 text-fg-secondary">{hint}</p> : null}
      </div>

      {/* wrap-reverse: se o micrográfico não couber ao lado, ele sobe; o número continua na base do cartão. */}
      <div className="mt-auto flex flex-wrap-reverse items-baseline justify-between gap-x-3 gap-y-2 pt-4">
        {loading ? (
          <Skeleton className="h-8 w-24" />
        ) : value ? (
          <KpiValue value={value} />
        ) : (
          <span className="card-label text-fg-secondary">{emptyText}</span>
        )}
        {chart && !loading ? (
          <div data-part="chart" className="ml-auto shrink-0">
            {chart}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
