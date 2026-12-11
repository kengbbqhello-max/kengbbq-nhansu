import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { seedDemo } from '../demo-data.js';

test('QL Nhân Sự /internal/summary: cần khóa, trả đúng định dạng chung, lọc được theo chi nhánh', async () => {
  const { servers, db } = createApp({ demo: true, seed: seedDemo, syncSecret: 'sec' });
  await Promise.all(Object.values(servers).map(s => new Promise(r => s.listen(0, r))));
  const base = `http://localhost:${servers.admin.address().port}`, get = (p, secret) => fetch(base + p, { headers: secret ? { 'X-Sync-Secret': secret } : {} });
  try {
    assert.equal((await get('/internal/summary')).status, 403);
    assert.equal((await get('/internal/summary', 'sai')).status, 403);
    const all = await (await get('/internal/summary?days=7', 'sec')).json();
    assert.equal(all.site, 'nhansu'); assert.ok(all.kpis.length >= 5 && all.charts.length >= 2 && all.tables.length >= 3);
    for (const c of all.charts) for (const s of c.series) assert.equal(s.data.length, c.labels.length);
    assert.equal(all.charts[0].labels.length, 7);
    assert.ok(!JSON.stringify(all).includes('bank_acc')); // không lộ số tài khoản
    const one = await (await get('/internal/summary?days=7&branch=1', 'sec')).json();
    assert.equal(one.tables.at(-1).rows.length, 1);
    assert.equal((await get('/internal/summary?days=abc&branch=1%20or%201%3D1', 'sec')).status, 200); // đầu vào lạ bị ép về số
  } finally { for (const s of Object.values(servers)) { s.closeAllConnections(); s.close(); } db.close(); }
});
