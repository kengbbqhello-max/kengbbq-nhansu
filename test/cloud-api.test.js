import test from 'node:test';
import assert from 'node:assert/strict';
import { vietQr, crc16, dateStr } from '../src/cloud/app.js';
import { createCloudApp } from './cloud-env.js';

const SECRET = 'test-secret';
let fake = null; // ngày giả lập cho test (null = giờ thật)
async function boot() {
  const { servers, db, pg } = await createCloudApp({ syncSecret: SECRET, clock: () => fake || new Date() });
  await Promise.all(Object.values(servers).map(s => new Promise(r => s.listen(0, r))));
  const client = async (site, username, branch) => {
    const base = `http://localhost:${servers[site].address().port}`; let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', cookie, ...(branch ? { 'X-Branch': String(branch) } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    const c = { get: p => call('GET', p), post: (p, b) => call('POST', p, b || {}), login: (u, p = 'demo1234') => call('POST', '/api/auth/login', { username: u, password: p }), raw: call };
    if (username) assert.equal((await c.login(username)).status, 200);
    return c;
  };
  const close = () => { for (const s of Object.values(servers)) { s.closeAllConnections(); s.close(); } db.close(); };
  return { db, pg, client, close };
}
const today = () => dateStr(new Date());
const prevMonth = () => { const [y, m] = today().slice(0, 7).split('-').map(Number), t = y * 12 + m - 2; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
const id = (c, username) => c.get('/api/users').then(r => r.data.find(u => u.username === username)?.id);

test('VietQR: CRC16 đúng vector chuẩn và payload kết thúc bằng CRC', () => {
  assert.equal(crc16('123456789'), '29B1');
  const p = vietQr({ bin: '970436', acc: '0123456789', amount: 150000, note: 'Luong T12 Lan' });
  assert.equal(p.slice(-4), crc16(p.slice(0, -4))); assert.ok(p.includes('5406150000'));
});

test('hai web tách biệt: mỗi web chỉ nhận đúng loại tài khoản', async () => {
  const { client, close } = await boot();
  assert.equal((await (await client('admin')).login('lan')).status, 403);
  assert.equal((await (await client('staff')).login('ql1')).status, 403);
  const staff = await client('staff', 'lan');
  for (const p of ['/api/luong?month=2026-12', '/api/dashboard', '/api/settings', '/api/users']) assert.equal((await staff.get(p)).status, 403, p);
  assert.equal((await (await client('staff')).get('/api/today')).status, 401);
  close();
});

test('chi nhánh tách dữ liệu: quản lý chi nhánh nào chỉ thấy chi nhánh đó', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2');
  const names = c => c.get('/api/users').then(r => r.data.map(u => u.username).sort());
  assert.deepEqual(await names(ql1), ['huong', 'lan', 'minh', 'thao']);
  assert.deepEqual(await names(ql2), ['duc', 'huong', 'ngoc']);
  // ql1 gửi header chi nhánh khác vẫn bị giữ ở chi nhánh 1
  const sneaky = await client('admin', 'ql1', 2); assert.deepEqual(await names(sneaky), ['huong', 'lan', 'minh', 'thao']);
  const ngoc = await id(ql2, 'ngoc'), d = today();
  assert.equal((await ql1.post('/api/roster/set', { user_id: ngoc, date: d, shift_ids: [] })).status, 404);   // không phải nhân viên chi nhánh 1
  const cks = (await ql2.get('/api/bangcong?month=' + d.slice(0, 7))).data;
  assert.ok(cks.checkins.every(c => c.branch_id === 2) && cks.users.every(u => u.name !== 'Nguyễn Thị Lan'));
  // tài khoản tất cả chi nhánh chọn được chi nhánh
  const owner2 = await client('admin', 'admin', 2); assert.deepEqual(await names(owner2), ['duc', 'huong', 'ngoc']);
  const me = (await owner2.get('/api/auth/me')).data.shop; assert.equal(me.all, true); assert.equal(me.bid, 2); assert.equal(me.branches.length, 2);
  assert.equal((await ql2.post('/api/users/' + ngoc + '/branches', { branch_id: 1 })).status, 403); // chỉ tài khoản tất cả chi nhánh mới gán chi nhánh
  close();
});

test('nhân viên làm 2 chi nhánh: lương mỗi chi nhánh một mức, phiếu gộp, chi nhánh phụ chỉ thấy phần của mình', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2'), huong = await client('staff', 'huong');
  const mo = today().slice(0, 7), full = (await huong.get('/api/luong/me?month=' + mo)).data;
  assert.equal(full.sections.length, 2);
  const [a, b] = full.sections; assert.equal(a.pay_type, 'ca'); assert.equal(a.rate, 160000); assert.equal(b.pay_type, 'gio'); assert.equal(b.rate, 30000);
  assert.equal(full.total, a.subtotal + b.subtotal);
  const l1 = (await ql1.get('/api/luong?month=' + mo)).data.list.find(p => p.name.includes('Hương')), l2 = (await ql2.get('/api/luong?month=' + mo)).data.list.find(p => p.name.includes('Hương'));
  assert.equal(l1.is_main, true); assert.equal(l1.slip.sections.length, 2); assert.ok(l1.slip.bank_acc);
  assert.equal(l2.is_main, false); assert.equal(l2.slip.sections.length, 1); assert.equal(l2.slip.bank_acc, ''); assert.equal(l2.slip.due, null);
  assert.equal(l2.sec.subtotal, b.subtotal);
  const hid = await id(ql1, 'huong');
  assert.equal((await ql2.post('/api/luong/pay', { user_id: hid, month: mo, amount: 1000 })).status, 403); // chỉ chi nhánh chính ghi nhận trả lương
  assert.equal((await ql1.post('/api/luong/pay', { user_id: hid, month: mo, amount: 1000 })).status, 200);
  assert.equal((await huong.get('/api/luong/me?month=' + mo)).data.paid, 1000);
  // thưởng của chi nhánh phụ chỉ vào phần của chi nhánh đó
  await ql2.post('/api/luong/adjust', { user_id: hid, month: mo, kind: 'thuong', amount: 5000 });
  const after = (await huong.get('/api/luong/me?month=' + mo)).data; assert.equal(after.sections[1].plus, 5000); assert.equal(after.sections[0].plus, 0);
  close();
});

test('không xếp trùng giờ giữa hai chi nhánh', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2');
  const far = new Date(Date.now() + 60 * 86400e3).toISOString().slice(0, 10), hid = await id(ql1, 'huong');
  const s1 = (await ql1.get('/api/shifts')).data.find(s => s.name === 'Ca tối'), s2 = (await ql2.get('/api/shifts')).data.find(s => s.name === 'Ca tối'); // 17-22 và 18-23
  assert.equal((await ql1.post('/api/roster/set', { user_id: hid, date: far, shift_ids: [s1.id] })).status, 200);
  const r = await ql2.post('/api/roster/set', { user_id: hid, date: far, shift_ids: [s2.id] });
  assert.equal(r.status, 400); assert.match(r.data.error, /Trùng giờ/);
  const sang2 = (await ql2.get('/api/shifts')).data.find(s => s.name === 'Ca sáng'); // 08-13, không trùng 17-22
  assert.equal((await ql2.post('/api/roster/set', { user_id: hid, date: far, shift_ids: [sang2.id] })).status, 200);
  assert.equal((await ql1.post('/api/roster/set', { user_id: hid, date: far, shift_ids: [s2.id] })).status, 400); // ca của chi nhánh khác
  close();
});

