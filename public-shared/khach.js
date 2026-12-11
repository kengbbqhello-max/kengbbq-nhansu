// QL Nhân Sự: "Feedback khách hàng" (xem, sửa, xuất, nhập từ Google Sheet) và "Thống kê khách" (doanh thu, lượt bàn, số khách theo ngày).
import { $, $$, api, post, esc, vnd, num, dmy, dmyFull, today, addDays, addMonth, toast, safe, modal, confirmBox, download, XLSX_T, ic, gi, ctx } from '/core.js';
import { buildXlsx } from '/xlsx-lite.js';

const sheetOf = (name, cols, rows) => ({ name, columns: cols.map(([label, type]) => ({ label, type })), header: cols.map(c => c[0]), rows });
const KIND_BADGE = { 'Khen': 'badge ok', 'Chê': 'badge bad', 'Đóng góp': 'badge accent' };
const fmt = v => v == null ? '—' : Number(v).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
const money = v => v == null ? '—' : Number(v).toLocaleString('vi-VN');
const plain = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();

// ---------- khoảng thời gian dùng chung ----------
let range = 'thang', rFrom = '', rTo = '';
const rangeOf = () => {
  const t = today(), mo = t.slice(0, 7);
  if (range === 'thang') return [mo + '-01', t];
  if (range === 'truoc') return [addMonth(mo, -1) + '-01', addDays(mo + '-01', -1)];
  if (range === '30') return [addDays(t, -29), t];
  return [rFrom || addDays(t, -29), rTo || t];
};
const rangeBar = (from, to, redraw, box) => {
  const html = `<select id="rg" style="width:auto">${[['thang', 'Tháng này'], ['truoc', 'Tháng trước'], ['30', '30 ngày qua'], ['tuy', 'Tùy chọn']].map(([k, l]) => `<option value="${k}" ${range === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${range === 'tuy' ? `<input type="date" id="f1" value="${from}" style="width:auto"><input type="date" id="f2" value="${to}" style="width:auto" max="${today()}">` : `<span class="muted">${dmyFull(from)} – ${dmyFull(to)}</span>`}`;
  const bind = () => {
    $('#rg', box).onchange = e => { range = e.target.value; redraw(); };
    $('#f1', box)?.addEventListener('change', e => { rFrom = e.target.value; redraw(); }); $('#f2', box)?.addEventListener('change', e => { rTo = e.target.value; redraw(); });
  };
  return { html, bind };
};

// ---------- đọc file Excel đã tải từ Google Sheets ----------
const loadXlsx = () => window.XLSX ? Promise.resolve() : new Promise((ok, fail) => { const s = document.createElement('script'); s.src = '/vendor/xlsx.mini.min.js'; s.onload = ok; s.onerror = () => fail(new Error('Không tải được bộ đọc Excel')); document.head.append(s); });
// "20/10/2026", "20/10" (thiếu năm thì lấy năm nay, nếu ra ngày chưa tới thì lùi một năm), hoặc "2026-10-20"
function toIso(v) {
  const s = String(v ?? '').trim(); if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{4}))?$/); if (!m) return null;
  const pad = n => String(n).padStart(2, '0'); let y = m[3] || today().slice(0, 4), iso = `${y}-${pad(m[2])}-${pad(m[1])}`;
  if (!m[3] && iso > today()) iso = `${y - 1}-${pad(m[2])}-${pad(m[1])}`;
  return iso;
}
async function pickFile(box, hint, onSheet) {
  box.innerHTML = `<div class="card"><h2>${gi('upload')} Nhập dữ liệu cũ từ file Excel</h2>${hint}<p><input type="file" id="fl" accept=".xlsx,.xls,.csv"></p><p id="shw" hidden><label>Chọn sheet</label><select id="sh"></select></p><div id="prev"></div></div>`;
  $('#fl', box).onchange = safe(async e => {
    const f = e.target.files[0]; if (!f) return; await loadXlsx(); const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' }), sel = $('#sh', box);
    sel.innerHTML = wb.SheetNames.map(n => `<option>${esc(n)}</option>`).join(''); $('#shw', box).hidden = wb.SheetNames.length < 2;
    const go = () => onSheet(XLSX.utils.sheet_to_json(wb.Sheets[sel.value], { header: 1, raw: false, defval: '' }), $('#prev', box));
    sel.onchange = go; go();
  });
}
const STEPS = name => `<ol class="steps"><li>Mở Google Sheets, vào <b>Tệp → Tải xuống → Microsoft Excel (.xlsx)</b>.</li><li>Chọn file vừa tải ở dưới. App đọc sheet <b>${name}</b>.</li><li>Kiểm tra bản xem trước rồi bấm Nhập. Nhập lại nhiều lần không bị nhân đôi dòng.</li></ol>`;

// =====================================================================================
// Feedback khách hàng
// =====================================================================================
let fbTab = 'ds', fbKind = '', fbCat = '';
export async function feedbackKhach(el) {
  el.innerHTML = `<div class="page-head"><h1>Feedback khách hàng</h1><div class="tabs">${[['ds', 'Danh sách'], ['nhap', 'Nhập từ Excel']].map(([k, l]) => `<button data-t="${k}" class="${fbTab === k ? 'on' : ''}">${l}</button>`).join('')}</div></div><div id="body"></div>`;
  $$('[data-t]', el).forEach(b => b.onclick = () => { fbTab = b.dataset.t; feedbackKhach(el); });
  await (fbTab === 'ds' ? fbList : fbImport)($('#body', el), () => feedbackKhach(el));
}

function fbForm(f, kinds, cats, done) {
  const d = modal(`<h2>${gi('bell')} ${f.id ? 'Sửa feedback' : 'Thêm feedback'}</h2><form id="f"><p><label>Ngày</label><input id="d" type="date" max="${today()}" value="${f.date}" required></p>
    <p><label>Loại đánh giá</label><span class="tabs" id="k">${kinds.map(k => `<button type="button" data-k="${k}" class="${f.kind === k ? 'on' : ''}">${k}</button>`).join('')}</span></p>
    <p><label>Phân loại vấn đề</label><select id="c">${cats.map(c => `<option ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></p>
    <p><label>Feedback của khách</label><textarea id="t" rows="3" maxlength="1000" required>${esc(f.content)}</textarea></p>
    <p><label>Phương án xử lý</label><textarea id="s" rows="2" maxlength="1000">${esc(f.solution)}</textarea></p>
    <p><label class="check"><input type="checkbox" id="th" ${f.thanked ? 'checked' : ''}> Đã cảm ơn khách</label></p>
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  $$('#k button', d).forEach(b => b.onclick = () => $$('#k button', d).forEach(x => x.classList.toggle('on', x === b)));
  $('#f', d).onsubmit = safe(async e => {
    e.preventDefault(); const kind = $('#k .on', d)?.dataset.k; if (!kind) return toast('Chọn Khen, Chê hoặc Đóng góp');
    await post('/api/cfb-admin/save', { id: f.id || 0, date: $('#d', d).value, kind, category: $('#c', d).value, content: $('#t', d).value, solution: $('#s', d).value, thanked: $('#th', d).checked });
    d.close(); toast('Đã lưu'); done();
  });
}

async function fbList(box, redraw) {
  const [from, to] = rangeOf(), r = await api(`/api/cfb-admin?from=${from}&to=${to}`);
  const list = r.list.filter(f => (!fbKind || f.kind === fbKind) && (!fbCat || f.category === fbCat));
  const cnt = k => r.list.filter(f => f.kind === k).length, bar = rangeBar(from, to, redraw, box);
  const byCat = r.cats.map(c => ({ c, n: r.list.filter(f => f.kind === 'Chê' && f.category === c).length })).filter(x => x.n).sort((a, b) => b.n - a.n);
  box.innerHTML = `<div class="card ev-bar">${bar.html}
      <select id="fk" style="width:auto"><option value="">Mọi loại</option>${r.kinds.map(k => `<option ${fbKind === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
      <select id="fc" style="width:auto"><option value="">Mọi phân loại</option>${r.cats.map(c => `<option ${fbCat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <span style="margin-left:auto;display:flex;gap:8px"><button class="sm" id="xl">${ic('upload')} Xuất Excel</button><button class="primary sm" id="add">${ic('plus')} Thêm</button></span></div>
    <div class="kpis"><div class="tile"><div class="muted">Khen</div><div class="big">${cnt('Khen')}</div></div><div class="tile"><div class="muted">Chê</div><div class="big">${cnt('Chê')}</div></div><div class="tile"><div class="muted">Đóng góp</div><div class="big">${cnt('Đóng góp')}</div></div>
      <div class="tile"><div class="muted">Chưa cảm ơn / chưa có phương án</div><div class="big">${r.list.filter(f => !f.thanked).length} / ${r.list.filter(f => !f.solution && f.kind !== 'Khen').length}</div></div></div>
    ${byCat.length ? `<p class="muted">Nhóm bị chê nhiều nhất: ${byCat.map(x => `<b>${esc(x.c)}</b> (${x.n})`).join(', ')}</p>` : ''}
    <div class="card"><div class="table-wrap"><table class="ev-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Phân loại</th><th>Feedback của khách</th><th>Phương án</th><th>Cảm ơn</th><th>Ghi bởi</th><th></th></tr></thead>
      <tbody>${list.map(f => `<tr><td>${dmy(f.date)}</td><td><span class="${KIND_BADGE[f.kind]}">${f.kind}</span></td><td>${esc(f.category)}</td><td style="min-width:220px;white-space:pre-wrap">${esc(f.content)}</td><td style="min-width:160px;white-space:pre-wrap">${esc(f.solution)}</td><td>${f.thanked ? '✓' : ''}</td><td>${esc(f.author)}</td>
        <td><button class="sm" data-e="${f.id}">Sửa</button> <button class="sm danger" data-x="${f.id}" aria-label="Xóa">${ic('trash')}</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Chưa có feedback nào trong khoảng này.</td></tr>'}</tbody></table></div></div>`;
  bar.bind();
  $('#fk', box).onchange = e => { fbKind = e.target.value; redraw(); }; $('#fc', box).onchange = e => { fbCat = e.target.value; redraw(); };
  $('#add', box).onclick = () => fbForm({ date: today(), kind: '', category: r.cats[0], content: '', solution: '', thanked: false }, r.kinds, r.cats, redraw);
  $$('[data-e]', box).forEach(b => b.onclick = () => fbForm(list.find(f => f.id === Number(b.dataset.e)), r.kinds, r.cats, redraw));
  $$('[data-x]', box).forEach(b => b.onclick = safe(async () => { if (!await confirmBox('Xóa feedback này?')) return; await post(`/api/cfb-admin/${b.dataset.x}/delete`); toast('Đã xóa'); redraw(); }));
  $('#xl', box).onclick = () => download(new Blob([buildXlsx([sheetOf('Feedback_khach_hang', [['Ngày', 'text'], ['Loại đánh giá', 'text'], ['Phân loại vấn đề', 'text'], ['Feedback của khách', 'text'], ['Phương án', 'text'], ['Đã cảm ơn', 'text'], ['Ghi bởi', 'text']],
    list.map(f => [dmyFull(f.date), f.kind, f.category, f.content, f.solution, f.thanked ? 'Có' : 'Chưa', f.author]))])], { type: XLSX_T }), `keng-nv_feedback-khach_${from}_${to}.xlsx`);
}

// Sheet "Feedback daily": A ngày (có thể để trống = cùng ngày dòng trên), B loại, C phân loại, D feedback, E phương án, F đã cảm ơn.
function parseFeedback(rows) {
  const out = []; let day = '', last = '', group = 0;
  for (const r of rows) {
    const d = toIso(r[0]); if (d) { day = d; group++; } // các dòng để trống ngày thuộc cùng nhóm với dòng ghi ngày ở trên, sửa ngày một dòng thì cả nhóm đổi theo
    const kind = ['Khen', 'Chê', 'Đóng góp'].find(k => plain(k) === plain(r[1])), content = String(r[3] ?? '').trim();
    if (!kind || !content) continue; // dòng tiêu đề, dòng trống
    const flag = !day ? 'Thiếu ngày' : last && day < addDays(last, -5) ? 'Ngày nhảy lùi, kiểm tra lại' : '';
    out.push({ date: day, kind, category: String(r[2] ?? '').trim(), content, solution: String(r[4] ?? '').trim(), thanked: /^(true|x|có|co|1)$/i.test(String(r[5]).trim()), flag: d || !day ? flag : '', group }); if (day) last = day;
  }
  return out;
}
async function fbImport(box) {
  await pickFile(box, STEPS('Feedback daily') + '<p class="muted">Dòng nào thiếu ngày hoặc ngày bị nhảy lùi (ví dụ gõ 02/10 thay vì 02/11) sẽ có ô chọn ngày để bạn sửa trước khi nhập.</p>', (rows, prev) => {
    const parsed = parseFeedback(rows);
    const draw = () => {
      prev.innerHTML = parsed.length ? `<p><b>${parsed.length}</b> dòng feedback · ${parsed.filter(p => p.flag && !p.fixed).length} dòng cần kiểm tra ngày</p>
        <div class="table-wrap"><table class="ev-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Phân loại</th><th>Feedback</th></tr></thead><tbody>${parsed.map((p, i) => `<tr><td>${p.flag || !p.date ? `<input type="date" data-i="${i}" value="${p.date}" max="${today()}" style="width:150px">${p.fixed ? '' : `<div class="muted" style="color:var(--danger)">${p.flag || 'Thiếu ngày'}</div>`}` : dmy(p.date)}</td><td>${p.kind}</td><td>${esc(p.category)}</td><td>${esc(p.content)}</td></tr>`).join('')}</tbody></table></div>
        <p><button class="primary" id="go">${ic('upload')} Nhập vào chi nhánh này</button></p><div id="res"></div>` : '<p class="empty">Không đọc được dòng feedback nào. Kiểm tra lại là sheet "Feedback daily".</p>';
      $$('[data-i]', prev).forEach(i => i.onchange = () => { const g = parsed[+i.dataset.i].group; parsed.forEach(p => { if (p.group === g) { p.date = i.value; p.fixed = true; } }); draw(); });
      $('#go', prev)?.addEventListener('click', go);
    };
    const go = safe(async () => {
      const ok = parsed.filter(p => p.date); if (!await confirmBox(`Nhập ${ok.length} dòng feedback vào ${ctx.shop.name}?${ok.length < parsed.length ? ` ${parsed.length - ok.length} dòng chưa có ngày sẽ bị bỏ qua.` : ''}`)) return;
      const tot = { imported: 0, duplicate: 0, invalid: 0 };
      for (let i = 0; i < ok.length; i += 200) { const r = await post('/api/cfb-admin/import', { rows: ok.slice(i, i + 200) }); for (const k in tot) tot[k] += r[k]; }
      $('#res', prev).innerHTML = `<div class="card note-lock"><b>Đã nhập ${tot.imported} dòng mới.</b> ${tot.duplicate} dòng đã có từ trước (bỏ qua).${tot.invalid ? ` ${tot.invalid} dòng bị bỏ vì sai ngày hoặc sai loại/phân loại.` : ''}</div>`;
    });
    draw();
  });
}

// =====================================================================================
// Thống kê khách
// =====================================================================================
let stTab = 'ds';
export async function thongKeKhach(el) {
  const tabs = ctx.user.role === 'admin' ? [['ds', 'Theo ngày'], ['nhap', 'Nhập từ Excel']] : [['ds', 'Theo ngày']]; // Leader (nhân viên) không nhập từ Excel
  if (!tabs.some(t => t[0] === stTab)) stTab = 'ds';
  el.innerHTML = `<div class="page-head"><h1>Thống kê khách hàng</h1>${tabs.length > 1 ? `<div class="tabs">${tabs.map(([k, l]) => `<button data-t="${k}" class="${stTab === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}</div><div id="body"></div>`;
  $$('[data-t]', el).forEach(b => b.onclick = () => { stTab = b.dataset.t; thongKeKhach(el); });
  await (stTab === 'ds' ? stList : stImport)($('#body', el), () => thongKeKhach(el));
}

function stForm(s, r, done) {
  const opts = (list, cur) => `<option value="">Chưa chọn</option>${list.map(x => `<option ${cur === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}`, nv = v => v ?? '';
  const d = modal(`<h2>${gi('users')} Thống kê khách ngày</h2><form id="f"><p><label>Ngày</label><input id="d" type="date" max="${today()}" value="${s.date}" required></p>
    <p><label>Doanh thu (₫)</label><input id="rv" inputmode="numeric" value="${nv(s.revenue)}" placeholder="11729150" required></p>
    <div class="row"><p><label>Số lượt bàn</label><input id="tb" inputmode="numeric" value="${nv(s.tables)}"></p><p><label>Số lượng khách</label><input id="gu" inputmode="numeric" value="${nv(s.guests)}"></p></div>
    <p><label>Tỉ lệ nam/nữ</label><select id="ge">${opts(r.gender, s.gender)}</select></p><p><label>Phần đông khách</label><select id="cr">${opts(r.crowd, s.crowd)}</select></p>
    <p class="muted">Khách/bàn, doanh thu/bàn và doanh thu/đầu người app tự tính.</p>
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/cstat/save', { date: $('#d', d).value, revenue: $('#rv', d).value, tables: $('#tb', d).value, guests: $('#gu', d).value, gender: $('#ge', d).value, crowd: $('#cr', d).value }); d.close(); toast('Đã lưu'); done(); });
}

async function stList(box, redraw) {
  const [from, to] = rangeOf(), r = await api(`/api/cstat?from=${from}&to=${to}`), t = r.total, bar = rangeBar(from, to, redraw, box);
  const have = new Set(r.list.map(x => x.date)), blank = date => ({ date, revenue: '', tables: '', guests: '', gender: '', crowd: '' });
  const missing = []; for (let d = from; d <= to; d = addDays(d, 1)) if (!have.has(d)) missing.push(d);
  const top = (l, n = 3) => l.slice(0, n).map(x => `${esc(x.name)} (${x.days} ngày)`).join(', ') || '—';
  box.innerHTML = `<div class="card ev-bar">${bar.html}<span class="muted">${t.days} ngày có số liệu${missing.length ? ` · ${missing.length} ngày chưa nhập` : ''}</span>
      <span style="margin-left:auto;display:flex;gap:8px"><button class="sm" id="xl">${ic('upload')} Xuất Excel</button><button class="primary sm" id="add">${ic('plus')} Nhập một ngày</button></span></div>
    <div class="kpis"><div class="tile"><div class="muted">Tổng doanh thu</div><div class="big">${vnd(t.revenue)}</div></div><div class="tile"><div class="muted">Doanh thu TB/ngày</div><div class="big">${vnd(t.avg_revenue_day)}</div></div>
      <div class="tile"><div class="muted">Tổng lượt bàn · khách</div><div class="big">${money(t.tables)} · ${money(t.guests)}</div></div><div class="tile"><div class="muted">Khách/bàn</div><div class="big">${fmt(t.per_table_guests)}</div></div>
      <div class="tile"><div class="muted">Doanh thu/bàn</div><div class="big">${vnd(t.per_table_rev)}</div></div><div class="tile"><div class="muted">Doanh thu/đầu người</div><div class="big">${vnd(t.per_guest_rev)}</div></div></div>
    <p class="muted">Phần đông khách: ${top(r.by_crowd)}. Tỉ lệ nam/nữ hay gặp: ${top(r.by_gender)}. Các số trung bình chỉ tính những ngày có đủ doanh thu, số bàn và số khách.</p>
    <div class="card"><div class="table-wrap"><table class="ev-table"><thead><tr><th>Ngày</th><th class="num">Doanh thu</th><th class="num">Lượt bàn</th><th class="num">Khách</th><th>Nam/nữ</th><th>Phần đông khách</th><th class="num">Khách/bàn</th><th class="num">DT/bàn</th><th class="num">DT/người</th><th></th></tr></thead>
      <tbody>${r.list.map(s => `<tr><td>${dmy(s.date)}</td><td class="num">${money(s.revenue)}</td><td class="num">${money(s.tables)}</td><td class="num">${money(s.guests)}</td><td>${esc(s.gender)}</td><td>${esc(s.crowd)}</td><td class="num">${fmt(s.per_table_guests)}</td><td class="num">${money(s.per_table_rev)}</td><td class="num">${money(s.per_guest_rev)}</td>
        <td><button class="sm" data-e="${s.date}">Sửa</button> <button class="sm danger" data-x="${s.date}" aria-label="Xóa">${ic('trash')}</button></td></tr>`).join('') || '<tr><td colspan="10" class="empty">Chưa có số liệu trong khoảng này.</td></tr>'}</tbody></table></div></div>`;
  bar.bind();
  $('#add', box).onclick = () => stForm(blank(missing.at(-1) || today()), r, redraw);
  $$('[data-e]', box).forEach(b => b.onclick = () => stForm(r.list.find(s => s.date === b.dataset.e), r, redraw));
  $$('[data-x]', box).forEach(b => b.onclick = safe(async () => { if (!await confirmBox(`Xóa số liệu ngày ${dmyFull(b.dataset.x)}?`)) return; await post('/api/cstat/delete', { date: b.dataset.x }); toast('Đã xóa'); redraw(); }));
  $('#xl', box).onclick = () => download(new Blob([buildXlsx([sheetOf('Thong_ke_khach', [['Ngày', 'text'], ['Doanh thu', 'int'], ['Số lượt bàn', 'int'], ['Số lượng khách', 'int'], ['Tỉ lệ nam/nữ', 'text'], ['Phần đông khách', 'text'], ['Khách/bàn', 'qty'], ['DT/bàn', 'int'], ['DT/người', 'int']],
    r.list.map(s => [dmyFull(s.date), s.revenue ?? '', s.tables ?? '', s.guests ?? '', s.gender, s.crowd, s.per_table_guests ?? '', s.per_table_rev ?? '', s.per_guest_rev ?? '']))])], { type: XLSX_T }), `keng-nv_thong-ke-khach_${from}_${to}.xlsx`);
}

// Sheet "Thống kê khách theo ngày": A ngày, B doanh thu, C lượt bàn, D khách, E nam/nữ, F phần đông khách; các cột sau là công thức, bỏ qua.
function parseStats(rows) {
  const out = [];
  for (const r of rows) { const date = toIso(r[0]); if (!date || !String(r[1]).replace(/\D/g, '')) continue; out.push({ date, revenue: r[1], tables: r[2], guests: r[3], gender: r[4], crowd: r[5] }); }
  return out;
}
async function stImport(box) {
  await pickFile(box, STEPS('Thống kê khách theo ngày') + '<p class="muted">Ngày chưa có doanh thu được bỏ qua. Ngày đã có số liệu sẽ được cập nhật.</p>', (rows, prev) => {
    const parsed = parseStats(rows);
    prev.innerHTML = parsed.length ? `<p><b>${parsed.length}</b> ngày có doanh thu · từ ${dmyFull(parsed[0].date)} đến ${dmyFull(parsed.at(-1).date)}</p>
      <div class="table-wrap"><table class="ev-table"><thead><tr><th>Ngày</th><th class="num">Doanh thu</th><th class="num">Bàn</th><th class="num">Khách</th><th>Nam/nữ</th><th>Phần đông</th></tr></thead><tbody>${parsed.slice(0, 6).map(p => `<tr><td>${dmy(p.date)}</td><td class="num">${esc(p.revenue)}</td><td class="num">${esc(p.tables)}</td><td class="num">${esc(p.guests)}</td><td>${esc(p.gender)}</td><td>${esc(p.crowd)}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted">Chỉ hiện 6 dòng đầu.</p><p><button class="primary" id="go">${ic('upload')} Nhập ${parsed.length} ngày vào chi nhánh này</button></p><div id="res"></div>` : '<p class="empty">Không đọc được dòng nào. Kiểm tra lại là sheet "Thống kê khách theo ngày".</p>';
    $('#go', prev)?.addEventListener('click', safe(async () => {
      if (!await confirmBox(`Nhập ${parsed.length} ngày thống kê vào ${ctx.shop.name}? Ngày đã có số liệu sẽ được cập nhật.`)) return;
      const tot = { imported: 0, updated: 0, invalid: 0 };
      for (let i = 0; i < parsed.length; i += 200) { const r = await post('/api/cstat/import', { rows: parsed.slice(i, i + 200) }); for (const k in tot) tot[k] += r[k]; }
      $('#res', prev).innerHTML = `<div class="card note-lock"><b>Đã nhập ${tot.imported} ngày mới, cập nhật ${tot.updated} ngày.</b>${tot.invalid ? ` ${tot.invalid} dòng bị bỏ vì sai ngày hoặc sai số liệu.` : ''}</div>`;
    }));
  });
}
