import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/design-system';

const COPIED_MESSAGE_MS = 5000;

export interface CopyCaptionButtonProps {
  /** Legenda sugerida (texto do destino TIKTOK_VIDEO da publicação). */
  caption: string;
  /** Nome do perfil, para o rótulo acessível do botão. */
  profileName: string;
}

/**
 * "Copiar legenda" de uma entrega que ficou como rascunho no TikTok (D15). O resultado é dito em texto e
 * anunciado (aria-live): copiou, ou o navegador não deixou e a legenda aparece selecionada para copiar à mão.
 */
export function CopyCaptionButton({ caption, profileName }: CopyCaptionButtonProps) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  const fallbackRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (result !== 'copied') return undefined;
    const timer = window.setTimeout(() => setResult(null), COPIED_MESSAGE_MS);
    return () => window.clearTimeout(timer);
  }, [result]);

  useEffect(() => {
    if (result !== 'failed') return;
    const node = fallbackRef.current;
    const selection = window.getSelection();
    if (!node || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  }, [result]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(caption);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };

  return (
    <div data-part="copy-caption" className="mt-1.5 flex min-w-0 flex-col items-start gap-1">
      <Button
        size="sm"
        variant="secondary"
        leftIcon={result === 'copied' ? <Check /> : <Copy />}
        aria-label={`Copiar legenda sugerida para ${profileName} no TikTok`}
        onClick={() => void copy()}
      >
        Copiar legenda
      </Button>
      <p role="status" aria-live="polite" className="micro-meta text-fg-secondary">
        {result === 'copied'
          ? 'Legenda copiada. Cole no app do TikTok ao concluir o post.'
          : result === 'failed'
            ? 'Não foi possível copiar sozinho: a legenda está selecionada abaixo para você copiar.'
            : ''}
      </p>
      {result === 'failed' ? (
        <p
          ref={fallbackRef}
          data-part="caption"
          className="micro-meta w-full select-all whitespace-pre-wrap break-words rounded-inner border border-line bg-canvas px-3 py-2 text-fg"
        >
          {caption}
        </p>
      ) : null}
    </div>
  );
}
