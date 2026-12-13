// Silence node:sqlite's ExperimentalWarning only; keep every other warning.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w);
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
app.server.listen(cfg.port, cfg.host, () => {
  console.log(
    `[ycs] backend listening on http://${cfg.host}:${cfg.port}/v1  (data mode: ${cfg.dataMode})`,
  );
  console.log(`[ycs] database: ${cfg.dbPath}${cfg.isolated ? '  (isolated)' : ''}`);
  console.log(`[ycs] allowed dashboard origins: ${cfg.allowedOrigins.join(', ')}`);
  console.log(
    cfg.auth === 'required'
      ? `[ycs] auth REQUIRED (shared server). Public hosts: ${cfg.publicHosts.join(', ') || '(none)'}`
      : '[ycs] auth off: single-machine mode, loopback only',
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
export {};
