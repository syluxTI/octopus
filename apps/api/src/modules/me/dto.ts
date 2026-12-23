import { changePasswordRequestSchema, myAccountSchema, updateMyAccountRequestSchema } from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';

export class MyAccountDto extends createZodDto(myAccountSchema) {}
export class UpdateMyAccountRequestDto extends createZodDto(updateMyAccountRequestSchema) {}
export class ChangePasswordRequestDto extends createZodDto(changePasswordRequestSchema) {}
