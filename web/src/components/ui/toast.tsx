import * as ToastPrimitive from '@radix-ui/react-toast';
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './icon';
import { cn } from '@/lib/cn';
import { subscribeToasts, type ToastItem } from '@/lib/toast';

export function ToastHost({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    return subscribeToasts((item) => {
      setItems((prev) => [...prev.slice(-4), item]);
    });
  }, []);

  const remove = (id: number) =>
    setItems((prev) => prev.filter((x) => x.id !== id));

  return (
    <ToastPrimitive.Provider swipeDirection="right">
      {children}
      {items.map((it) => (
        <ToastPrimitive.Root
          key={it.id}
          duration={it.kind === 'err' ? 5500 : 2800}
          onOpenChange={(open) => {
            if (!open) remove(it.id);
          }}
          className={cn(
            'flex items-center gap-2 rounded-md border px-3.5 py-2.5 text-[13px] shadow-2 animate-fade-in',
            it.kind === 'err'
              ? 'border-status-err-border bg-status-err-soft text-status-err'
              : it.kind === 'ok'
                ? 'border-status-ok-border bg-status-ok-soft text-status-ok'
                : it.kind === 'warn'
                  ? 'border-status-warn-border bg-status-warn-soft text-status-warn'
                  : 'border-border-subtle bg-bg-elevated text-text-primary',
          )}
        >
          <Icon
            name={
              it.kind === 'err' || it.kind === 'warn'
                ? 'shield-alert'
                : it.kind === 'ok'
                  ? 'check'
                  : 'sparkle'
            }
            size={15}
            className={cn(
              'shrink-0',
              it.kind === 'default' && 'text-accent-primary',
            )}
          />
          <ToastPrimitive.Description className="min-w-0 flex-1 leading-snug">
            {it.message}
          </ToastPrimitive.Description>
          <ToastPrimitive.Close
            aria-label="关闭通知"
            className="ml-1 cursor-pointer rounded-xs p-0.5 text-current/60 hover:text-current"
          >
            <Icon name="x" size={13} />
          </ToastPrimitive.Close>
        </ToastPrimitive.Root>
      ))}
      <ToastPrimitive.Viewport className="fixed right-4 bottom-4 z-[60] flex max-w-[380px] flex-col gap-2 outline-none" />
    </ToastPrimitive.Provider>
  );
}
