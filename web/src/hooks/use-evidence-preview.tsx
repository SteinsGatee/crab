import { useCallback, useState } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  toast,
} from '@/components/ui';
import { get } from '@/lib/api';
import type { MemoryItem } from '@/types';

/**
 * 证据引用弹窗钩子（点击 [#18] 打开工作记忆条目详情）
 */
export function useEvidencePreview() {
  const [item, setItem] = useState<MemoryItem | null>(null);
  const [open, setOpen] = useState(false);

  const openEvidence = useCallback(async (id: number) => {
    try {
      const data = await get<MemoryItem>(`/api/memory/item/${id}`);
      setItem(data);
      setOpen(true);
    } catch (err) {
      toast(
        `证据不存在：${err instanceof Error ? err.message : String(err)}`,
        'err',
      );
    }
  }, []);

  const evidenceDialog = (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {item ? `证据 #${item.id} · ${item.source}` : '记忆证据'}
          </DialogTitle>
        </DialogHeader>
        {item && (
          <DialogBody>
            <div className="type-ui-caption text-text-muted">
              {new Date(item.ts).toLocaleString('zh-CN')}
              {item.project ? ` · ${item.project}` : ''}
            </div>
            <div className="font-medium text-text-primary">{item.title}</div>
            <pre className="type-code-stream m-0 max-h-[48vh] overflow-auto rounded-md border border-border-subtle bg-bg-code p-3 whitespace-pre-wrap text-text-primary">
              {item.content}
            </pre>
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { openEvidence, evidenceDialog };
}
