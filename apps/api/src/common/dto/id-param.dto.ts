import { idSchema } from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** Parâmetro de rota `:id` (UUID). Uso: `@Param() params: IdParamDto`. */
export class IdParamDto extends createZodDto(z.object({ id: idSchema })) {}
