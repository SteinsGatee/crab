import { createContext, useState } from 'react';

export interface TopbarSlotContextValue {
  badgeHost: HTMLDivElement | null;
  actionsHost: HTMLDivElement | null;
  overrideTitle: string | null;
  setOverrideTitle: (title: string | null) => void;
}

export const TopbarSlotContext = createContext<TopbarSlotContextValue | null>(
  null,
);

export function useTopbarSlotState() {
  const [badgeHost, setBadgeHost] = useState<HTMLDivElement | null>(null);
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
  const [overrideTitle, setOverrideTitle] = useState<string | null>(null);

  return {
    badgeHost,
    setBadgeHost,
    actionsHost,
    setActionsHost,
    overrideTitle,
    setOverrideTitle,
  };
}
