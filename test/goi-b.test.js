import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, dateStr } from '../src/cloud/app.js';
import { nvSummary } from '../src/cloud/summary.js';
import { createCloudApp } from './cloud-env.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('P1-11: server.js dùng uqr (không còn bwip-js) và qua kiểm tra cú pháp', () => {
  const src = readFileSync(join(ROOT, 'server.js'), 'utf8');
  assert.doesNotMatch(src, /bwip-js/);
  assert.match(src, /from 'uqr'/);
  execFileSync(process.execPath, ['--check', 'server.js'], { cwd: ROOT, stdio: 'pipe' });
});

test('P1-10 & P2: nvSummary đổi giờ vào ca sang UTC+7 và lọc nv_payments theo chi nhánh chính', async () => {
  const { db, pg, rawDb } = await createCloudApp({ syncSecret: 'sec' });
  try {
    const today = dateStr(new Date());
    const mo = today.slice(0, 7);
    const lan = (await pg.query("select id from nv_users where username = 'lan'")).rows[0];
    const brs = (await pg.query('select id from nv_branches order by id')).rows;
    assert.ok(brs.length >= 2);
    // 01:30 UTC -> 08:30 giờ Việt Nam (UTC+7)
    await pg.query(
      'insert into nv_checkins (user_id, branch_id, date, in_at, late_min, forgot) values ($1, $2, $3, $4, 0, 0)',
      [lan.id, brs[0].id, today, `${today}T01:30:00.000Z`],
    );
    await pg.query(
      'insert into nv_payments (user_id, month, amount, paid_at) values ($1, $2, $3, $4)',
      [lan.id, mo, 500000, `${today}T02:00:00.000Z`],
    );
    const q = (text, ...p) => rawDb.all(text, ...p);
    const sum1 = await nvSummary(q, { today, days: 7, branch: brs[0].id });
    const workingTbl = sum1.tables.find(t => t.title === 'Đang làm lúc này');
    assert.ok(workingTbl.rows.some(r => r[2] === '08:30'), `phải hiển thị 08:30 (UTC+7), nhận ${JSON.stringify(workingTbl.rows)}`);
    const paid1 = sum1.kpis.find(k => k.label === 'Đã chi lương tháng này').value;
    assert.equal(paid1, 500000);

    const sum2 = await nvSummary(q, { today, days: 7, branch: brs[1].id });
    const paid2 = sum2.kpis.find(k => k.label === 'Đã chi lương tháng này').value;
    assert.equal(paid2, 0, 'chi nhánh phụ không được cộng khoản chi lương của chi nhánh chính khác');
  } finally {
    await db.close();
  }
});

test('Đợt 1 & Pitfall #2: /api/auth/me <= 3q, /api/dashboard <= 7q, lockBranch() giữ đủ branch_name & position', async () => {
  const { db, pg, rawDb } = await createCloudApp({ syncSecret: 'sec' });
  try {
    let qCount = 0;
    const countedDb = {
      all: (...a) => { qCount++; return rawDb.all(...a); },
      get: (...a) => { qCount++; return rawDb.get(...a); },
      run: (...a) => { qCount++; return rawDb.run(...a); },
      insert: (...a) => { qCount++; return rawDb.insert(...a); },
      tx: fn => rawDb.tx(t => fn({
        all: (...a) => { qCount++; return t.all(...a); },
        get: (...a) => { qCount++; return t.get(...a); },
        run: (...a) => { qCount++; return t.run(...a); },
        insert: (...a) => { qCount++; return t.insert(...a); },
      })),
    };
    const app = createApp({ site: 'admin', syncSecret: 'sec' });
    const loginRes = await app.handle(new Request('https://ns.test/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'demo1234' }),
    }), { db: countedDb });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    // 1. /api/auth/me <= 3q (1 userFrom + 1 adminBranches + 1 S(bid))
    qCount = 0;
    const meRes = await app.handle(new Request('https://ns.test/api/auth/me', { headers: { cookie } }), { db: countedDb });
    assert.equal(meRes.status, 200);
    assert.ok(qCount <= 3, `/api/auth/me phải <= 3q, thực tế ${qCount}q`);

    // 2. /api/dashboard lần 2 (sau khi autoLock đã cache trong ngày) <= 7q
    const d1 = await app.handle(new Request('https://ns.test/api/dashboard?days=7', { headers: { cookie } }), { db: countedDb });
    assert.equal(d1.status, 200);
    qCount = 0;
    const d2 = await app.handle(new Request('https://ns.test/api/dashboard?days=7', { headers: { cookie } }), { db: countedDb });
    assert.equal(d2.status, 200);
    const dash = await d2.json();
    assert.equal(typeof dash.cost, 'number');
    assert.ok(qCount <= 7, `/api/dashboard phải <= 7q, thực tế ${qCount}q`);

    // 3. lockBranch() (POST /api/luong/lock) phải lưu đủ branch_name và position trong nv_payslips.data
    const mo = dateStr(new Date()).slice(0, 7);
    const lkRes = await app.handle(new Request('https://ns.test/api/luong/lock', {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ month: mo }),
    }), { db: countedDb });
    assert.equal(lkRes.status, 200);
    const snaps = (await pg.query('select data from nv_payslips where month = $1', [mo])).rows;
    assert.ok(snaps.length > 0, 'phải có phiếu lương đã chốt');
    for (const s of snaps) {
      const parsed = JSON.parse(s.data);
      assert.ok(parsed.branch_name && parsed.branch_name.length > 0, `thiếu branch_name trong snapshot: ${s.data}`);
    }
    assert.ok(snaps.some(s => JSON.parse(s.data).position), 'phải giữ nguyên position trong snapshot chốt lương');
  } finally {
    await db.close();
  }
});

