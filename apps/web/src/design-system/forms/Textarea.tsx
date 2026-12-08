import { forwardRef, useEffect, useId, useState, type ChangeEvent, type TextareaHTMLAttributes } from 'react';
import { cn } from '../utils/cn';
import { formatNumber } from '../utils/format';
import { FIELD_BASE, useFieldControl } from './field-context';

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /**
   * Limite de caracteres mostrado no contador ("120/2.200"). Não bloqueia a digitação: ao passar do limite o
   * contador fica em alerta e o campo é marcado como inválido (use `maxLength` para bloquear de fato).
   */
  limit?: number;
  /** Mostra o contador mesmo sem limite. */
  showCount?: boolean;
}

/** Área de texto com contador de caracteres. Dentro de um <Field> já vem ligada ao rótulo e ao erro. */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { limit, showCount = false, className, onChange, value, defaultValue, rows = 4, ...rest },
  ref,
) {
  const field = useFieldControl();
  const counterId = useId();
  const [count, setCount] = useState(() => String(value ?? defaultValue ?? '').length);

  // Campo controlado: o contador acompanha o valor recebido.
  useEffect(() => {
    if (value !== undefined) setCount(String(value).length);
  }, [value]);

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setCount(event.target.value.length);
    onChange?.(event);
  };

  const hasCounter = limit !== undefined || showCount;
  const over = limit !== undefined && count > limit;
  const describedBy = [field['aria-describedby'], hasCounter ? counterId : undefined].filter(Boolean).join(' ');

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <textarea
        ref={ref}
        rows={rows}
        {...field}
        {...rest}
        {...(value !== undefined ? { value } : {})}
        {...(defaultValue !== undefined ? { defaultValue } : {})}
        onChange={handleChange}
        aria-describedby={describedBy || undefined}
        aria-invalid={over || field['aria-invalid'] || undefined}
        className={cn(FIELD_BASE, 'min-h-28 resize-y rounded-inner px-4 py-3', className)}
      />
      {hasCounter ? (
        <p
          id={counterId}
          data-over={over || undefined}
          className={cn('micro-meta tabular self-end', over ? 'font-medium text-alert-ink' : 'text-fg-secondary')}
        >
          <span aria-hidden="true">
            {formatNumber(count)}
            {limit !== undefined ? `/${formatNumber(limit)}` : ''}
          </span>
          <span className="sr-only">
            {limit !== undefined
              ? `${formatNumber(count)} de ${formatNumber(limit)} caracteres${over ? ': acima do limite' : ''}`
              : `${formatNumber(count)} caracteres`}
          </span>
        </p>
      ) : null}
    </div>
  );
});
