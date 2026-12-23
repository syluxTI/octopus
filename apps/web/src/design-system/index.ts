/**
 * Design system do Octopus — implementação do guia em docs/anexos/design-system.pdf.
 * Vitrine com todos os componentes e variações: /design-system (em desenvolvimento ou como ADMIN).
 *
 * As telas importam SÓ daqui (`@/design-system`) e usam só as classes geradas pelos tokens
 * (src/styles/tokens.css): cores bg-canvas/card/dark, text-fg/fg-secondary/fg-muted, border-line...;
 * tipografia display-score, page-title, section-title, kpi-integer, kpi-fraction, card-label, micro-meta,
 * body-text; forma rounded-card/pill/inner, p-card, gap-cards, size-circle.
 */

// Utilidades
export { cn } from './utils/cn';
export { MEDIA, useMediaQuery } from './utils/useMediaQuery';
export {
  formatBytes,
  formatCompact,
  formatCountdown,
  formatDate,
  formatDateTime,
  formatLongDate,
  formatNumber,
  formatPercent,
  formatRelativeDateTime,
  formatShortDate,
  formatTime,
  initialsOf,
  joinNumber,
  pluralize,
  splitCompact,
  splitNumber,
  splitPercent,
  type SplitNumber,
  type SplitNumberOptions,
} from './utils/format';

// Marca
export { Logo, LogoMark, type LogoProps } from './brand/Logo';

// Superfícies
export { Card, CardHeader, GlassCard, type CardHeaderProps, type CardProps, type CardTone } from './surfaces/Card';
export { DarkPanel, type DarkPanelProps } from './surfaces/DarkPanel';
export { AtmosphericBackground, type AtmosphericBackgroundProps } from './surfaces/AtmosphericBackground';

// Indicadores e dados
export { KpiCard, type KpiCardAction, type KpiCardProps } from './data/KpiCard';
export { KpiGrid, type KpiGridItem, type KpiGridProps } from './data/KpiGrid';
export { KpiValue, type KpiValueProps } from './data/KpiValue';
export {
  ConnectionStatusPill,
  MediaStatusPill,
  PublicationStatusPill,
  StatusPill,
  TargetStatusPill,
  UserStatusPill,
  type StatusPillProps,
} from './data/StatusPill';
export {
  CONNECTION_STATUS_TONE,
  MEDIA_STATUS_TONE,
  PUBLICATION_STATUS_TONE,
  TARGET_STATUS_TONE,
  USER_STATUS_TONE,
  type StatusTone,
} from './data/status-tones';
export { Avatar, type AvatarProps } from './data/Avatar';
export { NetworkBadge, type NetworkBadgeProps } from './data/NetworkBadge';
export { DataTable, type DataTableColumn, type DataTableProps } from './data/DataTable';
export { Pagination, type PaginationProps } from './data/Pagination';
export { Carousel, type CarouselProps } from './data/Carousel';

// Micrográficos
export { ArcGauge, type ArcGaugeProps } from './charts/ArcGauge';
export { DotScale, type DotScaleProps } from './charts/DotScale';
export { MiniBars, type MiniBarsProps } from './charts/MiniBars';
export { PeakCurve, type PeakCurveProps } from './charts/PeakCurve';
export { DotMatrix, type DotMatrixProps } from './charts/DotMatrix';
export { HistoryBars, type HistoryBarsPoint, type HistoryBarsProps } from './charts/HistoryBars';
export { TimelineChart, type TimelineChartPoint, type TimelineChartProps } from './charts/TimelineChart';
export type { MicroChartProps } from './charts/chart-utils';

// Navegação
export { AppHeader, type AppHeaderProps } from './navigation/AppHeader';
export { PillNav, type PillNavItem, type PillNavProps } from './navigation/PillNav';
export { PillSelector, type PillOption, type PillSelectorProps } from './navigation/PillSelector';
export { TogglePill, type TogglePillProps } from './navigation/TogglePill';

// Ações
export { Button, type ButtonProps } from './actions/Button';
export { IconButton, type IconButtonProps } from './actions/IconButton';

// Formulários
export { Field, type FieldProps } from './forms/Field';
export { useFieldControl } from './forms/field-context';
export {
  Input,
  PasswordInput,
  SearchInput,
  type InputProps,
  type PasswordInputProps,
  type SearchInputProps,
} from './forms/Input';
export { Textarea, type TextareaProps } from './forms/Textarea';
export { Select, type SelectOption, type SelectProps } from './forms/Select';
export { Checkbox, type CheckboxProps } from './forms/Checkbox';
export { Switch, type SwitchProps } from './forms/Switch';
export { ImageUpload, type ImageUploadProps } from './forms/ImageUpload';
export { FileDropzone, type FileDropzoneProps } from './forms/FileDropzone';

// Retorno
export {
  ConfirmDialog,
  Dialog,
  SidePanel,
  type ConfirmDialogProps,
  type DialogProps,
  type SidePanelProps,
} from './feedback/Dialog';
export { DetailPanel, type DetailPanelProps } from './feedback/DetailPanel';
export {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Tooltip,
  type MenuItemProps,
  type TooltipProps,
} from './feedback/Menu';
export { Toaster } from './feedback/Toaster';
export { notify } from './feedback/notify';
export { InlineAlert, type InlineAlertProps } from './feedback/InlineAlert';
export { EmptyState, type EmptyStateProps } from './feedback/EmptyState';
export { Skeleton, type SkeletonProps } from './feedback/Skeleton';
export { Spinner, type SpinnerProps } from './feedback/Spinner';
export { ProgressBar, type ProgressBarProps } from './feedback/ProgressBar';
