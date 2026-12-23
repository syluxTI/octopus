import {
  createPublicationsRequestSchema,
  createPublicationsResponseSchema,
  idSchema,
  publicationBatchResponseSchema,
  publicationDetailSchema,
  publicationListQuerySchema,
  publicationListResponseSchema,
  updatePublicationRequestSchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

// Respostas
export class PublicationDetailDto extends createZodDto(publicationDetailSchema) {}
export class PublicationListResponseDto extends createZodDto(publicationListResponseSchema) {}
export class PublicationBatchResponseDto extends createZodDto(publicationBatchResponseSchema) {}
export class CreatePublicationsResponseDto extends createZodDto(createPublicationsResponseSchema) {}

// Entradas
export class PublicationListQueryDto extends createZodDto(publicationListQuerySchema) {}
/**
 * Só para a documentação: os corpos de criar e de alterar são validados no serviço (publication-input.ts), para
 * que "nenhum perfil" responda NO_TARGETS e texto acima do limite responda TEXT_TOO_LONG, e não um erro genérico.
 */
export class CreatePublicationsRequestDto extends createZodDto(createPublicationsRequestSchema) {}
export class UpdatePublicationRequestDto extends createZodDto(updatePublicationRequestSchema) {}

// Parâmetros de rota
export class BatchParamsDto extends createZodDto(z.object({ batchId: idSchema })) {}
export class TargetParamsDto extends createZodDto(z.object({ id: idSchema, targetId: idSchema })) {}