test('chức vụ và nhân viên mới thuộc đúng chi nhánh', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2');
  const p1 = (await ql1.get('/api/positions')).data, p2 = (await ql2.get('/api/positions')).data, base = { name: 'Test A', username: 'testa', password: 'abcdef', pay_type: 'ca', rate: 100000, active: true, bank_name: 'ACB', bank_acc: '123456' };
  assert.equal((await ql1.post('/api/users', base)).status, 400);                                                     // thiếu chức vụ
  assert.equal((await ql1.post('/api/users', { ...base, position_id: p2[0].id })).status, 400);                       // chức vụ của chi nhánh khác
  assert.equal((await ql1.post('/api/users', { ...base, position_id: p1[0].id })).status, 200);
  assert.equal((await ql1.post('/api/users', { ...base, username: 'testb', position_id: p1[0].id, bank_acc: 'abc' })).status, 400);
  assert.equal((await ql1.post(`/api/positions/${p1[0].id}/delete`)).status, 400);                                  // đang có người giữ
  const np = await ql1.post('/api/positions', { name: 'Pha chế' });
  assert.equal((await ql2.post(`/api/positions/${np.data.id}/delete`)).status, 200);                                 // chi nhánh khác không xóa được (không khớp chi nhánh)
  assert.ok((await ql1.get('/api/positions')).data.some(p => p.id === np.data.id));
  assert.equal((await ql1.post(`/api/positions/${np.data.id}/delete`)).status, 200);
  close();
});

test('chấm công: cần có ca, GPS theo từng chi nhánh, chặn bấm đúp 60 giây', async () => {
  const { client, close } = await boot();
  try {
    const t0 = new Date();
    fake = t0;
    const admin = await client('admin', 'ql1');
    const pos = (await admin.get('/api/positions')).data[0].id;
    const created = await admin.post('/api/users', { name: 'Test A', username: 'testa', password: 'abcdef', position_id: pos, pay_type: 'ca', rate: 100000, active: true });
    const staff = await client('staff'); assert.equal((await staff.login('testa', 'abcdef')).status, 200);
    let r = await staff.post('/api/clock', {}); assert.equal(r.status, 400); assert.match(r.data.error, /chưa có ca/);
    const sh = await admin.post('/api/shifts', { name: 'Ca cả ngày', start: '00:00', end: '23:59', pay: 200000 });
    await admin.post('/api/roster/set', { user_id: created.data.id, date: today(), shift_ids: [sh.data.id] });
    await admin.post('/api/settings', { site_lat: '10.77', site_lng: '106.70', radius: '100' }); // GPS của chi nhánh 1
    r = await staff.post('/api/clock', {}); assert.equal(r.status, 400); assert.match(r.data.error, /vị trí/);
    r = await staff.post('/api/clock', { lat: 10.9, lng: 106.9 }); assert.equal(r.status, 400); assert.match(r.data.error, /vượt giới hạn/);
    r = await staff.post('/api/clock', { lat: 10.77, lng: 106.70 }); assert.equal(r.status, 200); assert.equal(r.data.action, 'in'); assert.equal(r.data.branch, 'Kẻng BBQ Quận 1');
    // Bấm đúp ngay sau đó (< 60s) bị chặn 429
    r = await staff.post('/api/clock', { lat: 10.77, lng: 106.70 }); assert.equal(r.status, 429); assert.match(r.data.error, /vừa chấm công/);
    // Sau 65 giây thì chấm ra bình thường
    fake = new Date(t0.getTime() + 65_000);
    r = await staff.post('/api/clock', { lat: 10.77, lng: 106.70 }); assert.equal(r.status, 200); assert.equal(r.data.action, 'out');
    const sec = (await admin.get('/api/luong?month=' + today().slice(0, 7))).data.list.find(p => p.user_id === created.data.id).sec;
    assert.equal(sec.base, 200000);
    const wk = (await staff.get('/api/roster/week?from=' + today())).data; assert.ok(wk.rows.some(x => x.user_id === created.data.id)); assert.equal(wk.branch.id, 1);
  } finally { fake = null; close(); }
});

test('đăng ký ca: mở từ thứ 6, nhân viên 2 chi nhánh thấy ca cả hai', async () => {
  const { client, close } = await boot(), huong = await client('staff', 'huong'), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2');
  const a = (await huong.get('/api/avail')).data, shifts = (await huong.get('/api/shifts')).data;
  assert.equal(new Set(shifts.map(s => s.branch_id)).size, 2); assert.ok(shifts.every(s => s.multi));
  const q1s = shifts.find(s => s.branch_id === 1), q3s = shifts.find(s => s.branch_id === 2);
  const far = new Date(Date.parse(a.week + 'T00:00:00Z') + 14 * 86400e3).toISOString().slice(0, 10);
  assert.equal((await huong.post('/api/avail', { week: far, items: [] })).status, 400);                // tuần xa chưa mở
  assert.equal((await huong.post('/api/avail', { week: a.week, items: [{ date: a.week, shift_id: q1s.id }, { date: a.week, shift_id: q3s.id }, { date: '2000-01-01', shift_id: q1s.id }], note: 'ok' })).status, 200);
  assert.equal((await huong.get('/api/avail')).data.items.length, 2);
  const seen = async c => (await c.get('/api/avail/all?week=' + a.week)).data.items.filter(i => i.user_id === hid).map(i => i.shift_id), hid = await id(ql1, 'huong');
  assert.deepEqual(await seen(ql1), [q1s.id]); assert.deepEqual(await seen(ql2), [q3s.id]);          // mỗi quản lý chỉ thấy ca rảnh của chi nhánh mình
  const lan = await client('staff', 'lan'), lanShifts = (await lan.get('/api/shifts')).data; assert.ok(lanShifts.every(s => s.branch_id === 1));
  close();
});

