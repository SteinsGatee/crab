import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * 对齐画板 05 Crab/Button（5 Variants · sm=24 / md=32 / lg=40 · r=6px）
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border font-medium transition-colors select-none cursor-pointer focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] disabled:opacity-50 disabled:pointer-events-none active:translate-y-[0.5px]',
  {
    variants: {
      variant: {
        primary:
          'bg-accent-primary border-accent-primary text-text-on-accent hover:bg-accent-hover active:bg-accent-active',
        secondary:
          'bg-bg-card border-border-strong text-text-primary hover:bg-bg-hover hover:border-border-strong',
        soft: 'bg-accent-soft border-accent-border text-accent-text hover:brightness-[0.98]',
        ghost:
          'bg-transparent border-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        danger:
          'bg-status-err-soft border-status-err-border text-status-err hover:brightness-[0.98]',
      },
      size: {
        sm: 'h-[var(--control-sm)] px-2 text-[12px] rounded-xs',
        md: 'h-[var(--control-md)] px-3.5 text-[13px] rounded-sm',
        lg: 'h-[var(--control-lg)] px-4 text-[14px] rounded-sm',
        icon: 'h-[var(--control-md)] w-[var(--control-md)] p-0 rounded-sm',
        'icon-sm': 'h-[var(--control-sm)] w-[var(--control-sm)] p-0 rounded-xs',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  active?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild = false,
  active = false,
  type = 'button',
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      type={asChild ? undefined : type}
      className={cn(
        buttonVariants({ variant, size }),
        active && 'bg-accent-soft text-accent-text border-accent-border',
        className,
      )}
      {...props}
    />
  );
}

/**
 * 侧栏一级导航胶囊（对齐画板 05 Crab/NavItem · AntD Soft Tint Active #FFF2EB + #B44D1C）
 */
export interface NavItemButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  icon?: ReactNode;
  badge?: ReactNode;
}

export function NavItemButton({
  active = false,
  icon,
  badge,
  children,
  className,
  ...props
}: NavItemButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-sm px-2.5 text-left text-[13px] transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]',
        active
          ? 'bg-accent-soft text-accent-text font-medium'
          : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        className,
      )}
      {...props}
    >
      {icon && <span className="shrink-0 flex items-center">{icon}</span>}
      <span className="truncate flex-1">{children}</span>
      {badge && <span className="ml-auto shrink-0">{badge}</span>}
    </button>
  );
}

/**
 * 会话 / 文档列表项按钮
 */
export interface SessionItemButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  titleText: string;
  metaText?: string;
}

export function SessionItemButton({
  active = false,
  titleText,
  metaText,
  className,
  ...props
}: SessionItemButtonProps) {
  return (
    <button
      type="button"
      title={titleText}
      className={cn(
        'block w-full rounded-sm px-2.5 py-1.5 text-left transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]',
        active
          ? 'bg-accent-soft text-accent-text'
          : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        className,
      )}
      {...props}
    >
      <div className={cn('truncate text-[13px]', active && 'font-medium')}>{titleText}</div>
      {metaText && (
        <div
          className={cn(
            'text-[11px] leading-tight mt-0.5',
            active ? 'text-accent-text/80' : 'text-text-muted',
          )}
        >
          {metaText}
        </div>
      )}
    </button>
  );
}

/**
 * 筛选胶囊按钮（Chip）
 */
export interface ChipButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

export function ChipButton({ active = false, className, children, ...props }: ChipButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]',
        active
          ? 'border-accent-border bg-accent-soft text-accent-text font-medium'
          : 'border-border-strong bg-bg-card text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * 通用可点击交互卡片/行容器（替代裸写 <button> 或无障碍缺失的 div onClick）
 */
export interface InteractiveSurfaceProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  elevateOnHover?: boolean;
}

export function InteractiveSurface({
  elevateOnHover = false,
  className,
  children,
  ...props
}: InteractiveSurfaceProps) {
  return (
    <button
      type="button"
      className={cn(
        'w-full text-left rounded-md border border-border-subtle bg-bg-card transition-all cursor-pointer focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]',
        elevateOnHover
          ? 'hover:border-accent-border hover:shadow-1 hover:-translate-y-[1px]'
          : 'hover:bg-bg-hover',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * 柱状图单根交互柱（用于 30 天活跃度图）
 */
export function BarColumnButton({
  active = false,
  heightPct,
  label,
  onClick,
}: {
  active?: boolean;
  heightPct: number;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      style={{ height: `${Math.max(4, heightPct)}%` }}
      className={cn(
        'flex-1 min-h-[3px] rounded-t-[3px] border-0 p-0 cursor-pointer transition-opacity focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]',
        active
          ? 'bg-accent-primary opacity-100'
          : 'bg-accent-primary/65 hover:bg-accent-primary hover:opacity-100',
      )}
    />
  );
}

/**
 * 证据引用角标按钮 [#18]
 */
export function CitationButton({
  refId,
  onSelect,
}: {
  refId: number;
  onSelect?: (id: number) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect?.(refId)}
      className="mx-0.5 inline-flex h-[18px] items-center rounded-xs border border-accent-border bg-accent-soft px-1.5 align-[1px] font-mono text-[10.5px] font-bold text-accent-text transition-colors hover:bg-accent-primary hover:text-text-on-accent cursor-pointer"
    >
      [#{refId}]
    </button>
  );
}

/**
 * 列表内无边框行级按钮（用于命令面板项、斜杠菜单项、文件浏览器行）
 */
export function ListRowButton({
  active = false,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        'flex w-full items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-left text-[13px] transition-colors cursor-pointer border-0 bg-transparent focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]',
        active ? 'bg-bg-hover text-text-primary' : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * 发送 / 停止主圆角按钮（用于对话底部输入舱）
 */
export function ComposerActionButton({
  running,
  disabled,
  onClick,
  children,
}: {
  running: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={running ? '停止（Esc）' : '发送'}
      aria-label={running ? '停止' : '发送'}
      onClick={onClick}
      className={cn(
        'grid h-8 w-8 shrink-0 place-items-center rounded-md border-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] disabled:bg-border-strong disabled:text-text-on-accent disabled:cursor-not-allowed',
        running
          ? 'bg-status-err-soft text-status-err border border-status-err-border hover:brightness-95'
          : 'bg-accent-primary text-text-on-accent hover:bg-accent-hover',
      )}
    >
      {children}
    </button>
  );
}

export function DragRegion({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('app-drag', className)} {...props} />;
}
