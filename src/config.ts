import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  appUrl: string;
  shopifyApiKey: string;
  shopifyApiSecret: string;
  shopifyApiVersion: string;
  defaultShopDomain: string;
  databasePath: string;
  portalLookupSecret: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const shopifyApiSecret =
    env.SHOPIFY_API_SECRET?.trim() || 'dev_shopify_webhook_secret_change_me';
  const dbPathRaw = env.DATABASE_PATH?.trim() || './data/fairreturn.sqlite';
  const databasePath =
    dbPathRaw === ':memory:' ? ':memory:' : path.resolve(dbPathRaw);

  return {
    port: Number(env.PORT || 3020),
    host: env.HOST?.trim() || '127.0.0.1',
    appUrl: (env.APP_URL?.trim() || 'http://127.0.0.1:3020').replace(/\/+$/, ''),
    shopifyApiKey: env.SHOPIFY_API_KEY?.trim() || 'dev_fairreturn_api_key',
    shopifyApiSecret,
    shopifyApiVersion: env.SHOPIFY_API_VERSION?.trim() || '2026-01',
    defaultShopDomain:
      env.DEFAULT_SHOP_DOMAIN?.trim() || 'demo-atelier-fashion.myshopify.com',
    databasePath,
    portalLookupSecret: env.PORTAL_LOOKUP_SECRET?.trim() || shopifyApiSecret,
  };
}
