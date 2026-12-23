import {
  COMMENT_BLOCKLIST_MAX_TERMS,
  COMMENT_BLOCKLIST_TERM_MAX,
  COMMENT_TONE_MAX,
  updateCommentSettingsRequestSchema,
  type CommentSettings,
  type UpdateCommentSettingsRequest,
} from '@octopus/shared';
import { Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useLocation } from 'react-router';
import { COMMENT_SETTINGS_ANCHOR } from '@/app/paths';
import {
  Button,
  Card,
  CardHeader,
  Field,
  formatNumber,
  formatRelativeDateTime,
  InlineAlert,
  Input,
  notify,
  Skeleton,
  Switch,
  Textarea,
} from '@/design-system';
import { useCommentSettings, useUpdateCommentSettings } from '@/features/comments/queries';
import { errorMessage } from '@/lib/api';
import { useAppConfig } from '@/lib/use-app-config';

type Draft = UpdateCommentSettingsRequest;

const toDraft = (settings: CommentSettings): Draft => ({
  enabled: settings.enabled,
  autoSuggest: settings.autoSuggest,
  tone: settings.tone,
  blocklist: settings.blocklist,
});

/** Compara termos como o servidor: sem diferenciar maiúsculas e acentos. */
const foldTerm = (term: string): string =>
  term
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const sameDraft = (a: Draft, b: Draft): boolean =>
  a.enabled === b.enabled &&
  a.autoSuggest === b.autoSuggest &&
  a.tone.trim() === b.tone.trim() &&
  a.blocklist.length === b.blocklist.length &&
  a.blocklist.every((term, index) => term === b.blocklist[index]);

/**
 * Preferências de comentários da área de trabalho ativa (GET/PUT /comments/settings), para todos os perfis de
 * acesso: ligar a coleta, pedir a sugestão da IA assim que o comentário chega, tom das respostas e lista de
 * bloqueio. Em qualquer combinação, nenhuma resposta sai sem uma pessoa aprovar.
 */
