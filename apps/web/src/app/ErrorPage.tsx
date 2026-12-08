import { Compass, RotateCw } from 'lucide-react';
import { Link, useRouteError } from 'react-router';
import { AtmosphericBackground, Button, Card, EmptyState } from '@/design-system';
import { HOME_PATH } from './paths';

/** Rota que não existe. */
export function NotFoundPage() {
  return (
    <div className="relative grid min-h-dvh place-items-center p-page">
      <AtmosphericBackground />
      <Card className="w-full max-w-form">
        <EmptyState
          as="h2"
          icon={<Compass />}
          title="Página não encontrada"
          description="O endereço não existe ou mudou de lugar."
          action={
            <Button asChild variant="primary">
              <Link to={HOME_PATH}>Ir para o início</Link>
            </Button>
          }
        />
      </Card>
    </div>
  );
}

/** Erro inesperado ao montar uma tela (falha de código ou de carregamento do pacote). */
export function ErrorPage() {
  const error = useRouteError();
  if (import.meta.env.DEV) console.error(error);
  return (
    <div className="relative grid min-h-dvh place-items-center p-page">
      <AtmosphericBackground />
      <Card className="w-full max-w-form">
        <EmptyState
          as="h2"
          icon={<RotateCw />}
          title="Algo deu errado nesta tela"
          description="Recarregue a página. Se continuar, avise o administrador."
          action={
            <Button variant="primary" onClick={() => window.location.reload()}>
              Recarregar
            </Button>
          }
        />
      </Card>
    </div>
  );
}