test('đăng ký ca: gửi lại nhiều lần (giữ nguyên ca / sửa ghi chú / đổi một phần / xóa hết / tuần khác) không bị mất lịch', async () => {
  const { client, close } = await boot(), huong = await client('staff', 'huong'), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2');
  const hid = await id(ql1, 'huong'), lid = await id(ql1, 'lan');
  const a0 = (await huong.get('/api/avail')).data, shifts = (await huong.get('/api/shifts')).data;
  const q1 = shifts.filter(s => s.branch_id === 1), q3 = shifts.filter(s => s.branch_id === 2);
  const d0 = a0.week, d1 = new Date(Date.parse(d0 + 'T00:00:00Z') + 86400e3).toISOString().slice(0, 10);
  const key = items => items.map(i => `${i.date}|${i.shift_id}`).sort();
  const lanBefore = (await ql1.get('/api/avail/all?week=' + d0)).data.items.filter(i => i.user_id === lid);
  assert.ok(lanBefore.length > 0);

  // 1. Gửi lần đầu
  const first = [{ date: d0, shift_id: q1[0].id }, { date: d1, shift_id: q1[1].id }, { date: d0, shift_id: q3[0].id }];
  let res = await huong.post('/api/avail', { week: d0, note: 'lan 1', items: first });
  assert.equal(res.status, 200); assert.equal(res.data.count, 3);
  assert.deepEqual(key((await huong.get('/api/avail')).data.items), key(first));

  // 2. Gửi lại y nguyên các ca cũ, chỉ đổi ghi chú (trước đây Writable CTE tự xóa sạch nv_avail)
  res = await huong.post('/api/avail', { week: d0, note: 'xin đi trễ 20 phút', items: first });
  assert.equal(res.status, 200); assert.equal(res.data.count, 3);
  const afterSame = (await huong.get('/api/avail')).data;
  assert.equal(afterSame.note, 'xin đi trễ 20 phút');
  assert.ok(afterSame.submitted_at);
  assert.deepEqual(key(afterSame.items), key(first));
  const adm1 = (await ql1.get('/api/avail/all?week=' + d0)).data, adm2 = (await ql2.get('/api/avail/all?week=' + d0)).data;
  assert.deepEqual(key(adm1.items.filter(i => i.user_id === hid)), key([{ date: d0, shift_id: q1[0].id }, { date: d1, shift_id: q1[1].id }]));
  assert.deepEqual(key(adm2.items.filter(i => i.user_id === hid)), key([{ date: d0, shift_id: q3[0].id }]));
  assert.equal(adm1.weeks.find(w => w.user_id === hid)?.note, 'xin đi trễ 20 phút');

  // 3. Đổi một phần (giữ q1[0] + q3[0], bỏ q1[1], thêm q1[2]) và gửi trùng phần tử -> khử trùng, giữ đúng ca chồng lấn
  const partial = [{ date: d0, shift_id: q1[0].id }, { date: d0, shift_id: q1[0].id }, { date: d1, shift_id: q1[2].id }, { date: d0, shift_id: q3[0].id }];
  const expectPartial = [{ date: d0, shift_id: q1[0].id }, { date: d1, shift_id: q1[2].id }, { date: d0, shift_id: q3[0].id }];
  res = await huong.post('/api/avail', { week: d0, note: 'đổi ca', items: partial });
  assert.equal(res.status, 200); assert.equal(res.data.count, 3);
  assert.deepEqual(key((await huong.get('/api/avail')).data.items), key(expectPartial));

  // 4. Mở khóa và đăng ký thêm tuần sau nữa -> không ảnh hưởng tuần d0
  const nextW = new Date(Date.parse(d0 + 'T00:00:00Z') + 7 * 86400e3).toISOString().slice(0, 10);
  assert.equal((await ql1.post('/api/avail/unlock', { user_id: hid, week: nextW })).status, 200);
  res = await huong.post('/api/avail', { week: nextW, note: 'tuan sau nua', items: [{ date: nextW, shift_id: q1[0].id }] });
  assert.equal(res.status, 200); assert.equal(res.data.count, 1);
  assert.deepEqual(key((await huong.get('/api/avail?week=' + d0)).data.items), key(expectPartial));

  // 5. Bỏ chọn hết (items: []) -> xóa sạch tuần d0 nhưng giữ tuần nextW và giữ lịch của nhân viên khác
  res = await huong.post('/api/avail', { week: d0, note: 'tuần này nghỉ', items: [] });
  assert.equal(res.status, 200); assert.equal(res.data.count, 0);
  const afterClear = (await huong.get('/api/avail?week=' + d0)).data;
  assert.deepEqual(afterClear.items, []); assert.equal(afterClear.note, 'tuần này nghỉ');
  assert.deepEqual(key((await huong.get('/api/avail?week=' + nextW)).data.items), key([{ date: nextW, shift_id: q1[0].id }]));
  assert.deepEqual(key((await ql1.get('/api/avail/all?week=' + d0)).data.items.filter(i => i.user_id === lid)), key(lanBefore));

  // 6. Dữ liệu sai định dạng / ngày không tồn tại -> trả 400 (không 500)
  assert.equal((await huong.post('/api/avail', { week: d0, items: [null] })).status, 400);
  assert.equal((await huong.post('/api/avail', { week: d0, items: ['bad'] })).status, 400);
  assert.equal((await huong.get('/api/avail?week=2026-99-99')).status, 400);
  assert.equal((await huong.get('/api/avail?week=2026-02-30')).status, 400);

  // 7. Gửi đồng thời 2 yêu cầu liên tiếp -> cả 2 đều 200 và kết quả cuối khớp nguyên vẹn một lần gửi (không rỗng, không trộn)
  const setA = [{ date: d0, shift_id: q1[0].id }, { date: d1, shift_id: q1[1].id }];
  const setB = [{ date: d0, shift_id: q1[2].id }, { date: d1, shift_id: q3[0].id }];
  const [cA, cB] = await Promise.all([
    huong.post('/api/avail', { week: d0, note: 'A', items: setA }),
    huong.post('/api/avail', { week: d0, note: 'B', items: setB }),
  ]);
  assert.equal(cA.status, 200); assert.equal(cB.status, 200);
  const finalAvail = (await huong.get('/api/avail?week=' + d0)).data;
  const finalKeys = key(finalAvail.items);
  assert.ok(
    (finalAvail.note === 'A' && JSON.stringify(finalKeys) === JSON.stringify(key(setA))) ||
    (finalAvail.note === 'B' && JSON.stringify(finalKeys) === JSON.stringify(key(setB))),
    `trạng thái cuối phải khớp trọn vẹn A hoặc B, thực tế: ${JSON.stringify(finalAvail)}`,
  );
  close();
});

test('đăng ký ca: tuần vắt qua năm mới (28/12/2026 – 03/01/2027), gửi lại nhiều lần & thứ tự ca đúng giờ trên bảng xếp ca', async () => {
  const { client, close } = await boot();
  try {
    fake = new Date('2026-12-26T08:37:00Z'); // Thứ 7 26/12/2026 15:37 giờ VN -> cửa mở cho tuần 28/12/2026 - 03/01/2027
    const huong = await client('staff', 'huong'), ql1 = await client('admin', 'ql1');
    const hid = await id(ql1, 'huong');
    const a0 = (await huong.get('/api/avail')).data;
    assert.equal(a0.week, '2026-12-28');
    assert.equal(a0.open, true);
    const q1 = (await ql1.get('/api/shifts')).data; // sắp theo start, id
    assert.ok(q1.length >= 3);
    // Gửi ca trên cả 2026-12-31 lẫn 2027-01-01..03, cố ý đảo ngược thứ tự shift_id
    const picked = [
      { date: '2027-01-03', shift_id: q1[2].id },
      { date: '2026-12-31', shift_id: q1[2].id },
      { date: '2026-12-31', shift_id: q1[0].id },
      { date: '2027-01-01', shift_id: q1[1].id },
      { date: '2026-12-28', shift_id: q1[0].id },
    ];
    assert.equal((await huong.post('/api/avail', { week: '2026-12-28', note: 'lần 1', items: picked })).status, 200);
    assert.equal((await huong.post('/api/avail', { week: '2026-12-28', note: '23 cho em xin đi trễ', items: picked })).status, 200);
    const staffAfter = (await huong.get('/api/avail')).data;
    assert.equal(staffAfter.items.length, 5);
    assert.equal(staffAfter.note, '23 cho em xin đi trễ');
    const adm = (await ql1.get('/api/avail/all?week=2026-12-28')).data;
    const mine = adm.items.filter(i => i.user_id === hid);
    assert.deepEqual(
      mine.map(i => `${i.date}|${i.shift_id}`),
      [
        `2026-12-28|${q1[0].id}`,
        `2026-12-31|${q1[0].id}`,
        `2026-12-31|${q1[2].id}`,
        `2027-01-01|${q1[1].id}`,
        `2027-01-03|${q1[2].id}`,
      ],
    );
  } finally { fake = null; close(); }
});

test('xin xét duyệt: gửi đúng chi nhánh, chỉ ứng lương và chấm bù', async () => {
  const { client, close } = await boot(), lan = await client('staff', 'lan'), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2'), d = today(), mo = d.slice(0, 7);
  assert.equal((await lan.post('/api/requests', { type: 'tang_ca', date: d, hours: 2, reason: 'x' })).status, 400);
  const before = (await lan.get('/api/luong/me?month=' + mo)).data;
  const rq = await lan.post('/api/requests', { type: 'ung_luong', date: d, amount: 300000 });
  assert.equal((await ql2.post(`/api/requests/${rq.data.id}/decide`, { approve: true })).status, 404);  // quản lý chi nhánh khác không duyệt được
  assert.equal((await ql1.post(`/api/requests/${rq.data.id}/decide`, { approve: true })).status, 200);
  const after = (await lan.get('/api/luong/me?month=' + mo)).data; assert.equal(after.due, before.due - 300000);
  const bu = await lan.post('/api/requests', { type: 'bu_cong', date: d, time_in: '01:00', time_out: '02:00', reason: 'quên' });
  await ql1.post(`/api/requests/${bu.data.id}/decide`, { approve: true });
  assert.equal((await ql1.get('/api/bangcong?month=' + mo)).data.checkins.filter(c => c.manual && c.note.startsWith('Chấm bù')).length, 1);
  close();
});

