import { Global, Module } from '@nestjs/common';
import { PasswordService } from './password.service.js';

/** Global: qualquer módulo injeta PasswordService sem importar este. */
@Global()
@Module({ providers: [PasswordService], exports: [PasswordService] })
export class PasswordModule {}
