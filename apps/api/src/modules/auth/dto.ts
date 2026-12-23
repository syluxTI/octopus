import { loginRequestSchema, sessionResponseSchema } from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';

export class LoginRequestDto extends createZodDto(loginRequestSchema) {}
export class SessionResponseDto extends createZodDto(sessionResponseSchema) {}
