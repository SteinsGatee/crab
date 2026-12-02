import * as SwitchPrimitive from '@radix-ui/react-switch';
import type { ComponentPropsWithRef } from 'react';
import { useFieldId } from './field-context';
import { cn } from '@/lib/cn';

/**
 * 对齐画板 05 Crab/Switch（36×20px · 16×16px 滑块 · Level 1 微阴影）
 */
export function Switch({
  className,
  id,
  ...props
}: ComponentPropsWithRef<typeof SwitchPrimitive.Root>) {
  const resolvedId = useFieldId(id);
  return (
    <SwitchPrimitive.Root
      id={resolvedId}
      className={cn(
        'peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-accent-primary data-[state=unchecked]:bg-border-strong',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-1 transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0',
        )}
      />
    </SwitchPrimitive.Root>
  );
}
