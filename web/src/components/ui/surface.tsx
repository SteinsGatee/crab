import * as ProgressPrimitive from '@radix-ui/react-progress';
import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes, ReactNode, TableHTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from 'react';
import { Icon } from './icon';
import { cn } from '@/lib/cn';

/**
 * 对齐画板 06 Level 0 · Flat Discipline（1px 发丝线，无阴影）
 */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-lg border border-border-subtle bg-bg-card text-text-primary',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-2 border-b border-border-subtle px-4.5 py-3.5',
        className,
      )}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3
      className={cn('type-section-title m-0 text-text-primary', className)}
      {...props}
    />
  );
}

export function CardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-4.5', className)} {...props} />;
}

/**
 * 对齐画板 05 Crab/Badge（6 Tones · h=22px · r=4px · -1 Bg / -3 Border / -7 Text）
 */
const badgeVariants = cva(
  'inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-xs border px-2 text-[11.5px] font-medium leading-none',
  {
    variants: {
      tone: {
        neutral: 'bg-bg-hover border-border-subtle text-text-secondary',
        accent: 'bg-accent-soft border-accent-border text-accent-text',
        ok: 'bg-status-ok-soft border-status-ok-border text-status-ok',
        warn: 'bg-status-warn-soft border-status-warn-border text-status-warn',
        err: 'bg-status-err-soft border-status-err-border text-status-err',
        info: 'bg-status-info-soft border-status-info-border text-status-info',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

export function StatusDot({
  tone = 'muted',
  className,
}: {
  tone?: 'ok' | 'warn' | 'err' | 'muted';
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-block h-[7px] w-[7px] shrink-0 rounded-full',
        tone === 'ok' && 'bg-status-ok',
        tone === 'warn' && 'bg-status-warn',
        tone === 'err' && 'bg-status-err',
        tone === 'muted' && 'bg-text-muted',
        className,
      )}
    />
  );
}

export function Kbd({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        'inline-flex items-center rounded-xs border border-border-strong border-b-2 bg-bg-card px-1.5 py-[1px] font-mono text-[10.5px] font-medium text-text-muted',
        className,
      )}
      {...props}
    />
  );
}

export function Progress({
  value,
  className,
}: {
  value: number;
  className?: string;
}) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <ProgressPrimitive.Root
      value={clamped}
      className={cn('relative h-1.5 w-full overflow-hidden rounded-full bg-bg-hover', className)}
    >
      <ProgressPrimitive.Indicator
        style={{ width: `${clamped}%` }}
        className="h-full rounded-full bg-accent-primary transition-[width] duration-300"
      />
    </ProgressPrimitive.Root>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-border-strong border-t-accent-primary',
        className,
      )}
      aria-hidden="true"
    />
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('skeleton-shimmer h-3.5 rounded-sm', className)} />;
}

export function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
}) {
  return (
    <Card className="px-4 py-3.5">
      <div className="type-ui-caption text-text-muted">{label}</div>
      <div className="mt-0.5 text-[24px] font-semibold tracking-tight text-text-primary">
        {value}
      </div>
      {hint && <div className="type-ui-caption mt-0.5 text-text-muted">{hint}</div>}
    </Card>
  );
}

export function EmptyState({
  iconName = 'sparkle',
  title,
  description,
  action,
}: {
  iconName?: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-12 text-center text-text-muted">
      <div className="mb-3 grid h-11 w-11 place-items-center rounded-md border border-border-subtle bg-bg-sidebar text-accent-text">
        <Icon name={iconName} size={22} />
      </div>
      <div className="text-[14px] font-medium text-text-primary">{title}</div>
      {description && <div className="mt-1 max-w-md text-[12.5px] text-text-muted">{description}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function AlertBox({
  tone = 'warn',
  iconName,
  children,
  className,
}: {
  tone?: 'warn' | 'err' | 'info' | 'ok';
  iconName?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-2.5 rounded-md border px-3.5 py-2.5 text-[13px]',
        tone === 'warn' && 'border-status-warn-border bg-status-warn-soft text-text-primary',
        tone === 'err' && 'border-status-err-border bg-status-err-soft text-status-err',
        tone === 'info' && 'border-status-info-border bg-status-info-soft text-status-info',
        tone === 'ok' && 'border-status-ok-border bg-status-ok-soft text-status-ok',
        className,
      )}
    >
      {iconName && (
        <Icon
          name={iconName}
          size={16}
          className={cn(
            'mt-0.5 shrink-0',
            tone === 'warn' && 'text-status-warn',
          )}
        />
      )}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/* 标准数据表格组件族 */
export function Table({ className, ...props }: TableHTMLAttributes<HTMLTableElement>) {
  return <table className={cn('w-full border-collapse text-[13px]', className)} {...props} />;
}

export function Thead(props: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead {...props} />;
}

export function Tbody(props: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody {...props} />;
}

export function Tr({
  clickable = false,
  className,
  ...props
}: HTMLAttributes<HTMLTableRowElement> & { clickable?: boolean }) {
  return (
    <tr
      className={cn(
        'border-b border-border-subtle last:border-b-0',
        clickable && 'cursor-pointer transition-colors hover:bg-bg-hover',
        className,
      )}
      {...props}
    />
  );
}

export function Th({ className, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        'border-b border-border-subtle bg-bg-sidebar/60 px-3 py-2 text-left text-[12px] font-medium text-text-muted',
        className,
      )}
      {...props}
    />
  );
}

export function Td({ className, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn('px-3 py-2.5 align-middle', className)} {...props} />;
}

/**
 * 母版 B 页面头部（对齐画板 03 Page Head）
 */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="type-page-title m-0 text-text-primary">{title}</h2>
        {description && (
          <p className="mt-1 mb-0 max-w-3xl text-[13px] text-text-secondary">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function MobileBackdrop({ onClose }: { onClose: () => void }) {
  return (
    <div
      aria-hidden="true"
      onClick={onClose}
      className="fixed inset-0 z-30 bg-overlay min-[861px]:hidden"
    />
  );
}
