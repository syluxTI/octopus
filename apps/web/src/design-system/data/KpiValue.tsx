import { cn } from '../utils/cn';
import { joinNumber, type SplitNumber } from '../utils/format';

export interface KpiValueProps {
  value: SplitNumber;
  /** kpi = número de cartão (26–32px); display = número principal da tela (56–64px). */
  size?: 'kpi' | 'display';
  className?: string;
}

/**
 * Número com hierarquia do guia §3: parte inteira grande e, em tamanho menor e cor secundária, o prefixo
 * (R$), as casas decimais e a unidade. Leitores de tela recebem o valor como um texto só.
 */
export function KpiValue({ value, size = 'kpi', className }: KpiValueProps) {
  const integerClass = size === 'display' ? 'display-score' : 'kpi-integer';
  return (
    <span className={cn('inline-flex items-baseline whitespace-pre text-fg', className)}>
      <span className="sr-only">{joinNumber(value)}</span>
      <span aria-hidden="true" className="inline-flex items-baseline">
        {value.prefix ? (
          <span data-part="prefix" className="kpi-fraction mr-1 text-fg-secondary">
            {value.prefix}
          </span>
        ) : null}
        <span data-part="integer" className={integerClass}>
          {value.integer}
        </span>
        {value.fraction ? (
          <span data-part="fraction" className="kpi-fraction text-fg-secondary">
            {value.fraction}
          </span>
        ) : null}
      </span>
    </span>
  );
}
