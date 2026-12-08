/**
 * Leitura das dimensões de um vídeo pelo próprio navegador, antes do envio. Serve só para AVISAR quando o arquivo
 * claramente não é vertical (RN-01): quem decide é o servidor, que lê o arquivo de verdade ao concluir o envio.
 */

export interface VideoDimensions {
  width: number;
  height: number;
}

/** Quanto esperar pelo navegador. Formato que ele não sabe abrir (ex.: alguns .mov) simplesmente não responde. */
const PROBE_TIMEOUT_MS = 4000;

function readDimensions(file: File): Promise<VideoDimensions | null> {
  return new Promise((resolve) => {
    let url: string;
    try {
      url = URL.createObjectURL(file);
    } catch {
      resolve(null);
      return;
    }
    const video = document.createElement('video');
    let done = false;
    const finish = (result: VideoDimensions | null) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () =>
      finish(video.videoWidth > 0 && video.videoHeight > 0 ? { width: video.videoWidth, height: video.videoHeight } : null);
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/**
 * Indireção para os testes: o jsdom não abre vídeos, então eles trocam `videoProbe.read`. O navegador já devolve
 * largura e altura com a rotação gravada no arquivo aplicada.
 */
export const videoProbe = {
  read: readDimensions,
};

/** "Claramente não é vertical": deitado ou quadrado. Proporções verticais fora de 9:16 ficam para o servidor. */
export function isClearlyNotVertical(dimensions: VideoDimensions): boolean {
  return dimensions.width >= dimensions.height;
}
