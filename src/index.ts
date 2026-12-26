import { loadConfig } from './config.js';
import { createServer } from './server/app.js';

async function main() {
  const config = loadConfig();
  const { app, ledger } = createServer({ config });

  const shutdown = async () => {
    await app.close();
    ledger.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  console.log(
    `FairReturn Shopify App listening on http://${config.host}:${config.port} (Admin: /, Buyer Portal: /portal)`,
  );
}

main().catch((err) => {
  console.error('Failed to start FairReturn server:', err);
  process.exit(1);
});
