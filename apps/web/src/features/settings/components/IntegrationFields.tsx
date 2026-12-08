import { Copy, Eye, EyeOff } from 'lucide-react';
import { forwardRef, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Input, type InputProps } from '@/design-system';

export interface SecretInputProps extends Omit<InputProps, 'type' | 'rightSlot' | 'autoComplete'> {
  /** O que o campo guarda, para o nome do botão de mostrar/ocultar: "a chave secreta do Facebook". */
  subject: string;
}

/**
 * Campo de segredo (chave secreta de aplicativo, chave da IA): mascarado, com botão de mostrar/ocultar que diz
 * DE QUAL chave se trata (a tela tem vários) e sem preenchimento automático do navegador nem dos gerenciadores de
 * senha — não é a senha de ninguém.
 */
export const SecretInput = forwardRef<HTMLInputElement, SecretInputProps>(function SecretInput(
  { subject, ...rest },
  ref,
) {
  const [visible, setVisible] = useState(false);
  return (
    <Input
      ref={ref}
      {...rest}
      type={visible ? 'text' : 'password'}
      autoComplete={visible ? 'off' : 'new-password'}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      data-1p-ignore=""
      data-lpignore="true"
      data-bwignore=""
      data-form-type="other"
      rightSlot={
        <button
          type="button"
          aria-label={`${visible ? 'Ocultar' : 'Mostrar'} ${subject}`}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
          className="touch-target inline-grid size-circle place-items-center rounded-pill text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          {visible ? (
            <EyeOff aria-hidden="true" className="size-4 stroke-[1.5]" />
          ) : (
            <Eye aria-hidden="true" className="size-4 stroke-[1.5]" />
          )}
        </button>
      }
    />
  );
});

export interface CopyableValueProps {
  label: string;
  /** Valor só de leitura, mostrado inteiro (quebra de linha em telas estreitas). */
  value: string;
  /** Nome do botão para leitores de tela: "Copiar o endereço de retorno do Facebook". */
  copyLabel: string;
  hint?: ReactNode;
}

const COPIED_MESSAGE_MS = 5000;

/**
 * Valor só de leitura com botão "Copiar". O resultado é dito em texto e anunciado (aria-live): copiou, ou não deu
 * para copiar sozinho (navegador sem permissão) e o valor fica selecionado para a pessoa copiar.
 */
export function CopyableValue({ label, value, copyLabel, hint }: CopyableValueProps) {
  const labelId = useId();
  const hintId = useId();
  const valueRef = useRef<HTMLParagraphElement>(null);
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);

  useEffect(() => {
    if (result !== 'copied') return undefined;
    const timer = window.setTimeout(() => setResult(null), COPIED_MESSAGE_MS);
    return () => window.clearTimeout(timer);
  }, [result]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setResult('copied');
    } catch {
      const node = valueRef.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setResult('failed');
    }
  };

  return (
    <div role="group" aria-labelledby={labelId} aria-describedby={hint ? hintId : undefined} className="flex min-w-0 flex-col gap-1.5">
      <p id={labelId} className="card-label text-fg">
        {label}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p
          ref={valueRef}
          data-part="value"
          className="field-text min-w-0 flex-1 basis-56 select-all break-all rounded-inner border border-line bg-canvas px-4 py-2.5 text-fg"
        >
          {value}
        </p>
        <Button size="sm" variant="secondary" leftIcon={<Copy />} aria-label={copyLabel} onClick={() => void copy()}>
          Copiar
        </Button>
      </div>
      <p role="status" className="micro-meta font-medium text-fg empty:hidden">
        {result === 'copied' ? 'Copiado.' : null}
        {result === 'failed' ? 'Não deu para copiar sozinho. O texto ficou selecionado: copie manualmente.' : null}
      </p>
      {hint ? (
        <p id={hintId} className="micro-meta text-fg-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