export function CommentSettingsCard({ className }: { className?: string }) {
  const titleId = useId();
  const location = useLocation();
  const cardRef = useRef<HTMLElement>(null);
  const settings = useCommentSettings();
  const update = useUpdateCommentSettings();
  const config = useAppConfig();

  const [draft, setDraft] = useState<Draft | null>(null);
  const [term, setTerm] = useState('');
  const [termError, setTermError] = useState<string | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);

  // O formulário abre com o que o servidor tem; enquanto a pessoa não mexe, acompanha as releituras.
  const saved = settings.data ? toDraft(settings.data) : null;
  const current = draft ?? saved;
  const dirty = Boolean(draft && saved && !sameDraft(draft, saved));
  const change = (patch: Partial<Draft>) => {
    if (!current) return;
    setFormError(null);
    setDraft({ ...current, ...patch });
  };

  // Chegou por "/configuracoes#comentarios" (botão "Ligar a coleta" da aba Comentários): traz o cartão à vista.
  const anchored = location.hash === `#${COMMENT_SETTINGS_ANCHOR}`;
  const ready = Boolean(settings.data);
  useEffect(() => {
    if (anchored && ready) cardRef.current?.scrollIntoView({ block: 'start' });
  }, [anchored, ready]);

  const addTerm = () => {
    if (!current) return;
    const value = term.trim();
    if (!value) {
      setTermError('Escreva o termo');
      return;
    }
    if (value.length > COMMENT_BLOCKLIST_TERM_MAX) {
      setTermError(`O termo pode ter até ${COMMENT_BLOCKLIST_TERM_MAX} caracteres`);
      return;
    }
    if (current.blocklist.some((existing) => foldTerm(existing) === foldTerm(value))) {
      setTermError('Este termo já está na lista');
      return;
    }
    if (current.blocklist.length >= COMMENT_BLOCKLIST_MAX_TERMS) {
      setTermError(`A lista aceita até ${formatNumber(COMMENT_BLOCKLIST_MAX_TERMS)} termos`);
      return;
    }
    change({ blocklist: [...current.blocklist, value] });
    setTerm('');
    setTermError(undefined);
  };
  const onTermKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    // Enter no campo acrescenta o termo; não envia o formulário.
    event.preventDefault();
    addTerm();
  };
  const removeTerm = (removed: string) => {
    if (current) change({ blocklist: current.blocklist.filter((existing) => existing !== removed) });
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!current) return;
    setFormError(null);
    const request = updateCommentSettingsRequestSchema.safeParse(current);
    if (!request.success) {
      setFormError(request.error.issues[0]?.message ?? 'Confira os campos');
      return;
    }
    update.mutate(request.data, {
      onSuccess: () => {
        setDraft(null);
        notify.success('Preferências de comentários salvas');
      },
      onError: (error) => setFormError(errorMessage(error)),
    });
  };

  return (
    <Card
      as="section"
      ref={cardRef}
      id={COMMENT_SETTINGS_ANCHOR}
      aria-labelledby={titleId}
      className={`scroll-mt-24 ${className ?? ''}`}
    >
      <CardHeader
        titleId={titleId}
        title="Comentários"
        description="Como o Octopus trata os comentários das publicações desta área de trabalho (Instagram, Facebook e YouTube)."
      />

      {!current ? (
        settings.isError ? (
          <InlineAlert title="Não foi possível carregar as preferências">
            {errorMessage(settings.error)}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void settings.refetch()}>
              Tentar de novo
            </button>
          </InlineAlert>
        ) : (
          <div aria-busy="true" className="flex flex-col gap-4">
            <p role="status" className="sr-only">
              Carregando as preferências de comentários
            </p>
            <Skeleton shape="block" className="h-11" />
            <Skeleton shape="block" className="h-11" />
            <Skeleton shape="block" className="h-24" />
          </div>
        )
      ) : (
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
          <InlineAlert tone="info" title="Nenhuma resposta sai sem aprovação">
            O Octopus só sugere. Cada resposta precisa ser aprovada por uma pessoa na aba Comentários antes de ir para a
            rede, e o texto aprovado é exatamente o que é publicado.
          </InlineAlert>

          {formError ? <InlineAlert>{formError}</InlineAlert> : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <Switch
              checked={current.enabled}
              onCheckedChange={(enabled) => change({ enabled })}
              label="Coletar comentários"
              description="Busca, de tempos em tempos, os comentários das publicações que já estão no ar."
            />
            <Switch
              checked={current.autoSuggest}
              onCheckedChange={(autoSuggest) => change({ autoSuggest })}
              label="Sugerir a resposta automaticamente"
              description={
                config.data && !config.data.aiEnabled
                  ? 'Sem chave da IA configurada, as sugestões ficam desligadas: as respostas são escritas à mão.'
                  : 'A IA prepara a sugestão assim que o comentário chega. Desligado, só quando você pedir.'
              }
            />
          </div>

          <Field
            label="Tom e orientações para a IA"
            hint="Ex.: simpático e breve, sem emojis, trate por você, não fale de preços."
          >
            <Textarea
              rows={3}
              value={current.tone}
              limit={COMMENT_TONE_MAX}
              maxLength={COMMENT_TONE_MAX}
              onChange={(event) => change({ tone: event.target.value })}
            />
          </Field>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end gap-2">
              <Field
                label="Lista de bloqueio"
                hint="Comentário com um destes termos fica em “Bloqueados”, sem sugestão da IA (não diferencia maiúsculas nem acentos)."
                error={termError}
                className="min-w-0 flex-1 basis-64"
              >
                <Input
                  value={term}
                  maxLength={COMMENT_BLOCKLIST_TERM_MAX}
                  placeholder="Novo termo"
                  onChange={(event) => {
                    setTerm(event.target.value);
                    if (termError) setTermError(undefined);
                  }}
                  onKeyDown={onTermKeyDown}
                />
              </Field>
            </div>
            <div>
              <Button leftIcon={<Plus />} onClick={addTerm}>
                Adicionar termo
              </Button>
            </div>
            {current.blocklist.length > 0 ? (
              <ul aria-label="Termos bloqueados" className="flex list-none flex-wrap gap-2">
                {current.blocklist.map((existing) => (
                  <li
                    key={existing}
                    className="card-label inline-flex h-pill-sm max-w-full items-center gap-1 rounded-pill border border-line-control pl-3 pr-1 text-fg"
                  >
                    <span className="truncate">{existing}</span>
                    <button
                      type="button"
                      aria-label={`Remover o termo ${existing}`}
                      onClick={() => removeTerm(existing)}
                      className="touch-target inline-grid size-6 shrink-0 place-items-center rounded-pill text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
                    >
                      <X aria-hidden="true" className="size-3.5 stroke-[1.75]" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="micro-meta text-fg-secondary">Nenhum termo bloqueado.</p>
            )}
            <p className="micro-meta tabular text-fg-secondary">
              {formatNumber(current.blocklist.length)} de {formatNumber(COMMENT_BLOCKLIST_MAX_TERMS)} termos
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" loading={update.isPending} disabled={!dirty}>
              Salvar preferências
            </Button>
            {dirty ? (
              <Button variant="ghost" disabled={update.isPending} onClick={() => setDraft(null)}>
                Descartar alterações
              </Button>
            ) : null}
            {settings.data?.updatedAt ? (
              <p className="micro-meta text-fg-secondary">
                Salvo pela última vez {formatRelativeDateTime(settings.data.updatedAt)}
              </p>
            ) : null}
          </div>
        </form>
      )}
    </Card>
  );
}
