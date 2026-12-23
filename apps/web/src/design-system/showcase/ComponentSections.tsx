import { PHOTO_MAX_BYTES, PHOTO_MIME_TYPES, type User } from '@octopus/shared';
import {
  ArrowRight,
  Bell,
  Camera,
  Clapperboard,
  Ellipsis,
  Inbox,
  KeyRound,
  Lock,
  Menu as MenuIcon,
  Music2,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { useState } from 'react';
import { Button } from '../actions/Button';
import { IconButton } from '../actions/IconButton';
import { Logo } from '../brand/Logo';
import { DotMatrix } from '../charts/DotMatrix';
import { MiniBars } from '../charts/MiniBars';
import { PeakCurve } from '../charts/PeakCurve';
import { Avatar } from '../data/Avatar';
import { DataTable, type DataTableColumn } from '../data/DataTable';
import { KpiCard } from '../data/KpiCard';
import { KpiGrid } from '../data/KpiGrid';
import { NetworkBadge } from '../data/NetworkBadge';
import { Pagination } from '../data/Pagination';
import {
  ConnectionStatusPill,
  MediaStatusPill,
  PublicationStatusPill,
  StatusPill,
  TargetStatusPill,
  UserStatusPill,
} from '../data/StatusPill';
import type { StatusTone } from '../data/status-tones';
import { DetailPanel } from '../feedback/DetailPanel';
import { ConfirmDialog, Dialog, SidePanel } from '../feedback/Dialog';
import { EmptyState } from '../feedback/EmptyState';
import { InlineAlert } from '../feedback/InlineAlert';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tooltip } from '../feedback/Menu';
import { notify } from '../feedback/notify';
import { ProgressBar } from '../feedback/ProgressBar';
import { Skeleton } from '../feedback/Skeleton';
import { Spinner } from '../feedback/Spinner';
import { Checkbox } from '../forms/Checkbox';
import { Field } from '../forms/Field';
import { FileDropzone } from '../forms/FileDropzone';
import { ImageUpload } from '../forms/ImageUpload';
import { Input, PasswordInput, SearchInput } from '../forms/Input';
import { Select } from '../forms/Select';
import { Switch } from '../forms/Switch';
import { Textarea } from '../forms/Textarea';
import { AppHeader } from '../navigation/AppHeader';
import { PillNav } from '../navigation/PillNav';
import { PillSelector } from '../navigation/PillSelector';
import { TogglePill } from '../navigation/TogglePill';
import { AtmosphericBackground } from '../surfaces/AtmosphericBackground';
import { Card } from '../surfaces/Card';
import { DarkPanel } from '../surfaces/DarkPanel';
import { formatRelativeDateTime, splitCompact, splitNumber, splitPercent } from '../utils/format';
import { sampleUsers } from './sample-data';
import { ShowcaseSection, Specimen } from './ShowcaseSection';
import {
  CONNECTION_STATUSES,
  MEDIA_STATUSES,
  NETWORKS,
  PUBLICATION_STATUSES,
  ROLE_LABELS,
  TARGET_STATUSES,
  USER_STATUSES,
} from '@octopus/shared';

const demo = (label: string) => ({ label, onClick: () => notify.info('Exemplo da vitrine', label) });

