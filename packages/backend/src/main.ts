import type { AddressInfo } from 'node:net';
// Silence node:sqlite's ExperimentalWarning only; keep every other warning.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w);
});

// Last resort: say what ended the process, then end it. Going on would hide a broken state.
for (const what of ['uncaughtException', 'unhandledRejection'] as const)
  process.on(what, (e) => {
    console.error(`[ycs] fatal ${what}`, e);
    process.exit(1);
  });

const { loadConfig } = await import('./config');
const { createApp } = await import('./app');
const { lockDatabase } = await import('./safety');

let cfg: ReturnType<typeof loadConfig>;
let releaseLock: () => void;
try {
  cfg = loadConfig();
  releaseLock = lockDatabase(cfg.dbPath);
} catch (e) {
  console.error(`[ycs] ${(e as Error).message}`);
  process.exit(1);
}
process.on('exit', () => releaseLock());
const app = createApp(cfg);
app.server.once('error', (e: NodeJS.ErrnoException) => {
  console.error(
    e.code === 'EADDRINUSE'
      ? `[ycs] ${cfg.host}:${cfg.port} is already in use: is another backend running? Set YCS_PORT to use another port.`
      : `[ycs] cannot listen on ${cfg.host}:${cfg.port}: ${e.message}`,
  );
  process.exit(1);
});
app.server.listen(cfg.port, cfg.host, () => {
  // With YCS_PORT=0 the system picked the port.
  const { port } = app.server.address() as AddressInfo;
  console.log(
    `[ycs] backend listening on http://${cfg.host}:${port}/v1  (data mode: ${cfg.dataMode})`,
  );
  console.log(`[ycs] database: ${cfg.dbPath}${cfg.isolated ? '  (isolated)' : ''}`);
  console.log(`[ycs] allowed dashboard origins: ${cfg.allowedOrigins.join(', ')}`);
  console.log(
    cfg.auth === 'required'
      ? `[ycs] auth REQUIRED (shared server). Public hosts: ${cfg.publicHosts.join(', ') || '(none)'}`
      : '[ycs] auth off: single-machine mode, loopback only',
  );
  if (app.setupUrl)
    console.log(
      `[ycs] sign-in with GitHub is not set up. Open this address within an hour (it works once):\n\n  ${app.setupUrl}\n`,
    );
  console.log(
    `[ycs] managed runs: ${cfg.managedRuns}${cfg.managedRuns === 'off' ? ' (messaging, tasks and reviews only)' : ''}`,
  );
});
const shutdown = () => {
  console.log('[ycs] shutting down');
  void app.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
