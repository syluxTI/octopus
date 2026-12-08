import { Module } from '@nestjs/common';
import { SystemModule } from '../modules/system/system.module.js';
import { ConsumerRegistry } from './consumer-registry.js';
import { SchedulerService } from './scheduler.service.js';
import { WorkerHealthServer } from './worker-health.server.js';

/**
 * Lado "worker" do processo: agendador (`SchedulerService`) e consumidores das filas (`ConsumerRegistry`).
 * Só age quando `AppConfig.runsWorker`. Dono: agente `infra-fila` (Onda 1).
 *
 * As ondas seguintes importam este módulo e, no `onModuleInit` dos seus serviços, chamam
 * `scheduler.registerJob(...)` e `consumers.register(fila, handler)`.
 * Com o papel exatamente `worker` (sem o HTTP do Nest), `WorkerHealthServer` responde GET /health em PORT.
 */
@Module({
  imports: [SystemModule],
  providers: [SchedulerService, ConsumerRegistry, WorkerHealthServer],
  exports: [SchedulerService, ConsumerRegistry],
})
export class WorkerModule {}
