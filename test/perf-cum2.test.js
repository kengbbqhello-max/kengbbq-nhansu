import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, dateStr } from '../src/cloud/app.js';
import { createCloudApp } from './cloud-env.js';

test('Cụm 2 Nhân Sự: sc_admin/sc_staff giảm 1 DB query & GET /api/luong/me luôn đọc bank_* mới từ DB', async () => {
  const { db, pg, rawDb } = await createCloudApp({ syncSecret: 'sec-nv-perf' });
  try {
    let qCount = 0;
    const countedDb = {
      all: (...a) => { qCount++; return rawDb.all(...a); },
      get: (...a) => { qCount++; return rawDb.get(...a); },
      run: (...a) => { qCount++; return rawDb.run(...a); },
      insert: (...a) => { qCount++; return rawDb.insert(...a); },
      tx: fn => rawDb.tx(fn),
    };

    const staffApp = createApp({ site: 'staff', syncSecret: 'sec-nv-perf', sessionSecret: 'sec-nv-perf' });
    const loginRes = await staffApp.handle(new Request('https://nv.test/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'lan', password: 'demo1234' }),
    }), { db: countedDb });
    assert.equal(loginRes.status, 200);
    const cookies = loginRes.headers.getSetCookie();
    const sidC = cookies.find(c => c.startsWith('sid_staff='))?.split(';')[0];
    const scC = cookies.find(c => c.startsWith('sc_staff='))?.split(';')[0];
    assert.ok(sidC && scC, 'login phải cấp cả sid_staff và sc_staff');

    // 1. /api/today: có sc_staff giảm 1 DB query so với chỉ gửi sid_staff
    qCount = 0;
    const tNoSc = await staffApp.handle(new Request('https://nv.test/api/today', { headers: { Cookie: sidC } }), { db: countedDb });
    assert.equal(tNoSc.status, 200);
    const qWithout = qCount;

    qCount = 0;
    const tWithSc = await staffApp.handle(new Request('https://nv.test/api/today', { headers: { Cookie: `${sidC}; ${scC}` } }), { db: countedDb });
    assert.equal(tWithSc.status, 200);
    const qWith = qCount;
    assert.equal(qWith, qWithout - 1, `có sc_staff phải giảm đúng 1 DB query (${qWithout} -> ${qWith})`);

    // 2. Đổi bank_* trực tiếp trong DB, gọi GET /api/luong/me kèm sc_staff cũ -> phải trả ngay bank_* mới (Always-DB-Verify)
    await pg.query("update nv_users set bank_name = 'MB Bank', bank_acc = '999888777', bank_holder = 'NGUYEN THI LAN' where username = 'lan'");
    const mo = dateStr(new Date()).slice(0, 7);
    const payRes = await staffApp.handle(new Request(`https://nv.test/api/luong/me?month=${mo}`, { headers: { Cookie: `${sidC}; ${scC}` } }), { db: countedDb });
    assert.equal(payRes.status, 200);
    const pay = await payRes.json();
    assert.equal(pay.bank_name, 'MB Bank');
    assert.equal(pay.bank_acc, '999888777');
    assert.equal(pay.bank_holder, 'NGUYEN THI LAN');

    // 3. Tampered sc_staff tự fallback DB
    const rTamper = await staffApp.handle(new Request('https://nv.test/api/shifts', { headers: { Cookie: `${sidC}; sc_staff=fake.sig` } }), { db: countedDb });
    assert.equal(rTamper.status, 200);
  } finally {
    await db.close();
  }
});
