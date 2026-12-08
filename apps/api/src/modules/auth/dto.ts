import { loginRequestSchema, sessionResponseSchema } from '@polvo/shared';
import { createZodDto } from 'nestjs-zod';

export class LoginRequestDto extends createZodDto(loginRequestSchema) {}
export class SessionResponseDto extends createZodDto(sessionResponseSchema) {}
