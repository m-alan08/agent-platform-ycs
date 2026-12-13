'use client';

import type { Developer } from '@ycs/protocol';
import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { useResource } from './live';

interface IdentityState {
  developers: Developer[];
  me: Developer | null;
  setMe: (id: string) => void;
  projectId: string | null;
  setProjectId: (id: string | null) => void;
}

const Ctx = createContext<IdentityState>({
  developers: [],
  me: null,
  setMe: () => {},
  projectId: null,
  setProjectId: () => {},
});

/**
 * The dashboard acts as a human developer. v0.1 has no authentication: the chosen identity is a
 * local preference (localStorage), recorded truthfully as a human actor on everything you send.
 */
export function IdentityProvider({ children }: { children: React.ReactNode }) {
  const devs = useResource('developers', () => api.listDevelopers());
  const [meId, setMeId] = useState<string | null>(null);
  const [projectId, setProjectIdState] = useState<string | null>(null);
  useEffect(() => {
    setMeId(localStorage.getItem('ycs.me'));
    setProjectIdState(localStorage.getItem('ycs.project'));
  }, []);
  const developers = devs.data ?? [];
  const me = developers.find((d) => d.id === meId) ?? developers[0] ?? null;
  return (
    <Ctx.Provider
      value={{
        developers,
        me,
        setMe: (id) => {
          localStorage.setItem('ycs.me', id);
          setMeId(id);
        },
        projectId,
        setProjectId: (id) => {
          if (id) localStorage.setItem('ycs.project', id);
          else localStorage.removeItem('ycs.project');
          setProjectIdState(id);
        },
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export const useIdentity = () => useContext(Ctx);
