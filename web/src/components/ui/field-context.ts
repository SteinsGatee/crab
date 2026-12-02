import { createContext, useContext } from 'react';

export const FieldIdContext = createContext<string | undefined>(undefined);

export function useFieldId(explicitId?: string): string | undefined {
  const ctxId = useContext(FieldIdContext);
  return explicitId ?? ctxId;
}
