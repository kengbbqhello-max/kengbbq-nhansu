// Đánh giá nhân sự hằng ngày, dùng chung cho QL Nhân Sự (quản lý) và KẺNG NV (nhân viên giữ chức vụ Leader).
import { $, $$, api, post, esc, dmyFull, today, addDays, addMonth, back, toast, safe, modal, confirmBox, download, XLSX_T, ic, gi, ctx, evalBody, bindEvalBody, getPositions } from '/core.js';

const sheetOf = (name, cols, rows) => ({ name, columns: cols.map(([label, type]) => ({ label, type })), header: cols.map(c => c[0]), rows });
const SC = [0, 25, 50, 75, 100];
export const sc = v => v >= 95 ? 'sc-a' : v >= 85 ? 'sc-b' : v >= 70 ? 'sc-c' : 'sc-d';
const fmt = v => v == null ? '—' : Number(v).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
let evTab = 'ngay', evDate = today(), evRange = 'thang', evFrom = '', evTo = '', evPos = '';
export async function danhGia(el, importTab = null) {
  const redraw = () => danhGia(el, importTab), tabs = [['ngay', 'Chấm hằng ngày'], ['tong', 'Tổng quát'], ...(importTab ? [['nhap', 'Nhập từ Excel']] : [])];
  if (!tabs.some(t => t[0] === evTab)) evTab = 'ngay';
  el.innerHTML = `<div class="page-head"><h1>Đánh giá nhân sự</h1><div class="tabs">${tabs.map(([k, l]) => `<button data-t="${k}" class="${evTab === k ? 'on' : ''}">${l}</button>`).join('')}</div></div><div id="evBody"></div>`;
  $$('[data-t]', el).forEach(b => b.onclick = () => { evTab = b.dataset.t; redraw(); });
  await ({ ngay: evDay, tong: evSummary, nhap: importTab })[evTab]($('#evBody', el), redraw);
}

