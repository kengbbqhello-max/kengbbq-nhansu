// QL Nhân Sự: "Feedback khách hàng" (xem, sửa, xuất, nhập từ Google Sheet). Thống kê khách đã chuyển sang QL Khách Hàng.
import { $, $$, api, post, esc, vnd, num, dmy, dmyFull, today, addDays, addMonth, toast, safe, modal, confirmBox, download, XLSX_T, ic, gi, ctx } from '/core.js';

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
      <tbody id="fbRows"></tbody></table></div></div>`;
  bar.bind();
  const filtered = () => r.list.filter(f => (!fbKind || f.kind === fbKind) && (!fbCat || f.category === fbCat));
  const paintList = () => {
    const list = filtered();
    $('#fbRows', box).innerHTML = list.map(f => `<tr><td>${dmy(f.date)}</td><td><span class="${KIND_BADGE[f.kind]}">${f.kind}</span></td><td>${esc(f.category)}</td><td style="min-width:220px;white-space:pre-wrap">${esc(f.content)}</td><td style="min-width:160px;white-space:pre-wrap">${esc(f.solution)}</td><td>${f.thanked ? '✓' : ''}</td><td>${esc(f.author)}</td>
      <td><button class="sm" data-e="${f.id}">Sửa</button> <button class="sm danger" data-x="${f.id}" aria-label="Xóa">${ic('trash')}</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Chưa có feedback nào trong khoảng này.</td></tr>';
    $$('[data-e]', box).forEach(b => b.onclick = () => fbForm(list.find(f => f.id === Number(b.dataset.e)), r.kinds, r.cats, redraw));
    $$('[data-x]', box).forEach(b => b.onclick = safe(async () => { if (!await confirmBox('Xóa feedback này?')) return; await post(`/api/cfb-admin/${b.dataset.x}/delete`); toast('Đã xóa'); redraw(); }));
  };
  paintList();
  $('#fk', box).onchange = e => { fbKind = e.target.value; paintList(); };
  $('#fc', box).onchange = e => { fbCat = e.target.value; paintList(); };
  $('#add', box).onclick = () => fbForm({ date: today(), kind: '', category: r.cats[0], content: '', solution: '', thanked: false }, r.kinds, r.cats, redraw);
  $('#xl', box).onclick = safe(async () => {
    const { buildXlsx } = await import('/xlsx-lite.js');
    const list = filtered();
    download(new Blob([buildXlsx([sheetOf('Feedback_khach_hang', [['Ngày', 'text'], ['Loại đánh giá', 'text'], ['Phân loại vấn đề', 'text'], ['Feedback của khách', 'text'], ['Phương án', 'text'], ['Đã cảm ơn', 'text'], ['Ghi bởi', 'text']],
      list.map(f => [dmyFull(f.date), f.kind, f.category, f.content, f.solution, f.thanked ? 'Có' : 'Chưa', f.author]))])], { type: XLSX_T }), `keng-nv_feedback-khach_${from}_${to}.xlsx`);
  });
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

