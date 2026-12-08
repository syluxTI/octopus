import { classifyMetaError, isMetaError, type MetaNetwork } from '../errors/meta.errors.js';
import { asRecord, type JsonRecord, readArray, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient, ProviderHttpResponse } from '../http/provider-http.js';
import type { ProviderError } from '../provider.types.js';
import { postNotFoundError } from './metrics-common.js';

/**
 * Leitura de insights da Meta (Instagram e Facebook).
 *
 * Formato (referências `instagram-media/insights` e `video/video_insights`):
 *   {"data":[{"name":"views","period":"lifetime","values":[{"value":123}],"title":"...","id":"..."}]}
 * `total_value` só aparece quando se pede `breakdown`; é aceito como alternativa. Métrica sem dado não vem na
 * lista ("returns an empty data set instead of 0") e fica fora do mapa: o adaptador devolve `null` para ela.
 */
export function readInsightValues(body: JsonRecord): Map<string, unknown> {
  const values = new Map<string, unknown>();
  for (const item of readArray(body, 'data')) {
    const name = readString(item, 'name');
    if (!name) continue;
    const first = asRecord(readArray(item, 'values')[0]);
    const value = first && 'value' in first ? first['value'] : readRecord(item, 'total_value')?.['value'];
    if (value !== undefined && value !== null) values.set(name, value);
  }
  return values;
}

export interface MetaPostProbe {
  http: ProviderHttpClient;
  network: MetaNetwork;
  /** `https://<host>/<versão>`. */
  base: string;
  accessToken: string;
  /** Identificador do post (mídia do Instagram ou vídeo do Facebook). */
  externalId: string;
  now: Date;
}

/**
 * Classifica o erro da consulta de insights de um post e decide se o post NÃO EXISTE MAIS.
 *
 * A documentação oficial não traz um código para "objeto apagado" (a página de erros da Graph API lista só os
 * códigos comuns; o 100 aparece como "parâmetro inválido"). Por isso o adaptador não confia em um código: quando
 * a consulta de insights falha com erro definitivo de conteúdo ou desconhecido, ele lê o PRÓPRIO post
 * (`GET /<id>?fields=id`, a mesma leitura que a publicação já faz). Só se essa leitura também for recusada com
 * o código 100 o post é dado como inexistente. Se o post responde, o problema é das métricas e o erro original
 * segue; se a sonda falhar por outro motivo (rede, limite, token), vale o motivo da sonda quando for mais
 * específico, e o original nos demais casos.
 */
export async function classifyMetaPostError(
  probe: MetaPostProbe,
  response: ProviderHttpResponse,
): Promise<ProviderError> {
  const error = classifyMetaError(probe.network, response, probe.now);
  if (error.kind !== 'CONTENT' && error.kind !== 'UNKNOWN') return error;

  let node: ProviderHttpResponse;
  try {
    node = await probe.http.request({
      network: probe.network,
      url: `${probe.base}/${encodeURIComponent(probe.externalId)}`,
      query: { fields: 'id', access_token: probe.accessToken },
    });
  } catch {
    return error;
  }
  if (!isMetaError(node)) return error;
  const nodeError = classifyMetaError(probe.network, node, probe.now);
  if (nodeError.kind === 'AUTH' || nodeError.kind === 'RATE_LIMIT') return nodeError;
  const code = nodeError.code ?? '';
  return code === '100' || code.startsWith('100/') ? postNotFoundError(probe.network, node.status) : error;
}