test('phiếu lương: tự chốt từng chi nhánh, khóa số liệu, gửi khi đủ chốt, nhân viên chỉ thấy phiếu đã gửi', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2'), huong = await client('staff', 'huong'), prev = prevMonth();
  const L = (await ql1.get('/api/luong?month=' + prev)).data; assert.equal(L.locked, true); assert.ok(L.list.length >= 3);
  const hid = await id(ql1, 'huong');
  assert.equal((await ql1.post('/api/luong/adjust', { user_id: hid, month: prev, kind: 'thuong', amount: 1000 })).status, 409);
  assert.equal((await ql1.post('/api/checkins', { user_id: hid, date: prev + '-15', time_in: '08:00', time_out: '09:00' })).status, 409);
  assert.equal((await huong.get('/api/payslips/' + prev)).status, 404);
  assert.equal((await ql2.post('/api/luong/send', { month: prev })).data.sent, 2);                         // chi nhánh 2 chỉ gửi phiếu của nhân viên có chi nhánh chính là mình (ngọc, đức)
  assert.equal((await huong.get('/api/payslips/' + prev)).status, 404);                                     // phiếu của Hương do chi nhánh 1 gửi
  assert.ok((await ql1.post('/api/luong/send', { month: prev })).data.sent >= 3);
  const slip = (await huong.get('/api/payslips/' + prev)).data; assert.equal(slip.sections.length, 2); assert.equal(slip.bank_acc, '0987654321');
  await ql1.post('/api/luong/unlock', { month: prev });                                                     // mở chốt chi nhánh 1 thì phải chốt và gửi lại
  assert.equal((await ql1.post('/api/luong/adjust', { user_id: hid, month: prev, kind: 'thuong', amount: 1000 })).status, 200);
  assert.equal((await huong.get('/api/payslips')).data.length, 0);
  await ql1.post('/api/luong/lock', { month: prev });
  assert.equal((await ql1.post('/api/luong/send', { month: prev, user_id: hid })).data.sent, 1);
  assert.equal((await huong.get('/api/payslips/' + prev)).data.sections[0].plus, 1000);
  close();
});

test('đồng bộ từ trang tổng: tạo chi nhánh và tài khoản quản lý theo chi nhánh', async () => {
  const { client, close } = await boot(), web = await client('admin');
  const sync = (body, secret = SECRET) => web.raw('POST', '/internal/sync', body, { 'x-sync-secret': secret });
  assert.equal((await sync({ branches: [] }, 'sai')).status, 403);
  const ok = await sync({ branches: [{ id: 3, name: 'Kẻng BBQ Quận 7', address: 'x' }], account: { username: 'ql3', name: 'Quản lý Q7', password: 'abcdef', branch_id: 3 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const ql3 = await client('admin'); assert.equal((await ql3.login('ql3', 'abcdef')).status, 200);
  assert.deepEqual((await ql3.get('/api/auth/me')).data.shop.branches.map(b => b.id), [3]);
  assert.equal((await ql3.get('/api/positions')).data.length, 6);                                           // chi nhánh mới có chức vụ (kể cả Leader, Trưởng ca) và ca mặc định
  assert.equal((await ql3.get('/api/shifts')).data.length, 3);
  assert.equal((await sync({ branches: [], account: { username: 'lan', name: 'x', password: 'abcdef' } })).status, 409); // trùng tên nhân viên
  assert.equal((await sync({ branches: [], account: { username: 'ql3', name: 'Q7', active: false, branch_id: 3 } })).status, 200); // khóa
  assert.equal((await (await client('admin')).login('ql3', 'abcdef')).status, 403);
  close();
});

test('đánh giá nhân sự: tỷ trọng đủ 100%, tổng điểm đúng mẫu, tách chi nhánh, nhân viên chỉ thấy của mình, nhập theo tên', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2'), lan = await client('staff', 'lan'), minh = await client('staff', 'minh');
  const crit = (await ql1.get('/api/eval/criteria')).data; assert.equal(crit.length, 7); assert.equal(crit.reduce((x, k) => x + k.weight, 0), 100);
  assert.equal((await ql1.post('/api/eval/criteria', { criteria: crit.map((k, i) => ({ ...k, weight: i ? k.weight : 5 })) })).status, 400); // tổng 95
  const lid = await id(ql1, 'lan'), d = today(), scores = Object.fromEntries(crit.map((k, i) => [k.id, [100, 100, 100, 75, 50, 100, 50][i]]));
  assert.equal((await ql1.post('/api/eval/save', { date: d, items: [{ user_id: lid, position: 'Bếp', scores }] })).data.saved, 1);
  const day = (await ql1.get('/api/eval/day?date=' + d)).data, row = day.rows.find(r => r.user_id === lid);
  assert.equal(row.eval.total, 83.75); assert.equal(row.position, 'Bếp');                                  // đúng ví dụ 83,75 trong bảng của quán
  assert.equal((await ql1.post('/api/eval/save', { date: d, items: [{ user_id: lid, scores: { ...scores, [crit[0].id]: 80 } }] })).status, 400); // điểm không thuộc thang
  assert.equal((await ql1.post('/api/eval/save', { date: new Date(Date.now() + 3 * 86400e3).toISOString().slice(0, 10), items: [] })).status, 400);
  assert.equal((await ql2.post('/api/eval/save', { date: d, items: [{ user_id: lid, scores }] })).status, 404);  // không phải nhân viên chi nhánh 2
  const sum = (await ql1.get(`/api/eval/summary?from=${d}&to=${d}`)).data; const mine = sum.list.find(r => r.user_id === lid);
  assert.equal(mine.count, 1); assert.equal(mine.avg, 83.75); assert.equal(mine.criteria.length, 7); assert.equal(mine.criteria[3].avg, 75);
  assert.ok(!(await ql2.get(`/api/eval/summary?from=${d}&to=${d}`)).data.list.some(r => r.user_id === lid));
  // nhân viên chỉ thấy đánh giá của chính mình
  assert.ok((await lan.get('/api/my-eval?days=30')).data.list.some(e => e.date === d && e.total === 83.75));
  assert.ok(!(await minh.get('/api/my-eval?days=30')).data.list.some(e => e.date === d && e.total === 83.75));
  assert.equal((await lan.get(`/api/eval/summary?from=${d}&to=${d}`)).status, 403);
  // đổi tên tiêu chí không làm đổi đánh giá cũ
  await ql1.post('/api/eval/criteria', { criteria: crit.map((k, i) => ({ ...k, name: i ? k.name : 'Kỷ luật (đổi tên)' })) });
  assert.equal((await ql1.get(`/api/eval/list?user_id=${lid}&from=${d}&to=${d}`)).data[0].scores[0].name, 'Kỷ luật tốt');
  // nhập theo tên (không phân biệt dấu), tên lạ và dòng sai được báo lại
  const y = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
  const imp = (await ql1.post('/api/eval/import', { rows: [{ date: y, name: 'nguyen thi  LAN', position: 'Phục vụ', scores: [75, 75, 100, 50, 75, 75, 75] }, { date: y, name: 'Người Lạ', scores: [100, 100, 100, 100, 100, 100, 100] }, { date: y, name: 'Lê Quang Minh', scores: [100, 100] }] })).data;
  assert.equal(imp.imported + imp.updated, 1); assert.deepEqual(imp.unmatched, ['Người Lạ']); assert.equal(imp.invalid, 1);
  assert.equal((await ql1.get(`/api/eval/list?user_id=${lid}&from=${y}&to=${y}`)).data[0].total, 75);   // đúng ví dụ 75 trong bảng của quán
  close();
});

test('phiếu lương chỉ hiện cho nhân viên từ đầu ngày 4; quản lý xác nhận hạn hết ngày 4', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), lan = await client('staff', 'lan'), prev = prevMonth();
  const mo = today().slice(0, 7), lid = await id(ql1, 'lan');
  try {
    fake = new Date(mo + '-02T05:00:00Z');                                                                 // ngày 2: còn trong hạn xác nhận
    assert.equal((await ql1.post('/api/luong/send', { month: prev, user_id: lid })).data.sent, 1);
    const c = (await ql1.get('/api/luong?month=' + prev)).data.confirm; assert.equal(c.overdue, false); assert.equal(c.deadline, mo + '-03'); assert.equal(c.release, mo + '-04'); assert.ok(c.sent >= 1 && c.sent < c.total);
    assert.equal((await lan.get('/api/payslips')).data.length, 0);                                         // đã xác nhận nhưng chưa tới ngày 4
    assert.equal((await lan.get('/api/payslips/' + prev)).status, 404);
    fake = new Date(mo + '-04T00:30:00+07:00');                                                            // đầu ngày 4
    assert.equal((await lan.get('/api/payslips')).data.length, 1); assert.equal((await lan.get('/api/payslips/' + prev)).status, 200);
    assert.equal((await ql1.get('/api/luong?month=' + prev)).data.confirm.overdue, true);                  // quá hạn vì còn phiếu chưa xác nhận
  } finally { fake = null; close(); }
});

