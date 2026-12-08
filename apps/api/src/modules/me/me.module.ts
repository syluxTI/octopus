import { Module } from '@nestjs/common';
import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';
import { UserPhotoController } from './user-photo.controller.js';

@Module({ controllers: [MeController, UserPhotoController], providers: [MeService] })
export class MeModule {}
