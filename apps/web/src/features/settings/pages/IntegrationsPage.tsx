import { useId } from 'react';
import { Card, CardHeader, InlineAlert, Skeleton } from '@/design-system';
import { errorMessage } from '@/lib/api';
import { AiIntegrationCard } from '../components/AiIntegrationCard';
import { NetworkIntegrationCard } from '../components/NetworkIntegrationCard';
import { StorageCard } from '../components/StorageCard';
import { useIntegrations } from '../queries';

/** Esqueleto de um cartão enquanto GET /integrations não responde. */
function CardSkeleton() {
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Skeleton shape="circle" />
        <Skeleton className="w-40" />
      </div>
      <Skeleton className="w-3/4" />
      <Skeleton shape="block" className="h-11" />
      <Skeleton shape="block" className="h-11" />
      <Skeleton shape="block" className="h-16" />
    </Card>
  );
}

/**
 * /configuracoes/integracoes — só ADMIN: chaves dos aplicativos das redes e da IA, gravadas pela tela
 * (contracts/integrations.ts). Valem para o sistema inteiro, não para uma área de trabalho.
 */
export default function IntegrationsPage() {
  const titleId = useId();
  const integrations = useIntegrations();
  const data = integrations.data;

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-cards">
      <Card>
        <CardHeader
          titleId={titleId}
          title="Integrações"
          description="As chaves que ligam o Octopus aos aplicativos das redes e à inteligência artificial. Com elas gravadas aqui, ninguém precisa mexer no servidor."
          className="mb-3"
        />
        <ul className="body-text flex list-disc flex-col gap-1 pl-5 text-fg-muted">
          <li>Valem para o sistema inteiro: todas as áreas de trabalho usam as mesmas chaves.</li>
          <li>
            As chaves secretas ficam guardadas cifradas e não voltam a ser exibidas depois de gravadas. Para trocar uma,
            cole a nova no lugar.
          </li>
          <li>Ao salvar, a mudança passa a valer em poucos segundos, sem reiniciar nada.</li>
        </ul>
      </Card>

      <StorageCard />

      {data?.simulation ? (
        <InlineAlert tone="info" title="Redes em simulação neste servidor">
          As redes estão sendo simuladas: você pode gravar as chaves das redes agora, mas elas só passam a valer quando
          a simulação for desligada no servidor. A chave da IA vale sempre.
        </InlineAlert>
      ) : null}

      {data ? (
        <div className="grid gap-cards xl:grid-cols-2">
          {data.networks.map((integration) => (
            <NetworkIntegrationCard key={integration.network} integration={integration} simulation={data.simulation} />
          ))}
          <AiIntegrationCard ai={data.ai} className="min-w-0 xl:col-span-2" />
        </div>
      ) : integrations.isError ? (
        <Card>
          <InlineAlert title="Não foi possível carregar as integrações">
            {errorMessage(integrations.error)}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void integrations.refetch()}>
              Tentar de novo
            </button>
          </InlineAlert>
        </Card>
      ) : (
        <div aria-busy="true" className="grid gap-cards xl:grid-cols-2">
          <p role="status" className="sr-only">
            Carregando as integrações…
          </p>
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      )}
    </section>
  );
}