test('góp ý cho Tổng: nhân viên chọn chi nhánh để gửi, chỉ admin quản lý chuỗi xem được', async () => {
  const { client, close } = await boot(), admin = await client('admin', 'admin'), ql1 = await client('admin', 'ql1'), huong = await client('staff', 'huong'), lan = await client('staff', 'lan');
  const opts = (await huong.get('/api/feedback/options')).data; assert.equal(opts.length, 2);             // Hương làm 2 chi nhánh nên được chọn
  const long = 'Góp ý rất dài. '.repeat(500);                                                              // không giới hạn độ dài thực tế
  assert.equal((await huong.post('/api/feedback', { branch_id: opts[1].id, content: long })).status, 200);
  assert.equal((await huong.post('/api/feedback', { branch_id: opts[0].id, content: '   ' })).status, 400);
  assert.equal((await lan.post('/api/feedback', { branch_id: opts[1].id, content: 'x' })).status, 404);   // Lan không thuộc chi nhánh đó
  const list = (await admin.get('/api/feedback')).data; assert.equal(list.length, 1); assert.equal(list[0].branch_name, opts[1].name);
  assert.equal((await admin.post('/api/feedback/' + list[0].id + '/status', { status: 'daxuly' })).status, 200);
  assert.equal((await admin.get('/api/feedback')).data[0].status, 'daxuly');
  assert.equal((await ql1.get('/api/feedback')).status, 403);                                             // quản lý chi nhánh không thấy
  assert.equal((await ql1.post('/api/feedback/' + list[0].id + '/status', { status: 'moi' })).status, 403);
  assert.equal((await huong.get('/api/feedback')).status, 403);                                           // nhân viên cũng không đọc được
  close();
});

test('feedback khách hàng: nhân viên nhập theo chi nhánh của mình, người khác chỉ điền phương án, quản lý chi nhánh chỉ thấy chi nhánh mình', async () => {
  const { client, close } = await boot(), lan = await client('staff', 'lan'), minh = await client('staff', 'minh'), ngoc = await client('staff', 'ngoc'), huong = await client('staff', 'huong');
  const ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2'), d = today();
  const body = (o = {}) => ({ branch_id: 1, date: d, kind: 'Chê', category: 'Đồ ăn', content: 'Thử nghiệm món nướng bị cháy', solution: '', ...o });
  assert.equal((await lan.post('/api/cfb', body())).status, 200);
  assert.equal((await lan.post('/api/cfb', body({ kind: 'Tệ' }))).status, 400);                      // loại sai
  assert.equal((await lan.post('/api/cfb', body({ category: 'Bàn ghế' }))).status, 400);              // phân loại sai
  assert.equal((await lan.post('/api/cfb', body({ content: '  ' }))).status, 400);                    // thiếu nội dung
  assert.equal((await lan.post('/api/cfb', body({ date: '2099-01-01' }))).status, 400);               // ngày chưa tới
  assert.equal((await lan.post('/api/cfb', body({ date: '2020-01-01' }))).status, 400);               // quá 7 ngày
  assert.equal((await lan.post('/api/cfb', body({ branch_id: 2 }))).status, 404);                     // Lan không thuộc chi nhánh 2
  assert.equal((await ngoc.get('/api/cfb?branch_id=1')).status, 404);                                 // Ngọc không xem được chi nhánh 1
  assert.equal((await ql1.get('/api/cfb/options')).status, 403);                                      // quản lý không dùng route nhân viên
  const row = (await lan.get('/api/cfb?branch_id=1')).data.find(f => f.content === 'Thử nghiệm món nướng bị cháy'); assert.ok(row && row.mine && row.author === 'Nguyễn Thị Lan');
  // Minh cùng chi nhánh: chỉ điền được phương án + đã cảm ơn, không đổi được nội dung, không xóa được
  const other = (await minh.get('/api/cfb?branch_id=1')).data.find(f => f.id === row.id); assert.equal(other.mine, false);
  assert.equal((await minh.post(`/api/cfb/${row.id}/update`, { kind: 'Khen', category: 'Khác', content: 'đã bị sửa', solution: 'Đổi món, xin lỗi khách', thanked: true })).status, 200);
  const after = (await lan.get('/api/cfb?branch_id=1')).data.find(f => f.id === row.id); assert.equal(after.kind, 'Chê'); assert.equal(after.content, row.content); assert.equal(after.solution, 'Đổi món, xin lỗi khách'); assert.equal(after.thanked, true);
  assert.equal((await minh.post(`/api/cfb/${row.id}/delete`)).status, 403);
  assert.equal((await lan.post(`/api/cfb/${row.id}/update`, { ...body({ kind: 'Đóng góp' }), solution: 'x' })).status, 200);   // người nhập sửa được cả dòng
  assert.equal((await lan.get('/api/cfb?branch_id=1')).data.find(f => f.id === row.id).kind, 'Đóng góp');
  assert.equal((await ngoc.post(`/api/cfb/${row.id}/update`, { solution: 'x' })).status, 404);                              // khác chi nhánh
  // quản lý
  const seen = (c) => c.get(`/api/cfb-admin?from=${d}&to=${d}`).then(r => r.data.list);
  assert.ok((await seen(ql1)).some(f => f.id === row.id)); assert.ok(!(await seen(ql2)).some(f => f.id === row.id));
  assert.equal((await lan.get(`/api/cfb-admin?from=${d}&to=${d}`)).status, 403);
  assert.equal((await ql2.post('/api/cfb-admin/save', { ...body(), id: row.id })).status, 404);                              // ql2 không sửa được feedback chi nhánh 1
  assert.equal((await ql1.post('/api/cfb-admin/save', { ...body({ kind: 'Khen' }), id: row.id, thanked: true })).status, 200);
  assert.equal((await ql1.post('/api/cfb-admin/save', body({ date: '2020-01-01', content: 'Feedback cũ nhập tay' }))).status, 200);   // quản lý ghi được ngày cũ
  assert.equal((await ql2.post(`/api/cfb-admin/${row.id}/delete`)).status, 200);                                             // xóa nhầm chi nhánh: không có dòng nào bị xóa
  assert.ok((await seen(ql1)).some(f => f.id === row.id));
  // nhập từ sheet: chuẩn hóa dấu/hoa thường, bỏ trùng, báo dòng sai
  const rows = [{ date: '2026-10-20', kind: 'chê', category: 'đồ ăn', content: 'Ra món lâu', solution: 'Bổ sung nhân sự', thanked: true }, { date: '2026-10-20', kind: 'Khen', category: 'Nhân viên', content: 'Nhân viên nhiệt tình' }, { date: '2026-10-20', kind: 'Khen', category: 'Hmm', content: 'sai phân loại' }];
  assert.deepEqual((await ql1.post('/api/cfb-admin/import', { rows })).data, { imported: 2, duplicate: 0, invalid: 1 });
  assert.deepEqual((await ql1.post('/api/cfb-admin/import', { rows })).data, { imported: 0, duplicate: 2, invalid: 1 });
  const imp = (await ql1.get('/api/cfb-admin?from=2026-10-20&to=2026-10-20')).data.list.find(f => f.content === 'Ra món lâu'); assert.equal(imp.kind, 'Chê'); assert.equal(imp.category, 'Đồ ăn'); assert.equal(imp.thanked, true);
  // Hương làm 2 chi nhánh nên ghi được ở cả hai
  assert.equal((await huong.post('/api/cfb', body({ branch_id: 2, content: 'Huong ghi o chi nhanh 2' }))).status, 200);
  assert.ok((await seen(ql2)).some(f => f.content === 'Huong ghi o chi nhanh 2'));
  close();
});

