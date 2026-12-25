import test from 'node:test';
import assert from 'node:assert/strict';
import { dateStr } from '../src/cloud/app.js';
import { createCloudApp } from './cloud-env.js';

// Bản cloud (Postgres) của test/leader.test.js: cùng kịch bản, cùng kết quả.
const SECRET = 'test-secret';
async function boot() {
  const { servers, db } = await createCloudApp({ syncSecret: SECRET });
  await Promise.all(Object.values(servers).map(s => new Promise(r => s.listen(0, r))));
  const client = async (site, username, password = 'demo1234') => {
    const base = `http://localhost:${servers[site].address().port}`; let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
      const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    const c = { get: p => call('GET', p), post: (p, b) => call('POST', p, b || {}), raw: call };
    if (username) assert.equal((await call('POST', '/api/auth/login', { username, password })).status, 200);
    return c;
  };
  return { client, close: () => { for (const s of Object.values(servers)) { s.closeAllConnections(); s.close(); } db.close(); } };
}

const row0 = (r, id) => r.user_id === id;
test('vai Leader của QL Nhân Sự: không lương, không xếp ca, không bảng công; chỉ xem và đánh giá, được thêm và bỏ người trong ngày hôm đó', async () => {
  const { client, close } = await boot(), web = await client('admin'), admin = await client('admin', 'admin'), ql1 = await client('admin', 'ql1');
  const sync = (account, secret = SECRET) => web.raw('POST', '/internal/sync', { branches: [], account }, { 'x-sync-secret': secret });
  assert.equal((await sync({ username: 'ld1', name: 'Leader Q1', password: 'abcdef', branch_id: null, role: 'leader' })).status, 400);                // Leader phải có chi nhánh
  assert.equal((await sync({ username: 'ld1', name: 'Leader Q1', password: 'abcdef', branch_id: 1, role: 'leader', link_username: 'khongco' })).status, 400); // tài khoản nhân viên không tồn tại
  assert.equal((await sync({ username: 'ld1', name: 'Leader Q1', password: 'abcdef', branch_id: 1, role: 'leader', link_username: 'thao' })).status, 200);
  const ld = await client('admin', 'ld1', 'abcdef'), d = dateStr(new Date());

  const me = (await ld.get('/api/auth/me')).data.user; assert.equal(me.level, 'leader');
  assert.deepEqual([...me.perms].sort(), ['danhgia', 'dashboard', 'xemca', 'xemnv']);
  // không lương, không xếp ca, không bảng công, không duyệt, không cài đặt, không chấm thay
  for (const p of [`/api/luong?month=${d.slice(0, 7)}`, `/api/bangcong?month=${d.slice(0, 7)}`, '/api/duyet', '/api/settings', `/api/roster?all=1&from=${d}&to=${d}`, '/api/avail/all']) assert.equal((await ld.get(p)).status, 403, p);
  assert.equal((await ld.post('/api/roster/set', { user_id: 1, date: d, shift_ids: [] })).status, 403);
  assert.equal((await ld.post('/api/chamthay', { user_id: 4 })).status, 403);
  assert.equal((await ld.post('/api/shifts', { name: 'x', start: '08:00', end: '09:00', pay: 1 })).status, 403);
  // xem nhân viên và ca nhưng không thấy tiền
  const users = (await ld.get('/api/users')).data; assert.ok(users.length >= 3);
  assert.ok(users.every(u => u.rate === 0 && u.pay_type === '' && !u.bank_acc && !u.profile));
  assert.ok((await ld.get('/api/shifts')).data.every(s => s.pay === 0));
  assert.ok((await ql1.get('/api/shifts')).data.some(s => s.pay > 0));                                                                              // quản lý thường vẫn thấy tiền công
  assert.equal((await ld.get('/api/dashboard?days=7')).data.cost, null);
  assert.notEqual((await ql1.get('/api/dashboard?days=7')).data.cost, null);
  // đánh giá: chỉ người có ca trong ngày + chính mình
  const day = (await ld.get('/api/eval/day?date=' + d)).data, crit = day.criteria, ids = day.rows.map(r => r.user_id);
  assert.ok(day.others.length > 0); assert.ok(crit.length > 0);                                                                   // người chưa có ca hôm nay nằm ở danh sách để thêm
  const thao = (await ql1.get('/api/users')).data.find(u => u.username === 'thao').id; assert.ok(ids.includes(thao));                                 // chính mình luôn có trong danh sách
  const scores = Object.fromEntries(crit.map(k => [k.id, 75]));
  assert.equal((await ld.post('/api/eval/save', { date: d, items: [{ user_id: thao, scores }] })).data.saved, 1);                                    // tự chấm bản thân
  const outsider = day.others[0].user_id;                                                                                                            // Leader thêm một người không có ca vào ngày hôm nay, rồi bỏ ra
  assert.equal((await ld.post('/api/eval/save', { date: d, items: [{ user_id: outsider, scores }] })).data.saved, 1);
  assert.ok((await ld.get('/api/eval/day?date=' + d)).data.rows.some(r => row0(r, outsider)));
  assert.equal((await ld.post('/api/eval/save', { date: d, items: [{ user_id: outsider, remove: true }] })).status, 200);
  assert.ok(!(await ld.get('/api/eval/day?date=' + d)).data.rows.some(r => row0(r, outsider)));
  assert.equal((await ld.post('/api/eval/criteria', { criteria: crit })).status, 403);                                                               // không sửa tiêu chí
  assert.equal((await ld.post('/api/eval/import', { rows: [] })).status, 403);                                                                       // không nhập Excel
  assert.equal((await ld.get(`/api/eval/summary?from=${d}&to=${d}`)).status, 200);
  assert.equal((await ld.get('/api/feedback')).status, 403);                                                                                         // góp ý của nhân viên vẫn chỉ admin chuỗi
  // đổi vai trở lại Quản lý thì có đủ quyền
  assert.equal((await sync({ username: 'ld1', name: 'Leader Q1', branch_id: 1, role: '' })).status, 200);
  const ld2 = await client('admin', 'ld1', 'abcdef'); assert.ok((await ld2.get('/api/auth/me')).data.user.perms.includes('luong'));
  close();
});
