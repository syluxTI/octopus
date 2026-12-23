import {
  createUploadRequestSchema,
  mediaAssetSchema,
  mediaListQuerySchema,
  mediaListResponseSchema,
  uploadPartParamsSchema,
  uploadPartResponseSchema,
  uploadSessionSchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';

export class MediaAssetDto extends createZodDto(mediaAssetSchema) {}
export class MediaListQueryDto extends createZodDto(mediaListQuerySchema) {}
export class MediaListResponseDto extends createZodDto(mediaListResponseSchema) {}
export class CreateUploadRequestDto extends createZodDto(createUploadRequestSchema) {}
export class UploadSessionDto extends createZodDto(uploadSessionSchema) {}
export class UploadPartParamsDto extends createZodDto(uploadPartParamsSchema) {}
export class UploadPartResponseDto extends createZodDto(uploadPartResponseSchema) {}
