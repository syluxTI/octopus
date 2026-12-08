import { CircleAlert } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { FieldContext, type FieldContextValue } from './field-context';

export interface FieldProps {
  label: string;
  /** Texto de ajuda sob o campo. */
  hint?: ReactNode;
  /** Mensagem de erro (pt-BR). Quando presente, o controle recebe aria-invalid e aria-describedby. */
  error?: string | undefined;
  required?: boolean;
  /** Esconde o rótulo visualmente (continua lido por leitores de tela). */
  hideLabel?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Envolve UM controle (Input, Textarea, Select...) e liga rótulo, ajuda e erro a ele por id/aria.
 * O erro é anunciado na hora (aria-live) e não depende só da cor: tem ícone e texto.
 */
export function Field({ label, hint, error, required = false, hideLabel = false, children, className }: FieldProps) {
  const id = useId();
  const hasError = Boolean(error);
  const value: FieldContextValue = {
    id,
    hintId: hint ? `${id}-hint` : undefined,
    errorId: hasError ? `${id}-error` : undefined,
    invalid: hasError,
    required,
  };
  return (
    <FieldContext.Provider value={value}>
      <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
        <label htmlFor={id} className={cn('card-label text-fg', hideLabel && 'sr-only')}>
          {label}
          {required ? (
            <span aria-hidden="true" className="ml-0.5 text-alert-ink">
              *
            </span>
          ) : null}
        </label>
        {children}
        {hint ? (
          <p id={value.hintId} className="micro-meta text-fg-muted">
            {hint}
          </p>
        ) : null}
        <div aria-live="polite">
          {hasError ? (
            <p id={value.errorId} className="micro-meta flex items-start gap-1.5 font-medium text-alert-ink">
              <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
      </div>
    </FieldContext.Provider>
  );
}
