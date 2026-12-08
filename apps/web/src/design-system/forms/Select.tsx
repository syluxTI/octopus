import { Check, ChevronDown } from 'lucide-react';
import { Select as SelectPrimitive } from 'radix-ui';
import { cn } from '../utils/cn';
import { FIELD_BASE, useFieldControl } from './field-context';

export interface SelectOption<T extends string = string> {
  /** Não pode ser string vazia (limitação do Radix): para "todos", use um valor como "ALL". */
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  value?: T | undefined;
  onValueChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  placeholder?: string;
  disabled?: boolean;
  /** md = campo de formulário (44px); sm = seletor de filtro em pílula (32px). */
  size?: 'md' | 'sm';
  /** Nome acessível quando não está dentro de um <Field>. */
  'aria-label'?: string;
  /** Nome do campo em formulários nativos. */
  name?: string;
  className?: string;
}

/** Lista suspensa acessível (Radix Select), em pílula. Teclado: Enter/espaço abre, setas navegam, Esc fecha. */
export function Select<T extends string = string>({
  value,
  onValueChange,
  options,
  placeholder = 'Selecione',
  disabled = false,
  size = 'md',
  'aria-label': ariaLabel,
  name,
  className,
}: SelectProps<T>) {
  const field = useFieldControl();
  return (
    <SelectPrimitive.Root
      {...(value !== undefined ? { value } : {})}
      onValueChange={(next) => onValueChange(next as T)}
      disabled={disabled}
      {...(name ? { name } : {})}
    >
      <SelectPrimitive.Trigger
        {...field}
        aria-label={ariaLabel}
        className={cn(
          FIELD_BASE,
          'flex items-center justify-between gap-2 rounded-pill text-left data-[placeholder]:text-fg-secondary',
          size === 'md' ? 'h-field px-4' : 'micro-meta touch-target h-pill-sm w-auto border-line-control px-3.5 font-medium',
          className,
        )}
      >
        <span className="min-w-0 truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-fg-secondary" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          data-surface="card"
          className="z-(--z-modal) max-h-[min(20rem,var(--radix-select-content-available-height))] min-w-(--radix-select-trigger-width) overflow-hidden rounded-inner border border-line bg-card p-1.5 shadow-float data-[state=open]:animate-pop-in"
        >
          <SelectPrimitive.Viewport>
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled ?? false}
                className="body-text relative flex min-h-10 cursor-pointer select-none items-center rounded-pill py-2 pl-3.5 pr-9 text-fg outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 data-[highlighted]:bg-hover"
              >
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="absolute right-3">
                  <Check aria-hidden="true" className="size-4 stroke-[1.75]" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