test('Đợt 2B: edgeCacheJson SWR nền chống chạy đúp trong cùng isolate và xả xong trước khi đóng pool', async () => {
  const { edgeCacheJson } = await import('../src/cloud/pg.js');
  const store = new Map(), prev = globalThis.caches;
  globalThis.caches = {
    open: async () => ({
      async match(req) { const v = store.get(req.url); return v ? v.clone() : undefined; },
      async put(req, res) { store.set(req.url, res.clone()); },
    }),
  };
  try {
    const req = new Request('https://ns.test/internal/summary?days=7');
    store.set('https://ns.test/__cache/nv_swr_test', new Response(JSON.stringify({ _t: Date.now() - 40_000, d: { v: 1 } }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
    }));
    let calls = 0, closed = false;
    const bg = [], track = p => bg.push(Promise.resolve(p).catch(() => {}));
    const loader = async () => { calls++; await new Promise(r => setTimeout(r, 15)); assert.equal(closed, false); return { v: 2 }; };
    const [a, b] = await Promise.all([
      edgeCacheJson(req, track, 'nv_swr_test', 300, loader, { swrMs: 30_000 }),
      edgeCacheJson(req, track, 'nv_swr_test', 300, loader, { swrMs: 30_000 }),
    ]);
    assert.equal(a.v, 1); assert.equal(b.v, 1);
    while (bg.length) await Promise.allSettled(bg.splice(0));
    closed = true;
    assert.equal(calls, 1);
    const c = await edgeCacheJson(req, track, 'nv_swr_test', 300, async () => ({ v: 9 }), { swrMs: 30_000 });
    assert.equal(c.v, 2);
  } finally { globalThis.caches = prev; }
});

