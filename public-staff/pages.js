// Các màn hình của nhân viên: trang chủ (chấm công + lương), đăng ký ca, lịch ca, xin xét duyệt, đánh giá của tôi.
import { $, $$, api, post, esc, vnd, num, hhmm, dmy, dmyFull, today, addDays, monday, dow, monthOf, shc, back, REQ, REQ_ICON, statusBadge, payslipHtml, bankLine,
  toast, safe, modal, confirmBox, ic, gi, ctx, evalBody, bindEvalBody } from '/core.js';
import { LT, KIND, lichLuoi } from '/lich.js';

const makeId = () => {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  if (globalThis.crypto?.getRandomValues) return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
};
const device = (() => {
  try {
    let d = localStorage.getItem('nv-device');
    if (!d) { d = makeId(); localStorage.setItem('nv-device', d); }
    return d;
  } catch { return makeId(); }
})();
const geoOnce = (geo, opts) => new Promise((ok, fail) => geo.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), fail, opts));
export async function getPos(geo = navigator.geolocation) {
  if (!geo) return { _gpsErr: { code: 0, message: 'unsupported' } };
  try {
    return await geoOnce(geo, { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 });
  } catch (e1) {
    if (e1?.code === 1) return { _gpsErr: e1 }; // bị từ chối quyền: không chờ thêm
    try {
      return await geoOnce(geo, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }); // Android trong nhà: fallback sang định vị Wi-Fi/mạng
    } catch (e2) {
      return { _gpsErr: e2 || e1 };
    }
  }
}
export function gpsErrMsg(err) {
  if (!err) return 'Chưa lấy được vị trí. Hãy bật định vị (GPS) cho trình duyệt rồi thử lại.';
  if (err.code === 0) return 'Trình duyệt này không hỗ trợ định vị (GPS). Hãy mở bằng Chrome hoặc Safari.';
  if (err.code === 1) {
    if (/permissions policy/i.test(String(err.message || ''))) return 'Trang đang giữ bản cũ chặn định vị. Hãy tải lại trang rồi chấm công lại.';
    return 'Trình duyệt đang chặn quyền định vị (GPS). Hãy vào Cài đặt trình duyệt → Quyền vị trí → Cho phép, rồi thử lại.';
  }
  if (err.code === 3) return 'Lấy vị trí quá chậm. Hãy bật Định vị (GPS) trên điện thoại hoặc đứng gần cửa rồi thử lại.';
  return 'Chưa xác định được vị trí. Hãy bật Định vị (GPS) của điện thoại rồi thử lại.';
}
const shortBr = n => String(n || '').replace(/^Kẻng BBQ /, '');
const monthName = m => `${m.slice(5)}/${m.slice(0, 4)}`;

