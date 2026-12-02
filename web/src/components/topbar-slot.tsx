import { useContext, useLayoutEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TopbarSlotContext } from '@/components/topbar-slot-context';

/**
 * 声明式顶栏插槽：随视图挂载/卸载自动同步标题、徽标与右侧动作按钮，无残留闭包或 Suspense 残影
 */
export function TopbarSlot({
  title,
  badge,
  children,
}: {
  title?: string;
  badge?: ReactNode;
  children?: ReactNode;
}) {
  const ctx = useContext(TopbarSlotContext);

  useLayoutEffect(() => {
    if (!ctx || title === undefined) return;
    ctx.setOverrideTitle(title);
    return () => {
      ctx.setOverrideTitle(null);
    };
  }, [ctx, title]);

  if (!ctx) return null;

  return (
    <>
      {badge && ctx.badgeHost ? createPortal(badge, ctx.badgeHost) : null}
      {children && ctx.actionsHost
        ? createPortal(children, ctx.actionsHost)
        : null}
    </>
  );
}
