import { useCallback, useEffect, useRef, useState } from 'react';
import { get, stream } from '@/lib/api';
import type { AgentEvent, SessionRecord } from '@/types';
import { applyEvent, buildTranscript, finish, type TranscriptItem } from './transcript';

/**
 * 一个会话的对话内容：加载历史；正在运行时附着实时输出。
 * 附着时只保留“本轮开始之前”的历史，本轮由事件回放重建，避免重复。
 */
export function useSessionTranscript(sessionId: string | null | undefined, running: boolean) {
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const handleRef = useRef<{ abort: () => void } | null>(null);
  const attachedFor = useRef<string | null>(null);

  const load = useCallback(
    async (attach: boolean) => {
      if (!sessionId) {
        setItems([]);
        return;
      }
      setLoading(true);
      try {
        let recs = await get<SessionRecord[]>(`/api/sessions/${sessionId}`);
        if (attach) {
          const lastUser = recs.map((r) => r.t === 'msg' && r.message.role === 'user').lastIndexOf(true);
          if (lastUser >= 0) recs = recs.slice(0, lastUser + 1);
        }
        setItems(buildTranscript(recs));
      } catch {
        setItems([]);
      } finally {
        setLoading(false);
      }
      if (!attach) return;
      handleRef.current?.abort();
      attachedFor.current = sessionId;
      setStreaming(true);
      const h = stream(`/api/sessions/${sessionId}/live`, undefined, (name, data) => {
        if (name === 'event') setItems((cur) => applyEvent(cur, data as AgentEvent));
        if (name === 'end') setItems((cur) => finish(cur));
      });
      handleRef.current = h;
      h.done
        .catch(() => undefined)
        .finally(() => {
          if (handleRef.current === h) {
            handleRef.current = null;
            setStreaming(false);
            attachedFor.current = null;
          }
        });
    },
    [sessionId],
  );

  // 切换会话：重新加载
  useEffect(() => {
    void load(running);
    return () => {
      handleRef.current?.abort();
      handleRef.current = null;
      attachedFor.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // 开始运行而尚未附着：附着
  useEffect(() => {
    if (running && sessionId && attachedFor.current !== sessionId) void load(true);
  }, [running, sessionId, load]);

  /** 乐观显示你刚发的消息 */
  const appendUser = useCallback((content: string) => {
    setItems((cur) => [...cur, { type: 'user', id: `local-${Date.now()}`, ts: Date.now(), content }]);
  }, []);

  return { items, loading, streaming, reload: () => load(running), appendUser };
}
