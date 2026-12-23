/**
 * Área de trabalho escolhida pelo ADMIN (docs: contracts/auth.ts, WORKSPACE_HEADER).
 * A escolha vale para a sessão do navegador (sessionStorage): some ao fechar a aba ou sair.
 * `null` = a área do próprio usuário (nenhum cabeçalho é enviado).
 */
const STORAGE_KEY = 'octopus:workspace';

let selected: string | null | undefined;

function read(): string | null {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getSelectedWorkspaceId(): string | null {
  if (selected === undefined) selected = read();
  return selected;
}

export function setSelectedWorkspaceId(id: string | null): void {
  selected = id;
  try {
    if (id) window.sessionStorage.setItem(STORAGE_KEY, id);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // armazenamento indisponível (modo privado restrito): a escolha vale só em memória
  }
}

/** Só para testes: esquece o valor em memória e relê do armazenamento. */
export function resetSelectedWorkspaceCache(): void {
  selected = undefined;
}
