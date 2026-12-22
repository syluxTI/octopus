import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { createZodValidationPipe, ZodSerializerInterceptor } from 'nestjs-zod';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { CsrfGuard } from './common/guards/csrf.guard.js';
import { PasswordChangeGuard } from './common/guards/password-change.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { SessionGuard } from './common/guards/session.guard.js';
import { AppThrottlerGuard, buildThrottlerOptions } from './common/guards/throttler.guard.js';
import { AppConfig, AppConfigModule } from './config/app-config.js';
import { InfraModule } from './infra/infra.module.js';
import { AppLoggerModule } from './infra/logger/logger.module.js';
import { PasswordModule } from './infra/password/password.module.js';
import { PrismaModule } from './infra/prisma/prisma.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CommentsModule } from './modules/comments/comments.module.js';
import { ConnectionsModule } from './modules/connections/connections.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { IntegrationsModule } from './modules/integrations/integrations.module.js';
import { MeModule } from './modules/me/me.module.js';
import { MediaModule } from './modules/media/media.module.js';
import { MetricsModule } from './modules/metrics/metrics.module.js';
import { PublicationsModule } from './modules/publications/publications.module.js';
import { PublishingModule } from './modules/publishing/publishing.module.js';
import { SystemModule } from './modules/system/system.module.js';
import { TextsModule } from './modules/texts/texts.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { WebhooksModule } from './modules/webhooks/webhooks.module.js';
import { WorkspacesModule } from './modules/workspaces/workspaces.module.js';
import { MetricsProvidersModule } from './providers/metrics/metrics-providers.module.js';
import { CommentProvidersModule } from './providers/comments/comment-providers.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { PublishProvidersModule } from './providers/publish/publish-providers.module.js';
import { WorkerModule } from './worker/worker.module.js';

/**
 * Grafo único para os papéis `api`, `worker` e `all` (ver main.ts).
 *
 * Donos:
 *  - Este arquivo: coordenação (os módulos de cada onda já entram aqui como esqueleto; o agente dono os preenche).
 *  - InfraModule (fila, cache, armazenamento, cofre de tokens, tempo real): agente `infra-fila`.
 *  - WorkerModule (agendador e registro de consumidores; só age quando `AppConfig.runsWorker`): agente `infra-fila`.
 *  - SystemModule (saúde, configuração pública, tempo real): agente `infra-fila`.
 *  - ProvidersModule (login oficial das redes): `oauth-redes` (Onda 2); métricas: `api-metricas` (Onda 4).
 *  - PublishProvidersModule (adaptadores de publicação, em providers/publish/): `adaptadores` (Onda 3).
 *  - ConnectionsModule (blocos, login das redes, perfis, credenciais): agente `api-conexoes` (Onda 2).
 *  - MediaModule (envio e validação dos vídeos): `api-midia` (Onda 3); `media-access.ts` é da coordenação.
 *  - TextsModule (texto por destino com IA): `api-textos` (Onda 3).
 *  - PublicationsModule (rotas de publicação): `api-publicacao` (Onda 3); `publication-state*.ts` é da coordenação.
 *  - PublishingModule (agendador e consumidores das filas de publicação): `worker-publicacao` (Onda 3).
 *  - MetricsProvidersModule (adaptadores de métricas, em providers/metrics/), MetricsModule (coleta) e
 *    DashboardModule (consultas do Dashboard): `api-metricas` (Onda 4).
 *
 * Toda rota passa pelos guardas globais abaixo: sem @Public() exige sessão; sem @Roles(...) é negada (403).
 */
@Module({
  imports: [
    // Infraestrutura (globais)
    AppConfigModule,
    AppLoggerModule,
    ThrottlerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => buildThrottlerOptions(config),
    }),
    PrismaModule,
    PasswordModule,
    AuditModule,
    InfraModule,
    WorkerModule,
    ProvidersModule,
    PublishProvidersModule,
    MetricsProvidersModule,
    CommentProvidersModule,
    // Módulos de funcionalidade. A ORDEM importa: o Nest registra as rotas na ordem dos módulos, e as rotas
    // estáticas precisam vir antes das dinâmicas do mesmo recurso (ex.: /users/algo antes de /users/:id).
    SystemModule,
    AuthModule,
    MeModule,
    WorkspacesModule,
    UsersModule,
    ConnectionsModule,
    MediaModule,
    TextsModule,
    PublicationsModule,
    PublishingModule,
    MetricsModule,
    WebhooksModule,
    DashboardModule,
    CommentsModule,
    IntegrationsModule,
  ],
  providers: [
    // Guardas GLOBAIS, nesta ordem: limite de taxa -> sessão -> CSRF -> troca de senha obrigatória -> perfis.
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: PasswordChangeGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    // Entrada validada por Zod (DTOs do pacote shared); saída SEMPRE serializada pelo schema da resposta.
    { provide: APP_PIPE, useClass: createZodValidationPipe({ strictSchemaDeclaration: false }) },
    { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
