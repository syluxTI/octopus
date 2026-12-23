import { Injectable, Logger } from '@nestjs/common';
import { DESTINATION_RULES, type Destination, validateDestinationText } from '@octopus/shared';
import { AppException } from '../../common/app-exception.js';
import { AppConfig } from '../../config/app-config.js';
import { IntegrationSettings } from '../integrations/integration-settings.js';
import { type AiFailure, classifyAiError, readDraft, readReplyObject } from './adapt-reply.js';
import { AiClient } from './ai-client.js';
import { type DraftText, fitDestinationText } from './fit-text.js';
import { buildVariationParams, type VariationContext, versionKeys, versionsPerCall } from './vary-prompt.js';

/** Chamadas à IA em andamento ao mesmo tempo, por pedido de variações. */
const VARIATION_CONCURRENCY = 4;

const NOT_CONFIGURED_MESSAGE =
  'A variação de texto por perfil precisa da IA, que não está configurada. ' +
  'Desligue a variação por perfil ou peça ao administrador para configurar a chave em Configurações → Integrações.';
const RETRY_LATER_MESSAGE =
  'A IA está indisponível no momento e não foi possível criar os textos de cada perfil. ' +
  'Tente de novo em instantes ou desligue a variação por perfil.';
const NOT_VARIED_MESSAGE =
  'A IA não conseguiu criar os textos de cada perfil. Desligue a variação por perfil ou ajuste o texto.';

/** Um destino de um vídeo que precisa de `count` redações além do próprio texto. */
export interface VariationRequest {
  destination: Destination;
  /** Texto FINAL do destino (já validado contra as regras da rede). */
  text: DraftText;
  /** Texto-base do vídeo: só entra no ajuste determinístico, como último recurso para o título. */
  baseText: string;
  /** Quantas versões (perfis do destino além do primeiro). */
  count: number;
}

interface Batch {
  request: number;
  offset: number;
  count: number;
}

/**
 * VARIAÇÃO POR PERFIL (decisão P2) — contrato em packages/shared/src/contracts/publications.ts.
 *
 * Para cada pedido devolve `count` textos, na ordem: cada um é uma redação diferente do texto do destino, sempre
 * dentro das regras da rede, ou `null` quando a IA não entregou aquela versão de forma aproveitável (a entrega
 * fica então com o texto do destino). Uma chamada à IA por (vídeo, destino), dividida em lotes quando há perfis
 * demais ou o texto é longo. Sem chave: 409 PROVIDER_NOT_CONFIGURED; qualquer chamada que falhe: 503 AI_UNAVAILABLE
 * (quem chama não grava nada).
 */
@Injectable()
export class TextVariationService {
  private readonly logger = new Logger(TextVariationService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly integrations: IntegrationSettings,
    private readonly ai: AiClient,
  ) {}

  async vary(requests: readonly VariationRequest[]): Promise<(DraftText | null)[][]> {
    const results = requests.map((request) => new Array<DraftText | null>(request.count).fill(null));
    const batches: Batch[] = [];
    requests.forEach((request, index) => {
      const size = versionsPerCall(request.text);
      for (let offset = 0; offset < request.count; offset += size) {
        batches.push({ request: index, offset, count: Math.min(size, request.count - offset) });
      }
    });
    if (batches.length === 0) return results;
    if (!this.ai.available) throw new AppException('PROVIDER_NOT_CONFIGURED', 409, NOT_CONFIGURED_MESSAGE);

    const model = this.integrations.ai.model;
    const { env } = this.config;
    // Teto de CADA chamada; o primeiro lote que falhar interrompe os que ainda não começaram.
    const timeoutMs = env.AI_TIMEOUT_SECONDS * 1000;
    let failed = false;
    let fallbacks = 0;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (!failed && cursor < batches.length) {
        const batch = batches[cursor++] as Batch;
        const request = requests[batch.request] as VariationRequest;
        const context: VariationContext = {
          model,
          effort: env.AI_EFFORT,
          destination: request.destination,
          text: request.text,
        };
        try {
          const message = await this.ai.createMessage(buildVariationParams(context, batch.count), {
            timeoutMs,
          });
          const reply = readReplyObject(message);
          versionKeys(batch.count).forEach((key, position) => {
            const version = acceptVersion(request, readDraft(reply[key]));
            if (!version) fallbacks += 1;
            (results[batch.request] as (DraftText | null)[])[batch.offset + position] = version;
          });
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(VARIATION_CONCURRENCY, batches.length) }, worker));
    } catch (error) {
      throw this.unavailable(error, model);
    }
    if (fallbacks > 0) {
      this.logger.warn(
        `Variação por perfil (${model}): ${fallbacks} versão(ões) não aproveitada(s); ficam com o texto do destino.`,
      );
    }
    return results;
  }

  /** Falha da IA → 503 do contrato, com o motivo só no log (sem texto do usuário e sem a chave). */
  private unavailable(error: unknown, model: string): unknown {
    const failure = classifyAiError(error);
    if (!failure) return error;
    this.logFailure(failure, model);
    return new AppException(
      'AI_UNAVAILABLE',
      503,
      failure.transient ? RETRY_LATER_MESSAGE : NOT_VARIED_MESSAGE,
    );
  }

  private logFailure(failure: AiFailure, model: string): void {
    const details = Object.entries(failure.details)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${key}=${String(value)}`)
      .join(' ');
    const line = `IA (${model}): variação por perfil não concluída. motivo=${failure.reason}${details ? ` ${details}` : ''}`;
    if (failure.reason === 'account' || failure.reason === 'bad_request') this.logger.error(line);
    else this.logger.warn(line);
  }
}

/**
 * Uma versão devolvida pela IA, pronta para gravar: dentro das regras como veio, ou encaixada pelo ajuste
 * determinístico. `null` = não veio, não coube nem depois do ajuste, ou é igual ao texto do destino.
 */
function acceptVersion(request: VariationRequest, draft: DraftText | null): DraftText | null {
  if (!draft) return null;
  const { destination } = request;
  const hasTitle = DESTINATION_RULES[destination].titleMax !== null;
  let version: DraftText = { title: hasTitle ? draft.title : null, body: draft.body };
  if (validateDestinationText(destination, version).length > 0) {
    const fitted = fitDestinationText(destination, draft, request.baseText);
    version = { title: fitted.title, body: fitted.body };
    if (validateDestinationText(destination, version).length > 0) return null;
  }
  if (version.body === request.text.body && (version.title ?? null) === (request.text.title ?? null))
    return null;
  return version;
}