// ── Cartão de indicador ──────────────────────────────────────────────────────
export function KpiSection() {
  const [featuredId, setFeaturedId] = useState('alcance');
  return (
    <ShowcaseSection
      id="kpi"
      title="Cartão de indicador"
      description="Guia §5.1. Ícone circular no topo esquerdo, ação com seta diagonal no topo direito, rótulo, e na base o número (inteiro grande, fração pequena) com o micrográfico alinhado à linha de base."
    >
      <div className="grid gap-cards sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          icon={<Camera />}
          label="Padrão"
          hint="Com micrográfico e ação"
          value={splitCompact(52340)}
          chart={<MiniBars values={[3, 5, 4, 7, 6, 9, 8]} label="Exemplo: sete dias em alta" />}
          action={demo('Ação do cartão padrão')}
        />
        <KpiCard
          icon={<Music2 />}
          label="Alerta"
          alert="Conexão expirada"
          value={splitCompact(38120)}
          chart={<PeakCurve values={[6, 7, 5, 4, 3, 2]} peaks={1} label="Exemplo: queda nos últimos dias" />}
          action={demo('Ação do cartão em alerta')}
        />
        <KpiCard
          featured
          icon={<Send />}
          label="Destaque"
          hint="Ação invertida para branco"
          value={splitPercent(96)}
          chart={<DotMatrix active={23} total={24} label="Exemplo: 23 de 24 entregas" />}
          action={demo('Ação do cartão em destaque')}
        />
        <KpiCard icon={<UserPlus />} label="Sem ação nem gráfico" value={splitNumber(1286)} />
        <KpiCard icon={<Clapperboard />} label="Métrica indisponível" value={null} emptyText="Não disponível nesta rede" />
        <KpiCard icon={<Clapperboard />} label="Carregando" value={null} loading />
        <KpiCard featured icon={<Music2 />} label="Destaque com alerta" alert="2 publicações com erro" value={splitNumber(46)} />
        <div className="relative isolate overflow-hidden rounded-card">
          <AtmosphericBackground position="absolute" intensity="vivid" />
          <KpiCard tone="glass" icon={<Camera />} label="Vidro (tone glass)" value={splitCompact(137036)} className="h-full" />
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="section-title text-fg">KpiGrid: um único destaque</h3>
          <PillSelector
            label="Cartão em destaque na grade de exemplo"
            value={featuredId}
            onValueChange={setFeaturedId}
            options={[
              { value: 'alcance', label: 'Alcance' },
              { value: 'entregas', label: 'Entregas' },
              { value: 'perfis', label: 'Perfis' },
            ]}
          />
        </div>
        <p className="body-text max-w-prose-box text-fg-muted">
          A grade recebe <code>featuredId</code> e só esse cartão ganha o gradiente. 3 colunas no desktop, 2 e depois 1
          conforme a largura do próprio contêiner; os ícones ficam alinhados no topo e os números na base.
        </p>
        <KpiGrid
          label="Grade de exemplo"
          featuredId={featuredId}
          items={[
            { id: 'alcance', icon: <Camera />, label: 'Alcance', value: splitCompact(137036), chart: <PeakCurve values={[2, 4, 3, 8, 5, 9, 7]} label="Exemplo de alcance" /> },
            { id: 'entregas', icon: <Send />, label: 'Entregas concluídas', hint: 'Rótulo mais longo quebra em duas linhas sem desalinhar a base', value: splitPercent(96), chart: <DotMatrix active={11} total={12} label="Exemplo de entregas" /> },
            { id: 'perfis', icon: <UserPlus />, label: 'Perfis conectados', alert: '1 expirado', value: splitNumber(18), chart: <MiniBars values={[2, 3, 3, 4, 4, 5]} label="Exemplo de perfis" /> },
          ]}
        />
      </div>
    </ShowcaseSection>
  );
}

