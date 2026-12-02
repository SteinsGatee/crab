import { useState } from 'react';
import {
  summarizeToolInput,
  toolIconName,
  type TurnSegment,
} from './timeline-model';
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Icon,
  ListRowButton,
  Spinner,
} from '@/components/ui';
import { cn } from '@/lib/cn';

export function ThinkingBlock({
  content,
  collapsed,
}: {
  content: string;
  collapsed: boolean;
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const isOpen = manualOpen ?? !collapsed;

  return (
    <Collapsible
      open={isOpen}
      onOpenChange={(next) => setManualOpen(next)}
      className="my-0.5 border-l-2 border-border-strong pl-3 text-[13px] text-text-muted"
    >
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-[12px] text-text-muted hover:text-text-primary"
        >
          <Icon name="sparkle" size={13} className="text-accent-primary" />
          <span>思考过程</span>
          <Icon
            name={isOpen ? 'chevron-down' : 'chevron-right'}
            size={13}
            className="text-text-muted"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1.5 max-h-80 overflow-y-auto whitespace-pre-wrap text-[12.5px] leading-relaxed text-text-secondary">
        {content}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ToolCallCard({
  segment,
}: {
  segment: Extract<TurnSegment, { kind: 'tool' }>;
}) {
  const [open, setOpen] = useState(false);
  const summary = summarizeToolInput(segment.input);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn(
        'overflow-hidden rounded-md border bg-bg-card',
        segment.isError ? 'border-status-err-border' : 'border-border-subtle',
      )}
    >
      <CollapsibleTrigger asChild>
        <ListRowButton className="h-9 rounded-none bg-bg-sidebar px-3 py-0 hover:bg-bg-hover">
          <Icon
            name={toolIconName(segment.name)}
            size={14}
            className="shrink-0 text-accent-primary"
          />
          <span className="font-mono text-[12px] font-semibold text-text-primary">
            {segment.name}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-text-muted">
            {summary}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {!segment.done ? (
              <Spinner />
            ) : segment.isError ? (
              <Badge tone="err">失败</Badge>
            ) : (
              <Badge tone="ok">
                <Icon name="check" size={11} />
                完成
              </Badge>
            )}
            <Icon
              name={open ? 'chevron-down' : 'chevron-right'}
              size={13}
              className="text-text-muted"
            />
          </span>
        </ListRowButton>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-border-subtle bg-bg-code px-3 py-2.5">
        <div className="mb-1 text-[11px] font-medium text-text-muted">参数</div>
        <pre className="type-code-stream m-0 max-h-60 overflow-auto whitespace-pre-wrap break-all text-text-primary">
          {JSON.stringify(segment.input, null, 2)}
        </pre>
        <div className="mt-2.5 mb-1 text-[11px] font-medium text-text-muted">
          输出
        </div>
        <pre className="type-code-stream m-0 max-h-72 overflow-auto whitespace-pre-wrap break-all text-text-primary">
          {segment.output || (segment.done ? '（无输出）' : '运行中…')}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function TimelineDivider({
  label,
  summary,
}: {
  label: string;
  summary?: string;
}) {
  const [open, setOpen] = useState(false);

  if (!summary) {
    return (
      <div className="my-2 flex items-center gap-3 text-[12px] font-medium text-text-muted">
        <span className="h-px flex-1 bg-border-subtle" />
        <span>{label}</span>
        <span className="h-px flex-1 bg-border-subtle" />
      </div>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="my-2">
      <div className="flex items-center gap-3 text-[12px] font-medium text-text-muted">
        <span className="h-px flex-1 bg-border-subtle" />
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]">
            <span>{label}</span>
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
          </Button>
        </CollapsibleTrigger>
        <span className="h-px flex-1 bg-border-subtle" />
      </div>
      <CollapsibleContent className="mt-2 rounded-md border border-border-subtle bg-bg-sidebar px-3.5 py-2.5 text-[12.5px] whitespace-pre-wrap text-text-secondary">
        {summary}
      </CollapsibleContent>
    </Collapsible>
  );
}
