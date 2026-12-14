// Dựng dist cho Cloudflare Pages: node build.mjs admin (QL NHÂN SỰ) hoặc node build.mjs staff (KẺNG NV). File tĩnh phục vụ thẳng, chỉ /api/*, /internal/*, /sso chạy code.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, basename, join } from 'node:path';

const mode = process.argv[2];
if (!['admin', 'staff'].includes(mode)) { console.error('Dùng: node build.mjs admin | staff'); process.exit(1); }
rmSync('dist', { recursive: true, force: true }); mkdirSync('dist/assets', { recursive: true });
cpSync('public-shared', 'dist', { recursive: true }); // dùng chung
cpSync(mode === 'admin' ? 'public-admin' : 'public-staff', 'dist', { recursive: true }); // file riêng của từng web ghi đè
if (mode === 'staff') rmSync('dist/khach.js', { force: true }); // khach.js chỉ dùng cho admin (nhập Excel feedback)

// Content-hash mọi file .js/.css ở root dist/ -> /assets/<name>.<hash8>.<ext> (lặp cố định điểm)
const hash8 = buf => createHash('sha256').update(buf).digest('hex').slice(0, 8);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rootFiles = readdirSync('dist', { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name);
const assetFiles = rootFiles.filter(f => /\.(js|css)$/.test(f));

const contents = new Map(assetFiles.map(f => [f, readFileSync(join('dist', f), 'utf8')]));
const applyMap = (text, map) => {
  let out = text;
  for (const [oldUrl, newUrl] of map) {
    out = out.replace(new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`, 'g'), `$1${newUrl}$2`);
  }
  return out;
};
let finalMap = new Map(assetFiles.map(f => ['/' + f, '/' + f]));
let finalContents = new Map(contents);
let converged = false;
for (let pass = 0; pass < 8; pass++) {
  const nextContents = new Map();
  const nextMap = new Map();
  for (const f of assetFiles) {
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
for (const f of assetFiles) {
  const newUrl = finalMap.get('/' + f);
  writeFileSync(join('dist', newUrl.slice(1)), finalContents.get(f));
  writtenAssets.add(newUrl);
  unlinkSync(join('dist', f));
}

const verifyText = (label, text) => {
  for (const oldUrl of finalMap.keys()) {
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

for (const f of assetFiles) verifyText(finalMap.get('/' + f), finalContents.get(f));
for (const f of rootFiles.filter(f => f.endsWith('.html'))) {
  const htmlPath = join('dist', f);
  const updated = applyMap(readFileSync(htmlPath, 'utf8'), finalMap);
  writeFileSync(htmlPath, updated);
  verifyText(f, updated);
}

writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/api/*', ...(mode === 'admin' ? ['/internal/*', '/sso'] : [])], exclude: [] }, null, 1));
const project = { admin: 'kengbbq-nhansu', staff: 'kengbbq-nv' }[mode];
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "${project}"
pages_build_output_dir = "dist"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]

# Cho code chạy gần database (Supabase Tokyo), đỡ mỗi truy vấn một vòng xa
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
writeFileSync('dist/_headers', `/assets/*
  Cache-Control: public, max-age=31536000, immutable
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
/vendor/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=86400
/img/*
  Cache-Control: public, max-age=604800
/logo.png
  Cache-Control: public, max-age=604800
/*.html
  Cache-Control: public, max-age=0, must-revalidate
/
  Cache-Control: public, max-age=0, must-revalidate
`);
console.log('Đã dựng dist cho', mode, '(' + finalMap.size + ' assets đã hash)');
