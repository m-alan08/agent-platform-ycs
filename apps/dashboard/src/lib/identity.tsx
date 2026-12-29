'use client';

import type { Developer, Me } from '@ycs/protocol';
import { YcsApiError } from '@ycs/client';
import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { forgetKept, useResource } from './live';

interface IdentityState {
  /** Shared server: identity is the authenticated developer and cannot be switched here. */
  auth: 'off' | 'required' | 'unknown';
  session: Me | null;
  reloadSession: () => void;
  /** The server no longer accepts this browser's sign-in (expired or revoked). */
  sessionEnded: boolean;
  /** Nobody was signed in when this page opened. */
  signedOut: boolean;
  /** Where to sign in with GitHub, on a server that offers it. */
  signInUrl: string | null;
  developers: Developer[];
  me: Developer | null;
  setMe: (id: string) => void;
  /** Fetch the developers again: the backend does not announce a new one on the live stream. */
  reloadDevelopers: () => void;
  projectId: string | null;
  setProjectId: (id: string | null) => void;
}

const Ctx = createContext<IdentityState>({
  auth: 'unknown',
  session: null,
  reloadSession: () => {},
  sessionEnded: false,
  signedOut: false,
  signInUrl: null,
  developers: [],
  me: null,
  setMe: () => {},
  reloadDevelopers: () => {},
  projectId: null,
  setProjectId: () => {},
});

/**
 * The dashboard acts as a human developer. Locally (no authentication) the identity is a browser
 * preference. On a shared server it is the developer the credential belongs to, verified by /me.
 */
export function IdentityProvider({ children }: { children: React.ReactNode }) {
  const devs = useResource('developers', () => api.listDevelopers());
  const [meId, setMeId] = useState<string | null>(null);
  const [storedProject, setProjectIdState] = useState<string | null>(null);
  useEffect(() => {
    setMeId(localStorage.getItem('ycs.me'));
    setProjectIdState(localStorage.getItem('ycs.project'));
  }, []);
  // The same browser may have remembered a project of another database (live and demo share a port).
  // Asking for it would only return errors, so it counts as no choice.
  const projects = useResource('projects', () => api.listProjects());
  const projectId =
    projects.data && !projects.data.some((p) => p.id === storedProject) ? null : storedProject;
  const who = useResource('me', () => api.me());
  const refused = who.error instanceof YcsApiError && who.error.status === 401;
  const sessionEnded = refused && (!!who.data || !!api.token);
  // The address the server knows itself by: the sign-in cookie belongs to that name alone.
  const mcpUrl = useResource('health', () => api.health()).data?.connect?.mcpUrl;
  const developers = devs.data ?? [];
  const authed = who.data?.auth === 'required' && who.data.developer;
  // Until the server has said who this is it is nobody, not the first in the list.
  const me = authed
    ? (developers.find((d) => d.id === who.data!.developer!.id) ?? null)
    : !who.data && !who.error
      ? null
      : (developers.find((d) => d.id === meId) ?? developers[0] ?? null);
  return (
    <Ctx.Provider
      value={{
        auth: who.data?.auth ?? 'unknown',
        session: sessionEnded ? null : (who.data ?? null),
        reloadSession: who.reload,
        sessionEnded,
        signedOut: refused && !sessionEnded,
        signInUrl: mcpUrl ? new URL('/auth/github/start', mcpUrl).href : null,
        developers,
        me,
        setMe: (id) => {
          forgetKept();
          localStorage.setItem('ycs.me', id);
          setMeId(id);
        },
        reloadDevelopers: devs.reload,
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