// ---------- trang chủ: chấm công, lương hiện tại, phiếu lương đã gửi ----------
// Hiện ngay số lần trước rồi thay bằng số mới. Số cũ thì khóa nút chấm công (tránh bấm nhầm vào/ra).
let tick, seq = 0;
export async function trangChu(el) {
  const mo = monthOf(today()), key = 'swr:v1:' + ctx.user.id + ':' + (localStorage.getItem('nv-branch') || '') + ':home', n = ++seq;
  let old = null;
  try { old = JSON.parse(sessionStorage.getItem(key) || 'null'); } catch {}
  if (old && old[0]?.date === today()) paintHome(el, mo, old, true); // số của hôm khác thì không hiện
  const data = await Promise.all([api('/api/today'), api('/api/luong/me?month=' + mo), api('/api/payslips')]);
  if (n !== seq || !['', '#', '#/', '#/trang-chu'].includes(location.hash.split('?')[0])) return;
  try { sessionStorage.setItem(key, JSON.stringify(data)); } catch {}
  paintHome(el, mo, data, false);
}
function paintHome(el, mo, [t, pay, slips], stale) {
  const offset = stale ? 0 : new Date(t.now) - Date.now(), open = t.open;
  const clock = () => new Date(Date.now() + offset).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hourCycle: 'h23' });
  const dateLabel = new Date(Date.now() + offset).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
  const liveNow = () => !t.live ? 0 : t.live.type === 'ca' ? t.live.amount : Math.round(Math.max(0, Date.now() + offset - new Date(open.in_at)) / 3600e3 * t.live.rate); // cùng cách làm tròn với bảng lương
  const shiftRows = t.shifts.map(s => {
    const c = t.checkins.find(c => c.shift_id === s.shift_id);
    const st = !c ? '<span class="badge">Chưa chấm</span>' : c.forgot ? '<span class="badge bad">Hệ thống tự đóng (quên ra >90p)</span>' : c.out_at ? '<span class="badge ok">Xong ca</span>' : '<span class="badge warn">Đang làm</span>';
    return `<li><span>${gi('clock')}</span><div><b>${esc(s.name)}${t.multi ? ' · ' + esc(shortBr(s.branch_name)) : ''}</b><div class="muted">${s.start} – ${s.end}${c ? ` · vào ${hhmm(c.in_at)}${c.out_at ? ' · ra ' + hhmm(c.out_at) : ''}${c.late_min ? ` · trễ ${c.late_min} phút` : ''}` : ''}</div></div>${st}</li>`;
  });
  el.innerHTML = `<div class="hero-clock">
      <div class="hc-date">${esc(dateLabel)}</div><div class="hc-time" id="clock">${clock()}</div>
      ${open && t.live ? `<div class="hc-live"><small>${t.live.type === 'gio' ? 'Tiền đang làm trong ca' : 'Tiền công ca này'}</small><b id="live">${vnd(liveNow())}</b></div>` : ''}<div class="hc-state">${open ? `${ic('checkc')} Đang làm từ <b>${hhmm(open.in_at)}</b>` : `${ic('clock')} Chưa vào ca`}</div>
      <button class="clock-btn ${open ? 'out' : ''}" id="go" ${stale ? 'disabled' : ''}>${gi(open ? 'x' : 'check')}<span>${stale ? 'Đang cập nhật…' : open ? 'Chấm công ra' : 'Chấm công vào'}</span></button>
      <div class="hc-note">${t.gps_required ? `${ic('pin')} Cần bật định vị, phải ở trong ${t.radius} m quanh quán` : 'Chấm công không yêu cầu định vị'}</div></div>
    <div class="grid3"><div class="tile accent"><div class="muted">Lương hiện tại</div><div class="big">${vnd(pay.total)}</div><div class="muted">tháng ${monthName(mo)}</div></div>
      <div class="tile"><div class="muted">Đã ứng</div><div class="big">${vnd(pay.advance)}</div><div class="muted">${pay.days} ngày công · ${num(pay.hours)} giờ</div></div>
      <div class="tile"><div class="muted">Còn nhận</div><div class="big">${vnd(pay.due)}</div><div class="muted">tạm tính</div></div></div>
    <p style="margin:0 0 12px"><a class="btn" href="#/luong-ngay">${gi('cash')} Xem lương từng ngày</a></p>
    <div class="card"><h2>${gi('calendar')} Ca hôm nay</h2>${shiftRows.length ? `<ul class="list">${shiftRows.join('')}</ul>` : '<p class="muted">Hôm nay bạn chưa có ca. Xem <a href="#/lich-ca">Lịch ca</a>, hoặc <a href="#/xin-duyet">xin duyệt chấm công bù</a> nếu bạn đã đi làm.</p>'}</div>
    <div class="card"><h2>${gi('receipt')} Phiếu lương</h2>${slips.length ? `<ul class="list">${slips.map(s => `<li class="click" data-slip="${s.month}"><span>${gi('receipt')}</span><div><b>Tháng ${monthName(s.month)}</b><div class="muted">Tổng ${vnd(s.total)} · còn nhận ${vnd(s.due)}</div></div>${ic('arrow')}</li>`).join('')}</ul>` : '<p class="muted">Quản lý sẽ gửi phiếu lương cho bạn sau khi chốt tháng.</p>'}</div>`;
  clearInterval(tick); tick = setInterval(() => { const c = $('#clock'); if (!c) return clearInterval(tick); c.textContent = clock(); const l = $('#live'); if (l) l.textContent = vnd(liveNow()); }, 1000);
  $('#go').onclick = safe(async () => {
    if (open && !await confirmBox('Xác nhận chấm công ra?')) return;
    const b = $('#go'), lbl = b?.querySelector('span'), origText = lbl?.textContent || '';
    b.disabled = true;
    let ok = false;
    try {
      if (t.gps_required && lbl) lbl.textContent = 'Đang lấy vị trí…';
      const pos = t.gps_required ? await getPos() : {};
      if (lbl) lbl.textContent = 'Đang chấm công…';
      const payload = Number.isFinite(pos.lat) && Number.isFinite(pos.lng) ? { lat: pos.lat, lng: pos.lng, device } : { device };
      let r;
      try {
        r = await post('/api/clock', payload);
      } catch (e) {
        if (pos._gpsErr && e?.status === 400 && /vị trí|GPS/i.test(String(e.message || ''))) throw new Error(gpsErrMsg(pos._gpsErr));
        throw e;
      }
      ok = true;
      toast(r.action === 'in' ? `Đã chấm vào${r.shift ? ' · ' + r.shift : ''}${r.late_min ? ` · trễ ${r.late_min} phút` : ''}${r.suspect ? ' · máy này vừa chấm cho người khác, quản lý sẽ kiểm tra' : ''}` : 'Đã chấm ra. Cảm ơn bạn!');
      clearInterval(tick);
      await trangChu(el);
    } finally { if (!ok) { if (lbl) lbl.textContent = origText; b.disabled = false; } }
  });
  $$('[data-slip]', el).forEach(li => li.onclick = safe(async () => {
    const p = await api('/api/payslips/' + li.dataset.slip);
    modal(`<h2>${gi('receipt')} Phiếu lương tháng ${monthName(p.month)}</h2><p class="muted" style="margin-top:-6px">${esc(p.name)}${p.position ? ' · ' + esc(p.position) : ''}</p>${payslipHtml(p)}
      ${bankLine(p) ? `<p class="muted">Tài khoản nhận lương: ${esc(bankLine(p))}</p>` : ''}<p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p>`, 'dlg-sm');
  }));
}

