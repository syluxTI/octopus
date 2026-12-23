import {
  dashboardQuerySchema,
  dashboardSummarySchema,
  dashboardTimeseriesSchema,
  dashboardTopVideosSchema,
  topVideosQuerySchema,
} from '@octopus/shared';
import { createZodDto } from 'nestjs-zod';

// Entradas
export class DashboardQueryDto extends createZodDto(dashboardQuerySchema) {}
export class TopVideosQueryDto extends createZodDto(topVideosQuerySchema) {}

// Respostas
export class DashboardSummaryDto extends createZodDto(dashboardSummarySchema) {}
export class DashboardTimeseriesDto extends createZodDto(dashboardTimeseriesSchema) {}
export class DashboardTopVideosDto extends createZodDto(dashboardTopVideosSchema) {}
