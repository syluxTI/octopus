import { Global, Module } from '@nestjs/common';
import { WorkerModule } from '../../worker/worker.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionCleanupService } from './session-cleanup.service.js';
import { SessionService } from './session.service.js';

/** Global: SessionService é usado pelos guardas e por "minha conta"/usuários (derrubar sessões). */
@Global()
@Module({
  imports: [WorkerModule],
  controllers: [AuthController],
  providers: [AuthService, SessionService, SessionCleanupService],
  exports: [AuthService, SessionService],
})
export class AuthModule {}
