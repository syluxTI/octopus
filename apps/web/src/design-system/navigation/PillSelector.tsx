import { RadioGroup } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn';
import { pillStyles, type PillSize } from './pill-styles';

export interface PillOption<T extends string = string> {
  value: T;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface PillSelectorProps<T extends string = string> {
  value: T;
  onValueChange: (value: T) => void;
  options: readonly PillOption<T>[];
  /** Nome do grupo para leitores de tela (ex.: "Período"). */
  label: string;
  /** sm = 32px (padrão) e xs = 28px: escala reduzida das abas principais (guia §5.2). md = 40px, para abas de seção. */
  size?: PillSize;
  /** Rola de lado quando não cabe (celular). */
  scrollable?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * Seletor contextual em pílulas (filtros de período, rede, bloco): uma opção ativa por vez.
 * É um grupo de opções exclusivas (radiogroup): Tab entra no grupo; as setas trocam a opção.
 */
export function PillSelector<T extends string = string>({
  value,
  onValueChange,
  options,
  label,
  size = 'sm',
  scrollable = false,
  disabled = false,
  className,
}: PillSelectorProps<T>) {
  return (
    <div className={cn('min-w-0', scrollable && 'scroll-pills', className)}>
      <RadioGroup.Root
        value={value}
        onValueChange={(next) => onValueChange(next as T)}
        aria-label={label}
        orientation="horizontal"
        disabled={disabled}
        className="flex w-max items-center gap-1.5 p-0.5"
      >
        {options.map((option) => (
          <RadioGroup.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled ?? false}
            className={cn(pillStyles({ active: option.value === value, size }), 'disabled:opacity-45')}
          >
            {option.icon ? <span aria-hidden="true" className="contents">{option.icon}</span> : null}
            {option.label}
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    </div>
  );
}
