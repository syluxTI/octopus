import { Toaster as SonnerToaster } from 'sonner';
import { TOAST_DURATION } from './notify';

/** Avisos rápidos (sonner) com os tokens do sistema: escuros, em pílula larga. Monte uma única vez no app. */
export function Toaster() {
  return (
    <SonnerToaster
      position="bottom-center"
      // Sobe os avisos para não cobrirem a faixa fixa do rodapé (aviso de modo de simulação).
      offset={{ bottom: 68 }}
      mobileOffset={{ bottom: 104 }}
      gap={10}
      visibleToasts={3}
      closeButton
      duration={TOAST_DURATION.default}
      containerAriaLabel="Avisos"
      toastOptions={{
        unstyled: false,
        classNames: {
          toast:
            '!rounded-inner !border !border-white/15 !bg-dark !px-4 !py-3 !font-sans !text-white !shadow-float',
          title: 'card-label !text-white',
          description: 'micro-meta !text-(--ink-on-dark-secondary)',
          closeButton: '!border-white/20 !bg-dark !text-white',
          icon: '!text-white',
          error: '!border-alert',
        },
      }}
      style={{ zIndex: 'var(--z-toast)' }}
    />
  );
}
