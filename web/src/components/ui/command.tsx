import { Command as CommandPrimitive } from 'cmdk';
import type { ComponentPropsWithoutRef } from 'react';
import { Icon } from './icon';
import { Kbd } from './surface';
import { cn } from '@/lib/cn';

/**
 * 基于社区成熟组件 cmdk 封装的命令面板原语（支持模糊搜索、分组、键盘方向键与回车导航）
 */
export function Command({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      className={cn(
        'flex h-full w-full flex-col overflow-hidden bg-bg-elevated text-text-primary',
        className,
      )}
      {...props}
    />
  );
}

export function CommandInput({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof CommandPrimitive.Input>) {
  return (
    <div className="flex items-center gap-2.5 border-b border-border-subtle px-4 py-3">
      <Icon name="search" size={16} className="shrink-0 text-text-muted" />
      <CommandPrimitive.Input
        className={cn(
          'w-full border-0 bg-transparent text-[14px] text-text-primary placeholder:text-text-muted outline-none disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      />
      <Kbd>ESC</Kbd>
    </div>
  );
}

export function CommandList({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      className={cn('max-h-[50vh] overflow-x-hidden overflow-y-auto p-1.5', className)}
      {...props}
    />
  );
}

export function CommandEmpty(
  props: ComponentPropsWithoutRef<typeof CommandPrimitive.Empty>,
) {
  return (
    <CommandPrimitive.Empty
      className="py-10 text-center text-[13px] text-text-muted"
      {...props}
    />
  );
}

export function CommandGroup({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      className={cn(
        'overflow-hidden p-0.5 text-text-primary [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-text-muted',
        className,
      )}
      {...props}
    />
  );
}

export function CommandItem({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      className={cn(
        'relative flex cursor-pointer select-none items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-[13px] text-text-secondary outline-none transition-colors data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-accent-soft data-[selected=true]:font-medium data-[selected=true]:text-accent-text',
        className,
      )}
      {...props}
    />
  );
}