test('đăng nhập bằng số điện thoại hoặc tên đăng nhập; số điện thoại không trùng', async () => {
  const { client, pg, close } = await boot(), ql1 = await client('admin', 'ql1'), web = await client('staff');
  assert.equal((await web.login('0901000003')).status, 200);                                      // Lan, bằng số điện thoại
  assert.equal((await (await client('staff')).login('+84 901 000 003')).status, 200);             // +84 và dấu cách vẫn nhận ra
  assert.equal((await (await client('staff')).login('lan')).status, 200);                         // tên đăng nhập vẫn dùng được
  assert.equal((await (await client('staff')).login('0901000003', 'sai-mat-khau')).status, 401);
  assert.equal((await (await client('staff')).login('0999999999')).status, 401);
  const mk = (o = {}) => ({ name: 'Bạn Mới', position_id: 1, pay_type: 'ca', rate: 150000, password: 'abcdef', ...o });
  const pos = (await ql1.get('/api/positions')).data.find(p => p.name === 'Phục vụ').id;
  // để trống tên đăng nhập thì dùng số điện thoại
  assert.equal((await ql1.post('/api/users', mk({ position_id: pos, phone: '0912 345 678' }))).status, 200);
  const nv = await client('staff'); assert.equal((await nv.login('0912345678', 'abcdef')).status, 200); assert.equal((await (await client('staff')).login('0912 345 678', 'abcdef')).status, 200);
  assert.equal((await ql1.get('/api/users')).data.find(u => u.username === '0912345678').phone, '0912345678');
  assert.equal((await ql1.post('/api/users', mk({ position_id: pos, phone: '0912345678', username: 'khac' }))).status, 409);          // trùng số điện thoại
  assert.equal((await ql1.post('/api/users', mk({ position_id: pos, phone: '0123' }))).status, 400);                                  // số không hợp lệ
  assert.equal((await ql1.post('/api/users', mk({ position_id: pos }))).status, 400);                                                 // không có cả hai
  assert.equal((await ql1.post('/api/users', mk({ position_id: pos, username: '0901000003' }))).status, 409);                         // tên đăng nhập trùng SĐT của Lan
  assert.equal((await ql1.post('/api/users', mk({ position_id: pos, username: 'banmoi2', phone: '0901000005' }))).status, 409);       // SĐT của Hương
  const lan = await id(ql1, 'lan');
  assert.equal((await ql1.post('/api/users', mk({ id: lan, name: 'Nguyễn Thị Lan', position_id: pos, phone: '0912345678', active: true }))).status, 409);   // sửa SĐT thành số đã có
  assert.equal((await ql1.post('/api/users', mk({ id: lan, name: 'Nguyễn Thị Lan', position_id: pos, phone: '090 100 0003', active: true }))).status, 200); // giữ nguyên số của mình
  // tự đăng ký bằng mã nhóm: chỉ cần số điện thoại
  const code = (await ql1.get('/api/auth/me')).data.shop.join_code, anon = await client('staff');
  assert.equal((await anon.post('/api/auth/join', { code, name: 'Khách Mới', phone: '0933000111', password: 'abcdef' })).status, 200);
  assert.equal((await anon.post('/api/auth/join', { code, name: 'Khách Hai', phone: '0933000111', password: 'abcdef' })).status, 409);
  assert.equal((await anon.post('/api/auth/join', { code, name: 'Không SĐT', password: 'abcdef' })).status, 400);
  assert.equal((await (await client('staff')).login('0933000111', 'abcdef')).status, 403);                  // đang chờ duyệt
  // dữ liệu cũ bị trùng số: báo rõ chứ không đoán
  await pg.query("update nv_users set phone = '0902222222' where username in ('minh', 'thao')");
  assert.equal((await (await client('staff')).login('0902222222')).status, 409);
  assert.equal((await (await client('staff')).login('minh')).status, 200);
  close();
});

test('chức vụ Leader: nhân viên giữ chức vụ này có Đánh giá nhân sự trên web nhân viên, không có gì khác', async () => {
  const { client, close } = await boot(), ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2'), d = today();
  const thao = await client('staff', 'thao'), duc = await client('staff', 'duc'), lan = await client('staff', 'lan');   // Thảo: Leader Q1; Đức: Trưởng ca Q3; Lan: Phục vụ Q1
  // mọi chi nhánh có sẵn Leader, Trưởng ca; không xóa được
  const posList = (await ql1.get('/api/positions')).data, leaderPos = posList.find(p => p.name === 'Leader'), tcPos = posList.find(p => p.name === 'Trưởng ca');
  assert.ok(leaderPos && tcPos && leaderPos.kind === 'leader' && tcPos.kind === 'truongca');
  assert.equal((await ql1.post(`/api/positions/${leaderPos.id}/delete`)).status, 400);
  // web biết ai là Leader (để hiện menu)
  assert.deepEqual((await thao.get('/api/auth/me')).data.shop.lead.map(b => b.id), [1]);
  for (const c of [duc, lan]) assert.deepEqual((await c.get('/api/auth/me')).data.shop.lead, []);
  // Leader: đánh giá nhân sự, kể cả chính mình
  const day = (await thao.get('/api/eval/day?date=' + d)); assert.equal(day.status, 200);
  const crit = day.data.criteria, thaoId = await id(ql1, 'thao'), scores = Object.fromEntries(crit.map(k => [k.id, 75]));
  assert.equal((await thao.post('/api/eval/save', { date: d, items: [{ user_id: thaoId, scores }, { user_id: await id(ql1, 'lan'), scores }] })).data.saved, 2);
  assert.equal((await thao.get(`/api/eval/summary?from=${d}&to=${d}`)).data.list.length, 2);
  assert.equal((await thao.get(`/api/eval/list?user_id=${thaoId}&from=${d}&to=${d}`)).data.length, 1);
  assert.equal((await thao.get('/api/positions')).status, 200);
  assert.equal((await thao.post('/api/eval/save', { date: d, items: [{ user_id: await id(await client('admin', 'ql2'), 'ngoc'), scores }] })).status, 404);   // nhân viên chi nhánh khác
  // Leader không có quyền quản lý nào khác: tiêu chí, nhập Excel, xếp ca, lương, nhân viên, duyệt, ứng lương, chấm bù, cài đặt
  const blocked = [['GET', '/api/eval/criteria'], ['POST', '/api/eval/criteria', { criteria: [] }], ['POST', '/api/eval/import', { rows: [] }], ['GET', '/api/users'], ['POST', '/api/users', { name: 'x' }], ['GET', '/api/luong?month=' + d.slice(0, 7)],
    ['GET', '/api/dashboard'], ['GET', '/api/settings'], ['GET', '/api/requests?all=1'], ['GET', '/api/bangcong?month=' + d.slice(0, 7)], ['GET', `/api/roster?all=1&from=${d}&to=${d}`], ['GET', '/api/cfb-admin?from=' + d + '&to=' + d], ['POST', '/api/positions', { name: 'Tự phong' }]];
  for (const [m, p, b] of blocked) assert.equal((await thao.raw(m, p, b)).status, 403, `${m} ${p}`);
  // Trưởng ca và nhân viên thường: không có quyền gì thêm
  for (const c of [duc, lan]) for (const [m, p, b] of [['GET', '/api/eval/day?date=' + d], ['POST', '/api/eval/save', { date: d, items: [] }], ['GET', `/api/eval/summary?from=${d}&to=${d}`], ['GET', '/api/positions']]) assert.equal((await c.raw(m, p, b)).status, 403, `${m} ${p}`);
  // quản lý đổi chức vụ: Lan lên Leader thì có quyền, bỏ chức vụ thì mất
  const lanId = await id(ql1, 'lan'), setPos = p => ql1.post('/api/users', { id: lanId, name: 'Nguyễn Thị Lan', phone: '0901000003', position_id: p, pay_type: 'ca', rate: 150000, active: true });
  assert.equal((await setPos(leaderPos.id)).status, 200); assert.equal((await lan.get('/api/eval/day?date=' + d)).status, 200);
  assert.equal((await setPos(tcPos.id)).status, 200); assert.equal((await lan.get('/api/eval/day?date=' + d)).status, 403);
  close();
});

