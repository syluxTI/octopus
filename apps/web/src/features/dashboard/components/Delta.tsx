import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { cn } from '@/design-system';
import { compare, formatChange } from '../metrics';

export interface DeltaProps {
  current: number;
  previous: number;
  className?: string;
}

/**
 * Comparação com o período anterior: seta e texto ("12% acima do período anterior"). Queda não é pendência,
 * então não usa o laranja de alerta; sem base de comparação, diz isso em vez de mostrar infinito.
 */
export function Delta({ current, previous, className }: DeltaProps) {
  const comparison = compare(current, previous);
  // Ícone em linha com o texto: quando a frase quebra, a segunda linha volta à margem.
  const iconClass = 'mr-1 inline-block size-3.5 shrink-0 align-[-0.18em] stroke-2 text-fg';
  return (
    <span data-part="delta" data-trend={comparison.kind} className={cn('inline', className)}>
      {comparison.kind === 'up' ? (
        <ArrowUp aria-hidden="true" className={iconClass} />
      ) : comparison.kind === 'down' ? (
        <ArrowDown aria-hidden="true" className={iconClass} />
      ) : comparison.kind === 'same' ? (
        <Minus aria-hidden="true" className={iconClass} />
      ) : null}
      {comparison.kind === 'up' || comparison.kind === 'down' ? (
        <>
          <span className="font-semibold text-fg">{formatChange(comparison.percent)}</span>{' '}
          {comparison.kind === 'up' ? 'acima' : 'abaixo'} do período anterior
        </>
      ) : comparison.kind === 'same' ? (
        'Igual ao período anterior'
      ) : (
        'Sem base de comparação'
      )}
    </span>
  );
}