// ── Navegação ────────────────────────────────────────────────────────────────
export function NavigationSection() {
  const [period, setPeriod] = useState('30d');
  const [network, setNetwork] = useState('all');
  const [shortcuts, setShortcuts] = useState<readonly string[]>(['Instagram']);
  return (
    <ShowcaseSection
      id="navegacao"
      title="Navegação em pílulas"
      description="Guia §5.2. Cabeçalho de três zonas e abas em pílulas: ativa em preto sólido com texto branco, inativas com borda sutil. Os seletores de filtro repetem a anatomia em 28–32px."
    >
      <Card padding="none" className="overflow-hidden">
        <AppHeader
          className="static bg-transparent backdrop-blur-none"
          brand={
            <>
              <IconButton label="Menu (exemplo)" icon={<MenuIcon />} />
              <Logo />
            </>
          }
          nav={
            <PillNav
              label="Abas (exemplo com rotas reais)"
              scrollable
              className="max-lg:px-page"
              items={[
                { to: '/design-system', label: 'Vitrine' },
                { to: '/dashboard', label: 'Dashboard' },
                { to: '/publicar', label: 'Publicar' },
                { to: '/conexoes', label: 'Conexões' },
                { to: '/biblioteca', label: 'Biblioteca' },
              ]}
            />
          }
          utilities={
            <>
              <IconButton label="Avisos (exemplo)" icon={<Bell />} />
              <Avatar name="Marina Duarte" />
            </>
          }
        />
      </Card>
      <p className="micro-meta text-fg-secondary">
        AppHeader + PillNav (links de rota; aria-current na aba atual; setas, Home e End movem o foco). Em telas
        estreitas a barra de abas desce e rola de lado.
      </p>

      <div className="grid gap-cards lg:grid-cols-2">
        <Card className="flex flex-col gap-5">
          <Specimen label="PillSelector size sm · 32px (grupo de opções; as setas trocam a opção)">
            <PillSelector
              label="Período (exemplo)"
              value={period}
              onValueChange={setPeriod}
              options={[
                { value: 'month', label: 'Este mês' },
                { value: '30d', label: '30 dias' },
                { value: '90d', label: '90 dias' },
                { value: '1y', label: '1 ano' },
              ]}
            />
          </Specimen>
          <Specimen label="PillSelector size xs · 28px, com opção desativada">
            <PillSelector
              size="xs"
              label="Rede (exemplo)"
              value={network}
              onValueChange={setNetwork}
              options={[
                { value: 'all', label: 'Todas' },
                { value: 'instagram', label: 'Instagram' },
                { value: 'tiktok', label: 'TikTok' },
                { value: 'facebook', label: 'Facebook', disabled: true },
              ]}
            />
          </Specimen>
          <Specimen label="TogglePill · liga/desliga independentes (aria-pressed), para atalhos e filtros que se somam">
            {['Instagram', 'TikTok', 'Facebook', 'YouTube'].map((name) => (
              <TogglePill
                key={name}
                pressed={shortcuts.includes(name)}
                onPressedChange={(pressed) =>
                  setShortcuts((current) => (pressed ? [...current, name] : current.filter((item) => item !== name)))
                }
              >
                {name}
              </TogglePill>
            ))}
            <TogglePill size="xs" pressed={false} onPressedChange={() => undefined} disabled>
              Desativada
            </TogglePill>
          </Specimen>
          <Specimen label="PillNav size sm · sub-navegação">
            <PillNav
              size="sm"
              label="Seções (exemplo)"
              items={[
                { to: '/design-system', label: 'Vitrine', end: true },
                { to: '/configuracoes', label: 'Configurações' },
              ]}
            />
          </Specimen>
        </Card>
        <DarkPanel className="flex flex-col gap-5">
          <Specimen label="Sobre a zona escura a pílula ativa inverte para branco">
            <PillSelector
              label="Período na zona escura (exemplo)"
              value={period}
              onValueChange={setPeriod}
              options={[
                { value: 'month', label: 'Este mês' },
                { value: '30d', label: '30 dias' },
                { value: '90d', label: '90 dias' },
              ]}
            />
          </Specimen>
          <Specimen label="Botões na zona escura">
            <Button variant="primary">Primário</Button>
            <Button variant="secondary">Secundário</Button>
            <IconButton variant="solid" label="Ação (exemplo)" icon={<ArrowRight />} />
            <IconButton label="Menu (exemplo)" icon={<MenuIcon />} />
          </Specimen>
        </DarkPanel>
      </div>
    </ShowcaseSection>
  );
}

// ── Ações ────────────────────────────────────────────────────────────────────
export function ActionsSection() {
  return (
    <ShowcaseSection
      id="acoes"
      title="Ações"
      description="Botões em pílula. O primário (preto sólido) é a ação principal: um por tela ou por cartão. Círculos de 36px para ações só com ícone, sempre com nome acessível."
    >
      <Card className="flex flex-col gap-6">
        <Specimen label="Button · variant primary, secondary, ghost, danger (size md · 44px)">
          <Button variant="primary">Publicar agora</Button>
          <Button variant="secondary">Agendar</Button>
          <Button variant="ghost">Cancelar</Button>
          <Button variant="danger">Bloquear</Button>
        </Specimen>
        <Specimen label="size sm (32px) · md (44px) · lg (48px)">
          <Button variant="primary" size="sm">
            Pequeno
          </Button>
          <Button variant="primary" size="md">
            Médio
          </Button>
          <Button variant="primary" size="lg">
            Grande
          </Button>
        </Specimen>
        <Specimen label="Com ícone, carregando e desativado">
          <Button variant="primary" leftIcon={<Plus />}>
            Novo usuário
          </Button>
          <Button variant="secondary" rightIcon={<ArrowRight />}>
            Continuar
          </Button>
          <Button variant="primary" loading>
            Salvando
          </Button>
          <Button variant="primary" disabled>
            Desativado
          </Button>
          <Button variant="secondary" disabled>
            Desativado
          </Button>
        </Specimen>
        <Specimen label="IconButton · solid (ação do guia), outline, ghost, carregando, desativado">
          <IconButton variant="solid" label="Abrir (exemplo)" icon={<ArrowRight />} />
          <IconButton variant="outline" label="Editar (exemplo)" icon={<Pencil />} />
          <IconButton variant="ghost" label="Remover (exemplo)" icon={<Trash2 />} />
          <IconButton variant="outline" label="Carregando (exemplo)" icon={<Pencil />} loading />
          <IconButton variant="solid" label="Desativado (exemplo)" icon={<ArrowRight />} disabled />
        </Specimen>
      </Card>
    </ShowcaseSection>
  );
}

