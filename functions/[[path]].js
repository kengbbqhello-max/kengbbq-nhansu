// Cloudflare Pages Functions cho QL NHÂN SỰ (APP_MODE=admin) và KẺNG NV (APP_MODE=staff). Bí mật (SYNC_SECRET) đặt trên Cloudflare.
import { createApp } from '../src/cloud/app.js';
import { connectPostgres, readCache } from '../src/cloud/pg.js';

const apps = new Map(); // dựng 1 lần mỗi isolate
export async function onRequest({ request, env, waitUntil }) {
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) return Response.json({ error: 'Chưa cấu hình kết nối database (Hyperdrive hoặc DATABASE_URL)' }, { status: 500 });
  const site = env.APP_MODE === 'staff' ? 'staff' : 'admin';
  if (!apps.has(site)) apps.set(site, createApp({ site, syncSecret: env.SYNC_SECRET || '', staffUrl: env.STAFF_URL || '' }));
  const { db: raw, close } = connectPostgres(url, { ssl: !env.HYPERDRIVE }), db = request.method === 'GET' ? readCache(raw) : raw;
  try { return await apps.get(site).handle(request, { db, assets: r => env.ASSETS.fetch(r) }); } finally { waitUntil(close()); }
}
