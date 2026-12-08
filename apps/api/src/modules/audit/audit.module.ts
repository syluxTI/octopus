import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';

/** Global: qualquer módulo (API ou worker) injeta AuditService sem importar este. */
@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
