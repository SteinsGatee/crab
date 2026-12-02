import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/lib/cn';

export const Tabs = TabsPrimitive.Root;

export function TabsList({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn(
        'mb-4 flex items-center gap-4 border-b border-border-subtle',
        className,
      )}
      {...props}
    />
  );
}

/**
 * 对齐画板 05 Crab/Tab（h=36px · 2px Brand Bar · accent-text）
 */
export function TabsTrigger({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        '-mb-px inline-flex h-9 cursor-pointer select-none items-center border-b-2 border-transparent px-1 text-[13px] text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] data-[state=active]:border-accent-primary data-[state=active]:font-medium data-[state=active]:text-accent-text',
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      className={cn('focus-visible:outline-none animate-fade-in', className)}
      {...props}
    />
  );
}
