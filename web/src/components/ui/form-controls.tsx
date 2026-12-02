import * as LabelPrimitive from '@radix-ui/react-label';
import {
  useId,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react';
import { FieldIdContext, useFieldId } from './field-context';
import { cn } from '@/lib/cn';

function syncTextareaHeight(
  el: HTMLTextAreaElement | null,
  autoGrow: boolean,
  maxAutoHeight: number,
): void {
  if (!autoGrow || !el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, maxAutoHeight)}px`;
}

export interface InputProps extends ComponentPropsWithRef<'input'> {
  error?: boolean;
  controlSize?: 'sm' | 'md' | 'lg';
  unstyled?: boolean;
}

/**
 * 对齐画板 05 Crab/Input（h=32px · r=6px · Focus 2px #FFCAB0 Halo · Error #FFCCC7 Halo）
 */
export function Input({
  className,
  error = false,
  controlSize = 'md',
  unstyled = false,
  id,
  type,
  ref,
  ...props
}: InputProps) {
  const resolvedId = useFieldId(id);
  if (unstyled) {
    return <input ref={ref} id={resolvedId} type={type} className={className} {...props} />;
  }
  return (
    <input
      ref={ref}
      id={resolvedId}
      type={type}
      className={cn(
        'min-w-0 rounded-sm border bg-bg-card px-2.5 text-[13px] text-text-primary placeholder:text-text-muted outline-none transition-all disabled:opacity-50 disabled:cursor-not-allowed',
        type === 'date' && 'dark:[color-scheme:dark]',
        controlSize === 'sm' && 'h-[var(--control-sm)] px-2 text-[12px] rounded-xs',
        controlSize === 'md' && 'h-[var(--control-md)]',
        controlSize === 'lg' && 'h-[var(--control-lg)] px-3 text-[14px]',
        error
          ? 'border-status-err text-status-err shadow-[var(--focus-ring-err)]'
          : 'border-border-strong focus:border-accent-primary focus:shadow-[var(--focus-ring)]',
        className,
      )}
      {...props}
    />
  );
}

export interface TextareaProps extends ComponentPropsWithRef<'textarea'> {
  error?: boolean;
  autoGrow?: boolean;
  maxAutoHeight?: number;
  unstyled?: boolean;
}

export function Textarea({
  className,
  error = false,
  autoGrow = false,
  maxAutoHeight = 240,
  unstyled = false,
  id,
  value,
  onChange,
  ref: forwardedRef,
  ...props
}: TextareaProps) {
  const resolvedId = useFieldId(id);
  const innerRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    syncTextareaHeight(innerRef.current, autoGrow, maxAutoHeight);
  }, [value, autoGrow, maxAutoHeight]);

  return (
    <textarea
      id={resolvedId}
      ref={(node) => {
        innerRef.current = node;
        if (typeof forwardedRef === 'function') forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      }}
      value={value}
      onChange={(e) => {
        syncTextareaHeight(e.currentTarget, autoGrow, maxAutoHeight);
        onChange?.(e);
      }}
      className={
        unstyled
          ? className
          : cn(
              'min-w-0 rounded-sm border bg-bg-card px-2.5 py-2 text-[13px] leading-relaxed text-text-primary placeholder:text-text-muted outline-none transition-all disabled:opacity-50',
              error
                ? 'border-status-err shadow-[var(--focus-ring-err)]'
                : 'border-border-strong focus:border-accent-primary focus:shadow-[var(--focus-ring)]',
              className,
            )
      }
      {...props}
    />
  );
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  const generatedId = useId();
  const fieldId = htmlFor ?? generatedId;
  return (
    <FieldIdContext value={fieldId}>
      <div className={cn('flex flex-col gap-1.5', className)}>
        <LabelPrimitive.Root
          htmlFor={fieldId}
          className="cursor-pointer text-[12px] font-medium text-text-secondary"
        >
          {label}
        </LabelPrimitive.Root>
        {children}
        {hint && <span className="text-[11.5px] text-text-muted">{hint}</span>}
      </div>
    </FieldIdContext>
  );
}

export function InlineLabel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <LabelPrimitive.Root
      className={cn(
        'inline-flex cursor-pointer items-center gap-2 text-[13px] text-text-primary select-none',
        className,
      )}
    >
      {children}
    </LabelPrimitive.Root>
  );
}
