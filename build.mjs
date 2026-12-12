// Dựng dist cho Cloudflare Pages: node build.mjs admin (QL NHÂN SỰ) hoặc node build.mjs staff (KẺNG NV). File tĩnh phục vụ thẳng, chỉ /api/*, /internal/*, /sso chạy code.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
const mode = process.argv[2];
if (!['admin', 'staff'].includes(mode)) { console.error('Dùng: node build.mjs admin | staff'); process.exit(1); }
rmSync('dist', { recursive: true, force: true }); mkdirSync('dist', { recursive: true });
cpSync('public-shared', 'dist', { recursive: true }); // dùng chung
cpSync(mode === 'admin' ? 'public-admin' : 'public-staff', 'dist', { recursive: true }); // file riêng của từng web ghi đè
writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/api/*', ...(mode === 'admin' ? ['/internal/*', '/sso'] : [])], exclude: [] }, null, 1));
const project = { admin: 'kengbbq-nhansu', staff: 'kengbbq-nv' }[mode];
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "${project}"
pages_build_output_dir = "dist"
compatibility_date = "2025-12-01"
compatibility_flags = ["nodejs_compat"]

# Cho code chạy ngay cạnh database (Supabase ở Tokyo). Đổi vùng database thì đổi dòng này. Smart Placement không dùng: cần truy cập từ nhiều nước
[placement]
mode = "targeted"
region = "aws:ap-northeast-1"

[vars]
APP_MODE = "${mode}"
STAFF_URL = "https://kengbbq-nv.pages.dev"

# Hyperdrive nối tới Supabase (mã cấu hình, không phải bí mật)
[[hyperdrive]]
binding = "HYPERDRIVE"
id = "070088671a13463d8c348a61fa56b50b"
`);
console.log('Đã dựng dist cho', mode);
// Font và ảnh ít đổi: điện thoại giữ 7 ngày, khỏi hỏi lại mỗi lần mở (đổi ảnh thì đặt tên mới)
writeFileSync('dist/_headers', ['/fonts/*', '/img/*', '/logo.png'].map(p => p + '\n  Cache-Control: public, max-age=604800\n').join(''));
