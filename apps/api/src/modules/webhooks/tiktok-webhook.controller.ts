import { Controller, HttpCode, Logger, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public, RawResponse } from '../../common/decorators/index.js';
import { describeError } from '../publishing/publishing.utils.js';
import { TIKTOK_SIGNATURE_HEADER } from './tiktok-signature.js';
import { TikTokWebhookService } from './tiktok-webhook.service.js';
import type { RawBodyRequest } from './webhook-raw-body.js';

/** Tempo que a resposta espera o tratamento; passado disso, responde 200 e o tratamento termina em segundo plano. */
export const TIKTOK_WEBHOOK_REPLY_DEADLINE_MS = 2_500;

/**
 * POST /api/v1/webhooks/tiktok — avisos do TikTok (docs/integracoes.md §8.11). PÚBLICA: quem chama é o servidor do
 * TikTok, sem sessão nem cabeçalho de CSRF (como o retorno do login das redes); a proteção é a assinatura
 * `TikTok-Signature`, conferida sobre o corpo bruto ANTES de qualquer leitura. Fora do limite de taxa por IP: os
 * avisos de todas as contas chegam dos mesmos servidores.
 *
 * A doc pede 200 imediato: a resposta sai assim que o aviso é tratado ou, se demorar, depois de
 * `TIKTOK_WEBHOOK_REPLY_DEADLINE_MS` (o tratamento continua; se falhar, o acompanhamento periódico do rascunho
 * cobre). 503 só quando o aviso precisa ser reenviado pelo TikTok.
 */
@ApiTags('webhooks')
@Controller('webhooks')
export class TikTokWebhookController {
  private readonly logger = new Logger(TikTokWebhookController.name);

  constructor(private readonly webhook: TikTokWebhookService) {}

  @Post('tiktok')
  @Public()
  @RawResponse()
  @SkipThrottle({ default: true, 'ip-ceiling': true })
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async receive(@Req() request: RawBodyRequest, @Res() response: Response): Promise<void> {
    // Sem o corpo bruto (leitor não instalado), confere sobre o JSON reescrito: se não bater, é recusado.
    const rawBody = request.rawBody ?? Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');
    const header = request.headers[TIKTOK_SIGNATURE_HEADER];
    this.webhook.assertAuthentic(rawBody, typeof header === 'string' ? header : undefined);

    const work = this.webhook.process(rawBody).catch((error: unknown) => {
      this.logger.error(`Aviso do TikTok não tratado: ${describeError(error)}`);
      return 'error' as const;
    });
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      work,
      new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), TIKTOK_WEBHOOK_REPLY_DEADLINE_MS);
        timer.unref();
      }),
    ]);
    if (timer) clearTimeout(timer);
    // Falha interna ou entrega ainda sendo gravada: o TikTok reenvia (por até 72 horas).
    if (result === 'error' || result === 'retry') {
      response.status(503).json({ ok: false });
      return;
    }
    response.status(200).json({ ok: true });
  }
}
