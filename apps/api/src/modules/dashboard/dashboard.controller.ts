import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type DashboardSummary,
  type DashboardTimeseries,
  type DashboardTopVideos,
  ROLE_GROUPS,
} from '@octopus/shared';
import { ZodResponse } from 'nestjs-zod';
import type { AuthWorkspace } from '../../common/auth/auth.types.js';
import { ActiveWorkspace, Roles } from '../../common/decorators/index.js';
import { DashboardService } from './dashboard.service.js';
import {
  DashboardQueryDto,
  DashboardSummaryDto,
  DashboardTimeseriesDto,
  DashboardTopVideosDto,
  TopVideosQueryDto,
} from './dto.js';

/**
 * Dashboard — resultados das publicações feitas pelo Octopus (RF-01 a RF-06), os dois perfis de acesso, sempre na
 * área de trabalho ativa. Contrato: packages/shared/src/contracts/dashboard.ts.
 */
@ApiTags('dashboard')
@Controller('dashboard')
@Roles(...ROLE_GROUPS.ALL)
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** RF-01 e RF-03: totais do período, comparação com o período anterior e quebra por destino. */
  @Get('summary')
  @ZodResponse({ status: 200, type: DashboardSummaryDto, description: 'Totais do período e do anterior' })
  summary(
    @Query() query: DashboardQueryDto,
    @ActiveWorkspace() workspace: AuthWorkspace,
  ): Promise<DashboardSummary> {
    return this.dashboard.summary(query, workspace.id);
  }

  /** RF-05: evolução diária, um item por dia do período. */
  @Get('timeseries')
  @ZodResponse({ status: 200, type: DashboardTimeseriesDto, description: 'Um item por dia do período' })
  timeseries(
    @Query() query: DashboardQueryDto,
    @ActiveWorkspace() workspace: AuthWorkspace,
  ): Promise<DashboardTimeseries> {
    return this.dashboard.timeseries(query, workspace.id);
  }

  /** RF-06: vídeos que mais ganharam visualizações (ou engajamentos) no período. */
  @Get('top-videos')
  @ZodResponse({ status: 200, type: DashboardTopVideosDto, description: 'Melhores vídeos do período' })
  topVideos(
    @Query() query: TopVideosQueryDto,
    @ActiveWorkspace() workspace: AuthWorkspace,
  ): Promise<DashboardTopVideos> {
    return this.dashboard.topVideos(query, workspace.id);
  }
}
