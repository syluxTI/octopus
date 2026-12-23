import {
  createUserRequestSchema,
  resetUserPasswordRequestSchema,
  updateUserRequestSchema,
  userListQuerySchema,
  userListResponseSchema,
  userSchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';

export class UserDto extends createZodDto(userSchema) {}
export class UserListQueryDto extends createZodDto(userListQuerySchema) {}
export class UserListResponseDto extends createZodDto(userListResponseSchema) {}
export class CreateUserRequestDto extends createZodDto(createUserRequestSchema) {}
export class UpdateUserRequestDto extends createZodDto(updateUserRequestSchema) {}
export class ResetUserPasswordRequestDto extends createZodDto(resetUserPasswordRequestSchema) {}
