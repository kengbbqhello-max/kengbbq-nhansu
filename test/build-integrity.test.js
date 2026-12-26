import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

for (const mode of ['admin', 'staff']) {
  test(`P0-2/P1-1: build.mjs ${mode} dựng dist sạch, không thiếu asset và _headers chuẩn`, () => {
    execFileSync(process.execPath, ['build.mjs', mode], { cwd: ROOT, stdio: 'pipe' });
    const dist = join(ROOT, 'dist');
    const rootFiles = readdirSync(dist, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name);
    assert.deepEqual(rootFiles.filter(f => /\.(js|css)$/.test(f) && f !== 'sw.js'), [], 'không để sót .js/.css chưa hash ở root dist (ngoại trừ sw.js)');
    assert.ok(existsSync(join(dist, 'sw.js')), 'phải sinh dist/sw.js');
    assert.ok(existsSync(join(dist, 'robots.txt')), 'phải sinh dist/robots.txt');
    assert.match(readFileSync(join(dist, 'robots.txt'), 'utf8'), /Disallow:\s*\//);

    const htmls = rootFiles.filter(f => f.endsWith('.html')).map(f => join(dist, f));
    const assets = readdirSync(join(dist, 'assets')).map(f => join(dist, 'assets', f));
    assert.ok(htmls.length >= 1);
    assert.ok(assets.length >= 2);

    for (const file of htmls) {
      const text = readFileSync(file, 'utf8');
      const cssLinks = [...text.matchAll(/<link\s+rel="stylesheet"\s+href="(\/assets\/[^"]+\.css)">/g)];
      assert.equal(cssLinks.length, 1, `mỗi HTML phải gộp còn đúng 1 CSS bundle (${file})`);
      assert.match(text, /plus-jakarta-sans-vietnamese-wght-normal\.woff2/);
      assert.match(text, /plus-jakarta-sans-latin-wght-normal\.woff2/);
    }

    for (const file of [...htmls, ...assets]) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/\/assets\/[A-Za-z0-9_.-]+/g)) {
        assert.ok(existsSync(join(dist, m[0].slice(1))), `thiếu asset ${m[0]} trong ${file}`);
      }
      for (const m of text.matchAll(/\/(?:vendor|fonts|img)\/[A-Za-z0-9_./-]+\.(?:js|css|wasm|woff2?|png|webp|svg|jpg|jpeg|ico)/g)) {
        assert.ok(existsSync(join(dist, m[0].slice(1))), `thiếu file tĩnh ${m[0]} trong ${file}`);
      }
    }

    const headers = readFileSync(join(dist, '_headers'), 'utf8');
    assert.match(headers, /\/assets\/\*[\s\S]*immutable/);
    assert.match(headers, /^\/sw\.js\r?\n\s+Cache-Control:\s*no-cache/m);
    assert.match(headers, /X-Robots-Tag:\s*noindex,\s*nofollow/);
    assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
    assert.match(headers, /X-Frame-Options:\s*DENY/);
    assert.match(headers, /Referrer-Policy:\s*no-referrer/);
    assert.match(headers, /Permissions-Policy:[^\r\n]*geolocation=\(self\)/, 'Permissions-Policy phải mở geolocation=(self) để Android chấm công & Cài đặt GPS hoạt động');
    assert.doesNotMatch(headers, /geolocation=\(\)/, 'không được chặn geolocation=()');
    assert.match(headers, /^\/\r?\n\s+Cache-Control:.*(?:no-cache|max-age=0)/m);
    assert.match(headers, /^\/\*\.html\r?\n\s+Cache-Control:.*(?:no-cache|max-age=0)/m);

    const sw = readFileSync(join(dist, 'sw.js'), 'utf8');
    assert.doesNotThrow(() => new Function(sw), 'dist/sw.js phải hợp lệ cú pháp JS');
    assert.match(sw, /v2-/, 'dist/sw.js phải dùng phiên bản cache v2- để xóa cache cũ chứa header geolocation=()');
    assert.match(sw, /fetch\(r\.url,\{cache:'no-cache'\}\)/, 'navigate phải dùng network-first để nhận header mới ngay lập tức');
    assert.match(sw, /hadGeoBug/, 'activate phải tự làm mới tab / đang nâng cấp từ SW cũ');

    const mainCss = assets.find(f => f.endsWith('.css'));
    const cssText = readFileSync(mainCss, 'utf8');
    assert.ok(cssText.indexOf('latin-ext-wght-normal.woff2') < cssText.indexOf('vietnamese-wght-normal.woff2'), 'latin-ext @font-face phải đứng trước vietnamese');

    const wrangler = readFileSync(join(ROOT, 'wrangler.toml'), 'utf8');
    assert.doesNotMatch(wrangler, /\[observability/i);
    assert.match(wrangler, new RegExp(`APP_MODE = "${mode}"`));
  });
}

test('Android GPS: getPos() fallback sang định vị mạng khi timeout/unavailable, không chờ lại khi PERMISSION_DENIED, và trangChu() nhận hash #/', async () => {
  const src = readFileSync(join(ROOT, 'public-staff/pages.js'), 'utf8');
  assert.match(src, /\['', '#', '#\/', '#\/trang-chu'\]\.includes\(location\.hash\.split\('\?'\)\[0\]\)/);

  const start = src.indexOf('const geoOnce =');
  const end = src.indexOf('const shortBr =');
  assert.ok(start >= 0 && end > start, 'không trích được khối getPos/gpsErrMsg');
  const block = src.slice(start, end).replace(/\bexport\s+/g, '');
  const { getPos, gpsErrMsg } = new Function(`${block}; return { getPos, gpsErrMsg };`)();

  // 1. High accuracy thành công ngay lần đầu
  let calls = [];
  const r1 = await getPos({
    getCurrentPosition(ok, _err, opts) { calls.push(opts); ok({ coords: { latitude: 10.7777, longitude: 106.6723 } }); },
  });
  assert.deepEqual(r1, { lat: 10.7777, lng: 106.6723 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].enableHighAccuracy, true);

  // 2. Android trong nhà bị TIMEOUT (code 3) -> tự fallback sang enableHighAccuracy: false
  calls = [];
  const r2 = await getPos({
    getCurrentPosition(ok, err, opts) {
      calls.push(opts);
      if (opts.enableHighAccuracy) err({ code: 3, message: 'Timeout expired' });
      else ok({ coords: { latitude: 10.8049, longitude: 106.7116 } });
    },
  });
  assert.deepEqual(r2, { lat: 10.8049, lng: 106.7116 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].enableHighAccuracy, true);
  assert.equal(calls[1].enableHighAccuracy, false);

  // 3. PERMISSION_DENIED (code 1) -> dừng ngay, không retry thêm 10s
  calls = [];
  const r3 = await getPos({
    getCurrentPosition(_ok, err, opts) { calls.push(opts); err({ code: 1, message: 'User denied Geolocation' }); },
  });
  assert.equal(calls.length, 1);
  assert.equal(r3._gpsErr?.code, 1);
  assert.match(gpsErrMsg(r3._gpsErr), /Quyền vị trí/);

  // 4. Lỗi Permissions-Policy từ bản cache cũ -> hướng dẫn tải lại trang
  assert.match(gpsErrMsg({ code: 1, message: 'Geolocation access has been blocked because of a permissions policy' }), /tải lại trang/);

  // 5. Trình duyệt không hỗ trợ geolocation
  const r5 = await getPos(null);
  assert.equal(r5._gpsErr?.code, 0);
  assert.match(gpsErrMsg(r5._gpsErr), /không hỗ trợ/);
});
