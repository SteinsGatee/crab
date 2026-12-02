import { useEffect, useRef, type RefObject } from 'react';

/**
 * 保持滚动在底部：内容增长（流式输出、代码高亮异步渲染、图片加载）时自动跟随；
 * 你往上翻看时不打扰，回到底部附近后恢复跟随。
 */
/** ready：内容区域真正渲染后再挂监听（加载中显示骨架屏时 ref 为空） */
export function useStickToBottom(contentRef: RefObject<HTMLElement | null>, ready = true) {
  const stick = useRef(true);
  useEffect(() => {
    const content = contentRef.current;
    const root = content?.closest('[data-scroll-root]') as HTMLElement | null;
    if (!content || !root) return;
    const toBottom = () => {
      if (stick.current) root.scrollTop = root.scrollHeight;
    };
    const onScroll = () => {
      stick.current = root.scrollHeight - root.scrollTop - root.clientHeight < 160;
    };
    const ro = new ResizeObserver(toBottom);
    ro.observe(content);
    root.addEventListener('scroll', onScroll, { passive: true });
    toBottom();
    return () => {
      ro.disconnect();
      root.removeEventListener('scroll', onScroll);
    };
  }, [contentRef, ready]);
  return {
    /** 你发消息后强制回到底部 */
    pin: () => {
      stick.current = true;
      const root = contentRef.current?.closest('[data-scroll-root]') as HTMLElement | null;
      if (root) root.scrollTop = root.scrollHeight;
    },
  };
}
