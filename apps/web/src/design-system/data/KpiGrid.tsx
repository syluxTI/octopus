import { cn } from '../utils/cn';
import { KpiCard, type KpiCardProps } from './KpiCard';

/** Um cartão da grade. O destaque não é escolhido aqui: quem decide é `featuredId` da grade. */
export interface KpiGridItem extends Omit<KpiCardProps, 'featured' | 'className'> {
  id: string;
}

export interface KpiGridProps {
  items: readonly KpiGridItem[];
  /** id do ÚNICO cartão em destaque (o de maior impacto ou a seleção atual). Omitir = nenhum. */
  featuredId?: string | null;
  /** Nome da grade para leitores de tela (ex.: "Resultados por rede"). */
  label: string;
  /** Colunas no desktop (padrão 3 → matriz 3×2 com 6 cartões). */
  columns?: 2 | 3;
  className?: string;
}

/**
 * Grade de cartões de indicador (guia §6): 3×2 no desktop; 2 colunas e depois 1 em espaços estreitos (mede a
 * largura do próprio contêiner, não a da janela). Os cartões de uma linha têm a mesma altura — ícones
 * alinhados no topo, números na base — e a grade garante um único cartão em destaque.
 * A proporção 6:5 é um piso (pseudo-elemento na mesma célula): se o conteúdo for mais alto, o cartão cresce
 * em vez de transbordar.
 */
export function KpiGrid({ items, featuredId = null, label, columns = 3, className }: KpiGridProps) {
  return (
    <div className={cn('@container', className)}>
      <ul
        aria-label={label}
        className={cn(
          'grid list-none grid-cols-1 gap-cards @min-[20rem]:grid-cols-2',
          columns === 3 && '@min-[40rem]:grid-cols-3',
        )}
      >
        {items.map(({ id, ...card }) => (
          <li
            key={id}
            className="grid min-w-0 *:[grid-area:1/1] @min-[20rem]:before:[grid-area:1/1] @min-[20rem]:before:pb-[83.333%] @min-[20rem]:before:content-['']"
          >
            <KpiCard {...card} featured={id === featuredId} className="w-full" />
          </li>
        ))}
      </ul>
    </div>
  );
}