// ── Formulários ──────────────────────────────────────────────────────────────
export function FormsSection() {
  const [caption, setCaption] = useState('Três erros comuns ao gravar na vertical, e como evitar cada um.');
  const [role, setRole] = useState<string | undefined>(undefined);
  const [filter, setFilter] = useState('ALL');
  const [terms, setTerms] = useState(true);
  const [allProfiles, setAllProfiles] = useState(false);
  const [schedule, setSchedule] = useState(true);
  const [notifyErrors, setNotifyErrors] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [dropped, setDropped] = useState<readonly string[]>([]);

  return (
    <ShowcaseSection
      id="formularios"
      title="Formulários"
      description="O Field liga rótulo, ajuda e erro ao controle por id e aria. Campos de 44px com contorno de contraste 3:1; o erro tem ícone e texto, não só cor."
    >
      <div className="grid gap-cards lg:grid-cols-2">
        <Card className="flex flex-col gap-4">
          <Field label="Nome" hint="Como aparece para a equipe." required>
            <Input placeholder="Nome completo" defaultValue="Marina Duarte" />
          </Field>
          <Field label="E-mail" error="E-mail já cadastrado">
            <Input type="email" defaultValue="marina@exemplo.com.br" />
          </Field>
          <Field label="Senha">
            <PasswordInput defaultValue="uma-senha-de-exemplo" autoComplete="off" />
          </Field>
          <Field label="Busca" hideLabel>
            <SearchInput placeholder="Buscar por nome ou e-mail" />
          </Field>
          <Field label="Com ícone à esquerda">
            <Input leftIcon={<Search />} placeholder="Input com leftIcon" />
          </Field>
          <Field label="Desativado">
            <Input disabled defaultValue="Não editável" />
          </Field>
        </Card>

        <Card className="flex flex-col gap-4">
          <Field label="Legenda" hint="O contador fica em alerta ao passar do limite (limit) sem bloquear a digitação.">
            <Textarea limit={80} value={caption} onChange={(event) => setCaption(event.target.value)} />
          </Field>
          <Field label="Perfil">
            <Select
              value={role}
              onValueChange={setRole}
              placeholder="Escolha o perfil"
              options={[
                { value: 'ADMIN', label: 'Administrador' },
                { value: 'CLIENT', label: 'Cliente' },
              ]}
            />
          </Field>
          <Specimen label="Select size sm · filtro em pílula (32px)">
            <Select
              size="sm"
              aria-label="Situação (exemplo)"
              value={filter}
              onValueChange={setFilter}
              options={[
                { value: 'ALL', label: 'Todas as situações' },
                { value: 'ACTIVE', label: 'Ativo' },
                { value: 'BLOCKED', label: 'Bloqueado' },
              ]}
            />
          </Specimen>
          <div>
            <Checkbox checked={terms} onCheckedChange={setTerms} label="Publicar também no YouTube Shorts" />
            <Checkbox
              checked={allProfiles}
              onCheckedChange={setAllProfiles}
              label="Selecionar todos os perfis"
              description="Com texto auxiliar sob o rótulo."
            />
            <Checkbox checked={false} onCheckedChange={() => undefined} label="Desativado" disabled />
          </div>
          <div>
            <Switch checked={schedule} onCheckedChange={setSchedule} label="Agendar publicação" />
            <Switch
              checked={notifyErrors}
              onCheckedChange={setNotifyErrors}
              label="Avisar quando houver erro"
              description="Interruptor com descrição."
            />
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <ImageUpload
            label="Foto de perfil (exemplo: a imagem não sai do seu navegador)"
            name="Marina Duarte"
            currentUrl={photo}
            accept={PHOTO_MIME_TYPES}
            maxBytes={PHOTO_MAX_BYTES}
            onUpload={(file) =>
              new Promise<void>((resolve) => {
                window.setTimeout(() => {
                  setPhoto(URL.createObjectURL(file));
                  resolve();
                }, 600);
              })
            }
            onRemove={() => {
              setPhoto(null);
              return Promise.resolve();
            }}
          />
        </Card>

        <Card className="flex flex-col gap-3 lg:col-span-2">
          <FileDropzone
            label="Arraste os vídeos para cá (exemplo: nada sai do seu navegador)"
            hint="FileDropzone: soltar é um atalho; pelo teclado, o botão abre o seletor de arquivos."
            accept={['video/mp4', 'video/quicktime', '.mp4', '.mov']}
            onFiles={(files) => setDropped(files.map((file) => file.name))}
          />
          <FileDropzone
            compact
            label="FileDropzone compacto"
            hint="Para quando já há arquivos na tela e a área vira “adicionar mais”."
            buttonLabel="Adicionar arquivos"
            accept={['video/mp4', 'video/quicktime', '.mp4', '.mov']}
            onFiles={(files) => setDropped(files.map((file) => file.name))}
          />
          <p aria-live="polite" className="micro-meta text-fg-secondary">
            {dropped.length > 0 ? `Recebido: ${dropped.join(', ')}` : 'Nenhum arquivo recebido ainda.'}
          </p>
        </Card>
      </div>
    </ShowcaseSection>
  );
}

