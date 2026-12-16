import { assertSafeStartup, isDemoAuthEnabled, loadConfig } from './config.js';
import { buildApp } from './app.js';

const cfg = loadConfig();
assertSafeStartup(cfg);
const app = await buildApp(cfg);
if (isDemoAuthEnabled(cfg)) {
  app.log.warn('ATTENZIONE: autenticazione DEMO attiva (header X-Demo-User). Solo per sviluppo locale con dati sintetici.');
}
try {
  await app.listen({ host: cfg.host, port: cfg.port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    app.close().finally(() => process.exit(0));
  });
}
