import type { LegalInfoResponse } from '@octopus/shared';
import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { AtmosphericBackground, Button, Card, InlineAlert, Logo } from '@/design-system';
import { useLegalInfo } from '../queries';
import { LegalLinks } from './LegalLinks';

/** Data da última revisão dos três textos. */
export const LEGAL_UPDATED_AT = '22/12/2026';

/** Dados usados nos textos. Enquanto a leitura não chega (ou se falhar), vale o nome do sistema. */
export interface LegalContext {
  appName: string;
  /** Quem opera o serviço; null enquanto não se sabe. */
  companyName: string | null;
  contactEmail: string | null;
  appUrl: string | null;
}

const FALLBACK: LegalContext = { appName: 'Octopus', companyName: null, contactEmail: null, appUrl: null };

function toContext(info: LegalInfoResponse | undefined): LegalContext {
  if (!info) return FALLBACK;
  return {
    appName: info.appName || FALLBACK.appName,
    companyName: info.companyName || null,
    contactEmail: info.contactEmail,
    appUrl: info.appUrl || null,
  };
}

/** Seção numerada de um texto legal. */
export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="section-title text-fg">{title}</h2>
      <div className="body-text flex flex-col gap-3 text-fg [&_a]:font-medium [&_a]:underline [&_a]:underline-offset-2 [&_ol]:flex [&_ol]:list-decimal [&_ol]:flex-col [&_ol]:gap-1.5 [&_ol]:pl-5 [&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-1.5 [&_ul]:pl-5">
        {children}
      </div>
    </section>
  );
}

/** Link para fora do sistema (abre em outra aba). */
export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

/** "pelo e-mail fulano@…" quando há contato configurado; senão, o caminho que existe de verdade. */
export function ContactLine({ context, purpose }: { context: LegalContext; purpose: string }) {
  if (context.contactEmail) {
    return (
      <p>
        {purpose}, escreva para{' '}
        <a href={`mailto:${context.contactEmail}`} data-part="contact-email">
          {context.contactEmail}
        </a>
        .
      </p>
    );
  }
  return (
    <p data-part="contact-missing">
      {purpose}, fale com a pessoa que administra a sua conta no {context.appName}: é ela quem encaminha o pedido a quem
      opera o serviço.
    </p>
  );
}

export interface LegalLayoutProps {
  title: string;
  /** Uma frase sobre o que o texto cobre. */
  lead: (context: LegalContext) => ReactNode;
  children: (context: LegalContext) => ReactNode;
}

/**
 * Moldura das páginas públicas (Privacidade, Termos e Exclusão de dados). Não consulta a sessão: abre para qualquer
 * pessoa, direto pelo endereço. Os dados de quem opera vêm de GET /public/legal; se a leitura falhar, o texto
 * continua legível e um aviso diz que o contato não pôde ser carregado.
 */
export function LegalLayout({ title, lead, children }: LegalLayoutProps) {
  const legal = useLegalInfo();
  const context = toContext(legal.data);

  useEffect(() => {
    const previous = document.title;
    document.title = `${title} · ${context.appName}`;
    return () => {
      document.title = previous;
    };
  }, [title, context.appName]);

  return (
    <div className="relative min-h-dvh">
      <AtmosphericBackground />
      <header className="mx-auto flex w-full max-w-prose-box items-center justify-between gap-3 px-page pt-6">
        <Link to={PATHS.login} className="rounded-pill" aria-label={`${context.appName}: ir para a entrada`}>
          <Logo />
        </Link>
        <Button asChild size="sm">
          <Link to={PATHS.login}>Entrar</Link>
        </Button>
      </header>
      <main className="mx-auto w-full max-w-prose-box px-page pb-10 pt-6">
        <Card as="article" aria-busy={legal.isPending} className="flex flex-col gap-7">
          <div>
            <h1 className="page-title text-fg">{title}</h1>
            <p className="micro-meta mt-2 text-fg-secondary">Última atualização: {LEGAL_UPDATED_AT}</p>
            <div className="body-text mt-3 text-fg-muted">{lead(context)}</div>
          </div>
          {legal.isError ? (
            <InlineAlert tone="info" title="Não foi possível carregar os dados de contato">
              O texto abaixo vale mesmo assim.{' '}
              <button type="button" className="font-semibold underline" onClick={() => void legal.refetch()}>
                Tentar de novo
              </button>
            </InlineAlert>
          ) : null}
          {children(context)}
          <LegalSection title="Quem opera o serviço">
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
              <dt className="text-fg-secondary">Sistema</dt>
              <dd>{context.appName}</dd>
              {context.companyName ? (
                <>
                  <dt className="text-fg-secondary">Operado por</dt>
                  <dd data-part="company">{context.companyName}</dd>
                </>
              ) : null}
              {context.contactEmail ? (
                <>
                  <dt className="text-fg-secondary">Contato</dt>
                  <dd>
                    <a href={`mailto:${context.contactEmail}`}>{context.contactEmail}</a>
                  </dd>
                </>
              ) : null}
              {context.appUrl ? (
                <>
                  <dt className="text-fg-secondary">Endereço</dt>
                  <dd className="break-all">
                    <a href={context.appUrl}>{context.appUrl}</a>
                  </dd>
                </>
              ) : null}
            </dl>
          </LegalSection>
        </Card>
        <footer className="mt-5">
          <LegalLinks />
        </footer>
      </main>
    </div>
  );
}
