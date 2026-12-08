import type { ReactNode } from 'react';
import { Skeleton } from '../feedback/Skeleton';
import { cn } from '../utils/cn';

export interface DataTableColumn<T> {
  id: string;
  /** Título da coluna. No celular vira o rótulo de cada valor dentro do cartão. */
  header: string;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  /** Coluna principal: no celular abre o cartão, sem rótulo e em destaque. */
  primary?: boolean;
  /** Esconde o rótulo no celular (ex.: coluna de ações). */
  hideLabel?: boolean;
  /** Classe da célula (largura, quebra de linha). */
  className?: string;
}

export interface DataTableProps<T> {
  /** Descrição da tabela para leitores de tela. */
  caption: string;
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** Mostra linhas de esqueleto no lugar dos dados. */
  loading?: boolean;
  /** Conteúdo quando não há linhas (ex.: <EmptyState>). */
  empty?: ReactNode;
  className?: string;
}

/**
 * Tabela simples que vira cartões no celular: a mesma marcação, um só conteúdo. A partir de 768px é uma
 * tabela com linhas divididas por fios; abaixo disso cada linha é um cartão e cada célula mostra o rótulo
 * da coluna ao lado do valor.
 */
export function DataTable<T>({ caption, columns, rows, rowKey, loading = false, empty, className }: DataTableProps<T>) {
  if (!loading && rows.length === 0 && empty) return <>{empty}</>;
  return (
    <table
      role="table"
      aria-busy={loading || undefined}
      className={cn('w-full border-collapse text-left max-md:block', className)}
    >
      <caption className="sr-only">{caption}</caption>
      <thead role="rowgroup" className="max-md:sr-only">
        <tr role="row">
          {columns.map((column) => (
            <th
              key={column.id}
              role="columnheader"
              scope="col"
              className={cn(
                'micro-meta border-b border-line px-3 pb-2.5 font-medium text-fg-secondary first:pl-0 last:pr-0',
                column.align === 'right' && 'text-right',
              )}
            >
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="max-md:flex max-md:flex-col max-md:gap-cards">
        {loading
          ? Array.from({ length: 4 }, (_, index) => (
              <tr key={index} role="row" className="max-md:block max-md:rounded-inner max-md:border max-md:border-line max-md:p-4">
                {columns.map((column) => (
                  <td key={column.id} role="cell" className="px-3 py-3.5 first:pl-0 last:pr-0 max-md:block max-md:px-0 max-md:py-1.5">
                    <Skeleton className="h-4 max-w-40" />
                  </td>
                ))}
              </tr>
            ))
          : rows.map((row) => (
              <tr
                key={rowKey(row)}
                role="row"
                className="border-b border-line last:border-b-0 max-md:block max-md:rounded-inner max-md:border max-md:border-line max-md:p-4 max-md:last:border-b"
              >
                {columns.map((column) => (
                  <td
                    key={column.id}
                    role="cell"
                    data-label={column.primary || column.hideLabel ? undefined : column.header}
                    className={cn(
                      'body-text px-3 py-3 align-middle text-fg first:pl-0 last:pr-0',
                      'max-md:flex max-md:items-center max-md:justify-between max-md:gap-4 max-md:px-0 max-md:py-1.5',
                      'max-md:before:micro-meta max-md:before:shrink-0 max-md:before:text-fg-secondary max-md:data-[label]:before:content-[attr(data-label)]',
                      column.align === 'right' && 'md:text-right',
                      column.primary && 'max-md:pb-2.5',
                      column.hideLabel && 'max-md:justify-end max-md:pt-2.5',
                      column.className,
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
      </tbody>
    </table>
  );
}
