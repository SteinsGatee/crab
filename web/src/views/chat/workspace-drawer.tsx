import { useCallback, useEffect, useRef, useState } from 'react';
import { Markdown } from '@/components/markdown';
import {
  AlertBox,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icon,
  ListRowButton,
  Skeleton,
  toast,
} from '@/components/ui';
import { fetchBlob, get } from '@/lib/api';
import { downloadBlob, fmtSize } from '@/lib/format';
import type { WorkspaceFileEntry } from '@/types';

const MAX_TEXT_PREVIEW_BYTES = 400_000;

export function WorkspaceDrawer({
  sessionId,
  onClose,
  onRefClick,
}: {
  sessionId: string;
  onClose: () => void;
  onRefClick: (id: number) => void;
}) {
  const [currentPath, setCurrentPath] = useState('/workspace');
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [previewFile, setPreviewFile] = useState<{
    name: string;
    blob: Blob;
    text: string;
    isBinaryOrLarge: boolean;
  } | null>(null);

  const reqSeqRef = useRef(0);

  const loadDir = useCallback(
    async (dirPath: string) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError('');
      try {
        const list = await get<WorkspaceFileEntry[]>(
          `/api/sessions/${sessionId}/files?path=${encodeURIComponent(dirPath)}`,
        );
        if (seq !== reqSeqRef.current) return;
        setCurrentPath(dirPath);
        setEntries(list);
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [sessionId],
  );

  useEffect(() => {
    void loadDir('/workspace');
    return () => {
      reqSeqRef.current += 1;
    };
  }, [loadDir]);

  const openFilePreview = async (filePath: string) => {
    try {
      const blob = await fetchBlob(
        `/api/sessions/${sessionId}/file?path=${encodeURIComponent(filePath)}`,
      );
      const isTooLarge = blob.size >= MAX_TEXT_PREVIEW_BYTES;
      const text = isTooLarge ? '' : await blob.text();
      const hasNullByte = !isTooLarge && text.slice(0, 1000).includes('\0');
      setPreviewFile({
        name: filePath.split('/').pop() || 'file',
        blob,
        text,
        isBinaryOrLarge: isTooLarge || hasNullByte,
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  return (
    <>
      <aside className="z-20 flex h-full w-[var(--drawer-w)] max-w-[92vw] shrink-0 flex-col border-l border-border-subtle bg-bg-elevated shadow-3 max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 animate-slide-in-right">
        <div className="flex items-center gap-2 border-b border-border-subtle px-3.5 py-2.5">
          <span className="text-[13.5px] font-medium text-text-primary">
            工作区
          </span>
          <span className="truncate font-mono text-[11.5px] text-text-muted">
            {currentPath}
          </span>
          <div className="flex-1" />
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="关闭文件抽屉"
          >
            <Icon name="x" size={14} />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5">
          {loading ? (
            <div className="flex flex-col gap-2 p-2">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-4/5" />
              <Skeleton className="h-6 w-3/5" />
            </div>
          ) : error ? (
            <AlertBox tone="err">{error}</AlertBox>
          ) : (
            <div className="flex flex-col gap-0.5">
              {currentPath !== '/workspace' && (
                <ListRowButton
                  onClick={() =>
                    void loadDir(
                      currentPath.replace(/\/[^/]+$/, '') || '/workspace',
                    )
                  }
                >
                  <Icon name="folder" size={15} className="text-accent-primary" />
                  <span className="font-mono">..</span>
                </ListRowButton>
              )}
              {entries.length === 0 ? (
                <div className="py-12 text-center text-[12.5px] text-text-muted">
                  空目录
                </div>
              ) : (
                entries.map((entry) => (
                  <ListRowButton
                    key={entry.path}
                    onClick={() =>
                      entry.dir
                        ? void loadDir(entry.path)
                        : void openFilePreview(entry.path)
                    }
                  >
                    <Icon
                      name={entry.dir ? 'folder' : 'file'}
                      size={15}
                      className={
                        entry.dir ? 'text-accent-primary' : 'text-text-muted'
                      }
                    />
                    <span className="min-w-0 flex-1 truncate text-text-primary">
                      {entry.path.split('/').pop()}
                    </span>
                    {!entry.dir && (
                      <span className="font-mono text-[11px] text-text-muted">
                        {fmtSize(entry.size)}
                      </span>
                    )}
                  </ListRowButton>
                ))
              )}
            </div>
          )}
        </div>
      </aside>

      {/* 文件预览弹窗 */}
      <Dialog
        open={Boolean(previewFile)}
        onOpenChange={(open) => {
          if (!open) setPreviewFile(null);
        }}
      >
        <DialogContent className="w-[min(740px,calc(100vw-32px))]">
          {previewFile && (
            <>
              <DialogHeader>
                <DialogTitle className="font-mono text-[14px]">
                  {previewFile.name}
                </DialogTitle>
              </DialogHeader>
              <DialogBody>
                {previewFile.isBinaryOrLarge ? (
                  <div className="py-8 text-center text-[13px] text-text-muted">
                    二进制或大文件（{fmtSize(previewFile.blob.size)}），请下载后查看
                  </div>
                ) : previewFile.blob.size === 0 ? (
                  <div className="py-8 text-center text-[13px] text-text-muted">
                    （空文件 · 0 B）
                  </div>
                ) : previewFile.name.endsWith('.md') ? (
                  <Markdown
                    content={previewFile.text}
                    onRefClick={onRefClick}
                  />
                ) : (
                  <pre className="type-code-stream m-0 max-h-[54vh] overflow-auto rounded-md border border-border-subtle bg-bg-code p-3 whitespace-pre-wrap text-text-primary">
                    {previewFile.text}
                  </pre>
                )}
              </DialogBody>
              <DialogFooter>
                <Button
                  variant="secondary"
                  onClick={() => setPreviewFile(null)}
                >
                  关闭
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    downloadBlob(previewFile.name, previewFile.blob);
                    setPreviewFile(null);
                  }}
                >
                  <Icon name="download" size={14} />
                  下载文件
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
