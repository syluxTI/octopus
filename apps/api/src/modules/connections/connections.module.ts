import { Module } from '@nestjs/common';
import { WorkerModule } from '../../worker/worker.module.js';
import { BlocksController } from './blocks.controller.js';
import { BlocksService } from './blocks.service.js';
import { ConnectionStateService } from './connection-state.service.js';
import { ConnectionsController } from './connections.controller.js';
import { ConnectionsService } from './connections.service.js';
import { OAuthCallbackController } from './oauth-callback.controller.js';
import { OAuthFlowService } from './oauth-flow.service.js';
import { ProfileCredentialsService } from './profile-credentials.service.js';
import { ProfilesController } from './profiles.controller.js';
import { ProfilesService } from './profiles.service.js';
import { TokenRefreshService } from './token-refresh.service.js';

/**
 * Conexões (aba Conexões): blocos, login oficial das redes, fanpages, perfis, renovação de tokens e as
 * credenciais que as ondas 3 e 4 usam para publicar e ler métricas.
 * Contrato: packages/shared/src/contracts/connections.ts. Dono: agente `api-conexoes` (Onda 2).
 *
 * PARA AS ONDAS 3 E 4 — importe `ConnectionsModule` e injete `ProfileCredentialsService`
 * (./profile-credentials.service.ts). É o ÚNICO caminho até os tokens das redes; ninguém mais os decifra.
 *
 *   getForProfile(profileId: string): Promise<ProfileCredentials>
 *     Credenciais decifradas e VÁLIDAS do perfil: `{ accessToken, profileExternalId, accountExternalId }`.
 *     Fanpage do Facebook → token da Página. Demais redes → token de acesso da conta, renovado na hora (sob a
 *     mesma trava da renovação automática) quando vence em menos de 5 minutos.
 *     Lança `ProviderError`:
 *       AUTH       perfil inexistente, desconectado, conexão EXPIRED/ERROR ou renovação recusada pela rede
 *                  (mensagem pt-BR pronta para o usuário) — erro definitivo da entrega
 *       TRANSIENT  não deu para renovar agora — tente de novo depois
 *       outros     o que a rede devolveu ao renovar (RATE_LIMIT, PERMISSION, UNKNOWN)
 *     NÃO confere `Profile.enabled`: perfil desligado pelo usuário continua conectado (métricas seguem sendo
 *     coletadas); quem decide se publica nele é a Onda 3.
 *     NÃO confere a área de trabalho: o `profileId` tem de vir de um registro que o chamador já filtrou pela
 *     área (uma entrega, uma coleta) — nunca direto de um parâmetro de rota.
 *
 *   reportAuthFailure(profileId: string, reason: string): Promise<'EXPIRED' | 'RENEWED' | 'IGNORED'>
 *     Chame quando a rede recusar o token (ProviderError AUTH) durante uma publicação ou coleta.
 *       EXPIRED  perfil marcado EXPIRED (e a conexão, quando o token é o da conta); auditado; `connection.updated`
 *       RENEWED  só nas redes com refresh token (TikTok, YouTube): antes de condenar a conexão o serviço tenta
 *                renovar; a rede aceitou, então nada foi marcado — peça as credenciais de novo e repita
 *       IGNORED  perfil inexistente ou já desconectado
 *     `reason` vira o motivo exibido na tela Conexões: legível, em pt-BR, sem segredos.
 *
 * Também exportados: `TokenRefreshService` (renovação automática; `enqueueDue()` e `handleMessage()` permitem
 * exercitar o ciclo nos testes sem esperar o agendador) e `ConnectionStateService` (`notify`, `markAccount`,
 * `markProfile`). Auxiliares de teste: apps/api/test/helpers/connections.ts.
 */
@Module({
  imports: [WorkerModule],
  controllers: [BlocksController, ConnectionsController, OAuthCallbackController, ProfilesController],
  providers: [
    ConnectionStateService,
    TokenRefreshService,
    ProfileCredentialsService,
    ConnectionsService,
    OAuthFlowService,
    BlocksService,
    ProfilesService,
  ],
  exports: [ProfileCredentialsService, TokenRefreshService, ConnectionStateService],
})
export class ConnectionsModule {}