// ---------- đánh giá của tôi (bảng đánh giá nhân sự của quán): trang riêng, chỉ thấy điểm của chính mình ----------
// Lương tạm tính từng ngày của tháng (số cuối cùng theo phiếu lương quản lý gửi).
let lnMonth = '';
export async function luongNgay(el) {
  const mo = lnMonth || monthOf(today()), d = await api('/api/luong/days?month=' + mo);
  const prev = monthOf(addDays(mo + '-01', -1)), next = monthOf(addDays(mo + '-28', 6));
  const multi = new Set(d.rows.map(r => r.branch_id)).size > 1, tot = k => d.sections.reduce((x, s) => x + (s[k] || 0), 0);
  const { html, by, adjOf } = lichLuoi(mo, d.days, d.adjustments, today());
  el.innerHTML = `<div class="card"><h2>${gi('cash')} Lương theo ngày</h2>
    <div class="week-nav"><button data-m="${prev}" aria-label="Tháng trước">${back}</button><b>Tháng ${monthName(mo)}</b><button data-m="${next}" aria-label="Tháng sau" ${next > monthOf(today()) ? 'disabled' : ''}>${ic('arrow')}</button></div>
    <p class="muted">Số tạm tính theo giờ chấm công${d.locked ? '' : ', chưa chốt'}. Số cuối cùng theo phiếu lương quản lý gửi từ ngày 4.</p>
    ${html}<div id="lt-info" class="muted" style="min-height:44px">Bấm vào một ngày để xem chi tiết.</div></div>
    <div class="card"><h2>Tổng tháng ${monthName(mo)}</h2><table class="slip"><tbody>
      <tr><td>Tiền công</td><td class="num">${vnd(tot('base'))}</td></tr>
      <tr><td>Phạt đi trễ</td><td class="num">-${vnd(tot('late_fine'))}</td></tr>
      <tr><td>Thưởng / phụ cấp</td><td class="num">${vnd(tot('plus'))}</td></tr>
      <tr><td>Trừ khác</td><td class="num">-${vnd(tot('minus'))}</td></tr>
      <tr class="sum"><td>Lương tạm tính</td><td class="num">${vnd(d.total)}</td></tr>
      <tr><td>Đã ứng</td><td class="num">-${vnd(d.advance)}</td></tr>
      <tr><td>Đã nhận</td><td class="num">-${vnd(d.paid)}</td></tr>
      <tr class="sum"><td>Còn nhận</td><td class="num">${vnd(d.due)}</td></tr></tbody></table></div>`;
  $$('[data-m]', el).forEach(b => b.onclick = () => { lnMonth = b.dataset.m; luongNgay(el); });
  $$('.lt-cell', el).forEach(c => c.onclick = () => {
    const dt = c.dataset.d, x = by[dt];
    const ca = (x?.items || []).map(r => `<div>${esc(r.shift_name || 'Ca')}${multi && r.branch_name ? ' · ' + esc(shortBr(r.branch_name)) : ''} · ${hhmm(r.in_at)}–${r.out_at ? hhmm(r.out_at) : 'đang làm'}${r.out_at ? ` (${num(r.hours)} giờ) · ${vnd(r.amount)}` : ''}${r.late_min ? ` · <span class="minus">trễ ${r.late_min} phút${r.fine ? ', phạt ' + vnd(r.fine) : ''}</span>` : ''}</div>`).join('');
    const khoan = adjOf(dt).map(a => `<div>${KIND[a.kind]}: <b class="${a.kind === 'tru' ? 'minus' : 'plus'}">${a.kind === 'tru' ? '−' : '+'}${vnd(a.amount)}</b> · ${esc(a.note.slice(6))}</div>`).join('');
    $('#lt-info', el).innerHTML = `<b>${dow(dt)} ${dmy(dt)}</b> · ${x ? LT[x.status][0] : 'không có ca, không chấm công'}${ca}${x && !x.items.length ? `<div>Ca ${esc(x.shifts.join(', '))}, chưa chấm công.</div>` : ''}${khoan}`;
  });
}