async function evDay(box, redraw) {
  const [d, positions] = await Promise.all([api('/api/eval/day?date=' + evDate), getPositions()]), crit = d.criteria;
  const zero = Object.fromEntries(crit.map(k => [k.id, 0])), full = Object.fromEntries(crit.map(k => [k.id, 100])), total = s => Math.round(crit.reduce((x, k) => x + k.weight * (s[k.id] ?? 0), 0)) / 100; // điểm mặc định 0, người chấm cho từng mục
  const rows = d.rows.map(r => ({ ...r, on: true, open: false, saved: !!r.eval, scores: { ...zero, ...(r.eval?.scores || {}) } })), others = [...d.others];
  if (!crit.length) return (box.innerHTML = '<div class="card empty">Chi nhánh chưa có tiêu chí đánh giá. Tạo ở Cài đặt.</div>');
  const draw = () => {
    box.innerHTML = `<div class="card ev-bar"><div class="week-nav"><button data-d="-1" aria-label="Ngày trước">${back}</button><input type="date" id="evd" value="${evDate}" max="${today()}" style="width:auto"><button data-d="1" aria-label="Ngày sau" ${evDate >= today() ? 'disabled' : ''}>${ic('arrow')}</button></div>
        <span class="muted">${rows.length ? `${rows.length} nhân viên đi làm hoặc đã chấm` : 'Ngày này chưa có ai đi làm hoặc đã được chấm.'} Điểm mặc định là 0, bấm Chi tiết để cho điểm từng mục (hoặc "Tất cả 100%"). Bỏ tick để bỏ người khỏi ngày này.</span></div>
      ${rows.map((r, i) => `<div class="card ev-card ${r.on ? '' : 'off'}"><div class="ev-head"><label class="check"><input type="checkbox" data-on="${i}" ${r.on ? 'checked' : ''}> <b>${esc(r.name)}</b></label>
        <input class="ev-pos" data-pos="${i}" list="evpos" value="${esc(r.position)}" aria-label="Vị trí hôm nay" placeholder="Vị trí"><span class="ev-total ${sc(total(r.scores))}">${fmt(total(r.scores))}</span>${r.saved ? '<span class="badge ok">Đã lưu</span>' : ''}<button type="button" class="sm" data-open="${i}">${r.open ? 'Thu gọn' : 'Chi tiết'}</button></div>
        ${r.open ? `<div class="ev-crits">${crit.map(k => `<div class="ev-crit"><span>${esc(k.name)} <small>${k.weight}%</small></span><div class="ev-chips">${SC.map(v => `<button type="button" class="${r.scores[k.id] === v ? 'on ' + sc(v) : ''}" data-i="${i}" data-k="${k.id}" data-v="${v}">${v}</button>`).join('')}</div></div>`).join('')}<button type="button" class="sm" data-all="${i}">Tất cả 100%</button></div>` : ''}</div>`).join('')}
      <datalist id="evpos">${positions.map(p => `<option value="${esc(p.name)}">`).join('')}</datalist>
      <div class="card ev-foot">${others.length ? `<select id="addWho"><option value="">+ Thêm nhân viên khác…</option>${others.map(o => `<option value="${o.user_id}">${esc(o.name)} · ${esc(o.position)}</option>`).join('')}</select>` : ''}
        <button class="primary" id="saveEv" ${rows.some(r => r.on || r.saved) ? '' : 'disabled'}>${ic('save')} Lưu đánh giá</button></div>`;
    $('#evd', box).onchange = e => { if (e.target.value && e.target.value <= today()) { evDate = e.target.value; redraw(); } };
    $$('[data-d]', box).forEach(b => b.onclick = () => { evDate = addDays(evDate, Number(b.dataset.d)); redraw(); });
    $$('[data-on]', box).forEach(c => c.onchange = () => { rows[+c.dataset.on].on = c.checked; draw(); });
    $$('[data-pos]', box).forEach(c => c.oninput = () => { rows[+c.dataset.pos].position = c.value; });
    $$('[data-open]', box).forEach(b => b.onclick = () => { rows[+b.dataset.open].open = !rows[+b.dataset.open].open; draw(); });
    $$('[data-v]', box).forEach(b => b.onclick = () => { rows[+b.dataset.i].scores[b.dataset.k] = Number(b.dataset.v); draw(); });
    $$('[data-all]', box).forEach(b => b.onclick = () => { rows[+b.dataset.all].scores = { ...full }; draw(); });
    $('#addWho', box)?.addEventListener('change', e => { const o = others.findIndex(x => x.user_id === Number(e.target.value)); if (o < 0) return; const [u] = others.splice(o, 1); rows.push({ user_id: u.user_id, name: u.name, position: u.position, eval: null, on: true, open: true, saved: false, scores: { ...zero } }); draw(); });
    $('#saveEv', box).onclick = safe(async () => {
      const zeros = rows.filter(r => r.on && !r.saved && total(r.scores) === 0);
      if (zeros.length && !await confirmBox(`${zeros.map(r => r.name).join(', ')} đang 0 điểm. Vẫn lưu?`)) return;
      const gone = rows.filter(r => !r.on && r.saved);
      if (gone.length && !await confirmBox(`Bỏ đánh giá đã lưu của ${gone.map(r => r.name).join(', ')} trong ngày này?`)) return;
      const items = [...rows.filter(r => r.on).map(r => ({ user_id: r.user_id, position: r.position, scores: r.scores })), ...gone.map(r => ({ user_id: r.user_id, remove: true }))];
      await post('/api/eval/save', { date: evDate, items }); toast('Đã lưu đánh giá'); redraw();
    });
  };
  draw();
}

