// Cloudflare Pages Functions cho QL NHÂN SỰ (APP_MODE=admin) và KẺNG NV (APP_MODE=staff). Bí mật (SYNC_SECRET) đặt trên Cloudflare.
import { createApp } from '../src/cloud/app.js';
import { connectPostgres, readCache } from '../src/cloud/pg.js';

const apps = new Map(); // dựng 1 lần mỗi isolate
export async function onRequest({ request, env, waitUntil }) {
  const t0 = Date.now();
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) return Response.json({ error: 'Chưa cấu hình kết nối database (Hyperdrive hoặc DATABASE_URL)' }, { status: 500 });
  const site = env.APP_MODE === 'staff' ? 'staff' : 'admin';
  if (!apps.has(site)) apps.set(site, createApp({ site, syncSecret: env.SYNC_SECRET || '', sessionSecret: env.SESSION_SECRET || env.SYNC_SECRET || '', staffUrl: env.STAFF_URL || '', directPg: env.DIRECT_PG !== '0' }));
  const { db: raw, stats, close } = connectPostgres(url, { ssl: !env.HYPERDRIVE, max: 4 });
  const db = request.method === 'GET' ? readCache(raw) : raw;
  const bg = [];
  const track = p => { const pr = Promise.resolve(p).catch(() => {}); bg.push(pr); waitUntil(pr); };
  try {
    const res = await apps.get(site).handle(request, { db, assets: r => env.ASSETS.fetch(r), waitUntil: track });
    const total = Date.now() - t0;
    const h = new Headers(res.headers);
    h.set('Server-Timing', `db;dur=${stats.dbMs};desc="q=${stats.queries}", total;dur=${total}`);
    if (res.status >= 500 || total > 500) {
      console.log(JSON.stringify({ app: `nhansu:${site}`, method: request.method, path: new URL(request.url).pathname, status: res.status, total, dbMs: stats.dbMs, queries: stats.queries }));
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  } finally {
    waitUntil((async () => {
      while (bg.length) {
        const batch = bg.splice(0);
        await Promise.allSettled(batch);
      }
      await close();
    })());
  }
}
