import { useEffect, useRef, useState } from 'react';
import { useDebouncedValue } from '@/lib/use-debounced-value';

/** Espera depois da última tecla antes de buscar. */
export const SEARCH_DELAY_MS = 300;

/**
 * Texto da busca enquanto é digitado (mesmo comportamento da Biblioteca). Quem guarda a busca é o endereço
 * (`committed`); aqui fica só o que está no campo, que vai para o endereço (`onCommit`) quando a pessoa para de
 * digitar. Se o endereço mudar por outro caminho (limpar filtros, voltar no navegador), o campo acompanha.
 */
export function useSearchText(committed: string, onCommit: (search: string) => void) {
  const [text, setText] = useState(committed);
  const debounced = useDebouncedValue(text, SEARCH_DELAY_MS);

  const [synced, setSynced] = useState(committed);
  if (committed !== synced) {
    setSynced(committed);
    if (committed !== debounced.trim()) setText(committed);
  }

  const handled = useRef(debounced);
  useEffect(() => {
    // Só quando a digitação assentou em um texto novo.
    if (handled.current === debounced) return;
    handled.current = debounced;
    const next = debounced.trim();
    if (next !== committed) onCommit(next);
  }, [debounced, committed, onCommit]);

  return { text, setText };
}