// ── Retorno e dados ──────────────────────────────────────────────────────────
const TONES: { tone: StatusTone; label: string }[] = [
  { tone: 'success', label: 'Ativa' },
  { tone: 'progress', label: 'Publicando' },
  { tone: 'warning', label: 'Aguardando limite' },
  { tone: 'alert', label: 'Com erro' },
  { tone: 'neutral', label: 'Na fila' },
  { tone: 'muted', label: 'Cancelado' },
  { tone: 'handoff', label: 'Rascunho no TikTok' },
];

const USER_COLUMNS: DataTableColumn<User>[] = [
  {
    id: 'user',
    header: 'Usuário',
    primary: true,
    cell: (user) => (
      <div className="flex min-w-0 items-center gap-3">
        <Avatar name={user.name} decorative />
        <div className="min-w-0">
          <p className="card-label truncate text-fg">{user.name}</p>
          <p className="micro-meta truncate text-fg-muted">{user.email}</p>
        </div>
      </div>
    ),
  },
  { id: 'role', header: 'Perfil', cell: (user) => ROLE_LABELS[user.role] },
  { id: 'workspace', header: 'Área', cell: (user) => user.workspace.name },
  { id: 'status', header: 'Situação', cell: (user) => <UserStatusPill status={user.status} /> },
  {
    id: 'lastLogin',
    header: 'Último acesso',
    cell: (user) => (
      <span className="micro-meta tabular text-fg-muted">
        {user.lastLoginAt ? formatRelativeDateTime(user.lastLoginAt, '2026-12-02T18:00:00.000Z') : 'Nunca entrou'}
      </span>
    ),
  },
];

