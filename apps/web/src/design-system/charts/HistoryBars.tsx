import { useId, useState, type KeyboardEvent } from 'react';
import { cn } from '../utils/cn';
import { formatNumber } from '../utils/format';

export interface HistoryBarsPoint {
  /** Identificador único (ex.: o dia "2026-12-02"). */
  key: string;
  /** Rótulo lido na dica e na tabela (ex.: "2 de dez."). */
  label: string;
  value: number;
}

export interface HistoryBarsProps {
  /** Nome do gráfico (ex.: "Visualizações por dia"). */
  label: string;
  data: readonly HistoryBarsPoint[];
  /** Formata o valor na dica e na tabela (padrão: número pt-BR). */
  formatValue?: (value: number) => string;
  /** Barra em destaque ao abrir (padrão: a última). */
  defaultActiveKey?: string;
  className?: string;
}

/**
 * Gráfico histórico de barras da zona escura (guia §6), com dica flutuante escura. Funciona em qualquer
 * superfície (usa a cor do texto). Mouse: passar sobre uma barra mostra a dica; teclado: o gráfico recebe
 * foco e as setas percorrem as barras. Leitores de tela recebem os mesmos dados em uma tabela.
 */
export function HistoryBars({ label, data, formatValue = formatNumber, defaultActiveKey, className }: HistoryBarsProps) {
  const tableId = useId();
  const [activeKey, setActiveKey] = useState<string | null>(defaultActiveKey ?? data[data.length - 1]?.key ?? null);
  const max = Math.max(0, ...data.map((point) => point.value));
  const activeIndex = data.findIndex((point) => point.key === activeKey);
  const active = activeIndex >= 0 ? data[activeIndex] : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (data.length === 0) return;
    let next: number;
    if (event.key === 'ArrowRight') next = Math.min(data.length - 1, activeIndex + 1);
    else if (event.key === 'ArrowLeft') next = Math.max(0, activeIndex - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = data.length - 1;
    else return;
    event.preventDefault();
    setActiveKey(data[Math.max(0, next)]?.key ?? null);
  };

  return (
    <div className={cn('flex min-w-0 flex-col text-fg', className)}>
      <div
        role="group"
        tabIndex={0}
        aria-label={`${label}. Use as setas para percorrer.`}
        aria-describedby={tableId}
        onKeyDown={onKeyDown}
        className="relative flex h-40 items-end gap-1 rounded-inner pt-12"
      >
        {data.map((point, index) => {
          const isActive = point.key === activeKey;
          const height = max > 0 ? Math.max(2, (point.value / max) * 100) : 2;
          return (
            <div
              key={point.key}
              data-part="bar"
              data-active={isActive || undefined}
              onPointerEnter={() => setActiveKey(point.key)}
              className="relative flex h-full min-w-0 flex-1 items-end justify-center"
            >
              {isActive ? (
                <div
                  data-part="tooltip"
                  className={cn(
                    'micro-meta pointer-events-none absolute z-10 whitespace-nowrap rounded-inner border border-line bg-dark-raised px-2.5 py-1.5 text-white shadow-float',
                    index < data.length / 2 ? 'left-0' : 'right-0',
                  )}
                  style={{ bottom: `calc(${height}% + 0.5rem)` }}
                >
                  <span className="card-label tabular block text-white">{formatValue(point.value)}</span>
                  <span className="text-(--ink-on-dark-secondary)">{point.label}</span>
                </div>
              ) : null}
              <span
                aria-hidden="true"
                className={cn(
                  'w-full max-w-2.5 rounded-pill bg-current transition-opacity duration-(--duration-fast)',
                  isActive ? 'opacity-100' : 'opacity-35',
                )}
                style={{ height: `${height}%` }}
              />
            </div>
          );
        })}
      </div>
      <p aria-live="polite" className="sr-only">
        {active ? `${active.label}: ${formatValue(active.value)}` : ''}
      </p>
      {/* Dentro de um bloco oculto: sozinha, uma <table> não respeita a altura de 1px do sr-only e cria rolagem. */}
      <div className="sr-only">
        <table id={tableId}>
          <caption>{label}</caption>
          <tbody>
            {data.map((point) => (
              <tr key={point.key}>
                <th scope="row">{point.label}</th>
                <td>{formatValue(point.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