test('mobile topbar luôn có nút Đăng xuất + Đổi mật khẩu khi noMore và khóa hover .clock-btn / .ev-chips', () => {
  const core = readFileSync(new URL('../public-shared/core.js', import.meta.url), 'utf8');
  const nv = readFileSync(new URL('../public-shared/nv.css', import.meta.url), 'utf8');
  const style = readFileSync(new URL('../public-shared/style.css', import.meta.url), 'utf8');
  assert.match(core, /<div class="top-act">.*id="bell".*\$\{noMore \? .*data-pw.*<button class="icon-btn" data-logout/s);
  assert.match(nv, /button\.clock-btn:hover\s*\{[^}]*background:\s*var\(--clock-bg\)/);
  assert.match(nv, /\.ev-chips button\.on\.sc-a,\s*\.ev-chips button\.on\.sc-a:hover/);
  assert.match(style, /\.topbar \.top-act\s*\{/);
  assert.match(style, /\.topbar \.icon-btn:hover\s*\{/);
  assert.match(style, /\.tabbar button:not\(\.on\):hover\s*\{/);
});

test('Direct Shared Postgres cho Kẻng NV /api/bookings (0 cần SYNC_SECRET, ẩn SĐT NV thường, Leader đổi trạng thái, tự fallback 42P01)', async () => {
  const { createCloudApp } = await import('./cloud-env.js');
  const { pg, rawDb, db } = await createCloudApp({ seed: true, syncSecret: '' });
  const prevFetch = globalThis.fetch;
  try {
    const today = dateStr(new Date());
    let httpCalls = 0;
    globalThis.fetch = async url => {
      httpCalls++;
      return new Response(JSON.stringify({ list: [{ id: 99, branch_id: 1, branch: 'Fallback', date: today, time: '18:00', name: 'HTTP', phone: '0901111111', guests: 2, note: '', status: 'moi' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const staffApp = createApp({ site: 'staff', syncSecret: '', khUrl: 'https://kh.test', directPg: true });
    const login = async u => {
      const r = await staffApp.handle(new Request('https://nv.test/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo1234' }) }), { db: rawDb });
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie').split(';')[0];
    };
    const cLan = await login('lan'), cThao = await login('thao');

    // 1. Khi bảng kh_bookings CHƯA có (42P01) -> tự fallback sang HTTP
    const fbRes = await staffApp.handle(new Request('https://nv.test/api/bookings', { headers: { cookie: cLan } }), { db: rawDb });
    assert.equal(fbRes.status, 200);
    assert.equal(httpCalls, 1);
    assert.equal((await fbRes.json()).list[0].name, 'HTTP');

    // 2. Tạo bảng kh_branches & kh_bookings dùng chung -> đọc/đổi trạng thái trực tiếp, 0 gọi HTTP, 0 cần SYNC_SECRET
    await pg.exec(`
      create table kh_branches (id integer primary key, name text not null, active integer not null default 1);
      create table kh_bookings (id integer generated by default as identity primary key, branch_id integer not null, date text not null, time text not null, name text not null, phone text not null, guests integer not null, note text not null default '', status text not null default 'moi');
      insert into kh_branches (id, name) values (1, 'Kẻng Hoà Hưng'), (2, 'Kẻng Xô Viết');
      insert into kh_bookings (branch_id, date, time, name, phone, guests, note, status) values
        (1, '${today}', '19:30', 'Như Ý', '0908887777', 4, 'Bàn góc', 'moi'),
        (2, '${today}', '18:00', 'Khách Q3', '0909998888', 2, '', 'moi');
    `);
    httpCalls = 0;

    // Nhân viên thường (lan, CN1): thấy booking CN1, ẩn SĐT, lead = false
    const rLan = await staffApp.handle(new Request('https://nv.test/api/bookings', { headers: { cookie: cLan } }), { db: rawDb });
    assert.equal(rLan.status, 200);
    assert.equal(httpCalls, 0);
    const dLan = await rLan.json();
    assert.equal(dLan.list.length, 1);
    assert.equal(dLan.list[0].name, 'Như Ý');
    assert.equal(dLan.list[0].phone, '');
    assert.equal(dLan.list[0].lead, false);

    // Leader (thao, CN1): thấy đầy đủ SĐT + lead = true, đổi trạng thái OK
    const rThao = await staffApp.handle(new Request('https://nv.test/api/bookings', { headers: { cookie: cThao } }), { db: rawDb });
    assert.equal(rThao.status, 200);
    const dThao = await rThao.json();
    assert.equal(dThao.list[0].phone, '0908887777');
    assert.equal(dThao.list[0].lead, true);

    const stOk = await staffApp.handle(new Request(`https://nv.test/api/bookings/${dThao.list[0].id}/status`, {
      method: 'POST', headers: { cookie: cThao, 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch_id: 1, status: 'xacnhan' }),
    }), { db: rawDb });
    assert.equal(stOk.status, 200);
    assert.equal(httpCalls, 0);
    const after = await rawDb.get('select status from kh_bookings where id = ?', dThao.list[0].id);
    assert.equal(after.status, 'xacnhan');

    // Nhân viên thường không đổi trạng thái được (403)
    const stDeny = await staffApp.handle(new Request(`https://nv.test/api/bookings/${dThao.list[0].id}/status`, {
      method: 'POST', headers: { cookie: cLan, 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch_id: 1, status: 'daden' }),
    }), { db: rawDb });
    assert.equal(stDeny.status, 403);
  } finally {
    globalThis.fetch = prevFetch;
    await db.close();
  }
});

test('Xếp ca tuần: letter() hiển thị đúng mã ca kể cả khi có hậu tố ngoặc như (Bếp) / (Pv) / (Phục Vụ)', () => {
  const adminSrc = readFileSync(join(ROOT, 'public-admin/pages.js'), 'utf8');
  const start = adminSrc.indexOf('const letter = name =>');
  assert.ok(start >= 0);
  let depth = 0, end = -1, inBody = false;
  for (let i = start; i < adminSrc.length; i++) {
    if (adminSrc[i] === '{') { depth++; inBody = true; }
    else if (adminSrc[i] === '}') { depth--; if (inBody && depth === 0) { end = i + 1; break; } }
  }
  assert.ok(end > start);
  const letter = new Function(`${adminSrc.slice(start, end)}; return letter;`)();
  const cases = [
    ['Ca A (Bếp)', 'A'],
    ['Ca AB (Bếp)', 'AB'],
    ['Ca A (Pv)', 'A'],
    ['Ca AB (Phục Vụ)', 'AB'],
    ['Ca A (Phục Vụ)', 'A'],
    ['Ca B', 'B'],
    ['Ca S', 'S'],
    ['Ca sáng', 'S'],
    ['Ca chiều', 'C'],
    ['Ca tối', 'T'],
    ['Ca 1', '1'],
    ['Ca 12', '12'],
    ['(Bếp)', 'B'],
    ['Ca lẻ', 'L'],
    ['', '?'],
    [null, '?'],
  ];
  for (const [input, want] of cases) assert.equal(letter(input), want, `letter(${JSON.stringify(input)})`);
});
