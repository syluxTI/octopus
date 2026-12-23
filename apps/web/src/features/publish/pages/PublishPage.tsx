import { idSchema, type Destination, type Profile } from '@octopus/shared';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router';
import { PUBLISH_REUSE_PARAM, publishBatchPath } from '@/app/paths';
import { formatLongDate, formatTime, InlineAlert, notify, Spinner } from '@/design-system';
import { useCurrentUser, useSession } from '@/features/auth/session';
import { useBlocks } from '@/features/connections/queries';
import { errorMessage } from '@/lib/api';
import { useAppConfig } from '@/lib/use-app-config';
import { ProfilesStep } from '../components/ProfilesStep';
import { PublishBar } from '../components/PublishBar';
import { TextStep } from '../components/TextStep';
import { VideoStep } from '../components/VideoStep';
import { WhenStep } from '../components/WhenStep';
import { countedVideos, getDraftStore, SPARE_TEXT, type PublishDraftStore } from '../draft-store';
import {
  buildRequest,
  collectIssues,
  destinationsOf,
  effectiveTargets,
  mapPublishError,
  profileGroups,
  publishSummary,
  scheduledInstant,
  staggerForecast,
  stepTitleId,
  suggestedYoutubeDestination,
  type ServerProblem,
  type ShortcutContext,
  type StepId,
} from '../publish-model';
import { useCreatePublications, useReuseSource, type ReuseSource } from '../queries';

/** O relógio da tela: o agendamento precisa estar no futuro, então "agora" é conferido de tempos em tempos. */
function useNow(intervalMs = 15_000): [number, () => number] {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  const refresh = useCallback(() => {
    const current = Date.now();
    setNow(current);
    return current;
  }, []);
  return [now, refresh];
}

/**
 * Enquanto a tela está aberta, um arquivo solto FORA da área de envio (ou nela, quando não está aceitando) não faz
 * nada. Sem isto o navegador abriria o arquivo no lugar do Octopus, e o rascunho se perderia.
 */
