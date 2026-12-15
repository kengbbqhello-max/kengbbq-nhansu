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
