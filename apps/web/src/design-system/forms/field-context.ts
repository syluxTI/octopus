import { createContext, useContext } from 'react';

export interface FieldContextValue {
  id: string;
  hintId: string | undefined;
  errorId: string | undefined;
  invalid: boolean;
  required: boolean;
}

export const FieldContext = createContext<FieldContextValue | null>(null);

export interface FieldControlProps {
  id: string | undefined;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
  'aria-required': true | undefined;
}

/**
 * Para controles dentro de um <Field>: devolve id e aria-* já ligados ao rótulo, à ajuda e ao erro.
 * Fora de um Field devolve tudo `undefined` (o controle funciona sozinho, com aria-label).
 */
export function useFieldControl(): FieldControlProps {
  const context = useContext(FieldContext);
  if (!context) {
    return {
      id: undefined,
      'aria-describedby': undefined,
      'aria-invalid': undefined,
      'aria-required': undefined,
    };
  }
  const describedBy = [context.errorId, context.hintId].filter(Boolean).join(' ') || undefined;
  return {
    id: context.id,
    'aria-describedby': describedBy,
    'aria-invalid': context.invalid ? true : undefined,
    'aria-required': context.required ? true : undefined,
  };
}

/** Estilo comum dos campos de uma linha (Input, Select): pílula de 44px com contorno de 3:1. */
export const FIELD_BASE =
  'field-text w-full min-w-0 border border-line-field bg-field text-fg ' +
  'transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard ' +
  'hover:border-fg focus-visible:border-fg disabled:cursor-not-allowed disabled:opacity-50 ' +
  'aria-invalid:border-alert-ink aria-invalid:shadow-[inset_0_0_0_1px_var(--semantic-alert-ink)]';
