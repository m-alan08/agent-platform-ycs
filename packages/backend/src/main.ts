// Silence node:sqlite's ExperimentalWarning only; keep every other warning.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w);
});

const { loadConfig } = await import('./config');
const { createApp } = await import('./app');

const cfg = loadConfig();
const app = createApp(cfg);
app.server.listen(cfg.port, cfg.host, () => {
  console.log(
    `[ycs] backend listening on http://${cfg.host}:${cfg.port}/v1  (data mode: ${cfg.dataMode})`,
  );
  console.log(`[ycs] database: ${cfg.dbPath}`);
  console.log(`[ycs] allowed dashboard origins: ${cfg.allowedOrigins.join(', ')}`);
  console.log(
    cfg.auth === 'required'
      ? `[ycs] auth REQUIRED (shared server). Public hosts: ${cfg.publicHosts.join(', ') || '(none)'}`
      : '[ycs] auth off: single-machine mode, loopback only',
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
