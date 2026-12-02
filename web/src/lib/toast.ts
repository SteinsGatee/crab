export type ToastKind = 'default' | 'ok' | 'err' | 'warn';

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

export type ToastListener = (item: ToastItem) => void;

const listeners = new Set<ToastListener>();
let seq = 1;

export function subscribeToasts(listener: ToastListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function toast(message: string, kind: ToastKind | '' = 'default'): void {
  const normalized: ToastKind = kind === '' ? 'default' : kind;
  const item: ToastItem = { id: seq++, message, kind: normalized };
  listeners.forEach((fn) => fn(item));
}
