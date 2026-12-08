import { toast } from 'sonner';

/** Duração dos avisos: sucesso some rápido; erro fica mais tempo para ser lido. */
export const TOAST_DURATION = { success: 4000, error: 8000, default: 5000 } as const;

/** Avisos rápidos (toasts). Mensagens curtas, em pt-BR; o detalhe opcional vai em `description`. */
export const notify = {
  success: (message: string, description?: string) =>
    toast.success(message, { description, duration: TOAST_DURATION.success }),
  error: (message: string, description?: string) =>
    toast.error(message, { description, duration: TOAST_DURATION.error }),
  info: (message: string, description?: string) => toast(message, { description, duration: TOAST_DURATION.default }),
};
