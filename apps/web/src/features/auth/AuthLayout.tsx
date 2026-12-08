import type { ReactNode } from 'react';
import { AtmosphericBackground, GlassCard, Logo } from '@/design-system';

export interface AuthLayoutProps {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}

/** Telas fora da casca (login, troca de senha obrigatória): cartão de vidro sobre o fundo atmosférico. */
export function AuthLayout({ title, description, children }: AuthLayoutProps) {
  return (
    <div className="relative grid min-h-dvh place-items-center px-page py-10">
      <AtmosphericBackground intensity="vivid" />
      <main className="flex w-full max-w-form flex-col items-center gap-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <Logo size="lg" />
          <p className="card-label text-fg-muted">Um vídeo, todos os perfis.</p>
        </div>
        <GlassCard className="w-full">
          <h1 className="section-title text-fg">{title}</h1>
          {description ? <p className="body-text mt-1 text-fg-muted">{description}</p> : null}
          <div className="mt-5">{children}</div>
        </GlassCard>
      </main>
    </div>
  );
}