function useIgnoreStrayFileDrops(): void {
  useEffect(() => {
    const ignore = (event: DragEvent): void => {
      const transfer = event.dataTransfer;
      // Quem já tratou o evento (a área de envio) decide; arrastar texto ou links segue como no navegador.
      if (event.defaultPrevented || !transfer || !Array.from(transfer.types).includes('Files')) return;
      event.preventDefault();
      transfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', ignore);
    window.addEventListener('drop', ignore);
    return () => {
      window.removeEventListener('dragover', ignore);
      window.removeEventListener('drop', ignore);
    };
  }, []);
}

/** Leva o foco (e a rolagem) até o título do passo. */
function focusStep(step: StepId): void {
  const title = document.getElementById(stepTitleId(step));
  if (!title) return;
  title.focus({ preventScroll: true });
  if (typeof title.scrollIntoView === 'function')
    title.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/** Reutilizar (RF-25): põe no rascunho o vídeo e o texto-base da publicação de origem. */
function applyReuse(store: PublishDraftStore, source: ReuseSource): void {
  const { publication, media } = source;
  const goneTitle = source.purged
    ? 'O arquivo do vídeo desta publicação foi removido para liberar espaço'
    : 'O vídeo desta publicação não está mais disponível';
  const draft = store.getState();
  const existing = media ? draft.videos.find((video) => video.mediaId === media.id) : undefined;

  if (existing) {
    store.setActiveVideo(existing.key);
    if (existing.text.baseText.trim() === '') store.setBaseText(existing.key, publication.baseText);
    notify.info('Esse vídeo já está no rascunho');
    return;
  }
  if (media) {
    const hadDraft = draft.videos.length > 0;
    const result = store.addAssets([media], publication.baseText);
    if (result.added === 0) {
      notify.error('O lote já está cheio', 'Publique ou remova um vídeo para reutilizar esta publicação.');
    } else if (hadDraft) {
      notify.info('Vídeo acrescentado ao rascunho', 'O que você já tinha preparado continua aqui.');
    }
    return;
  }
  // O vídeo saiu da biblioteca: o texto ainda serve, se não houver outro em andamento.
  if (countedVideos(draft).length === 0 && draft.spareText.baseText.trim() === '') {
    store.setBaseText(SPARE_TEXT, publication.baseText);
    notify.info(goneTitle, 'O texto-base foi trazido; envie o vídeo de novo.');
  } else {
    notify.info(goneTitle, 'O rascunho que você já tinha continua como estava.');
  }
}

/**
 * /publicar — o mesmo vídeo vertical em vários perfis com um clique (RF-07 a RF-13, RF-25): vídeos, texto de cada
 * rede, perfis, quando e o botão único. O rascunho vive fora da página (draft-store.ts): sair da aba e voltar
 * não perde nada, e os envios em andamento continuam.
 */
export default function PublishPage() {
  const user = useCurrentUser();
  const { activeWorkspace } = useSession();
  const store = getDraftStore(`${user.id}:${activeWorkspace?.id ?? ''}`);
  const draft = useSyncExternalStore(store.subscribe, store.getState);

  const navigate = useNavigate();
  const config = useAppConfig();
  const blocks = useBlocks();
  const create = useCreatePublications();
  const [now, refreshNow] = useNow();
  const [problems, setProblems] = useState<ServerProblem[]>([]);
  const [activeDestination, setActiveDestination] = useState<Destination | null>(null);
  useIgnoreStrayFileDrops();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // ── Perfis e alvos ─────────────────────────────────────────────────────────
  const groups = useMemo(() => profileGroups(blocks.data?.items ?? []), [blocks.data]);
  const profiles = useMemo(
    () =>
      new Map<string, Profile>(
        groups.flatMap((group) => group.entries.map((entry) => [entry.profile.id, entry.profile] as const)),
      ),
    [groups],
  );

  const videos = countedVideos(draft);
  const context: ShortcutContext = { groups, youtube: suggestedYoutubeDestination(videos) };
  const targets = effectiveTargets(draft.targets, context);
  const destinations = destinationsOf(targets);
  const issues = collectIssues({ draft, targets, now });
  const summary = publishSummary(videos.length, targets);
  const instant = draft.mode === 'SCHEDULED' ? scheduledInstant(draft.scheduleDay, draft.scheduleTime) : null;
  const scheduleLabel =
    instant && instant.getTime() > now ? `${formatLongDate(instant)} às ${formatTime(instant)}` : null;
  const hasTiktok = destinations.includes('TIKTOK_VIDEO');
  const forecast = staggerForecast(targets, draft.staggerMinutes);
  const aiEnabled = config.data?.aiEnabled ?? null;

  // Sem IA no servidor a variação por perfil não existe: a opção volta a desligada (o rascunho pode ser antigo).
  useEffect(() => {
    if (aiEnabled === false && draft.varyTextPerProfile) store.setPublishOptions({ varyTextPerProfile: false });
  }, [aiEnabled, draft.varyTextPerProfile, store]);

  const problemsOf = (step: ServerProblem['step']) => problems.filter((problem) => problem.step === step);
  const dismiss = (step: ServerProblem['step']) =>
    setProblems((current) => current.filter((problem) => problem.step !== step));

  const goTo = (target: {
    step: StepId;
    videoKey?: string | undefined;
    destination?: Destination | undefined;
  }) => {
    if (target.videoKey) store.setActiveVideo(target.videoKey);
    if (target.destination) setActiveDestination(target.destination);
    focusStep(target.step);
  };

  // ── Publicar ───────────────────────────────────────────────────────────────
  const publish = () => {
    // Já há uma publicação deste rascunho a caminho (mesmo que pedida antes de a pessoa sair desta aba e voltar).
    if (store.getState().publishing) return;
    // O relógio andou desde a última conferência: o agendamento pode ter ficado no passado.
    const current = store.getState();
    const [firstIssue] = collectIssues({ draft: current, targets, now: refreshNow() });
    if (firstIssue) {
      goTo(firstIssue);
      return;
    }
    // Sem IA neste servidor, a variação por perfil nunca é pedida.
    const request = buildRequest(
      aiEnabled === false ? { ...current, varyTextPerProfile: false } : current,
      targets,
    );
    const scheduled = current.mode === 'SCHEDULED';
    // A trava fica no rascunho: termina no sucesso (rascunho zerado) ou no erro, com esta tela aberta ou não.
    if (!store.beginPublish()) return;
    setProblems([]);
    create.mutateAsync(request).then(
      (response) => {
        // Vale mesmo se a pessoa mudou de aba enquanto o servidor respondia: o rascunho publicado não fica para trás.
        store.reset();
        notify.success(scheduled ? 'Publicação agendada' : 'Publicação criada', summary.text);
        if (mounted.current) void navigate(publishBatchPath(response.batchId));
      },
      (error: unknown) => {
        // Os passos voltam a aceitar foco e edição já, antes de a tela apontar onde está o problema.
        flushSync(() => store.endPublish());
        const mapped = mapPublishError(error, { request, videos: current.videos, profiles });
        if (!mounted.current) {
          notify.error('Não foi possível publicar', mapped[0]?.messages[0] ?? errorMessage(error));
          return;
        }
        setProblems(mapped);
        const first = mapped.find((problem) => problem.step !== 'general');
        if (first && first.step !== 'general')
          goTo({ step: first.step, videoKey: first.videoKey, destination: first.destination });
      },
    );
  };

  /** A IA recusou a criação com variação por perfil: desliga a opção e publica com o texto de cada rede. */
  const publishWithoutVariation = () => {
    store.setPublishOptions({ varyTextPerProfile: false });
    publish();
  };

  // ── Reutilizar (?reutilizar=<id>) ──────────────────────────────────────────
  const [searchParams, setSearchParams] = useSearchParams();
  const reuseParam = searchParams.get(PUBLISH_REUSE_PARAM);
  const reuseId = reuseParam !== null && idSchema.safeParse(reuseParam).success ? reuseParam : null;
  const reuse = useReuseSource(reuseId);
  const handledReuse = useRef<string | null>(null);
  const clearReuse = useCallback(() => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(PUBLISH_REUSE_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  useEffect(() => {
    if (reuseParam === null) {
      handledReuse.current = null;
      return;
    }
    if (handledReuse.current === reuseParam) return;
    if (reuseId === null) {
      handledReuse.current = reuseParam;
      notify.error('Não foi possível reutilizar', 'O endereço não aponta para uma publicação válida.');
      clearReuse();
      return;
    }
    if (!reuse.data) return;
    handledReuse.current = reuseParam;
    applyReuse(store, reuse.data);
    clearReuse();
  }, [reuseParam, reuseId, reuse.data, store, clearReuse]);

  return (
    <div className="flex flex-col gap-5">
      <div className="min-w-0">
        <h1 className="page-title text-fg">Publicar</h1>
        <p className="body-text mt-1 max-w-prose-box text-fg-muted">
          Envie o vídeo uma vez, ajuste o texto de cada rede, marque os perfis e publique tudo com um clique.
        </p>
      </div>

      {config.isError && !config.data ? (
        <InlineAlert title="Não foi possível carregar a configuração">
          {errorMessage(config.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void config.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : null}

      {reuseId !== null && reuse.isError ? (
        <InlineAlert title="Não foi possível carregar a publicação a reutilizar">
          {errorMessage(reuse.error)}{' '}
          <span className="inline-flex flex-wrap gap-x-4">
            <button type="button" className="font-semibold underline" onClick={() => void reuse.refetch()}>
              Tentar de novo
            </button>
            <button type="button" className="font-semibold underline" onClick={clearReuse}>
              Seguir sem reutilizar
            </button>
          </span>
        </InlineAlert>
      ) : reuseId !== null && !reuse.data ? (
        <p role="status" className="body-text flex items-center gap-2 text-fg-muted">
          <Spinner size="sm" decorative />
          Trazendo o vídeo e o texto da publicação a reutilizar
        </p>
      ) : null}

      {/* Enquanto a publicação está a caminho, os passos não aceitam mudança: o que foi enviado é o que está na tela. */}
      <div className="grid items-start gap-cards xl:grid-cols-2">
        <div inert={draft.publishing} className="flex min-w-0 flex-col gap-cards">
          <VideoStep
            store={store}
            draft={draft}
            maxBytes={config.data?.mediaMaxBytes ?? null}
            problems={problemsOf('videos')}
            onDismissProblems={() => dismiss('videos')}
          />
          <TextStep
            store={store}
            draft={draft}
            destinations={destinations}
            aiEnabled={aiEnabled}
            activeDestination={activeDestination}
            onActiveDestinationChange={setActiveDestination}
            problems={problemsOf('text')}
            onDismissProblems={() => dismiss('text')}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-cards">
          <div inert={draft.publishing} className="contents">
            <ProfilesStep
              store={store}
              draft={draft}
              loading={blocks.isPending}
              loadError={blocks.isError ? errorMessage(blocks.error) : null}
              onRetryLoad={() => void blocks.refetch()}
              groups={groups}
              context={context}
              targets={targets}
              destinations={destinations}
              videoCount={videos.length}
              problems={problemsOf('profiles')}
              onDismissProblems={() => dismiss('profiles')}
            />
            <WhenStep
              store={store}
              draft={draft}
              now={now}
              targets={targets}
              aiEnabled={aiEnabled}
              problems={problemsOf('when')}
              onDismissProblems={() => dismiss('when')}
              onPublishWithoutVariation={publishWithoutVariation}
            />
          </div>
          <PublishBar
            summary={summary}
            issues={issues}
            onGoToIssue={goTo}
            mode={draft.mode}
            scheduleLabel={scheduleLabel}
            tiktok={hasTiktok}
            variation={draft.varyTextPerProfile && aiEnabled !== false}
            staggerNote={forecast ? forecast.text : null}
            pending={draft.publishing}
            onPublish={publish}
            problems={problemsOf('general')}
            onDismissProblems={() => dismiss('general')}
          />
        </div>
      </div>
    </div>
  );
}