export function FeedbackSection() {
  const [dialog, setDialog] = useState(false);
  const [panel, setPanel] = useState(false);
  const [detail, setDetail] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [page, setPage] = useState(2);

  return (
    <ShowcaseSection
      id="retorno"
      title="Retorno e dados"
      description="Situações, pessoas, diálogos, avisos e listas. A cor saturada aparece só no tom de alerta, reservado a pendências reais."
    >
      <div className="grid gap-cards lg:grid-cols-2">
        <Card className="flex flex-col gap-5">
          <Specimen label="StatusPill · tons (md)">
            {TONES.map((item) => (
              <StatusPill key={item.tone} tone={item.tone}>
                {item.label}
              </StatusPill>
            ))}
          </Specimen>
          <Specimen label="StatusPill · size sm">
            {TONES.map((item) => (
              <StatusPill key={item.tone} tone={item.tone} size="sm">
                {item.label}
              </StatusPill>
            ))}
          </Specimen>
          <Specimen label="ConnectionStatusPill">
            {CONNECTION_STATUSES.map((status) => (
              <ConnectionStatusPill key={status} status={status} />
            ))}
          </Specimen>
          <Specimen label="TargetStatusPill (entrega por perfil)">
            {TARGET_STATUSES.map((status) => (
              <TargetStatusPill key={status} status={status} />
            ))}
          </Specimen>
          <Specimen label="PublicationStatusPill">
            {PUBLICATION_STATUSES.map((status) => (
              <PublicationStatusPill key={status} status={status} />
            ))}
          </Specimen>
          <Specimen label="MediaStatusPill">
            {MEDIA_STATUSES.map((status) => (
              <MediaStatusPill key={status} status={status} />
            ))}
          </Specimen>
          <Specimen label="UserStatusPill">
            {USER_STATUSES.map((status) => (
              <UserStatusPill key={status} status={status} />
            ))}
          </Specimen>
        </Card>

        <Card className="flex flex-col gap-5">
          <Specimen label="Avatar · sm, md, lg, xl (iniciais quando não há foto)">
            <Avatar name="Marina Duarte" size="sm" />
            <Avatar name="Rafael Monteiro" size="md" />
            <Avatar name="Beatriz Nogueira" size="lg" />
            <Avatar name="Octopus" size="xl" />
          </Specimen>
          <Specimen label="NetworkBadge · monograma da rede: md, sm, com o nome e com o sinal de atenção">
            {NETWORKS.map((network) => (
              <NetworkBadge key={network} network={network} />
            ))}
            <NetworkBadge network="TIKTOK" size="sm" />
            <NetworkBadge network="YOUTUBE" showLabel />
            <NetworkBadge network="FACEBOOK" alert />
          </Specimen>
          <Specimen label="Dialog · SidePanel · ConfirmDialog (Radix: foco preso, Esc fecha)">
            <Button onClick={() => setDialog(true)}>Abrir diálogo</Button>
            <Button onClick={() => setPanel(true)}>Abrir painel lateral</Button>
            <Button onClick={() => setConfirm(true)}>Abrir confirmação</Button>
          </Specimen>
          <Specimen label="DetailPanel · detalhe extenso: coluna larga no computador, tela cheia no celular">
            <Button onClick={() => setDetail(true)}>Abrir painel de detalhe</Button>
          </Specimen>
          <Specimen label="Avisos rápidos (notify)">
            <Button onClick={() => notify.success('Conta atualizada')}>Sucesso</Button>
            <Button onClick={() => notify.error('Não foi possível salvar', 'Confira sua conexão e tente de novo.')}>Erro</Button>
            <Button onClick={() => notify.info('Publicação agendada', 'Sai amanhã às 09:00, horário de Brasília.')}>
              Informação
            </Button>
          </Specimen>
          <Specimen label="Tooltip (dica escura) · Menu">
            <Tooltip content="Dica flutuante escura">
              <Button variant="ghost">Passe o mouse ou foque</Button>
            </Tooltip>
            <Menu>
              <MenuTrigger asChild>
                <IconButton label="Abrir menu de exemplo" icon={<Ellipsis />} />
              </MenuTrigger>
              <MenuContent>
                <MenuLabel>Ações</MenuLabel>
                <MenuItem onSelect={() => notify.info('Editar (exemplo)')}>
                  <Pencil aria-hidden="true" />
                  Editar
                </MenuItem>
                <MenuItem onSelect={() => notify.info('Redefinir senha (exemplo)')}>
                  <KeyRound aria-hidden="true" />
                  Redefinir senha
                </MenuItem>
                <MenuSeparator />
                <MenuItem tone="danger" onSelect={() => notify.info('Bloquear (exemplo)')}>
                  <Lock aria-hidden="true" />
                  Bloquear
                </MenuItem>
              </MenuContent>
            </Menu>
          </Specimen>
          <Specimen label="Spinner · sm, md, lg">
            <Spinner size="sm" label="Carregando (exemplo pequeno)" />
            <Spinner size="md" label="Carregando (exemplo médio)" />
            <Spinner size="lg" label="Carregando (exemplo grande)" />
          </Specimen>
          <Specimen label="Skeleton · text, circle, block" className="w-full">
            <Skeleton shape="circle" />
            <div className="flex min-w-40 flex-1 flex-col gap-2">
              <Skeleton />
              <Skeleton className="w-2/3" />
            </div>
            <Skeleton shape="block" className="h-16" />
          </Specimen>
          <Specimen label="ProgressBar · com medida, sem medida e interrompida (alerta)" className="w-full">
            <div className="flex min-w-40 flex-1 flex-col gap-3">
              <ProgressBar value={62} label="Envio (exemplo)" showValue />
              <ProgressBar value={null} label="Conferindo o arquivo (exemplo)" />
              <ProgressBar value={35} label="Envio interrompido (exemplo)" tone="alert" showValue />
            </div>
          </Specimen>
        </Card>

        <Card className="flex flex-col gap-3">
          <InlineAlert title="Não foi possível publicar em 2 perfis">
            A conexão do TikTok expirou. Reconecte para reenviar só o que falhou.
          </InlineAlert>
          <InlineAlert tone="info">A adaptação automática de texto está desligada: o texto-base será copiado.</InlineAlert>
        </Card>

        <Card>
          <EmptyState
            as="h3"
            icon={<Inbox />}
            title="Nenhum vídeo publicado ainda"
            description="Quando você publicar o primeiro vídeo, ele aparece aqui com os links de cada perfil."
            action={<Button variant="primary">Publicar um vídeo</Button>}
          />
        </Card>

        <Card className="lg:col-span-2">
          <p className="card-label mb-4">DataTable: tabela no computador, cartões no celular (estreite a janela) · Pagination</p>
          <DataTable caption="Usuários de exemplo" columns={USER_COLUMNS} rows={sampleUsers} rowKey={(user) => user.id} />
          <Pagination className="mt-5" page={page} totalPages={5} total={97} pageSize={20} onPageChange={setPage} />
          <p className="card-label mb-4 mt-8">DataTable carregando</p>
          <DataTable caption="Tabela de exemplo carregando" columns={USER_COLUMNS} rows={[]} rowKey={(user) => user.id} loading />
        </Card>
      </div>

      <Dialog
        open={dialog}
        onOpenChange={setDialog}
        title="Renomear bloco"
        description="O nome aparece na tela de Conexões e na seleção de perfis."
        footer={
          <>
            <Button onClick={() => setDialog(false)}>Cancelar</Button>
            <Button variant="primary" onClick={() => setDialog(false)}>
              Salvar
            </Button>
          </>
        }
      >
        <Field label="Nome do bloco">
          <Input defaultValue="Bloco 1" />
        </Field>
      </Dialog>
      <SidePanel
        open={panel}
        onOpenChange={setPanel}
        title="Novo usuário"
        description="Painel lateral no computador; folha que sobe da base no celular."
        footer={
          <>
            <Button onClick={() => setPanel(false)}>Cancelar</Button>
            <Button variant="primary" onClick={() => setPanel(false)}>
              Criar usuário
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="Nome" required>
            <Input />
          </Field>
          <Field label="E-mail" required>
            <Input type="email" />
          </Field>
        </div>
      </SidePanel>
      <DetailPanel
        open={detail}
        onOpenChange={setDetail}
        title="Painel de detalhe"
        description="Para conteúdo extenso: prévia, textos e listas."
        footer={
          <Button variant="primary" onClick={() => setDetail(false)}>
            Entendi
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="body-text text-fg-muted">
            O cabeçalho e o rodapé ficam sempre à vista; só o miolo rola. Esc fecha e o foco volta a quem abriu.
          </p>
          <Skeleton shape="block" />
          <Skeleton />
          <Skeleton className="w-2/3" />
        </div>
      </DetailPanel>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        tone="danger"
        title="Bloquear usuário?"
        description="A pessoa sai do sistema na hora e não consegue mais entrar até ser desbloqueada."
        confirmLabel="Bloquear"
        onConfirm={() => setConfirm(false)}
      />
    </ShowcaseSection>
  );
}
