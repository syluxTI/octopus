import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { pillStyles, type PillSize } from './pill-styles';

export interface TogglePillProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-pressed' | 'onChange' | 'type'> {
  /** Ligada = preto sólido, como a pílula ativa do guia. */
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  /** sm = 32px (padrão) e xs = 28px: a escala reduzida dos seletores contextuais (guia §5.2). */
  size?: PillSize;
  icon?: ReactNode;
}

/**
 * Pílula de liga/desliga (botão com aria-pressed). Diferente do PillSelector, em que uma opção exclui as outras,
 * aqui cada pílula é independente: serve a atalhos como "selecionar a rede inteira" e a filtros que se somam.
 */
export const TogglePill = forwardRef<HTMLButtonElement, TogglePillProps>(function TogglePill(
  { pressed, onPressedChange, size = 'sm', icon, className, children, onClick, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={pressed}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onPressedChange(!pressed);
      }}
      className={cn(pillStyles({ active: pressed, size }), 'disabled:opacity-45', className)}
      {...rest}
    >
      {icon ? (
        <span aria-hidden="true" className="contents">
          {icon}
        </span>
      ) : null}
      {children}
    </button>
  );
});
