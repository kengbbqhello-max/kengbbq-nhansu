// Chạy thử bản cloud của QL NHÂN SỰ + KẺNG NV ngay trên máy: npm run demo:cloud
// Dùng ĐÚNG code của web thật (src/cloud) với Postgres giả lập trong bộ nhớ (PGlite); không đụng Supabase, tắt là mất.
//   QL NHÂN SỰ  http://localhost:3231  admin / ql1 / ql2   ·   KẺNG NV  http://localhost:3232  lan, minh, huong, ngoc, duc, thao   ·   mật khẩu demo1234
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { createCloudApp } from './test/cloud-env.js';

const { apps, rawDb } = await createCloudApp({ syncSecret: 'demo-sync-secret' });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const serve = (site, port) => http.createServer(async (req, res) => {
  const dirs = [site === 'admin' ? 'public-admin' : 'public-staff', 'public-shared'];
  const assets = async r => { const p = new URL(r.url).pathname, rel = normalize(p === '/' ? 'index.html' : decodeURIComponent(p));
    for (const d of dirs) { const f = join(d, rel); if (f.startsWith(d) && existsSync(f) && statSync(f).isFile()) return new Response(readFileSync(f), { headers: { 'content-type': TYPES[extname(f)] || 'application/octet-stream' } }); }
    return new Response('Không tìm thấy', { status: 404 }); };
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await apps[site].handle(new Request('http://' + req.headers.host + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), { db: rawDb, assets });
  const headers = {}; r.headers.forEach((v, k) => { headers[k] = k === 'set-cookie' ? r.headers.getSetCookie() : v; });
  res.writeHead(r.status, headers); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`${site === 'admin' ? 'QL NHÂN SỰ' : 'KẺNG NV'} (bản cloud, DEMO): http://localhost:${port}`));
serve('admin', 3231); serve('staff', 3232);
