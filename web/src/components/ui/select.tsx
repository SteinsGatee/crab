import * as SelectPrimitive from '@radix-ui/react-select';
import type { ComponentPropsWithRef } from 'react';
import { useFieldId } from './field-context';
import { Icon } from './icon';
import { cn } from '@/lib/cn';

export const SelectRoot = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;
export const SelectValue = SelectPrimitive.Value;

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectOptionGroup {
  label: string;
  options: SelectOption[];
}

export function SelectTrigger({
  className,
  variant = 'default',
  id,
  children,
  ...props
}: ComponentPropsWithRef<typeof SelectPrimitive.Trigger> & {
  variant?: 'default' | 'pill';
}) {
  const resolvedId = useFieldId(id);
  return (
    <SelectPrimitive.Trigger
      id={resolvedId}
      className={cn(
        'inline-flex items-center justify-between gap-2 outline-none transition-all cursor-pointer select-none disabled:opacity-50 disabled:cursor-not-allowed data-[placeholder]:text-text-muted',
        variant === 'pill'
          ? 'h-7 max-w-[220px] rounded-full border border-border-subtle bg-bg-sidebar px-2.5 text-[12px] text-text-secondary hover:bg-bg-hover hover:text-text-primary focus:border-accent-primary focus:shadow-[var(--focus-ring)]'
          : 'h-[var(--control-md)] min-w-[140px] rounded-sm border border-border-strong bg-bg-card px-2.5 text-[13px] text-text-primary hover:border-accent-primary/60 focus:border-accent-primary focus:shadow-[var(--focus-ring)]',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <SelectPrimitive.Icon asChild>
        <Icon name="chevron-down" size={14} className="shrink-0 text-text-muted" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  position = 'popper',
  ...props
}: ComponentPropsWithRef<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        sideOffset={5}
        className={cn(
          'z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-md border border-border-subtle bg-bg-elevated text-text-primary shadow-2 animate-fade-in',
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectLabel({
  className,
  ...props
}: ComponentPropsWithRef<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      className={cn(
        'px-2.5 py-1 text-[11px] font-semibold tracking-wide text-text-muted uppercase',
        className,
      )}
      {...props}
    />
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: ComponentPropsWithRef<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        'relative flex w-full cursor-pointer select-none items-center rounded-xs py-1.5 pr-7 pl-2.5 text-[13px] text-text-primary outline-none data-[disabled]:pointer-events-none data-[disabled]:text-text-disabled data-[highlighted]:bg-bg-hover data-[state=checked]:bg-accent-soft data-[state=checked]:text-accent-text data-[state=checked]:font-medium',
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Icon name="check" size={13} className="text-accent-text" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  );
}

export function SelectSeparator({
  className,
  ...props
}: ComponentPropsWithRef<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      className={cn('my-1 h-px bg-border-subtle', className)}
      {...props}
    />
  );
}

const EMPTY_SENTINEL = '__crab_empty__';

export interface SelectProps {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options?: SelectOption[];
  groups?: SelectOptionGroup[];
  placeholder?: string;
  variant?: 'default' | 'pill';
  className?: string;
  title?: string;
  disabled?: boolean;
}

export function Select({
  id,
  value,
  onValueChange,
  options,
  groups,
  placeholder,
  variant = 'default',
  className,
  title,
  disabled,
}: SelectProps) {
  const toRadix = (v: string) => (v === '' ? EMPTY_SENTINEL : v);
  const fromRadix = (v: string) => (v === EMPTY_SENTINEL ? '' : v);

  return (
    <SelectRoot
      value={toRadix(value)}
      onValueChange={(v) => onValueChange(fromRadix(v))}
      disabled={disabled}
    >
      <SelectTrigger id={id} variant={variant} className={className} title={title}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options?.map((o) => (
          <SelectItem key={toRadix(o.value)} value={toRadix(o.value)} disabled={o.disabled}>
            {o.label}
          </SelectItem>
        ))}
        {groups?.map((g, idx) => (
          <SelectGroup key={g.label}>
            {idx > 0 && <SelectSeparator />}
            <SelectLabel>{g.label}</SelectLabel>
            {g.options.map((o) => (
              <SelectItem key={toRadix(o.value)} value={toRadix(o.value)} disabled={o.disabled}>
                {o.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </SelectRoot>
  );
}
