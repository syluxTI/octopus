import { adaptTextRequestSchema, adaptTextResponseSchema } from '@polvo/shared';
import { createZodDto } from 'nestjs-zod';

export class AdaptTextRequestDto extends createZodDto(adaptTextRequestSchema) {}
export class AdaptTextResponseDto extends createZodDto(adaptTextResponseSchema) {}
