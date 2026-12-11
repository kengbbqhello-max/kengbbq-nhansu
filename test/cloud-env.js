// Dựng QL Nhân Sự + Kẻng NV bản Cloudflare trên Postgres thật trong bộ nhớ (PGlite), bọc bằng máy chủ http để dùng lại bộ test cũ.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { wrapPglite, pgliteParsers } from '../src/cloud/pg.js';
import { createApp } from '../src/cloud/app.js';
import { seedDemo } from '../src/cloud/demo-data.js';

export async function newPg() {
  const pg = new PGlite({ extensions: { pgcrypto }, parsers: pgliteParsers });
  await pg.exec('create schema extensions; set search_path = public, extensions;');
  await pg.exec(readFileSync(new URL('../supabase/01-tao-bang-nv.sql', import.meta.url), 'utf8'));
  return pg;
}
const toHttp = (app, db) => http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await app.handle(new Request('http://' + req.headers.host + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), { db, assets: null });
  const headers = {}; r.headers.forEach((v, k) => { headers[k] = k === 'set-cookie' ? r.headers.getSetCookie() : v; });
  res.writeHead(r.status, headers); res.end(Buffer.from(await r.arrayBuffer()));
});
// seed = true: tài khoản admin (demo1234) + dữ liệu mẫu như bản demo
export async function createCloudApp({ seed = true, syncSecret = '', clock = null, demo = true } = {}) {
  const pg = await newPg(), db = wrapPglite(pg);
  const apps = { admin: createApp({ site: 'admin', demo, syncSecret, clock, staffUrl: 'http://staff.test' }), staff: createApp({ site: 'staff', demo, syncSecret, clock }) };
  if (seed) await apps.admin.withDb(db, async () => {
    const { run, hashPw } = apps.admin.tools;
    await run("insert into nv_users (username, name, role, pass, created_at) values ('admin', 'Quản lý chuỗi', 'admin', ?, ?)", await hashPw('demo1234'), new Date().toISOString());
    await seedDemo(apps.admin.tools);
  });
  return { servers: { admin: toHttp(apps.admin, db), staff: toHttp(apps.staff, db) }, db: { close: () => pg.close() }, pg, apps, rawDb: db };
}
