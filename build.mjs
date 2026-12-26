// Dựng dist cho Cloudflare Pages: node build.mjs admin (QL NHÂN SỰ) hoặc node build.mjs staff (KẺNG NV).
// Gộp CSS, minify JS/CSS bằng esbuild, hash asset, sinh robots.txt & Service Worker (sw.js).
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, basename, join } from 'node:path';
import { transformSync } from 'esbuild';

const mode = process.argv[2];
if (!['admin', 'staff'].includes(mode)) { console.error('Dùng: node build.mjs admin | staff'); process.exit(1); }
rmSync('dist', { recursive: true, force: true }); mkdirSync('dist/assets', { recursive: true });
cpSync('public-shared', 'dist', { recursive: true }); // dùng chung
cpSync(mode === 'admin' ? 'public-admin' : 'public-staff', 'dist', { recursive: true }); // file riêng của từng web ghi đè
if (mode === 'staff') rmSync('dist/khach.js', { force: true }); // khach.js chỉ dùng cho admin (nhập Excel feedback)

const hash8 = buf => createHash('sha256').update(buf).digest('hex').slice(0, 8);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rootFiles = readdirSync('dist', { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name);
const jsFiles = rootFiles.filter(f => f.endsWith('.js'));
const cssFiles = rootFiles.filter(f => f.endsWith('.css'));
const htmlFiles = rootFiles.filter(f => f.endsWith('.html'));

const contents = new Map(jsFiles.map(f => [f, transformSync(readFileSync(join('dist', f), 'utf8'), { loader: 'js', minify: true, target: 'es2020' }).code]));
const applyMap = (text, map) => {
  let out = text;
  for (const [oldUrl, newUrl] of map) {
    out = out.replace(new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`, 'g'), `$1${newUrl}$2`);
  }
  return out;
};
let finalMap = new Map(jsFiles.map(f => ['/' + f, '/' + f]));
let finalContents = new Map(contents);
let converged = false;
for (let pass = 0; pass < 8; pass++) {
  const nextContents = new Map();
  const nextMap = new Map();
  for (const f of jsFiles) {
    const out = applyMap(contents.get(f), finalMap);
    const ext = extname(f), base = basename(f, ext);
    nextContents.set(f, out);
    nextMap.set('/' + f, `/assets/${base}.${hash8(out)}${ext}`);
  }
  const same = [...nextMap].every(([k, v]) => finalMap.get(k) === v);
  finalMap = nextMap;
  finalContents = nextContents;
  if (same) { converged = true; break; }
}
if (!converged) throw new Error('Không hội tụ hash asset sau 8 lượt (có import vòng tròn?)');

const writtenAssets = new Set();
for (const f of jsFiles) {
  const newUrl = finalMap.get('/' + f);
  writeFileSync(join('dist', newUrl.slice(1)), finalContents.get(f));
  writtenAssets.add(newUrl);
  unlinkSync(join('dist', f));
}

const cssRaw = new Map(cssFiles.map(f => [f, readFileSync(join('dist', f), 'utf8')]));
const cssBundles = new Map();
const cssLinkRe = /(?:<link\s+rel=["']stylesheet["']\s+href=["']\/([^"'/?#]+\.css)["']\s*\/?>\s*)+/gi;
const bundleCssInHtml = (html, label) => html.replace(cssLinkRe, block => {
  const hrefs = [...block.matchAll(/href=["']\/([^"'/?#]+\.css)["']/gi)].map(m => m[1]);
  const key = hrefs.join('+');
  if (!cssBundles.has(key)) {
    for (const h of hrefs) if (!cssRaw.has(h)) throw new Error(`Thiếu file CSS /${h} trong ${label}`);
    const min = transformSync(hrefs.map(h => cssRaw.get(h)).join('\n'), { loader: 'css', minify: true }).code;
    const name = hrefs.length === 1 ? basename(hrefs[0], '.css') : 'app';
    const url = `/assets/${name}.${hash8(min)}.css`;
    writeFileSync(join('dist', url.slice(1)), min);
    writtenAssets.add(url);
    cssBundles.set(key, { url, css: min });
  }
  return `<link rel="stylesheet" href="${cssBundles.get(key).url}">\n`;
});

const swSnippet = `<script>(()=>{if('serviceWorker'in navigator)addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));const show=on=>{let b=document.getElementById('keng-off');if(!on){if(!b){b=document.createElement('div');b.id='keng-off';b.setAttribute('role','status');b.style.cssText='position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;padding:10px 14px;border-radius:12px;background:#241a12;color:#fff;font:600 13px/1.3 sans-serif;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.35)';b.textContent='Mất kết nối mạng — đang giữ giao diện tạm thời';document.body.appendChild(b);}}else if(b)b.remove();};addEventListener('offline',()=>show(false));addEventListener('online',()=>show(true));if(!navigator.onLine)show(false);})();</script>`;

const oldUrls = [...finalMap.keys(), ...cssFiles.map(f => '/' + f)];
const verifyText = (label, text) => {
  for (const oldUrl of oldUrls) {
    if (new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`).test(text)) {
      throw new Error(`Chưa đổi hết đường dẫn ${oldUrl} trong ${label}`);
    }
  }
  for (const m of text.matchAll(/\/assets\/[A-Za-z0-9_.-]+/g)) {
    if (!writtenAssets.has(m[0]) || !existsSync(join('dist', m[0].slice(1)))) {
      throw new Error(`Thiếu file đích ${m[0]} trong ${label}`);
    }
  }
  for (const m of text.matchAll(/\/(?:vendor|fonts|img)\/[A-Za-z0-9_./-]+\.(?:js|css|wasm|woff2?|png|webp|svg|jpg|jpeg|ico)/g)) {
    if (!existsSync(join('dist', m[0].slice(1)))) {
      throw new Error(`Thiếu tài nguyên tĩnh ${m[0]} trong ${label}`);
    }
  }
};

