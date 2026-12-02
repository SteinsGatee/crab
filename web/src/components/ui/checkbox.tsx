import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import type { ComponentPropsWithRef } from 'react';
import { useFieldId } from './field-context';
import { Icon } from './icon';
import { cn } from '@/lib/cn';

export function Checkbox({
  className,
  id,
  ...props
}: ComponentPropsWithRef<typeof CheckboxPrimitive.Root>) {
  const resolvedId = useFieldId(id);
  return (
    <CheckboxPrimitive.Root
      id={resolvedId}
      className={cn(
        'peer grid h-4 w-4 shrink-0 cursor-pointer place-items-center rounded-xs border border-border-strong bg-bg-card transition-colors focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-accent-primary data-[state=checked]:bg-accent-primary data-[state=checked]:text-text-on-accent',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="grid place-items-center text-current">
        <Icon name="check" size={12} strokeWidth={2.5} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