test('đánh giá nhân sự: trùng user_id trong cùng batch /api/eval/save không lỗi PG 21000 và giữ thứ tự last-write-wins', async () => {
  const { client, close } = await boot();
  try {
    const ql1 = await client('admin', 'ql1'), d = today(), lid = await id(ql1, 'lan');
    const crit = (await ql1.get('/api/eval/criteria')).data;
    const s50 = Object.fromEntries(crit.map(k => [k.id, 50]));
    const s100 = Object.fromEntries(crit.map(k => [k.id, 100]));
    // 1. Gửi trùng user_id với 2 bộ điểm -> không lỗi 21000, bản sau thắng (100)
    let r = await ql1.post('/api/eval/save', { date: d, items: [{ user_id: lid, scores: s50 }, { user_id: lid, scores: s100 }] });
    assert.equal(r.status, 200); assert.equal(r.data.saved, 1);
    assert.equal((await ql1.get('/api/eval/day?date=' + d)).data.rows.find(x => x.user_id === lid).eval.total, 100);
    // 2. Chấm rồi xóa trong cùng mảng -> phải bị xóa (không bị upsert ghi đè lại)
    r = await ql1.post('/api/eval/save', { date: d, items: [{ user_id: lid, scores: s50 }, { user_id: lid, remove: true }] });
    assert.equal(r.status, 200); assert.equal(r.data.saved, 0);
    assert.equal((await ql1.get('/api/eval/day?date=' + d)).data.rows.find(x => x.user_id === lid)?.eval ?? null, null);
    // 3. Xóa rồi chấm lại trong cùng mảng -> lưu điểm mới (50)
    r = await ql1.post('/api/eval/save', { date: d, items: [{ user_id: lid, remove: true }, { user_id: lid, scores: s50 }] });
    assert.equal(r.status, 200); assert.equal(r.data.saved, 1);
    assert.equal((await ql1.get('/api/eval/day?date=' + d)).data.rows.find(x => x.user_id === lid).eval.total, 50);
  } finally { close(); }
});

test('copy-week: chặn trùng giờ với ca qua đêm ở chi nhánh khác vắt từ hôm trước (to-1) hoặc sang hôm sau (to+7)', async () => {
  const { client, close } = await boot();
  try {
    const ql1 = await client('admin', 'ql1'), ql2 = await client('admin', 'ql2');
    const hid = await id(ql1, 'huong');
    // Tạo ca sáng sớm (04:00-08:00) và ca qua đêm (22:00-06:00) ở cả 2 chi nhánh
    const sh1Early = (await ql1.post('/api/shifts', { name: 'Sáng sớm Q1', start: '04:00', end: '08:00', pay: 150000 })).data;
    const sh1Night = (await ql1.post('/api/shifts', { name: 'Đêm Q1', start: '22:00', end: '06:00', pay: 200000 })).data;
    const sh2Night = (await ql2.post('/api/shifts', { name: 'Đêm Q3', start: '22:00', end: '06:00', pay: 200000 })).data;
    const sh2Early = (await ql2.post('/api/shifts', { name: 'Sáng sớm Q3', start: '04:00', end: '08:00', pay: 150000 })).data;
    const sh1Ok = (await ql1.get('/api/shifts')).data.find(s => s.name === 'Ca sáng');

    const dayOff = n => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
    const from = dayOff(14), fromMid = dayOff(16), fromEnd = dayOff(20);
    const to = dayOff(28), toPrev = dayOff(27), toMid = dayOff(30), toEnd = dayOff(34), toNext = dayOff(35);

    // Nguồn ở Q1: ngày đầu (from) làm sáng sớm, giữa tuần (fromMid) làm ca sáng bình thường, ngày cuối (fromEnd) làm ca đêm
    assert.equal((await ql1.post('/api/roster/set', { user_id: hid, date: from, shift_ids: [sh1Early.id] })).status, 200);
    assert.equal((await ql1.post('/api/roster/set', { user_id: hid, date: fromMid, shift_ids: [sh1Ok.id] })).status, 200);
    assert.equal((await ql1.post('/api/roster/set', { user_id: hid, date: fromEnd, shift_ids: [sh1Night.id] })).status, 200);

    // Tuần đích ở Q3:
    // - toPrev (to - 1) làm ca đêm 22:00–06:00 (vắt sang 06:00 sáng ngày to -> trùng Sáng sớm Q1 04:00–08:00 ngày to)
    // - toNext (toEnd + 1) làm sáng sớm 04:00–08:00 (trùng Đêm Q1 22:00–06:00 ngày toEnd)
    assert.equal((await ql2.post('/api/roster/set', { user_id: hid, date: toPrev, shift_ids: [sh2Night.id] })).status, 200);
    assert.equal((await ql2.post('/api/roster/set', { user_id: hid, date: toNext, shift_ids: [sh2Early.id] })).status, 200);

    const cp = await ql1.post('/api/roster/copy-week', { from, to });
    assert.equal(cp.status, 200);
    assert.equal(cp.data.copied, 1, 'chỉ ca giữa tuần không trùng mới được copy');
    assert.equal(cp.data.skipped, 2, 'cả 2 ca trùng qua đêm (to-1 và toEnd+1) phải bị bỏ qua');
    const dst = (await ql1.get(`/api/roster?all=1&from=${to}&to=${toEnd}`)).data.filter(r => r.user_id === hid);
    assert.deepEqual(dst.map(r => `${r.date}|${r.shift_id}`), [`${toMid}|${sh1Ok.id}`]);
  } finally { close(); }
});