for (const f of htmlFiles) {
  const htmlPath = join('dist', f);
  let updated = applyMap(bundleCssInHtml(readFileSync(htmlPath, 'utf8'), f), finalMap);
  updated = updated.replace(/<\/body>/i, swSnippet + '\n</body>');
  writeFileSync(htmlPath, updated);
  verifyText(f, updated);
}
for (const f of cssFiles) unlinkSync(join('dist', f));
for (const { url, css } of cssBundles.values()) verifyText(url, css);
for (const f of jsFiles) verifyText(finalMap.get('/' + f), finalContents.get(f));

const project = { admin: 'kengbbq-nhansu', staff: 'kengbbq-nv' }[mode];
const headersText = `/*
  X-Robots-Tag: noindex, nofollow
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(self), payment=()
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
/vendor/*
  Cache-Control: public, max-age=2592000
/img/*
  Cache-Control: public, max-age=2592000
/logo.png
  Cache-Control: public, max-age=2592000
/icon-*.png
  Cache-Control: public, max-age=2592000
/apple-touch-icon.png
  Cache-Control: public, max-age=2592000
/sw.js
  Cache-Control: no-cache
/*.html
  Cache-Control: public, max-age=0, must-revalidate
/
  Cache-Control: public, max-age=0, must-revalidate
`;
const htmlDigest = htmlFiles.sort().map(f => f + ':' + hash8(readFileSync(join('dist', f)))).join('|');
const buildHash = hash8([...writtenAssets].sort().join('|') + '\n' + htmlDigest + '\n' + headersText);
const precache = ['/', '/logo.png', '/fonts/plus-jakarta-sans-vietnamese-wght-normal.woff2', '/fonts/plus-jakarta-sans-latin-wght-normal.woff2', finalMap.get('/app.js'), finalMap.get('/core.js'), finalMap.get('/icons.js'), ...[...cssBundles.values()].map(x => x.url)].filter(Boolean);
writeFileSync('dist/sw.js', `const PFX='keng-${mode}-',C=PFX+'v2-${buildHash}',P=${JSON.stringify(precache)};
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>Promise.all(P.map(u=>c.add(u==='/'?new Request(u,{cache:'no-cache'}):u)))).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil((async()=>{const ks=await caches.keys(),stale=ks.filter(k=>k.startsWith(PFX)&&k!==C),hadGeoBug=stale.some(k=>!k.startsWith(PFX+'v2-'));await Promise.all(stale.map(k=>caches.delete(k)));await self.clients.claim();if(hadGeoBug){for(const cl of await self.clients.matchAll({type:'window'})){if(new URL(cl.url).pathname==='/')cl.navigate?.(cl.url).catch(()=>{});}}})());});
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);if(u.origin!==location.origin)return;const p=u.pathname;if(p.startsWith('/api/')||p.startsWith('/internal/')||p==='/sso'||p==='/sw.js')return;
if(p.startsWith('/assets/')||p.startsWith('/fonts/')){e.respondWith(caches.match(r).then(c=>c||fetch(r).then(res=>{if(res.ok&&res.type==='basic'){const cp=res.clone();caches.open(C).then(ca=>ca.put(r,cp));}return res;})));return;}
if(r.mode==='navigate'){e.respondWith(caches.open(C).then(async ca=>{try{const res=await fetch(r.url,{cache:'no-cache'});if(res.ok&&res.type==='basic'&&!res.redirected)ca.put(r.url,res.clone());return res;}catch{return (await ca.match(r.url))||(await ca.match('/'))||Response.error();}}));}});
`);

writeFileSync('dist/robots.txt', 'User-agent: *\nDisallow: /\n');
writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/api/*', ...(mode === 'admin' ? ['/internal/*', '/sso'] : [])], exclude: [] }, null, 1));
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "${project}"
pages_build_output_dir = "dist"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]

# Cho code chạy gần database (Supabase Singapore), đỡ mỗi truy vấn một vòng xa
[placement]
mode = "smart"

[vars]
APP_MODE = "${mode}"
STAFF_URL = "https://kengbbq-nv.pages.dev"

# Hyperdrive nối tới Supabase (mã cấu hình, không phải bí mật)
[[hyperdrive]]
binding = "HYPERDRIVE"
id = "070088671a13463d8c348a61fa56b50b"
`);
writeFileSync('dist/_headers', headersText);
console.log('Đã dựng dist cho', mode, '(' + writtenAssets.size + ' assets đã minify & hash + sw.js + robots.txt)');
