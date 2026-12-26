import test from 'node:test';
import assert from 'node:assert/strict';
import { connectPostgres } from '../src/cloud/pg.js';
import { createApp } from '../src/cloud/app.js';

function makeMockPool() {
  const events = new Map();
  const calls = [];
  let released = 0;
  let ended = false;
  const pool = {
    on(ev, fn) { events.set(ev, fn); },
    async query(text, params) {
      calls.push({ scope: 'pool', text, params });
      return { rows: [{ id: 1, ok: 1 }], rowCount: 1 };
    },
    async connect() {
      return {
        async query(text, params) {
          calls.push({ scope: 'tx', text, params });
          if (String(text).includes('BOOM')) throw new Error('boom');
          return { rows: [{ id: 42, val: 'ok' }], rowCount: 1 };
        },
        release() { released++; },
      };
    },
    async end() { ended = true; },
  };
  return { pool, events, calls, get released() { return released; }, get ended() { return ended; } };
}

test('P0-1: connectPostgres đăng ký pool error listener và chạy db.tx() đúng chuẩn', async () => {
  const mock = makeMockPool();
  const { db, close } = connectPostgres('postgres://fake', { pool: mock.pool });
  assert.equal(typeof mock.events.get('error'), 'function', 'phải gắn pool.on("error")');

  const out = await db.tx(async t => {
    const r = await t.run('UPDATE x SET a = ? WHERE id = ?', 1, 2);
    const g = await t.get('SELECT val FROM x WHERE id = ?', 2);
    const a = await t.all('SELECT val FROM x');
    const id = await t.insert('INSERT INTO x(a) VALUES(?)', 9);
    return { r, g, a, id };
  });

  assert.equal(out.r.changes, 1);
  assert.equal(out.g.val, 'ok');
  assert.equal(out.a.length, 1);
  assert.equal(out.id, 42);
  assert.equal(mock.released, 1);
  const txSql = mock.calls.filter(c => c.scope === 'tx').map(c => c.text);
  assert.equal(txSql[0], 'BEGIN');
  assert.equal(txSql.at(-1), 'COMMIT');
  await close();
  assert.equal(mock.ended, true);
});

test('P0-1: db.tx() ROLLBACK khi có lỗi và chặn lồng transaction', async () => {
  const mock = makeMockPool();
  const { db } = connectPostgres('postgres://fake', { pool: mock.pool });

  await assert.rejects(
    db.tx(async t => { await t.run('SELECT BOOM'); }),
    /boom/,
  );
  assert.equal(mock.released, 1);
  const txSql = mock.calls.filter(c => c.scope === 'tx').map(c => c.text);
  assert.equal(txSql[0], 'BEGIN');
  assert.equal(txSql.at(-1), 'ROLLBACK');

  await assert.rejects(
    db.tx(async t => t.tx(async () => {})),
    /Không lồng transaction/,
  );
  assert.equal(mock.released, 2);
});

test('POST /api/avail qua connectPostgres chạy transaction 3 bước đúng thứ tự khóa & ROLLBACK khi INSERT lỗi', async () => {
  const runAvail = async ({ items, failInsert = false }) => {
    const txCalls = [];
    let released = 0;
    const pool = {
      on() {},
      async query(text) {
        if (/from nv_sessions/i.test(text)) return { rows: [{ id: 7, username: 'nv1', name: 'NV 1', phone: '', role: 'nhanvien', active: 1, pending: 0, branch_id: null, level: '' }], rowCount: 1 };
        if (/from nv_avail_unlock/i.test(text)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (/from nv_members/i.test(text)) return { rows: [{ id: 1, name: 'CN1', is_main: 1 }], rowCount: 1 };
        if (/from nv_shifts/i.test(text)) return { rows: [{ id: 10, branch_id: 1 }, { id: 11, branch_id: 1 }], rowCount: 2 };
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return {
          async query(text, params) {
            txCalls.push({ text, params });
            if (failInsert && /insert into nv_avail\b/i.test(text)) throw new Error('simulated insert failure');
            return { rows: [], rowCount: 1 };
          },
          release() { released++; },
        };
      },
      async end() {},
    };
    const { db } = connectPostgres('postgres://fake', { pool });
    const app = createApp({ site: 'staff', clock: () => new Date('2026-12-26T08:00:00Z') });
    const res = await app.handle(new Request('https://nv.test/api/avail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'sid_staff=tok' },
      body: JSON.stringify({ week: '2026-12-28', note: 'ghi chu', items }),
    }), { db });
    return { status: res.status, body: await res.json(), txCalls, released };
  };

  // 1. Có ca: BEGIN -> upsert nv_avail_week (khóa dòng trước) -> delete nv_avail -> bulk insert nv_avail -> COMMIT
  const ok = await runAvail({ items: [{ date: '2026-12-28', shift_id: 10 }, { date: '2026-12-28', shift_id: 10 }, { date: '2027-01-01', shift_id: 11 }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.count, 2);
  assert.equal(ok.released, 1);
  assert.equal(ok.txCalls.length, 5);
  assert.equal(ok.txCalls[0].text, 'BEGIN');
  assert.match(ok.txCalls[1].text, /insert into nv_avail_week/i);
  assert.match(ok.txCalls[2].text, /delete from nv_avail/i);
  assert.match(ok.txCalls[3].text, /insert into nv_avail\s*\(/i);
  assert.deepEqual(ok.txCalls[3].params, [7, ['2026-12-28', '2027-01-01'], [10, 11]]);
  assert.equal(ok.txCalls[4].text, 'COMMIT');

  // 2. Bỏ chọn hết (items: []): bỏ qua câu INSERT nv_avail
  const empty = await runAvail({ items: [] });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.count, 0);
  assert.equal(empty.txCalls.length, 4);
  assert.equal(empty.txCalls[3].text, 'COMMIT');

  // 3. Lỗi ở bước INSERT nv_avail -> ROLLBACK toàn bộ transaction (không để nv_avail bị xóa trắng)
  const fail = await runAvail({ items: [{ date: '2026-12-28', shift_id: 10 }], failInsert: true });
  assert.equal(fail.status, 500);
  assert.equal(fail.released, 1);
  assert.equal(fail.txCalls[0].text, 'BEGIN');
  assert.equal(fail.txCalls.at(-1).text, 'ROLLBACK');
});
