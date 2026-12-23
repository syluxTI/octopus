import {
  createWorkspaceRequestSchema,
  updateWorkspaceRequestSchema,
  workspaceListResponseSchema,
  workspaceSchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';

export class WorkspaceDto extends createZodDto(workspaceSchema) {}
export class WorkspaceListResponseDto extends createZodDto(workspaceListResponseSchema) {}
export class CreateWorkspaceRequestDto extends createZodDto(createWorkspaceRequestSchema) {}
export class UpdateWorkspaceRequestDto extends createZodDto(updateWorkspaceRequestSchema) {}
