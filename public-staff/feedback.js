// Feedback khách hàng (web nhân viên): ghi lại lời khen/chê/đóng góp của khách và phương án xử lý.
import { $, $$, api, post, esc, dmyFull, today, addDays, toast, safe, modal, confirmBox, ic, gi } from '/core.js';

const KIND_BADGE = { 'Khen': 'badge ok', 'Chê': 'badge bad', 'Đóng góp': 'badge accent' };
const shortBr = n => String(n || '').replace(/^Kẻng BBQ /, '');
let fbBranch = null;

export async function feedbackKhach(el) {
  const opt = await api('/api/cfb/options');
  if (!opt.branches.length) return (el.innerHTML = '<div class="page-head"><h1>Feedback khách hàng</h1></div><div class="card empty">Bạn chưa thuộc chi nhánh nào.</div>');
  if (!opt.branches.some(b => b.id === fbBranch)) fbBranch = opt.branches[0].id;
  const list = await api('/api/cfb?branch_id=' + fbBranch), td = today(), min = addDays(td, -(opt.days - 1));
  // full = người nhập sửa cả dòng; còn lại (nhân viên khác) chỉ điền phương án và tick đã cảm ơn
  const form = (f, full) => `${full ? `<p><label>Ngày khách góp ý</label><input id="fd" type="date" min="${min}" max="${td}" value="${f.date}" required ${f.id ? 'disabled' : ''}></p>
      <p><label>Loại đánh giá</label><span class="tabs" id="fk">${opt.kinds.map(k => `<button type="button" data-k="${k}" class="${f.kind === k ? 'on' : ''}">${k}</button>`).join('')}</span></p>
      <p><label>Phân loại vấn đề</label><select id="fc">${opt.cats.map(c => `<option ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></p>
      <p><label>Feedback của khách</label><textarea id="ft" rows="3" maxlength="1000" placeholder="Khách nói gì?" required>${esc(f.content)}</textarea></p>`
    : `<p class="muted" style="margin-top:0"><span class="${KIND_BADGE[f.kind]}">${f.kind}</span> ${esc(f.category)} · ${esc(f.content)}</p>`}
    <p><label>Phương án xử lý (nếu có)</label><textarea id="fs" rows="2" maxlength="1000" placeholder="Đã xin lỗi, đổi món, cảm ơn khách…">${esc(f.solution)}</textarea></p>
    <p><label class="check"><input type="checkbox" id="fth" ${f.thanked ? 'checked' : ''}> Đã cảm ơn khách</label></p>`;
  const read = (root, full, f) => ({ branch_id: fbBranch, date: full ? $('#fd', root).value : f.date, kind: full ? $('#fk .on', root)?.dataset.k : f.kind, category: full ? $('#fc', root).value : f.category,
    content: full ? $('#ft', root).value : f.content, solution: $('#fs', root).value, thanked: $('#fth', root).checked });
  const bindKinds = root => $$('#fk button', root).forEach(b => b.onclick = () => $$('#fk button', root).forEach(x => x.classList.toggle('on', x === b)));
  const blank = { date: td, kind: '', category: opt.cats[0], content: '', solution: '', thanked: false };
  const days = [...new Set(list.map(f => f.date))];
  el.innerHTML = `<div class="page-head"><h1>Feedback khách hàng</h1></div>
    ${opt.branches.length > 1 ? `<div class="tabs tabs-br">${opt.branches.map(b => `<button data-br="${b.id}" class="${b.id === fbBranch ? 'on' : ''}">${esc(shortBr(b.name))}</button>`).join('')}</div>` : ''}
    <div class="card"><h2>${gi('bell')} Ghi feedback mới</h2><form id="nf">${form(blank, true)}<button class="primary" style="width:100%">${ic('send')} Lưu feedback</button></form></div>
    <div class="card"><h2>${opt.days} ngày gần nhất</h2>${days.length ? days.map(d => `<h3 style="margin:14px 0 6px">${dmyFull(d)}${d === td ? ' · hôm nay' : ''}</h3><ul class="list">${list.filter(f => f.date === d).map(f => `<li><div style="flex:1">
      <span class="${KIND_BADGE[f.kind]}">${f.kind}</span> <span class="badge">${esc(f.category)}</span>${f.thanked ? ' <span class="badge ok">Đã cảm ơn</span>' : ''}
      <div style="margin:6px 0;white-space:pre-wrap">${esc(f.content)}</div>${f.solution ? `<div class="muted">Phương án: ${esc(f.solution)}</div>` : ''}<div class="muted">${f.author ? 'Ghi bởi ' + esc(f.author) : ''}</div></div>
      <div class="row-btn"><button class="sm" data-e="${f.id}">${f.mine ? 'Sửa' : 'Phương án'}</button>${f.mine ? `<button class="sm danger" data-x="${f.id}">Xóa</button>` : ''}</div></li>`).join('')}</ul>`).join('') : '<p class="empty">Chưa có feedback nào trong những ngày này.</p>'}</div>`;
  bindKinds(el);
  $$('[data-br]', el).forEach(b => b.onclick = () => { fbBranch = Number(b.dataset.br); feedbackKhach(el); });
  $('#nf', el).onsubmit = safe(async e => {
    e.preventDefault(); const v = read(el, true); if (!v.kind) return toast('Chọn Khen, Chê hoặc Đóng góp');
    await post('/api/cfb', v); toast('Đã lưu feedback'); feedbackKhach(el);
  });
  $$('[data-x]', el).forEach(b => b.onclick = safe(async () => { if (!await confirmBox('Xóa feedback này?')) return; await post(`/api/cfb/${b.dataset.x}/delete`); toast('Đã xóa'); feedbackKhach(el); }));
  $$('[data-e]', el).forEach(b => b.onclick = () => {
    const f = list.find(x => x.id === Number(b.dataset.e)), d = modal(`<h2>${gi('bell')} ${f.mine ? 'Sửa feedback' : 'Phương án xử lý'}</h2><form id="ef">${form(f, f.mine)}<div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    bindKinds(d);
    $('#ef', d).onsubmit = safe(async e => { e.preventDefault(); await post(`/api/cfb/${f.id}/update`, read(d, f.mine, f)); d.close(); toast('Đã lưu'); feedbackKhach(el); });
  });
}