const rangeOf = () => {
  const t = today(), mo = t.slice(0, 7);
  if (evRange === 'thang') return [mo + '-01', t];
  if (evRange === 'truoc') { const p = addMonth(mo, -1); return [p + '-01', addDays(mo + '-01', -1)]; }
  if (evRange === '30') return [addDays(t, -29), t];
  return [evFrom || addDays(t, -29), evTo || t];
};
async function evSummary(box, redraw) {
  const [from, to] = rangeOf(), s = await api(`/api/eval/summary?from=${from}&to=${to}`), positions = [...new Set(s.list.map(r => r.position))].sort();
  const names = s.criteria.map(k => k.name);
  const cv = (r, n) => r.criteria.find(c => c.name === n)?.avg;
  box.innerHTML = `<div class="card ev-bar"><select id="rg" style="width:auto">${[['thang', 'Tháng này'], ['truoc', 'Tháng trước'], ['30', '30 ngày qua'], ['tuy', 'Tùy chọn']].map(([k, l]) => `<option value="${k}" ${evRange === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${evRange === 'tuy' ? `<input type="date" id="f1" value="${from}" style="width:auto"><input type="date" id="f2" value="${to}" style="width:auto" max="${today()}">` : `<span class="muted">${dmyFull(from)} – ${dmyFull(to)}</span>`}
      <select id="ps" style="width:auto"><option value="">Mọi vị trí</option>${positions.map(p => `<option value="${esc(p)}" ${evPos === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select><span class="muted">${s.days} ngày có đánh giá</span><button class="sm" id="xl" style="margin-left:auto">${ic('upload')} Xuất Excel</button></div>
    <div class="card"><div class="table-wrap"><table class="ev-table"><thead><tr><th>Nhân viên</th><th>Vị trí</th><th class="num">Số ngày</th><th class="num">ĐTB</th>${s.criteria.map(k => `<th class="num" title="${esc(k.name)}">${esc(k.name.length > 18 ? k.name.slice(0, 16) + '…' : k.name)}<small>${k.weight}%</small></th>`).join('')}</tr></thead>
      <tbody id="evRows"></tbody></table></div>
      <p class="muted">ĐTB là trung bình điểm các ngày đã chấm. Màu: xanh đậm từ 95, xanh nhạt từ 85, vàng từ 70, đỏ dưới 70. Bấm vào một nhân viên để xem từng ngày.</p></div>`;
  const filtered = () => s.list.filter(r => !evPos || r.position === evPos);
  const paintSummary = () => {
    const list = filtered();
    $('#evRows', box).innerHTML = list.map(r => `<tr class="click" data-u="${r.user_id}"><td><b>${esc(r.name)}</b></td><td>${esc(r.position)}</td><td class="num">${r.count}</td><td class="num ${sc(r.avg)}"><b>${fmt(r.avg)}</b></td>${names.map(n => `<td class="num ${sc(cv(r, n) ?? 0)}">${fmt(cv(r, n))}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${4 + names.length}" class="empty">Chưa có đánh giá trong khoảng này.</td></tr>`;
    $$('tr.click', box).forEach(tr => tr.onclick = safe(async () => {
      const u = list.find(r => r.user_id === Number(tr.dataset.u)), days = await api(`/api/eval/list?user_id=${u.user_id}&from=${from}&to=${to}`);
      const m = modal(`<h2>${gi('star')} ${esc(u.name)}</h2><p class="muted" style="margin-top:-6px">${esc(u.position)} · ${dmyFull(from)} – ${dmyFull(to)}</p>
        ${evalBody({ count: u.count, avg: u.avg, criteria: u.criteria, by_branch: [], list: days })}<p class="muted">Bấm vào một ngày để xem điểm từng tiêu chí. Muốn sửa điểm, vào tab "Chấm hằng ngày" và chọn ngày đó.</p><p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p>`, 'dlg-sm');
      bindEvalBody(m);
    }));
  };
  paintSummary();
  $('#rg', box).onchange = e => { evRange = e.target.value; redraw(); };
  $('#f1', box)?.addEventListener('change', e => { evFrom = e.target.value; redraw(); }); $('#f2', box)?.addEventListener('change', e => { evTo = e.target.value; redraw(); });
  $('#ps', box).onchange = e => { evPos = e.target.value; paintSummary(); };
  $('#xl', box).onclick = safe(async () => {
    const { buildXlsx } = await import('/xlsx-lite.js');
    const list = filtered();
    download(new Blob([buildXlsx([sheetOf('Danh_gia_tong_quat', [['Nhân viên', 'text'], ['Vị trí', 'text'], ['Số ngày', 'int'], ['ĐTB', 'qty'], ...names.map(n => [n, 'qty'])], list.map(r => [r.name, r.position, r.count, r.avg, ...names.map(n => cv(r, n) ?? '')]))])], { type: XLSX_T }), `keng-nv_danh-gia_${from}_${to}.xlsx`);
  });
}
