/** The routes of cloud computers (1.16.0). On a server without them, `GET /computer` says so. */
import type { IncomingMessage, Server } from 'node:http';
import type { StreamEvent } from '@ycs/protocol';
import { type Ctx, type Principal, conflict } from '@ycs/storage';
import type { FailureLimiter } from '../auth-http';
import type { AppModule, ModuleDeps } from '../module';
import { DockerComputers } from './docker';
import type { ComputerProvider } from './provider';
import { type ComputerTimes, Computers } from './service';

/** How a server is set up for them. Absent: it has none, and `docker` is never called. */
export interface ComputersConfig {
  image: string;
  /** (YCS_CLOUD_SIGN_IN=on) Everybody may sign in, not only the founder for themselves. */
  signInForAll: boolean;
  /** Parent of the folders with each computer's sockets. */
  folder: string;
  /** For tests. */
  provider?: ComputerProvider;
  times?: Partial<ComputerTimes>;
}

export function computersModule(d: {
  ctx: Ctx;
  config: ComputersConfig | undefined;
  server: Server;
  subscribe: (l: (e: StreamEvent) => void) => () => void;
  route: ModuleDeps['route'];
  me: () => Principal;
  limiter: FailureLimiter;
  clientIp: (req: IncomingMessage) => string;
}): AppModule {
  const { config, me, route } = d;
  const computers =
    config &&
    new Computers(d.ctx, d.subscribe, {
      provider: config.provider ?? new DockerComputers({ image: config.image }),
      folder: config.folder,
      server: d.server,
      signInForAll: config.signInForAll,
      ...(config.times ? { times: config.times } : {}),
    });
  const need = () => {
    if (!computers) throw conflict('This server has no cloud computers.');
    return computers;
  };
  route('GET', '/computer', () => {
    const p = me();
    return computers
      ? computers.get(p)
      : { available: false, allowed: 'no', state: 'none', signIns: [] };
  });
  route('POST', '/computer/sign-in', ({ body }) => need().signIn(me(), body));
  route('POST', '/computer/sign-in/code', ({ body }) => need().code(me(), body));
  route('POST', '/computer/wake', () => need().wakeFor(me()));
  route('DELETE', '/computer', ({ query }) => need().remove(me(), query.anyway === '1'));
  route('GET', '/computers', () => computers?.team(me()) ?? []);
  route(
    'POST',
    '/computer/join',
    ({ body, raw }) => {
      try {
        return need().join(body, raw.socket.remoteAddress);
      } catch (e) {
        d.limiter.fail(d.clientIp(raw));
        throw e;
      }
    },
    { status: 201, public: true },
  );
  return { close: () => computers?.close() };
}
