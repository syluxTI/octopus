import { cn } from '../utils/cn';

export interface AtmosphericBackgroundProps {
  /** "soft" (padrão) para as telas de trabalho; "vivid" para login e composições de destaque. */
  intensity?: 'soft' | 'vivid';
  /** fixed = cobre a janela inteira atrás da página; absolute = cobre o contêiner pai (que precisa ser relative). */
  position?: 'fixed' | 'absolute';
  className?: string;
}

/**
 * Fundo atmosférico (guia §1): luz âmbar e ardósia difusas com grão sutil. É só pano de fundo — fica atrás do
 * conteúdo, não recebe eventos e é invisível para leitores de tela.
 */
export function AtmosphericBackground({
  intensity = 'soft',
  position = 'fixed',
  className,
}: AtmosphericBackgroundProps) {
  return (
    <div
      aria-hidden="true"
      data-testid="atmospheric-background"
      className={cn(
        'pointer-events-none inset-0 -z-10 overflow-hidden',
        position,
        intensity === 'vivid' ? 'atmosphere' : 'atmosphere-soft',
        className,
      )}
    >
      <div className="grain absolute inset-0" />
    </div>
  );
}
