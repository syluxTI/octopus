import {
  authorizeResponseSchema,
  blockListResponseSchema,
  blockSchema,
  connectionSchema,
  createBlockRequestSchema,
  facebookPagesResponseSchema,
  idSchema,
  networkParamSchema,
  profileListQuerySchema,
  profileListResponseSchema,
  profileSchema,
  selectFacebookPagesRequestSchema,
  updateBlockRequestSchema,
  updateProfileRequestSchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

// Blocos
export class BlockDto extends createZodDto(blockSchema) {}
export class BlockListResponseDto extends createZodDto(blockListResponseSchema) {}
export class CreateBlockRequestDto extends createZodDto(createBlockRequestSchema) {}
export class UpdateBlockRequestDto extends createZodDto(updateBlockRequestSchema) {}

// Conexões
export class ConnectionDto extends createZodDto(connectionSchema) {}
export class AuthorizeResponseDto extends createZodDto(authorizeResponseSchema) {}
/** `/blocks/:id/connections/:network/...` — a rede vem em minúsculas na URL. */
export class BlockNetworkParamsDto extends createZodDto(
  z.object({ id: idSchema, network: networkParamSchema }),
) {}

// Fanpages do Facebook
export class FacebookPagesResponseDto extends createZodDto(facebookPagesResponseSchema) {}
/** O schema só protege o tamanho do corpo; mais de 5 fanpages responde TOO_MANY_PAGES, conferido no serviço. */
export class SelectFacebookPagesRequestDto extends createZodDto(selectFacebookPagesRequestSchema) {}

// Perfis
export class ProfileDto extends createZodDto(profileSchema) {}
export class ProfileListQueryDto extends createZodDto(profileListQuerySchema) {}
export class ProfileListResponseDto extends createZodDto(profileListResponseSchema) {}
export class UpdateProfileRequestDto extends createZodDto(updateProfileRequestSchema) {}
