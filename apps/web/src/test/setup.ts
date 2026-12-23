import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { toast } from 'sonner';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { setCsrfToken } from '@/lib/api';
import { resetSelectedWorkspaceCache } from '@/lib/workspace';
import { server } from './server';

// jsdom não implementa estes recursos usados por Radix, React Router e pelo design system.
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
    onchange: null,
  }),
});
window.scrollTo = () => undefined;

// jsdom não tem EventSource: o tempo real fica inerte (os testes dele injetam uma conexão de mentira).
class EventSourceStub {
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {
    this.readyState = 2;
  }
}
globalThis.EventSource ??= EventSourceStub as unknown as typeof EventSource;

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= ResizeObserverStub;

Object.assign(Element.prototype, {
  scrollIntoView: () => undefined,
  hasPointerCapture: () => false,
  setPointerCapture: () => undefined,
  releasePointerCapture: () => undefined,
});

// Pré-visualização de imagem (ImageUpload): jsdom não cria URLs de objeto.
let objectUrlCount = 0;
Object.assign(URL, {
  createObjectURL: () => `blob:octopus-teste/${++objectUrlCount}`,
  revokeObjectURL: () => undefined,
});

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  cleanup();
  // O sonner guarda os avisos ativos e os reapresenta ao próximo <Toaster>: nenhum passa para outro teste.
  toast.dismiss();
  server.resetHandlers();
  setCsrfToken(null);
  try {
    window.sessionStorage.clear();
    window.localStorage.clear();
  } catch {
    // ignorado
  }
  resetSelectedWorkspaceCache();
});
afterAll(() => server.close());
