import test from 'node:test';
import assert from 'node:assert/strict';
import { dateStr } from '../src/cloud/app.js';
import { dayRows, lichThang } from '../src/cloud/luong-ngay.js';
import { createCloudApp } from './cloud-env.js';

const cfg = () => ({ std: 26, fine: 50000, name: 'CN' });
const ck = (o) => ({ date: '2026-12-01', branch_id: 1, in_at: '2026-12-01T01:00:00Z', out_at: '2026-12-01T05:30:00Z', late_min: 0, pay_type: 'ca', rate: 160000, shift_pay: null, ...o });

test('dayRows: theo ca / theo giờ / lương tháng / phạt trễ', () => {
  const r = dayRows([ck({}), ck({ pay_type: 'gio', rate: 30000, late_min: 5 }), ck({ pay_type: 'thang', rate: 2600000 }), ck({ pay_type: 'thang', rate: 2600000 })], cfg);
  assert.deepEqual(r.map(x => x.amount), [160000, 135000, 100000, 0]); // 4,5 giờ × 30.000; tháng: 2.600.000/26 một lần mỗi ngày
  assert.deepEqual(r.map(x => x.fine), [0, 50000, 0, 0]);
  assert.equal(dayRows([ck({ shift_pay: 200000 })], cfg)[0].amount, 200000);
});

test('/api/luong/days: tổng các ngày khớp bảng lương (/api/luong/me), nhân viên nào cũng chỉ thấy của mình', async () => {
  const { servers, db } = await createCloudApp({ syncSecret: 's' });
  await Promise.all(Object.values(servers).map(s => new Promise(r => s.listen(0, r))));
  try {
    const base = `http://localhost:${servers.staff.address().port}`, mo = dateStr(new Date()).slice(0, 7);
    for (const u of ['huong', 'lan', 'thao']) {
      let cookie = '';
      const call = async (m, p, b) => { const res = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => ({})) }; };
      assert.equal((await call('POST', '/api/auth/login', { username: u, password: 'demo1234' })).status, 200);
      const [d, me] = [(await call('GET', '/api/luong/days?month=' + mo)).data, (await call('GET', '/api/luong/me?month=' + mo)).data];
      assert.equal(d.total, me.total); assert.equal(d.due, me.due);
      const paid = me.sections.filter(s => s.pay_type !== 'thang'); // lương tháng làm tròn theo cả tháng, không so từng ngày
      if (paid.length === me.sections.length) {
        assert.equal(d.rows.reduce((x, r) => x + r.amount, 0), me.sections.reduce((x, s) => x + s.base, 0), u);
        assert.equal(d.rows.reduce((x, r) => x + r.fine, 0), me.sections.reduce((x, s) => x + s.late_fine, 0), u);
      }
    }
    assert.equal((await fetch(base + '/api/luong/days')).status, 401);
  } finally { for (const s of Object.values(servers)) { s.closeAllConnections(); s.close(); } db.close(); }
});

test('lichThang: trạng thái từng ngày', () => {
  const td = '2026-12-10', c = (date, o = {}) => ({ date, branch_id: 1, in_at: date + 'T01:00:00Z', out_at: date + 'T05:00:00Z', late_min: 0, pay_type: 'gio', rate: 30000, ...o });
  const r = lichThang([c('2026-12-01'), c('2026-12-02', { forgot: 1 }), c('2026-12-10', { out_at: null }), c('2026-12-03', { out_at: null })], [{ date: '2026-12-04', shift_name: 'Sáng' }, { date: '2026-12-12', shift_name: 'Tối' }], cfg, td);
  const st = Object.fromEntries(r.days.map(x => [x.date, x.status]));
  assert.deepEqual(st, { '2026-12-01': 'di', '2026-12-02': 'quen', '2026-12-03': 'quen', '2026-12-04': 'chua', '2026-12-10': 'dang', '2026-12-12': 'sap' });
  assert.equal(r.worked, 2); assert.equal(r.hours, 8); assert.equal(r.amount, 240000);
});

test('/api/luong/lich: tổng khớp bảng lương chi nhánh; cần đăng nhập, nhân viên lạ bị 404', async () => {
  const { servers, db } = await createCloudApp({ syncSecret: 's' });
  await Promise.all(Object.values(servers).map(s => new Promise(r => s.listen(0, r))));
  try {
    const base = `http://localhost:${servers.admin.address().port}`, mo = dateStr(new Date()).slice(0, 7); let cookie = '';
    const call = async (m, p, b) => { const res = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => ({})) }; };
    assert.equal((await call('GET', '/api/luong/lich?user_id=1&month=' + mo)).status, 401);
    assert.equal((await call('POST', '/api/auth/login', { username: 'ql1', password: 'demo1234' })).status, 200);
    const list = (await call('GET', '/api/luong?month=' + mo)).data.list; let n = 0;
    for (const p of list.filter(p => p.sec && p.sec.pay_type !== 'thang')) {
      const d = (await call('GET', `/api/luong/lich?user_id=${p.user_id}&month=${mo}`)).data;
      assert.equal(d.amount, p.sec.base, p.name); assert.equal(d.fine, p.sec.late_fine, p.name); assert.equal(d.worked, p.sec.days, p.name); n++;
    }
    assert.ok(n > 0);
    assert.equal((await call('GET', `/api/luong/lich?user_id=999999&month=${mo}`)).status, 404);
  } finally { for (const s of Object.values(servers)) { s.closeAllConnections(); s.close(); } db.close(); }
});
