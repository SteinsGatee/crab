import {
  Archive,
  ArrowUpRight,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleX,
  ExternalLink,
  Eye,
  FileCode,
  GitBranch,
  History,
  LayoutDashboard,
  Layers,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  Paperclip,
  Pencil,
  Pin,
  Repeat,
  RotateCcw,
  Target,
  TrendingUp,
  TriangleAlert,
  AppWindow,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Bot,
  Brain,
  Cable,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Command,
  Copy,
  Download,
  FileText,
  FolderOpen,
  GitCommitHorizontal,
  Globe,
  Menu,
  MessageSquare,
  Monitor,
  Moon,
  NotebookPen,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  SquareTerminal,
  Sun,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Users,
  Wrench,
  X,
  Zap,
  type LucideProps,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { cn } from '@/lib/cn';

export type IconName =
  | 'chat'
  | 'memory'
  | 'sparkle'
  | 'team'
  | 'eval'
  | 'clock'
  | 'rpc'
  | 'settings'
  | 'git'
  | 'shell'
  | 'terminal'
  | 'bot'
  | 'browser'
  | 'apps'
  | 'note'
  | 'report'
  | 'file'
  | 'search'
  | 'shield-alert'
  | 'shield'
  | 'wrench'
  | 'folder'
  | 'plug'
  | 'send'
  | 'stop'
  | 'retry'
  | 'command'
  | 'plus'
  | 'up'
  | 'down'
  | 'play'
  | 'copy'
  | 'download'
  | 'moon'
  | 'sun'
  | 'monitor'
  | 'menu'
  | 'check'
  | 'x'
  | 'arrow'
  | 'arrow-left'
  | 'trash'
  | 'bolt'
  | 'chevron-down'
  | 'chevron-right';

/**
 * 严格对齐画板 04 · 品牌图形与全量图标体系（Lucide 24×24 · 1.75px 描边 · 四档光学尺寸 14 / 16 / 18 / 22px）
 */
const ICON_MAP: Record<string, ComponentType<LucideProps>> = {
  chat: MessageSquare,
  memory: Brain,
  sparkle: Sparkles,
  sparkles: Sparkles,
  team: Users,
  eval: ChartColumn,
  clock: Clock,
  rpc: ArrowLeftRight,
  settings: Settings,
  git: GitCommitHorizontal,
  shell: SquareTerminal,
  terminal: SquareTerminal,
  bot: Bot,
  browser: Globe,
  apps: AppWindow,
  note: NotebookPen,
  report: FileText,
  file: FileText,
  search: Search,
  'shield-alert': ShieldAlert,
  shield: ShieldCheck,
  wrench: Wrench,
  folder: FolderOpen,
  plug: Cable,
  send: ArrowUp,
  stop: Square,
  retry: RefreshCw,
  command: Command,
  plus: Plus,
  up: ThumbsUp,
  down: ThumbsDown,
  play: Play,
  copy: Copy,
  download: Download,
  moon: Moon,
  sun: Sun,
  monitor: Monitor,
  menu: Menu,
  check: Check,
  x: X,
  arrow: ArrowRight,
  'arrow-left': ArrowLeft,
  trash: Trash2,
  bolt: Zap,
  'chevron-down': ChevronDown,
  'chevron-right': ChevronRight,
  workbench: LayoutDashboard,
  plan: ListChecks,
  layers: Layers,
  skill: Layers,
  paperclip: Paperclip,
  eye: Eye,
  history: History,
  branch: GitBranch,
  trend: TrendingUp,
  undo: RotateCcw,
  alert: TriangleAlert,
  'circle-check': CircleCheck,
  'circle-x': CircleX,
  circle: Circle,
  'circle-dashed': CircleDashed,
  loader: LoaderCircle,
  replay: Repeat,
  pin: Pin,
  external: ExternalLink,
  edit: Pencil,
  target: Target,
  lightbulb: Lightbulb,
  'arrow-up-right': ArrowUpRight,
  code: FileCode,
  archive: Archive,
  chart: ChartColumn,
  book: NotebookPen,
  doc: FileText,
};

export interface IconProps extends Omit<LucideProps, 'ref'> {
  name: IconName | (string & {});
  size?: number;
}

export function Icon({ name, size = 16, strokeWidth = 1.75, className, ...rest }: IconProps) {
  const Comp = ICON_MAP[name] ?? Sparkles;
  return <Comp size={size} strokeWidth={strokeWidth} className={className} aria-hidden="true" {...rest} />;
}

/**
 * 品牌与头像虚线圆角占位（对齐画板 04 Brand Logo Placeholders · LOGO TBD 留空占位）
 */
export function BrandPlaceholder({
  variant = 'sidebar',
  label,
  isMember = false,
  className,
}: {
  variant?: 'hero' | 'sidebar' | 'avatar';
  label?: string;
  isMember?: boolean;
  className?: string;
}) {
  if (variant === 'hero') {
    return (
      <div
        className={cn(
          'inline-grid h-14 w-14 place-items-center rounded-[13px] border border-dashed border-border-strong bg-bg-card text-accent-primary select-none',
          className,
        )}
        aria-hidden="true"
      >
        <Icon name="sparkle" size={22} />
      </div>
    );
  }
  if (variant === 'avatar') {
    return (
      <div
        className={cn(
          'grid h-7 w-7 shrink-0 place-items-center rounded-[7px] border text-[11.5px] font-semibold select-none',
          isMember
            ? 'border-border-strong bg-bg-sidebar text-[var(--team-member)]'
            : 'border-accent-border bg-accent-soft text-accent-text',
          className,
        )}
        aria-hidden="true"
      >
        {(label ?? 'C').slice(0, 1).toUpperCase()}
      </div>
    );
  }
  return (
    <div
      className={cn(
        'grid h-8 w-8 shrink-0 place-items-center rounded-[8px] border border-dashed border-border-strong bg-bg-card font-mono text-[12px] font-bold text-accent-primary select-none',
        className,
      )}
      aria-hidden="true"
    >
      C
    </div>
  );
}