export async function danhGia(el, days = 30) {
  const ev = await api('/api/my-eval?days=' + days);
  el.innerHTML = `<div class="page-head"><h1>${gi('star')} Đánh giá của tôi</h1></div>
    <div class="card"><div class="tabs" style="margin-bottom:12px">${[[30, '30 ngày'], [90, '90 ngày'], [365, '1 năm']].map(([n, l]) => `<button data-n="${n}" class="${n === ev.days ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${ev.count ? '' : '<p class="muted">Quản lý sẽ chấm điểm sau các ca làm việc của bạn.</p>'}${evalBody(ev)}</div>`;
  $$('[data-n]', el).forEach(b => b.onclick = () => danhGia(el, Number(b.dataset.n)));
  bindEvalBody(el);
}

// ---------- đăng ký ca: lịch rảnh tuần sau, mở mỗi thứ 6 ----------
export async function dangKyCa(el) {
  const sig = ctx.signal;
  const [a, shifts] = await Promise.all([api('/api/avail', { signal: sig }), api('/api/shifts', { signal: sig })]);
  if (sig?.aborted) return;
  const days = Array.from({ length: 7 }, (_, i) => addDays(a.week, i)), sel = new Set(a.items.map(i => i.date + '|' + i.shift_id));
  const state = a.open ? `<span class="badge ok">Đang mở · đóng hết Chủ nhật ${dmy(a.closes_on)}</span>` : today() < a.opens_on ? `<span class="badge warn">Mở vào thứ 6 ${dmy(a.opens_on)}</span>` : '<span class="badge bad">Đã đóng đăng ký</span>';
  const paint = () => $$('.chip[data-d]', el).forEach(b => { const on = sel.has(b.dataset.d + '|' + b.dataset.s); b.classList.toggle('free', on); b.querySelector('small').textContent = on ? 'Rảnh' : b.dataset.t; });
  el.innerHTML = `<div class="page-head"><h1>Đăng Ký Ca</h1>${state}</div>
    <p class="muted">Tuần ${dmy(a.week)} – ${dmy(addDays(a.week, 6))}. Chọn những ca bạn <b>rảnh</b>, quản lý sẽ xếp ca và gửi lại ở mục Lịch ca.${a.submitted_at ? ` Bạn đã gửi lúc ${new Date(a.submitted_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}.` : ''}</p>
    <div class="week-days">${days.map(d => `<div class="card day"><div class="dh"><b>${dow(d)}</b><span class="muted">${dmy(d)}</span></div>
      ${shifts.map(s => `<button class="chip ${shc(s.id)}" data-d="${d}" data-s="${s.id}" data-t="${s.start}–${s.end}" ${a.open ? '' : 'disabled'}>${esc(s.name)}${s.multi ? ' · ' + esc(shortBr(s.branch_name)) : ''}<small></small></button>`).join('')}</div>`).join('')}</div>
    ${a.open ? `<div class="card"><p><label for="note">Ghi chú cho quản lý (không bắt buộc)</label><textarea id="note" rows="2" placeholder="Ví dụ: Thứ 5 mình đi học buổi sáng">${esc(a.note)}</textarea></p>
      <div class="row"><button id="all">Rảnh cả tuần</button><button id="none">Bỏ chọn hết</button><button class="primary" id="send">${ic('send')} Gửi đăng ký</button></div></div>` : ''}`;
  paint();
  if (!a.open) return;
  $$('.chip[data-d]', el).forEach(b => b.onclick = () => { const k = b.dataset.d + '|' + b.dataset.s; sel.has(k) ? sel.delete(k) : sel.add(k); paint(); });
  $('#all', el).onclick = () => { days.forEach(d => shifts.forEach(s => sel.add(d + '|' + s.id))); paint(); };
  $('#none', el).onclick = () => { sel.clear(); paint(); };
  $('#send', el).onclick = safe(async () => {
    await post('/api/avail', { week: a.week, note: $('#note', el).value, items: [...sel].map(k => { const [date, s] = k.split('|'); return { date, shift_id: Number(s) }; }) });
    toast('Đã gửi đăng ký ca. Quản lý sẽ xếp ca sau.');
    if (!sig?.aborted) await dangKyCa(el);
  });
}

// ---------- lịch ca: ca của tôi cả tuần (mọi chi nhánh) + lịch cả chi nhánh cả tuần ----------
let weekOf = monday(today()), pickBranch = null;
export async function lichCa(el) {
  const from = weekOf, to = addDays(from, 6), td = today(), days = Array.from({ length: 7 }, (_, i) => addDays(from, i)), me = ctx.user.id;
  const [shifts, mine, wk] = await Promise.all([api('/api/shifts'), api(`/api/roster?from=${from}&to=${to}`), api('/api/roster/week?from=' + from + (pickBranch ? '&branch=' + pickBranch : ''))]);
  pickBranch = wk.branch.id;
  const myOf = d => mine.filter(r => r.date === d).map(r => shifts.find(s => s.id === r.shift_id)).filter(Boolean).sort((a, b) => a.start.localeCompare(b.start));
  const shiftsOf = (uid, d) => wk.rows.filter(r => r.user_id === uid && r.date === d).map(r => shifts.find(s => s.id === r.shift_id)).filter(Boolean).sort((a, b) => a.start.localeCompare(b.start));
  const groups = [...new Set(wk.users.map(u => u.position))].map(p => ({ p: p || 'Chưa có chức vụ', list: wk.users.filter(u => u.position === p) }));
  el.innerHTML = `<div class="page-head"><h1>Lịch ca</h1><div class="week-nav"><button data-w="-7" aria-label="Tuần trước">${back}</button><b>${dmy(from)} – ${dmy(to)}</b><button data-w="7" aria-label="Tuần sau">${ic('arrow')}</button><button data-w="0" class="sm">Tuần này</button></div></div>
    <div class="card"><h2>${gi('user')} Ca của tôi</h2><div class="my-week">${days.map(d => `<div class="mw-row ${d === td ? 'tdy' : ''}"><span class="mw-d"><b>${dow(d)}</b> ${dmy(d)}</span><span class="mw-s">${myOf(d).length ? myOf(d).map(s => `<span class="chip sm on ${shc(s.id)}">${esc(s.name)}${s.multi ? ' · ' + esc(shortBr(s.branch_name)) : ''} <small>${s.start}–${s.end}</small></span>`).join('') : '<span class="muted">Nghỉ</span>'}</span></div>`).join('')}</div></div>
    <div class="card"><h2>${gi('users')} Cả quán${wk.branches.length > 1 ? '' : ' · ' + esc(shortBr(wk.branch.name))}</h2>
      ${wk.branches.length > 1 ? `<div class="tabs tabs-br">${wk.branches.map(b => `<button data-br="${b.id}" class="${b.id === wk.branch.id ? 'on' : ''}">${esc(shortBr(b.name))}</button>`).join('')}</div>` : ''}
      <div class="plan-wrap"><table class="plan"><thead><tr><th>Nhân viên</th>${days.map(d => `<th class="${d === td ? 'tdy' : ''}">${dow(d)}<small>${dmy(d)}</small></th>`).join('')}</tr></thead>
      <tbody>${groups.map(g => `<tr class="grp"><th colspan="8">${esc(g.p)}</th></tr>${g.list.map(u => `<tr class="${u.id === me ? 'me-row' : ''}"><th class="who">${esc(u.name)}${u.id === me ? ' (bạn)' : ''}</th>${days.map(d => `<td class="cell ro">${shiftsOf(u.id, d).map(s => `<span class="chip sm on ${shc(s.id)}">${esc(s.name)}</span>`).join('') || '<span class="plus-ico">–</span>'}</td>`).join('')}</tr>`).join('')}`).join('')}</tbody></table></div></div>`;
  $$('[data-w]', el).forEach(b => b.onclick = () => { weekOf = b.dataset.w === '0' ? monday(td) : addDays(weekOf, Number(b.dataset.w)); lichCa(el); });
  $$('[data-br]', el).forEach(b => b.onclick = () => { pickBranch = Number(b.dataset.br); lichCa(el); });
}

// ---------- xin xét duyệt: ứng lương, chấm công bù ----------
export async function xinDuyet(el) {
  const list = await api('/api/requests');
  const desc = r => r.type === 'bu_cong' ? `${dmyFull(r.date)} · ${r.time_in}–${r.time_out}${r.shift_name ? ' · ' + esc(r.shift_name) : ''}` : r.type === 'ung_luong' ? `${dmyFull(r.date)} · ${vnd(r.amount)}`
    : r.type === 'nghi_phep' ? dmyFull(r.date) : `${dmyFull(r.date)} · ${num(r.hours)} giờ`;
  const paint = () => {
    el.innerHTML = `<div class="page-head"><h1>Xin xét duyệt</h1></div>
      <div class="grid4 two">${['ung_luong', 'bu_cong'].map(k => `<button class="req-btn" data-t="${k}">${gi(REQ_ICON[k])}<b>${REQ[k]}</b></button>`).join('')}</div>
      <div class="card"><h2>Đã gửi</h2>${list.length ? `<ul class="list">${list.map(r => `<li><span>${gi(REQ_ICON[r.type])}</span><div><b>${REQ[r.type]}</b><div class="muted">${desc(r)}${r.reason ? ' · ' + esc(r.reason) : ''}</div></div>
        <div style="text-align:right">${statusBadge(r.status)}${r.status === 'cho' ? `<div><button class="sm" data-cancel="${r.id}">Hủy</button></div>` : ''}</div></li>`).join('')}</ul>` : '<p class="empty">Chưa có yêu cầu nào.</p>'}</div>`;
    $$('[data-cancel]', el).forEach(b => b.onclick = safe(async () => {
      const id = Number(b.dataset.cancel), idx = list.findIndex(x => x.id === id);
      if (idx < 0) return;
      const [removed] = list.splice(idx, 1);
      paint();
      try {
        await post(`/api/requests/${id}/cancel`);
        toast('Đã hủy yêu cầu');
      } catch (e) {
        list.splice(idx, 0, removed);
        paint();
        throw e;
      }
    }));
    $$('.req-btn', el).forEach(b => b.onclick = () => requestForm(b.dataset.t, () => xinDuyet(el)));
  };
  paint();
}
async function requestForm(type, done) {
  const shifts = type === 'bu_cong' ? await api('/api/shifts') : [], td = today();
  const fields = type === 'bu_cong'
    ? `<p><label>Ngày</label><input id="d" type="date" max="${td}" value="${td}" required></p>
      <p><label>Ca</label><select id="sh"><option value="">Không chọn ca</option>${shifts.map(s => `<option value="${s.id}">${esc(s.name)}${s.multi ? ' · ' + esc(shortBr(s.branch_name)) : ''} (${s.start}–${s.end})</option>`).join('')}</select></p>
      <div class="row"><p><label>Giờ vào</label><input id="ti" type="time" required></p><p><label>Giờ ra</label><input id="to" type="time" required></p></div>`
    : `<input id="d" type="hidden" value="${td}"><p><label>Số tiền muốn ứng (₫)</label><input id="amt" inputmode="numeric" placeholder="500000" required></p>`;
  const d = modal(`<h2>${gi(REQ_ICON[type])} ${REQ[type]}</h2><form id="f">${fields}<p><label>Lý do${type === 'ung_luong' ? ' (không bắt buộc)' : ''}</label><textarea id="why" rows="2" ${type === 'ung_luong' ? '' : 'required'}></textarea></p>
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Gửi xin duyệt</button></div></form>`, 'dlg-sm');
  $('#f', d).onsubmit = safe(async e => {
    e.preventDefault(); const v = id => $('#' + id, d)?.value;
    await post('/api/requests', { type, date: v('d'), shift_id: v('sh') || null, time_in: v('ti'), time_out: v('to'), amount: v('amt'), reason: v('why') });
    d.close(); toast('Đã gửi, chờ quản lý duyệt'); done();
  });
}

// Gửi góp ý cho Tổng: chỉ quản lý cấp cao xem được.
export async function gopY(el) {
  const [brs, mine] = await Promise.all([api('/api/feedback/options'), api('/api/feedback/mine')]);
  el.innerHTML = `<div class="page-head"><h1>Gửi góp ý cho Tổng</h1></div>
    <div class="card"><form id="fb">
      <p><label>Góp ý về chi nhánh</label><select id="fbBr">${brs.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></p>
      <p><label>Nội dung góp ý</label><textarea id="fbText" rows="8" placeholder="Bạn muốn chia sẻ điều gì với Kẻng?" required></textarea></p>
      <button class="primary" style="width:100%">${ic('send')} Gửi góp ý</button></form>
      <p class="muted" style="margin:14px 0 0">Góp ý của bạn chỉ có quản lý cấp cao xem và ghi nhận. Kẻng luôn lắng nghe và tìm cách để mỗi bạn có một môi trường làm việc phát triển nhất. Cảm ơn bạn đã chia sẻ, mỗi ý kiến đều giúp Kẻng tốt hơn mỗi ngày.</p></div>
    <div class="card"><h2>${gi('clipboard')} Lịch sử góp ý của bạn</h2>${mine.length ? `<ul class="list">${mine.map(f => `<li><div style="flex:1;min-width:0"><div class="muted">${dmyFull(new Date(new Date(f.created_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10))} ${hhmm(f.created_at)} · ${esc(shortBr(f.branch_name))}</div><div style="white-space:pre-wrap;margin-top:4px">${esc(f.content)}</div></div>
      <span class="badge ${f.read ? 'ok' : 'warn'}">${f.read ? 'Đã đọc' : 'Chưa đọc'}</span></li>`).join('')}</ul>` : '<p class="muted">Bạn chưa gửi góp ý nào.</p>'}</div>`;
  $('#fb', el).onsubmit = safe(async e => {
    e.preventDefault(); await post('/api/feedback', { branch_id: $('#fbBr', el).value, content: $('#fbText', el).value });
    toast('Đã gửi góp ý, cảm ơn bạn!'); gopY(el);
  });
}

// ---------- booking khách của chi nhánh mình: hôm nay và 7 ngày tới; Leader được đổi trạng thái ----------
const BK = { moi: ['Mới', 'warn'], xacnhan: ['Đã xác nhận', 'accent'], daden: ['Đã đến', 'ok'], khongden: ['Không đến', 'bad'], huy: ['Đã hủy', ''] };
let bkBranch = 0; // 0 = mọi chi nhánh; giữ lại khi trang tự làm mới
export async function booking(el) {
  const { list } = await api('/api/bookings');
  const row = b => `<li><div style="flex:1;min-width:0"><b>${esc(b.time)} · ${esc(b.name)} · ${b.guests} khách</b>
      <div class="muted">${esc(shortBr(b.branch))}${b.phone ? ` · <a href="tel:${esc(b.phone)}">${esc(b.phone)}</a>` : ''}${b.note ? ' · ' + esc(b.note) : ''}</div>
      ${b.lead ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${['xacnhan', 'daden', 'khongden', 'huy'].filter(s => s !== b.status).map(s => `<button class="sm" data-bk="${b.id}" data-br="${b.branch_id}" data-st="${s}">${BK[s][0]}</button>`).join('')}</div>` : ''}</div>
    <span class="badge ${BK[b.status]?.[1] || ''}">${BK[b.status]?.[0] || esc(b.status)}</span></li>`;
  const paint = () => {
    const brs = ctx.shop.branches || [];
    if (bkBranch && !brs.some(b => b.id === bkBranch)) bkBranch = 0;
    const shown = bkBranch ? list.filter(b => b.branch_id === bkBranch) : list, days = [...new Set(shown.map(b => b.date))];
    const filter = brs.length > 1 ? `<div class="tabs tabs-br"><button data-fb="0" class="${bkBranch ? '' : 'on'}">Tất cả</button>${brs.map(b => `<button data-fb="${b.id}" class="${b.id === bkBranch ? 'on' : ''}">${esc(shortBr(b.name))} <small>${list.filter(x => x.branch_id === b.id).length}</small></button>`).join('')}</div>` : '';
    el.innerHTML = `<div class="page-head"><h1>Booking khách</h1></div>${filter}` + (days.map(d => `<div class="card"><h2>${gi('calendar')} ${d === today() ? 'Hôm nay' : dow(d)} ${dmy(d)}</h2><ul class="list">${shown.filter(b => b.date === d).map(row).join('')}</ul></div>`).join('') || '<div class="card empty">Chưa có booking nào trong 7 ngày tới.</div>');
    $$('[data-fb]', el).forEach(b => b.onclick = () => { bkBranch = Number(b.dataset.fb); paint(); });
    $$('[data-bk]', el).forEach(btn => btn.onclick = safe(async () => {
      const id = Number(btn.dataset.bk), br = Number(btn.dataset.br), next = btn.dataset.st;
      const item = list.find(x => x.id === id); if (!item) return;
      const prev = item.status;
      item.status = next;
      paint();
      try {
        await post(`/api/bookings/${id}/status`, { branch_id: br, status: next });
        toast('Đã cập nhật');
      } catch (e) {
        item.status = prev;
        paint();
        throw e;
      }
    }));
  };
  paint();
}
