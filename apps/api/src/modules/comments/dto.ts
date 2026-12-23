import {
  commentListQuerySchema,
  commentListResponseSchema,
  commentSchema,
  commentSettingsSchema,
  commentSummarySchema,
  commentSyncResponseSchema,
  replyCommentRequestSchema,
  updateCommentSettingsRequestSchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';

export class CommentListQueryDto extends createZodDto(commentListQuerySchema) {}
export class CommentListResponseDto extends createZodDto(commentListResponseSchema) {}
export class CommentDto extends createZodDto(commentSchema) {}
export class CommentSummaryDto extends createZodDto(commentSummarySchema) {}
export class CommentSyncResponseDto extends createZodDto(commentSyncResponseSchema) {}
export class ReplyCommentRequestDto extends createZodDto(replyCommentRequestSchema) {}
export class CommentSettingsDto extends createZodDto(commentSettingsSchema) {}
export class UpdateCommentSettingsRequestDto extends createZodDto(updateCommentSettingsRequestSchema) {}
