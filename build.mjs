// Dựng dist cho Cloudflare Pages: node build.mjs admin (QL NHÂN SỰ) hoặc node build.mjs staff (KẺNG NV). File tĩnh phục vụ thẳng, chỉ /api/*, /internal/*, /sso chạy code.
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, renameSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const mode = process.argv[2];
if (!['admin', 'staff'].includes(mode)) { console.error('Dùng: node build.mjs admin | staff'); process.exit(1); }
rmSync('dist', { recursive: true, force: true }); mkdirSync('dist', { recursive: true });
cpSync('public-shared', 'dist', { recursive: true }); // dùng chung
cpSync(mode === 'admin' ? 'public-admin' : 'public-staff', 'dist', { recursive: true }); // file riêng của từng web ghi đè

// Content-hash mọi file .js/.css ở root dist/ -> /assets/<name>.<hash8>.<ext>
mkdirSync('dist/assets', { recursive: true });
const map = new Map();
for (const name of readdirSync('dist')) {
  if (!/\.(js|css)$/.test(name)) continue;
  const buf = readFileSync(join('dist', name));
  const h = createHash('sha256').update(buf).digest('hex').slice(0, 8);
  const hashed = name.replace(/\.(js|css)$/, `.${h}.$1`);
  renameSync(join('dist', name), join('dist/assets', hashed));
  map.set('/' + name, '/assets/' + hashed);
}
const rewrite = text => {
  let out = text;
  for (const [oldP, newP] of map) out = out.replaceAll(`"${oldP}"`, `"${newP}"`).replaceAll(`'${oldP}'`, `'${newP}'`);
  return out;
};
for (const name of readdirSync('dist')) {
  if (/\.html$/.test(name)) writeFileSync(join('dist', name), rewrite(readFileSync(join('dist', name), 'utf8')));
}
for (const name of readdirSync('dist/assets')) {
  if (/\.js$/.test(name)) writeFileSync(join('dist/assets', name), rewrite(readFileSync(join('dist/assets', name), 'utf8')));
}
for (const f of [...readdirSync('dist').filter(n => /\.html$/.test(n)).map(n => join('dist', n)), ...readdirSync('dist/assets').filter(n => /\.js$/.test(n)).map(n => join('dist/assets', n))]) {
  for (const m of readFileSync(f, 'utf8').matchAll(/\/assets\/[a-zA-Z0-9._-]+/g)) {
    if (!existsSync(join('dist', m[0]))) throw new Error(`Thiếu file sau build: ${m[0]} (tham chiếu ở ${f})`);
  }
}

writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/api/*', ...(mode === 'admin' ? ['/internal/*', '/sso'] : [])], exclude: [] }, null, 1));
const project = { admin: 'kengbbq-nhansu', staff: 'kengbbq-nv' }[mode];
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "${project}"
pages_build_output_dir = "dist"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]

[observability.logs]
enabled = true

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
`);
console.log('Đã dựng dist cho', mode, '(' + map.size + ' assets đã hash)');
