import { useNavigate } from 'react-router-dom';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Dialog, DialogContent, DialogTitle, Icon, StatusDot } from '@/components/ui';
import { NAV_ITEMS, STAGE_LABEL, stageTone, useAppStore } from '@/store/use-app-store';

/** ⌘K：页面、进行中的工作、常用动作 */
export function GlobalModals() {
  const navigate = useNavigate();
  const open = useAppStore((s) => s.paletteOpen);
  const setOpen = useAppStore((s) => s.setPaletteOpen);
  const works = useAppStore((s) => s.works);
  const cycleTheme = useAppStore((s) => s.cycleTheme);
  const go = (fn: () => void) => {
    setOpen(false);
    fn();
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="w-[min(560px,calc(100vw-32px))] overflow-hidden p-0">
        <DialogTitle className="sr-only">命令面板</DialogTitle>
        <Command>
          <CommandInput placeholder="跳转到页面、工作，或执行动作…" />
          <CommandList>
            <CommandEmpty>没有匹配项</CommandEmpty>
            <CommandGroup heading="页面">
              {NAV_ITEMS.map((n) => (
                <CommandItem key={n.id} value={`页面 ${n.label}`} onSelect={() => go(() => navigate(n.path))}>
                  <Icon name={n.icon} size={15} />
                  {n.label}
                </CommandItem>
              ))}
            </CommandGroup>
            {works.length > 0 && (
              <CommandGroup heading="进行中的工作">
                {works.slice(0, 20).map((w) => (
                  <CommandItem key={w.id} value={`工作 ${w.title} ${w.id}`} onSelect={() => go(() => navigate(`/work/${w.id}`))}>
                    <StatusDot tone={stageTone(w.stage)} />
                    <span className="min-w-0 flex-1 truncate">{w.title}</span>
                    <span className="text-[11.5px] text-text-muted">{STAGE_LABEL[w.stage]}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            <CommandGroup heading="动作">
              <CommandItem value="动作 配置飞书" onSelect={() => go(() => navigate('/sources'))}>
                <Icon name="send" size={15} /> 配置飞书
              </CommandItem>
              <CommandItem value="动作 编辑规则" onSelect={() => go(() => navigate('/settings#rules'))}>
                <Icon name="clock" size={15} /> 编辑规则
              </CommandItem>
              <CommandItem value="动作 切换主题" onSelect={() => go(cycleTheme)}>
                <Icon name="moon" size={15} /> 切换主题
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