test('lockBranch: luôn tính số liệu sống mới nhất thay vì đóng băng lại snapshot cũ trong nv_payslips', async () => {
  const { client, pg, close } = await boot();
  try {
    const ql1 = await client('admin', 'ql1'), mo = today().slice(0, 7), hid = await id(ql1, 'huong');
    // Chèn sẵn 1 snapshot cũ/lệch vào nv_payslips (mô phỏng gọi lock lại hoặc snapshot còn sót)
    const stale = JSON.stringify({ branch_id: 1, branch_name: 'OLD', position: 'OLD', pay_type: 'ca', rate: 1, days: 0, hours: 0, late_count: 0, late_min: 0, early_min: 0, base: 111, plus: 0, minus: 0, late_fine: 0, subtotal: 111, adjustments: [], locked: true, locked_at: '2020-01-01T00:00:00Z' });
    await pg.query('insert into nv_payslips (user_id, branch_id, month, data, locked_at) values ($1, 1, $2, $3, $4)', [hid, mo, stale, '2020-01-01T00:00:00Z']);
    // Thưởng mới 77.000đ trên bảng sống rồi chốt lương
    assert.equal((await ql1.post('/api/luong/adjust', { user_id: hid, month: mo, kind: 'thuong', amount: 77000 })).status, 200);
    assert.equal((await ql1.post('/api/luong/lock', { month: mo })).status, 200);
    const snapRow = (await pg.query('select data from nv_payslips where user_id = $1 and branch_id = 1 and month = $2', [hid, mo])).rows[0];
    const parsed = JSON.parse(snapRow.data);
    assert.equal(parsed.plus, 77000, 'snapshot sau khi chốt phải phản ánh số liệu sống mới nhất');
    assert.notEqual(parsed.subtotal, 111);
    assert.equal(parsed.locked, false, 'JSON data lưu trong nv_payslips không nhúng locked: true');
    assert.equal(parsed.locked_at, undefined, 'JSON data lưu trong nv_payslips không nhúng locked_at');
  } finally { close(); }
});

test('quên ra ca sau 90p tự đóng theo giờ +90p có ghi chú; chặn chấm sớm hơn early_limit; chống bấm đúp song song; chấm thay lưu rõ người thao tác', async () => {
  const { client, close } = await boot();
  try {
    fake = new Date('2026-12-27T10:20:00Z'); // 17:20 giờ VN ngày 27/12 (sớm hơn Ca B 18:00 tận 40p, vượt early_limit=15p)
    const ql1 = await client('admin', 'ql1');
    const pos = (await ql1.get('/api/positions')).data[0].id;
    const u = (await ql1.post('/api/users', { name: 'NV Test Clock', username: 'nvclock', password: 'abcdef', position_id: pos, pay_type: 'gio', rate: 25000, active: true })).data;
    const sh = (await ql1.post('/api/shifts', { name: 'Ca B test', start: '18:00', end: '23:00', pay: 0 })).data;
    await ql1.post('/api/roster/set', { user_id: u.id, date: '2026-12-27', shift_ids: [sh.id] });
    await ql1.post('/api/roster/set', { user_id: u.id, date: '2026-12-28', shift_ids: [sh.id] });
    const st = await client('staff'); assert.equal((await st.login('nvclock', 'abcdef')).status, 200);

    // 0. Nhân viên lương giờ đã có ca xếp, đến sớm hơn early_limit -> báo "Chưa đến giờ vào ca" thay vì đẩy sang Ngoài ca
    const tooEarly = await st.post('/api/clock', {});
    assert.equal(tooEarly.status, 400);
    assert.match(tooEarly.data.error, /Chưa đến giờ vào ca/);

    // 1. Đúng giờ vào ca (18:00 VN): gửi đúp song song 2 request /api/clock cùng lúc -> chỉ 1 thành công, 1 bị chặn 429
    fake = new Date('2026-12-27T11:00:00Z'); // 18:00 giờ VN ngày 27/12
    const [r1, r2] = await Promise.all([st.post('/api/clock', {}), st.post('/api/clock', {})]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 429]);

    // 2. Trong vòng 90p sau 23:00 (00:20 sáng 28/12) -> vẫn đang làm
    fake = new Date('2026-12-27T17:20:00Z'); // 00:20 VN 28/12
    assert.ok((await st.get('/api/today')).data.open, 'chưa quá 90p thì ca vẫn mở');

    // 3. Quá 90p sau 23:00 (00:35 sáng 28/12) -> /api/dashboard tự đóng ca với giờ ra đúng bằng 23:00 + 90p (00:30 VN), forgot = 1 và ghi chú tự đóng
    fake = new Date('2026-12-27T17:35:00Z'); // 00:35 VN 28/12
    const dash = (await ql1.get('/api/dashboard?days=7')).data;
    assert.ok(!dash.working.some(w => w.user_id === u.id), 'dashboard phải loại ca quá hạn 90p khỏi danh sách đang làm');
    const bc1 = (await ql1.get('/api/bangcong?month=2026-12')).data.checkins.filter(c => c.user_id === u.id);
    assert.equal(bc1.length, 1);
    assert.equal(bc1[0].forgot, 1);
    assert.equal(bc1[0].out_at, '2026-12-27T17:30:00.000Z', 'giờ tự đóng phải đúng bằng 90p sau kết thúc ca (00:30 VN)');
    assert.match(bc1[0].note, /Hệ thống tự đóng do quên chấm ra quá 90p/);

    // 4. Chiều 28/12 (18:00 VN): nhân viên bấm chấm công -> phải chấm VÀO ca mới 28/12 (không chấm ra ca cũ)
    fake = new Date('2026-12-28T11:00:00Z');
    const in28 = await st.post('/api/clock', {});
    assert.equal(in28.status, 200); assert.equal(in28.data.action, 'in');

    // 5. Quản lý bấm chấm ra thay lúc 22:00 VN -> lưu by_user_id, by_name và ghi chú Chấm ra thay
    fake = new Date('2026-12-28T15:00:00Z');
    const proxyOut = await ql1.post('/api/chamthay', { user_id: u.id });
    assert.equal(proxyOut.status, 200); assert.equal(proxyOut.data.action, 'out');
    const bc2 = (await ql1.get('/api/bangcong?month=2026-12')).data.checkins.find(c => c.id === in28.data.id);
    assert.ok(bc2.by_user_id > 0);
    assert.ok(bc2.by_name, 'bangcong phải trả về by_name của người chấm thay');
    assert.match(bc2.note, /Chấm ra thay/);

    // 6. Quản lý bấm chấm vào thay ngày 29/12 (Ngoài ca) -> lưu by_user_id và ghi chú Chấm vào thay; đang làm thì forgot = 0
    fake = new Date('2026-12-29T11:00:00Z');
    const proxyIn = await ql1.post('/api/chamthay', { user_id: u.id });
    assert.equal(proxyIn.status, 200); assert.equal(proxyIn.data.action, 'in');
    const bc3 = (await ql1.get('/api/bangcong?month=2026-12')).data.checkins.find(c => c.id === proxyIn.data.id);
    assert.ok(bc3.by_user_id > 0); assert.match(bc3.note, /Chấm vào thay/);
    assert.equal(bc3.forgot, 0, 'ca đang làm trong bảng công phải có forgot = 0');

    // 7. Quá hạn mở ca (16h cho Ngoài ca) mà chưa mở dashboard/today -> gọi thẳng /api/bangcong tự đóng với out_at = in_at + 16h, forgot = 1 và giữ nguyên ghi chú Chấm vào thay
    fake = new Date('2026-12-30T11:00:00Z');
    const bc4 = (await ql1.get('/api/bangcong?month=2026-12')).data.checkins.find(c => c.id === proxyIn.data.id);
    assert.equal(bc4.forgot, 1, 'gọi thẳng bangcong sau quá hạn phải tự chốt forgot = 1');
    assert.equal(bc4.out_at, '2026-12-30T03:00:00.000Z', 'Ngoài ca quá 16h phải tự đóng đúng tại in_at + 16h');
    assert.match(bc4.note, /Chấm vào thay.*Hệ thống tự đóng do quên chấm ra quá 16h/);
  } finally { fake = null; close(); }
});
