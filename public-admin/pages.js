// Các màn hình của web QL Nhân Sự: tổng quan, duyệt, xếp ca tuần, bảng công, bảng lương, nhân viên, ca làm, cài đặt.
import { $, $$, api, post, esc, vnd, num, hhmm, dmy, dmyFull, today, addDays, monday, dow, monthOf, addMonth, monthLabel, initials, shc, back, REQ, REQ_ICON, PAY, payslipHtml, bankLine, qrImg, copyText,
  toast, safe, modal, confirmBox, download, XLSX_T, ic, gi, ctx, evalBody, bindEvalBody, getPositions, invalidatePositions, invalidatePending, swrGet } from '/core.js';
import { dayCost, shiftHours } from '/du-kien.js';

const monthNav = m => `<div class="week-nav"><button data-m="-1" aria-label="Tháng trước">${back}</button><b>${monthLabel(m)}</b><button data-m="1" aria-label="Tháng sau">${ic('arrow')}</button></div>`;
const sheetOf = (name, cols, rows) => ({ name, columns: cols.map(([label, type]) => ({ label, type })), header: cols.map(c => c[0]), rows });
const letter = name => {
  const raw = String(name ?? '').trim();
  const base = raw.replace(/\s*\([^)]*\)/g, ' ').trim() || raw.replace(/[()]/g, ' ').trim();
  const w = base.split(/\s+/).filter(Boolean).slice(-1)[0] || '';
  if (!w) return '?';
  return /^[A-Za-z0-9]{1,2}$/.test(w) ? w.toUpperCase() : w[0].toUpperCase();
};

// ---------- biểu đồ SVG tự vẽ ----------
function barChart(data, unit) {
  const W = 640, H = 230, L = 38, B = 28, T = 12, max = Math.max(1, ...data.map(d => d.v)), step = max <= 10 ? 2 : max <= 50 ? 10 : max <= 100 ? 20 : Math.ceil(max / 5 / 10) * 10;
  const top = Math.ceil(max / step) * step, bw = (W - L) / data.length, y = v => T + (H - T - B) * (1 - v / top);
  let g = ''; for (let v = 0; v <= top; v += step) g += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#e3d6c8" stroke-dasharray="${v ? '4 4' : '0'}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#84705f">${v}</text>`;
  const every = Math.ceil(data.length / 10);
  const bars = data.map((d, i) => `<g class="bar"><rect x="${L + i * bw + bw * .18}" y="${y(d.v)}" width="${bw * .64}" height="${Math.max(0, H - B - y(d.v))}" rx="5" fill="url(#bg)"><title>${d.label}: ${num(d.v)} ${unit}</title></rect>
    ${i % every === 0 ? `<text x="${L + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#84705f">${d.label}</text>` : ''}</g>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Biểu đồ cột"><defs><linearGradient id="bg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#d07a4a"/><stop offset="1" stop-color="#a9501f"/></linearGradient></defs>${g}${bars}</svg>`;
}
function donut(on, late) {
  const total = on + late, r = 52, c = 2 * Math.PI * r, p = total ? on / total : 0;
  return `<div class="donut"><svg viewBox="0 0 140 140" role="img" aria-label="Tỷ lệ đúng giờ"><circle cx="70" cy="70" r="${r}" fill="none" stroke="#f0c9a6" stroke-width="18"/>
    <circle cx="70" cy="70" r="${r}" fill="none" stroke="#00a888" stroke-width="18" stroke-linecap="round" stroke-dasharray="${c * p} ${c}" transform="rotate(-90 70 70)"/>
    <text x="70" y="68" text-anchor="middle" font-size="26" font-weight="800" fill="#33261b">${total ? Math.round(p * 100) : 0}%</text><text x="70" y="88" text-anchor="middle" font-size="11" fill="#84705f">đúng giờ</text></svg>
    <ul class="legend"><li><i style="background:#00a888"></i>Đúng giờ <b>${on}</b></li><li><i style="background:#f0c9a6"></i>Đi trễ <b>${late}</b></li></ul></div>`;
}
const hbars = (list, unit) => { const max = Math.max(1, ...list.map(x => x.hours)); return list.length ? `<div class="hbars">${list.map(x => `<div class="hb"><span>${esc(x.name)}</span><div class="track"><i style="width:${x.hours / max * 100}%"></i></div><b>${num(x.hours)} ${unit}</b></div>`).join('')}</div>` : '<p class="empty">Chưa có dữ liệu.</p>'; };

// ---------- tổng quan ----------
let dashDays = 7;
// Hiện ngay số lần trước (khóa thao tác) rồi vẽ lại bằng số mới, để khỏi ngồi chờ.
let seq = 0;
async function cachedFirst(el, url, paint) {
  const n = ++seq, here = location.hash;
  await swrGet(url, {
    freshMs: 10_000,
    signal: ctx.signal,
    onData(d, stale) {
      if (n !== seq || location.hash !== here) return;
      paint(d);
      if (stale) {
        [...el.children].forEach(c => (c.inert = true));
        el.insertAdjacentHTML('afterbegin', '<div class="notice">Đang cập nhật số liệu…</div>');
      }
    },
  });
}
export const tongQuan = el => cachedFirst(el, '/api/dashboard?days=' + dashDays, d => paintTongQuan(el, d));
function paintTongQuan(el, d) {
  const P = k => ctx.user.perms.includes(k); // Leader chỉ thấy phần được phép
  const kpi = (icon, label, val, note, cls = '') => `<div class="tile kpi ${cls}"><div class="kh">${gi(icon)}<span>${label}</span></div><div class="big">${val}</div><div class="muted">${note}</div></div>`;
  el.innerHTML = `<div class="page-head"><h1>Tổng quan</h1><div class="tabs">${[7, 30, 90].map(n => `<button data-n="${n}" class="${n === dashDays ? 'on' : ''}">${n} ngày</button>`).join('')}</div></div>
    <div class="kpis">${kpi('users', 'Đang làm việc', d.working.length, `trong ${d.staff} nhân viên`)}${kpi('clipboard', 'Đã chấm hôm nay', `${d.checked_today}/${d.rostered_today || d.checked_today}`, 'người có ca hôm nay')}
      ${kpi('alert', 'Đi trễ hôm nay', d.late_today, 'lượt chấm vào trễ', d.late_today ? 'warn' : '')}${!P('duyet') ? '' : d.pending ? kpi('bell', 'Chờ duyệt', d.pending, '<a href="#/duyet">Xem ngay</a>', 'warn') : kpi('checkc', 'Chờ duyệt', 0, 'không có việc tồn')}
      ${kpi('calendar', 'Đăng ký ca tuần sau', `${d.avail.submitted}/${d.avail.total}`, (P('xepca') ? `<a href="#/xep-ca">Xếp ca</a> tuần ${dmy(d.avail.week)}` : `tuần ${dmy(d.avail.week)}`))}${d.cost === null ? '' : kpi('cash', 'Lương tạm tính', vnd(d.cost), 'tháng ' + d.month.slice(5) + '/' + d.month.slice(0, 4))}</div>
    <div class="grid2"><div class="card"><h2>${gi('clock')} Giờ làm theo ngày</h2>${barChart(d.per_day.map(x => ({ label: dmy(x.date), v: x.hours })), 'giờ')}</div>
      <div class="card"><h2>${gi('checkc')} Đúng giờ trong tháng</h2>${donut(d.on_time.on, d.on_time.late)}</div></div>
    <div class="grid2"><div class="card"><h2>${gi('users')} Đang làm việc</h2>${d.working.length ? `<ul class="list">${d.working.map(w => `<li><span class="av">${esc(initials(w.name))}</span><div><b>${esc(w.name)}</b><div class="muted">${w.shift_name ? `<span class="chip sm on ${shc(w.shift_id)}">${esc(w.shift_name)}</span>` : 'Ngoài ca'} · vào ${hhmm(w.in_at)}${w.late_min ? ` · trễ ${w.late_min} phút` : ''}${w.suspect ? ' · <b class="minus">nghi chấm hộ</b>' : ''}</div></div>${P('chamthay') ? `<button class="sm" data-out="${w.user_id}">Chấm ra</button>` : ''}</li>`).join('')}</ul>` : '<p class="empty">Chưa ai đang làm.</p>'}
      ${ctx.user.perms.includes('chamthay') ? '<p><button class="sm" id="proxyIn">Chấm vào thay nhân viên</button></p>' : ''}</div>
      <div class="card"><h2>${gi('chart')} Giờ làm trong tháng</h2>${hbars(d.top, 'giờ')}</div></div>`;
  $$('[data-n]', el).forEach(b => b.onclick = () => { dashDays = Number(b.dataset.n); tongQuan(el); });
  $$('[data-out]', el).forEach(b => b.onclick = safe(async () => { await post('/api/chamthay', { user_id: Number(b.dataset.out) }); toast('Đã chấm ra'); tongQuan(el); }));
  const proxyBtn = $('#proxyIn', el); if (proxyBtn) proxyBtn.onclick = safe(async () => {
    const users = (await api('/api/users')).filter(u => u.active && !d.working.some(w => w.user_id === u.id));
    const m = modal(`<h2>Chấm vào thay</h2><ul class="list pick">${users.map(u => `<li><button data-u="${u.id}"><span class="av">${esc(initials(u.name))}</span>${esc(u.name)}</button></li>`).join('')}</ul><p><button data-close style="width:100%">Đóng</button></p>`, 'dlg-sm');
    $$('[data-u]', m).forEach(b => b.onclick = safe(async () => { await post('/api/chamthay', { user_id: Number(b.dataset.u) }); m.close(); toast('Đã chấm vào'); tongQuan(el); }));
  });
}

// ---------- duyệt: xin vào nhóm, ứng lương, chấm bù ----------
export async function duyet(el) {
  const [d, positions] = await Promise.all([api('/api/duyet'), getPositions()]);
  const desc = r => r.type === 'bu_cong' ? `${dmyFull(r.date)} · ${r.time_in}–${r.time_out}${r.shift_name ? ' · ' + esc(r.shift_name) : ''}` : r.type === 'ung_luong' ? `${dmyFull(r.date)} · ${vnd(r.amount)}` : dmyFull(r.date);
  const btns = (k, id) => `<div class="act"><button class="sm danger" data-no="${k}:${id}">Từ chối</button><button class="sm primary" data-ok="${k}:${id}">Duyệt</button></div>`;
  const empty = !d.joins.length && !d.requests.length;
  el.innerHTML = `<div class="page-head"><h1>Duyệt</h1></div>${empty ? '<div class="card empty">Không có việc nào đang chờ duyệt.</div>' : ''}
    ${d.joins.length ? `<div class="card"><h2>${gi('users')} Xin tham gia nhóm</h2><ul class="list">${d.joins.map(u => `<li><span class="av">${esc(initials(u.name))}</span><div><b>${esc(u.name)}</b><div class="muted">${esc(u.username)}${u.phone ? ' · ' + esc(u.phone) : ''}</div>
      <select class="pos-pick" data-pos="${u.id}" aria-label="Chức vụ">${positions.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>${btns('join', u.id)}</li>`).join('')}</ul></div>` : ''}
    ${d.requests.length ? `<div class="card"><h2>${gi('send')} Xin xét duyệt</h2><ul class="list">${d.requests.map(r => `<li><span>${gi(REQ_ICON[r.type])}</span><div><b>${esc(r.user_name)} · ${REQ[r.type]}</b><div class="muted">${desc(r)}${r.reason ? ' · ' + esc(r.reason) : ''}</div></div>${btns('req', r.id)}</li>`).join('')}</ul></div>` : ''}`;
  const act = (kind, id, approve) => ({ join: () => post(`/api/users/${id}/join`, { approve, position_id: Number($(`[data-pos="${id}"]`, el)?.value) }), req: () => post(`/api/requests/${id}/decide`, { approve }) })[kind]();
  $$('[data-ok],[data-no]', el).forEach(b => b.onclick = safe(async () => { const [k, id] = (b.dataset.ok || b.dataset.no).split(':'); await act(k, id, 'ok' in b.dataset); invalidatePending(); toast('ok' in b.dataset ? 'Đã duyệt' : 'Đã từ chối'); duyet(el); }));
}

// ---------- xếp ca tuần (theo chức vụ, có gợi ý lịch rảnh) ----------
let planWeek = monday(addDays(today(), 7));
export async function xepCa(el) {
  const from = planWeek, to = addDays(from, 6), td = today();
  const [users, shifts, rows, av, positions, st] = await Promise.all([api('/api/users'), api('/api/shifts'), api(`/api/roster?all=1&from=${from}&to=${to}`), api('/api/avail/all?week=' + from), getPositions(), api('/api/settings')]);
  const staff = users.filter(u => u.active), days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const freeOf = (uid, d) => av.items.filter(a => a.user_id === uid && a.date === d).map(a => shifts.find(s => s.id === a.shift_id)).filter(Boolean);
  const submitted = new Map(av.weeks.map(w => [w.user_id, w]));
  // dự kiến lương theo lịch đã xếp
  const std = Number(st.std_days) || 26, shiftsOf = (uid, d) => rows.filter(r => r.user_id === uid && r.date === d).map(r => shifts.find(s => s.id === r.shift_id)).filter(Boolean);
  const hoursOf = sh => sh.reduce((x, s) => x + shiftHours(s), 0);
  const est = d => staff.reduce((t, u) => { const sh = shiftsOf(u.id, d); if (sh.length) { t.people++; t.hours += hoursOf(sh); t.cost += dayCost(u, sh, std); } return t; }, { people: 0, hours: 0, cost: 0 });
  const totals = new Map(days.map(d => [d, est(d)])), week = [...totals.values()].reduce((x, t) => x + t.cost, 0);
  const weekOfUser = u => { const c = days.reduce((x, d) => x + dayCost(u, shiftsOf(u.id, d), std), 0), h = days.reduce((x, d) => x + hoursOf(shiftsOf(u.id, d)), 0); return c || h ? `<b>${vnd(c)}</b><small>${num(h)} giờ</small>` : '–'; };
  const cell = (u, d) => { const rs = rows.filter(r => r.user_id === u.id && r.date === d), fr = freeOf(u.id, d);
    return `<td class="cell ${d < td ? 'ro' : ''}" data-u="${u.id}" data-d="${d}">${rs.map(r => { const s = shifts.find(x => x.id === r.shift_id); return s ? `<span class="chip sm on ${shc(s.id)}">${esc(s.name)}</span>` : ''; }).join('')}
      ${fr.length ? `<div class="frees" title="Rảnh: ${esc(fr.map(s => s.name).join(', '))}">${fr.map(s => `<i class="${shc(s.id)}">${esc(letter(s.name))}</i>`).join('')}</div>` : ''}${!rs.length && !fr.length ? `<span class="plus-ico">${d < td ? '–' : '+'}</span>` : ''}</td>`; };
  const groups = [...positions.map(p => ({ p, list: staff.filter(u => u.position_id === p.id) })), { p: { name: 'Chưa có chức vụ' }, list: staff.filter(u => !positions.some(p => p.id === u.position_id)) }].filter(g => g.list.length);
  el.innerHTML = `<div class="page-head"><h1>Xếp ca tuần</h1><div class="week-nav"><button data-w="-7" aria-label="Tuần trước">${back}</button><b>${dmy(from)} – ${dmy(to)}</b><button data-w="7" aria-label="Tuần sau">${ic('arrow')}</button><button data-w="0" class="sm">Tuần sau</button></div></div>
    <div class="card"><div class="legend-row">${shifts.map(s => `<span class="chip sm on ${shc(s.id)}">${esc(s.name)}</span>`).join('')}<span class="free-key"><i>S</i> Nhân viên báo rảnh ca đó</span><span class="muted">Bấm vào ô để chọn ca. Ngày đã qua bị khóa.</span>
      <button class="sm" id="copy" style="margin-left:auto">${ic('undo')} Chép từ tuần trước</button></div>
      <div class="plan-wrap"><table class="plan"><thead><tr><th>Nhân viên</th>${days.map(d => `<th class="${d === td ? 'tdy' : ''}">${dow(d)}<small>${dmy(d)}</small></th>`).join('')}<th>Cả tuần<small>dự kiến</small></th></tr></thead>
      <tbody>${groups.map(g => `<tr class="grp"><th colspan="9">${esc(g.p.name)}</th></tr>${g.list.map(u => `<tr><th class="who">${esc(u.name)}${submitted.has(u.id) ? '' : ' <span class="nosub" title="Chưa gửi đăng ký ca tuần này">•</span>'}</th>${days.map(d => cell(u, d)).join('')}<td class="wk">${weekOfUser(u)}</td></tr>`).join('')}`).join('')}</tbody><tfoot><tr class="est"><th class="who">Dự kiến lương</th>${days.map(d => { const t = totals.get(d); return `<td>${t.people ? `<b>${vnd(t.cost)}</b><small>${t.people} người · ${num(t.hours)} giờ</small>` : '–'}</td>`; }).join('')}<td class="wk"><b>${vnd(week)}</b><small>cả quán</small></td></tr></tfoot></table></div>
      <p class="muted" style="margin:10px 0 0">Dự kiến tính theo lịch đã xếp, chưa gồm phạt trễ, thưởng, trừ.</p></div>
    <div class="card"><h2>${gi('calendar')} Đăng ký ca tuần ${dmy(from)} – ${dmy(to)}</h2><p class="muted">${av.open_now ? 'Đang mở đăng ký, đóng hết Chủ nhật.' : 'Cửa đăng ký tuần này đang đóng (mở từ thứ 6 hằng tuần). Bạn có thể mở lại cho từng người.'}</p>
      <ul class="list">${staff.map(u => { const w = submitted.get(u.id); return `<li><span class="av">${esc(initials(u.name))}</span><div><b>${esc(u.name)}</b><div class="muted">${w ? `Đã gửi ${new Date(w.submitted_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}${w.note ? ' · “' + esc(w.note) + '”' : ''}` : 'Chưa gửi đăng ký'}</div></div>
        ${av.open_now || av.unlocked.includes(u.id) ? `<span class="badge ${w ? 'ok' : 'warn'}">${av.unlocked.includes(u.id) && !av.open_now ? 'Đã mở lại' : w ? 'Xong' : 'Chờ'}</span>` : `<button class="sm" data-unlock="${u.id}">Mở lại</button>`}</li>`; }).join('')}</ul></div>`;
  $$('[data-w]', el).forEach(b => b.onclick = () => { planWeek = b.dataset.w === '0' ? monday(addDays(td, 7)) : addDays(planWeek, Number(b.dataset.w)); xepCa(el); });
  $$('[data-unlock]', el).forEach(b => b.onclick = safe(async () => { await post('/api/avail/unlock', { user_id: Number(b.dataset.unlock), week: from }); toast('Đã mở lại đăng ký ca cho nhân viên này'); xepCa(el); }));
  $('#copy', el).onclick = safe(async () => {
    if (!await confirmBox('Chép ca đã xếp của tuần trước sang tuần này? Ca đã có sẽ được giữ nguyên.')) return;
    const r = await post('/api/roster/copy-week', { from: addDays(from, -7), to: from }); toast(`Đã chép ${r.copied} ca`); xepCa(el);
  });
  $$('td.cell:not(.ro)', el).forEach(td => td.onclick = () => {
    const u = staff.find(x => x.id === Number(td.dataset.u)), d = td.dataset.d, have = new Set(rows.filter(r => r.user_id === u.id && r.date === d).map(r => r.shift_id)), fr = new Set(freeOf(u.id, d).map(s => s.id)), w = submitted.get(u.id);
    const m = modal(`<h2>${esc(u.name)} · ${dow(d)} ${dmyFull(d)}</h2>${w?.note ? `<p class="muted">Ghi chú của nhân viên: “${esc(w.note)}”</p>` : ''}${w ? '' : '<p class="muted">Nhân viên này chưa gửi đăng ký ca tuần này.</p>'}
      <form id="f"><div class="checks">${shifts.map(s => `<label class="check"><input type="checkbox" value="${s.id}" ${have.has(s.id) ? 'checked' : ''}> <span><b>${esc(s.name)}</b> ${s.start}–${s.end}${fr.has(s.id) ? ' <span class="badge ok">rảnh</span>' : w ? ' <span class="badge">không đăng ký</span>' : ''}</span></label>`).join('')}</div>
      <p id="est" class="muted" aria-live="polite"></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    const preview = () => { const ids = $$('input:checked', m).map(i => Number(i.value)), mine = dayCost(u, shifts.filter(s => ids.includes(s.id)), std);
      $('#est', m).innerHTML = `Dự kiến người này: <b>${vnd(mine)}</b> · cả ngày sẽ là <b>${vnd(totals.get(d).cost - dayCost(u, shiftsOf(u.id, d), std) + mine)}</b>`; };
    $$('input', m).forEach(i => i.onchange = preview); preview();
    $('#f', m).onsubmit = safe(async e => { e.preventDefault(); await post('/api/roster/set', { user_id: u.id, date: d, shift_ids: $$('input:checked', m).map(i => Number(i.value)) }); m.close(); xepCa(el); });
  });
}

// ---------- bảng công ----------
let ccMonth = monthOf(today());
export async function bangCong(el) {
  const [data, shifts] = await Promise.all([api('/api/bangcong?month=' + ccMonth), api('/api/shifts')]);
  const sum = u => { const c = data.checkins.filter(x => x.user_id === u.id), done = c.filter(x => x.out_at);
    return { u, days: new Set(done.map(x => x.date)).size, hours: done.reduce((a, x) => a + (new Date(x.out_at) - new Date(x.in_at)) / 3600e3, 0), late: c.filter(x => x.late_min).length, lateMin: c.reduce((a, x) => a + x.late_min, 0),
      early: c.filter(x => x.early_min).length, forgot: c.filter(x => x.forgot).length, suspect: c.filter(x => x.suspect).length, list: c }; };
  const rows = data.users.map(sum);
  el.innerHTML = `<div class="page-head"><h1>Bảng công</h1>${monthNav(ccMonth)}<button id="xl">${ic('upload')} Xuất Excel</button></div>
    ${data.locked ? `<div class="card note-lock">${gi('key')} Tháng này đã chốt lương nên không sửa được công. Muốn sửa, mở chốt ở <a href="#/bang-luong">Bảng lương</a>.</div>` : ''}
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Nhân viên</th><th>Chức vụ</th><th class="num">Ngày công</th><th class="num">Giờ làm</th><th class="num">Đi trễ</th><th class="num">Về sớm</th><th class="num">Quên ra ca</th><th class="num">Nghi chấm hộ</th></tr></thead>
    <tbody>${rows.map(r => `<tr class="click" data-u="${r.u.id}"><td><b>${esc(r.u.name)}</b></td><td>${esc(r.u.position || '')}</td><td class="num">${r.days}</td><td class="num">${num(r.hours)}</td><td class="num">${r.late ? `<span class="minus">${r.late} (${r.lateMin}p)</span>` : 0}</td>
      <td class="num">${r.early || 0}</td><td class="num">${r.forgot ? `<span class="minus">${r.forgot}</span>` : 0}</td><td class="num">${r.suspect ? `<span class="minus">${r.suspect}</span>` : 0}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted">Bấm vào một nhân viên để xem lịch tháng (giờ công, tiền, trạng thái), sửa giờ, thêm chấm công và thưởng, phạt theo ngày.</p></div>`;
  $$('[data-m]', el).forEach(b => b.onclick = () => { ccMonth = addMonth(ccMonth, Number(b.dataset.m)); bangCong(el); });
  $('#xl', el).onclick = safe(async () => {
    const { buildXlsx } = await import('/xlsx-lite.js');
    download(new Blob([buildXlsx([
      sheetOf('Tong_hop', [['Nhân viên', 'text'], ['Chức vụ', 'text'], ['Ngày công', 'int'], ['Giờ làm', 'qty'], ['Số lần trễ', 'int'], ['Phút trễ', 'int'], ['Về sớm', 'int'], ['Quên ra ca', 'int'], ['Nghi chấm hộ', 'int']], rows.map(r => [r.u.name, r.u.position || '', r.days, Math.round(r.hours * 100) / 100, r.late, r.lateMin, r.early, r.forgot, r.suspect])),
      sheetOf('Chi_tiet', [['Nhân viên', 'text'], ['Ngày', 'text'], ['Ca', 'text'], ['Giờ vào', 'text'], ['Giờ ra', 'text'], ['Phút trễ', 'int'], ['Phút về sớm', 'int'], ['Ghi chú', 'text']],
        data.checkins.map(c => [data.users.find(u => u.id === c.user_id)?.name || '', c.date, c.shift_name || 'Ngoài ca', hhmm(c.in_at), c.out_at ? hhmm(c.out_at) : c.forgot ? 'Quên ra ca' : 'Đang làm', c.late_min, c.early_min, c.note || ''])),
    ])], { type: XLSX_T }), `keng-nv_bang-cong_${ccMonth}.xlsx`);
  });
  el.ccList = uid => ccDetail(uid, rows, shifts, () => bangCong(el), data.locked); // gán lại mỗi lần vẽ để danh sách luôn là số mới
  $$('tr.click', el).forEach(tr => tr.onclick = safe(() => { const uid = Number(tr.dataset.u); return lichThang(uid, rows.find(r => r.u.id === uid).u.name, () => bangCong(el), id => el.ccList(id)); }));
}
function ccDetail(uid, rows, shifts, done, locked) {
  const r = rows.find(x => x.u.id === uid);
  const vnDate = iso => iso ? new Date(new Date(iso).getTime() + 7 * 3600e3).toISOString().slice(0, 10) : '';
  const outLabel = c => {
    if (!c.out_at) return c.forgot ? '<span class="badge bad">Quên ra ca</span>' : '<span class="badge warn">Đang làm</span>';
    const od = vnDate(c.out_at);
    return hhmm(c.out_at) + (od && od !== c.date ? ` <span class="badge warn">${dmy(od)}</span>` : '') + (c.early_min ? ` <span class="minus">−${c.early_min}p</span>` : '');
  };
  const tags = c => {
    const out = [];
    if (c.forgot && c.out_at) out.push(`<span class="badge bad">${c.shift_id ? 'Hệ thống tự đóng · quên chấm ra >90p' : 'Hệ thống tự đóng · quên chấm ra >16h'}</span>`);
    if (c.suspect) out.push('<span class="badge bad">Nghi chấm hộ</span>');
    if (c.manual) out.push(`<span class="badge">Sửa tay${c.by_name ? ' · ' + esc(c.by_name) : ''}</span>`);
    else if (c.by_user_id || /Chấm (vào|ra) thay/i.test(c.note || '')) out.push(`<span class="badge warn">Chấm thay${c.by_name ? ' bởi ' + esc(c.by_name) : ''}</span>`);
    if (c.note) out.push(`<div class="muted" style="font-size:12px;margin-top:2px">${esc(c.note)}</div>`);
    return out.join(' ');
  };
  const m = modal(`<div class="page-head"><h2 style="margin:0">${esc(r.u.name)} · ${monthLabel(ccMonth)}</h2>${locked ? '' : `<button class="sm primary" id="add">${ic('plus')} Thêm bản ghi</button>`}</div>
    <div class="table-wrap"><table><thead><tr><th>Ngày</th><th>Ca</th><th>Vào</th><th>Ra</th><th></th><th></th></tr></thead><tbody>
    ${r.list.map(c => `<tr><td>${dow(c.date)} ${dmy(c.date)}</td><td>${esc(c.shift_name || 'Ngoài ca')}</td><td>${hhmm(c.in_at)}${c.late_min ? ` <span class="minus">+${c.late_min}p</span>` : ''}</td>
      <td>${outLabel(c)}</td>
      <td>${tags(c)}</td><td class="num">${locked ? '' : `<button class="sm" data-e="${c.id}">Sửa</button>`}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Chưa có bản ghi.</td></tr>'}</tbody></table></div>
    <p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p>`, 'dlg-lg');
  const form = c => ccForm({ uid, name: r.u.name, c, shifts, after: () => { m.close(); done(); } });
  $('#add', m)?.addEventListener('click', () => form(null));
  $$('[data-e]', m).forEach(b => b.onclick = () => form(r.list.find(c => c.id === Number(b.dataset.e))));
}
// Khung sửa / thêm một bản ghi chấm công. c = bản ghi cũ (null: thêm mới, lấy sẵn date, shiftId, timeIn, timeOut).
function ccForm({ uid, name, c, shifts, after, date = today(), shiftId = null, timeIn = '', timeOut = '' }) {
  const d = modal(`<h2>${c ? 'Sửa bản ghi' : 'Thêm bản ghi'} · ${esc(name)}</h2><form id="f">
      <div class="row"><p><label>Ngày</label><input id="d" type="date" value="${c?.date || date}" required></p><p><label>Ca</label><select id="sh"><option value="">Ngoài ca</option>${shifts.map(s => `<option value="${s.id}" ${(c ? c.shift_id : shiftId) === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></p></div>
      <div class="row"><p><label>Giờ vào</label><input id="ti" type="time" value="${c ? hhmm(c.in_at) : timeIn}" required></p><p><label>Giờ ra (trống nếu chưa ra)</label><input id="to" type="time" value="${c?.out_at ? hhmm(c.out_at) : timeOut}"></p></div>
      <p><label>Ghi chú</label><input id="note" value="${esc(c?.note || '')}"></p>
      <div class="row">${c ? '<button type="button" class="danger" id="del">Xóa</button>' : ''}<button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); const body = { user_id: uid, date: $('#d', d).value, shift_id: $('#sh', d).value || null, time_in: $('#ti', d).value, time_out: $('#to', d).value, note: $('#note', d).value };
      await post(c ? `/api/checkins/${c.id}` : '/api/checkins', body); d.close(); toast('Đã lưu'); after(); });
  $('#del', d)?.addEventListener('click', safe(async () => { if (!await confirmBox('Xóa bản ghi này?')) return; await post(`/api/checkins/${c.id}/delete`); d.close(); after(); }));
}

// ---------- bảng lương: chốt cuối tháng, gửi phiếu, xuất PDF/PNG (mỗi chi nhánh một phần của phiếu) ----------
let lgMonth = monthOf(today());
const slipBadge = s => !s.full ? '<span class="badge">Chi nhánh phụ</span>' : s.sent_at ? '<span class="badge ok">Đã xác nhận</span>' : s.locked ? '<span class="badge accent">Đã chốt</span>' : '<span class="badge">Tạm tính</span>';
export const bangLuong = el => cachedFirst(el, '/api/luong?month=' + lgMonth, d => paintBangLuong(el, d));
function paintBangLuong(el, { locked, list, confirm }) {
  const mains = list.filter(p => p.is_main), sec = k => list.reduce((a, p) => a + (p.sec?.[k] || 0), 0), full = k => mains.reduce((a, p) => a + (p.slip[k] || 0), 0);
  el.innerHTML = `<div class="page-head"><h1>Bảng lương</h1>${monthNav(lgMonth)}<button id="xl">${ic('upload')} Xuất Excel</button></div>
    ${confirm.total && lgMonth < today().slice(0, 7) ? `<div class="card lock-bar" style="${confirm.sent < confirm.total ? (confirm.overdue ? 'border-color:var(--danger,#b3261e)' : 'border-color:var(--warn,#c77700)') : ''}"><div>${gi('receipt')} <b>Xác nhận phiếu lương:</b> đã xác nhận ${confirm.sent}/${confirm.total} phiếu. ${confirm.sent >= confirm.total ? 'Nhân viên sẽ thấy phiếu từ đầu ngày ' + dmyFull(confirm.release) + '.' : confirm.overdue ? '<b class="minus">Đã quá hạn (hết ngày ' + dmyFull(confirm.deadline) + ').</b> Hãy xác nhận ngay.' : 'Hạn chậm nhất hết ngày ' + dmyFull(confirm.deadline) + '. Nhân viên sẽ thấy phiếu từ đầu ngày ' + dmyFull(confirm.release) + '.'}</div></div>` : ''}<div class="card lock-bar"><div>${locked ? `${gi('key')} <b>Đã chốt lương</b> ${monthLabel(lgMonth)} của chi nhánh này. Số công, thưởng, trừ đã khóa.` : `${gi('clock')} <b>Đang tạm tính.</b> Hệ thống tự chốt vào ngày cuối tháng, bạn cũng có thể chốt ngay.`}</div>
      <div class="row-btn">${locked ? `<button id="send" class="primary">${ic('send')} Xác nhận phiếu lương</button><button id="unlock" class="danger">Mở chốt</button>` : '<button id="lock" class="primary">Chốt tháng này</button>'}</div></div>
    <div class="kpis"><div class="tile"><div class="muted">Lương tại chi nhánh này</div><div class="big">${vnd(sec('subtotal'))}</div></div><div class="tile"><div class="muted">Đã ứng (NV chi nhánh chính)</div><div class="big">${vnd(full('advance'))}</div></div>
      <div class="tile"><div class="muted">Đã trả</div><div class="big">${vnd(full('paid'))}</div></div><div class="tile accent"><div class="muted">Còn phải trả</div><div class="big">${vnd(full('due'))}</div></div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Nhân viên</th><th>Phiếu</th><th class="num">Công</th><th class="num">Giờ</th><th class="num">Lương cơ bản</th><th class="num">Thưởng, PC</th><th class="num">Trừ</th><th class="num">Lương tại CN</th><th class="num">Tổng phiếu</th><th class="num">Còn lại</th></tr></thead>
    <tbody>${list.map(p => { const s = p.sec; return `<tr class="click" data-u="${p.user_id}"><td><b>${esc(p.name)}</b><div class="muted">${esc(p.position)} · ${s ? PAY[s.pay_type] : ''}</div></td><td>${slipBadge(p.slip)}</td><td class="num">${s?.days ?? 0}</td><td class="num">${num(s?.hours)}</td><td class="num">${vnd(s?.base)}</td>
      <td class="num plus">${s?.plus ? vnd(s.plus) : ''}</td><td class="num minus">${s && s.minus + s.late_fine ? vnd(s.minus + s.late_fine) : ''}</td><td class="num"><b>${vnd(s?.subtotal)}</b></td>
      <td class="num">${p.is_main ? vnd(p.slip.total) : '<span class="muted">—</span>'}</td><td class="num">${!p.is_main ? '<span class="muted">CN chính trả</span>' : p.slip.due <= 0 && p.slip.total > 0 ? '<span class="badge ok">Đã trả đủ</span>' : `<b>${vnd(p.slip.due)}</b>`}</td></tr>`; }).join('')}</tbody></table></div>
      <p class="muted">Bấm vào một dòng để xem phiếu lương, thêm thưởng hoặc khoản trừ của chi nhánh này. Nhân viên làm nhiều chi nhánh có một phiếu chung: quản lý chi nhánh chính gửi phiếu và trả lương, các chi nhánh phụ chỉ thấy phần của mình.</p></div>`;
  $$('[data-m]', el).forEach(b => b.onclick = () => { lgMonth = addMonth(lgMonth, Number(b.dataset.m)); bangLuong(el); });
  $('#lock', el)?.addEventListener('click', safe(async () => { if (!await confirmBox(`Chốt lương ${monthLabel(lgMonth)} của chi nhánh này? Sau khi chốt, công, thưởng, trừ sẽ bị khóa.`)) return; await post('/api/luong/lock', { month: lgMonth }); toast('Đã chốt lương'); bangLuong(el); }));
  $('#unlock', el)?.addEventListener('click', safe(async () => { if (!await confirmBox('Mở chốt? Phần lương đã chốt và các phiếu đã gửi của chi nhánh này sẽ bị xóa, bạn phải chốt và gửi lại.')) return; await post('/api/luong/unlock', { month: lgMonth }); toast('Đã mở chốt'); bangLuong(el); }));
  $('#send', el)?.addEventListener('click', safe(async () => { if (!await confirmBox('Xác nhận phiếu lương cho nhân viên có chi nhánh chính là chi nhánh này? Nhân viên sẽ thấy phiếu từ đầu ngày 4.')) return; const r = await post('/api/luong/send', { month: lgMonth }); toast(`Đã xác nhận ${r.sent} phiếu lương${r.skipped ? `, ${r.skipped} phiếu chờ chi nhánh khác chốt` : ''}`); bangLuong(el); }));
  $('#xl', el).onclick = safe(async () => {
    const { buildXlsx } = await import('/xlsx-lite.js');
    download(new Blob([buildXlsx([sheetOf('Bang_luong', [['Nhân viên', 'text'], ['Chức vụ', 'text'], ['Kiểu lương', 'text'], ['Ngày công', 'int'], ['Giờ làm', 'qty'], ['Lương cơ bản', 'money'], ['Thưởng, phụ cấp', 'money'], ['Khoản trừ', 'money'], ['Trừ đi muộn, về sớm', 'money'], ['Lương tại chi nhánh', 'money'], ['Chi nhánh chính', 'text'], ['Tổng phiếu', 'money'], ['Đã ứng', 'money'], ['Đã trả', 'money'], ['Còn phải trả', 'money']],
      list.map(p => { const s = p.sec || {}; return [p.name, p.position, PAY[s.pay_type] || '', s.days, s.hours, s.base, s.plus, s.minus, s.late_fine, s.subtotal, p.is_main ? 'Có' : 'Không', p.is_main ? p.slip.total : '', p.is_main ? p.slip.advance : '', p.is_main ? p.slip.paid : '', p.is_main ? p.slip.due : '']; }))])], { type: XLSX_T }), `keng-nv_bang-luong_${lgMonth}.xlsx`);
  });
  $$('tr.click', el).forEach(tr => tr.onclick = () => slip(list.find(p => p.user_id === Number(tr.dataset.u)), () => bangLuong(el)));
}
// Lịch tháng của một nhân viên: mỗi ô tô màu theo trạng thái, hiện giờ công và tiền; bấm ngày xem chi tiết, tải Excel.
const LT = { di: ['Đi làm', 'lt-di'], dang: ['Đang làm', 'lt-dang'], quen: ['Quên chấm ra', 'lt-quen'], chua: ['Chưa chấm', 'lt-chua'], sap: ['Có ca sắp tới', 'lt-sap'] };
const kfmt = n => n >= 1000 ? (Math.round(n / 100) / 10).toString().replace('.', ',') + 'K' : String(n);
// Thưởng/phạt của một ngày là khoản cộng trừ trong tháng có ghi chú bắt đầu bằng "dd/mm ".
const KIND = { thuong: 'Thưởng', phucap: 'Phụ cấp', tru: 'Phạt' };
const adjDay = a => { const x = /^(\d\d)\/(\d\d) /.exec(a.note || ''); return x && x[2] === ccMonth.slice(5) ? ccMonth + '-' + x[1] : ''; };
const adjNet = list => list.reduce((s, a) => s + (a.kind === 'tru' ? -a.amount : a.amount), 0);
// onChange: vẽ lại Bảng công phía sau sau khi sửa; onList: mở danh sách bản ghi (sửa, nhãn nghi chấm hộ…); sel: ngày đang mở.
async function lichThang(uid, name, onChange, onList, sel = '') {
  const canCong = ctx.user.perms.includes('bangcong');
  const [d, shifts] = await Promise.all([api(`/api/luong/lich?user_id=${uid}&month=${ccMonth}`), canCong ? api('/api/shifts') : []]), by = Object.fromEntries(d.days.map(x => [x.date, x]));
  const adjOf = dt => d.adjustments.filter(a => adjDay(a) === dt), dayPay = (x, dt) => (x ? x.amount - x.fine : 0) + adjNet(adjOf(dt));
  const first = ccMonth + '-01', lead = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7, n = new Date(Date.UTC(+ccMonth.slice(0, 4), +ccMonth.slice(5), 0)).getUTCDate();
  const cell = i => { const dt = ccMonth + '-' + String(i).padStart(2, '0'), x = by[dt], has = x && (x.hours || x.amount), extra = adjOf(dt).length;
    return `<button type="button" class="lt-cell ${LT[x?.status]?.[1] || ''} ${dt === today() ? 'lt-today' : ''}" data-d="${dt}"><b>${i}</b><span>${has ? num(x.hours) + 'h' : ''}</span><span>${has || extra ? kfmt(dayPay(x, dt)) + (extra ? '*' : '') : ''}</span>${x?.late_min ? '<i class="lt-dot"></i>' : ''}</button>`; };
  const m = modal(`<h2>${esc(name)} · ${monthLabel(ccMonth)}</h2>
    <div class="lt-grid">${['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map(x => `<small class="muted">${x}</small>`).join('')}${'<i></i>'.repeat(lead)}${Array.from({ length: n }, (_, i) => cell(i + 1)).join('')}</div>
    <div class="lt-legend">${Object.values(LT).map(([t, c]) => `<span><i class="lt-sw ${c}"></i>${t}</span>`).join('')}<span><i class="lt-dot"></i>Đi trễ</span></div>
    <div id="lt-info" class="muted" style="min-height:44px">Bấm vào một ngày để xem chi tiết.</div>
    <div class="kpis"><div class="tile"><div class="muted">Ngày công</div><div class="big">${d.worked}</div></div><div class="tile"><div class="muted">Tổng giờ</div><div class="big">${num(d.hours)}</div></div>
      <div class="tile accent"><div class="muted">Tiền công (trừ phạt trễ)</div><div class="big">${vnd(d.amount - d.fine)}</div></div>
      <div class="tile"><div class="muted">Thưởng, phạt cả tháng</div><div class="big">${vnd(adjNet(d.adjustments))}</div></div></div>
    <p class="muted" style="margin-top:0">Dấu * là ngày có thưởng hoặc phạt, đã cộng vào tiền của ô. ${d.locked ? 'Tháng đã chốt lương nên không sửa được.' : ''}${d.pay_type === 'thang' ? ' Lương tháng chia đều theo số ngày chuẩn.' : ''}</p>
    <div class="row"><button id="ltds">${ic('clipboard')} Danh sách bản ghi</button><button id="ltxl">${ic('upload')} Tải Excel</button><button data-close>Đóng</button></div>`, 'dlg-lg');
  const reopen = dt => { m.close(); onChange(); safe(() => lichThang(uid, name, onChange, onList, dt))(); };
  const show = dt => { const x = by[dt], edit = !d.locked, box = $('#lt-info', m);
    box.innerHTML = `<b>${dow(dt)} ${dmy(dt)}</b> · ${x ? LT[x.status][0] : 'không có ca, không chấm công'}${(x?.items || []).map(r => `<div>${esc(r.shift_name || 'Ngoài ca')} · ${hhmm(r.in_at)}–${r.out_at ? hhmm(r.out_at) : 'đang làm'}${r.out_at ? ` (${num(r.hours)} giờ) · ${vnd(r.amount)}` : ''}${r.late_min ? ` · <span class="minus">trễ ${r.late_min} phút${r.fine ? ', phạt ' + vnd(r.fine) : ''}</span>` : ''}${edit && canCong ? ` <button type="button" class="sm" data-ci="${r.id}">Sửa</button>` : ''}</div>`).join('')}${x && !x.items.length ? `<div>Có ca ${esc(x.shifts.join(', '))}, chưa chấm công.</div>` : ''}
      ${adjOf(dt).map(a => `<div>${KIND[a.kind]}: <b class="${a.kind === 'tru' ? 'minus' : 'plus'}">${a.kind === 'tru' ? '−' : '+'}${vnd(a.amount)}</b> · ${esc(a.note.slice(6))}${edit ? ` <button type="button" class="sm danger" data-xa="${a.id}">Xóa</button>` : ''}</div>`).join('')}
      ${edit ? `<div class="row-btn" style="margin:8px 0">${canCong && dt <= today() ? `<button type="button" class="sm" id="lt-add">${ic('plus')} Thêm chấm công</button>` : ''}<button type="button" class="sm primary" id="lt-adj">${ic('plus')} Thưởng / phạt</button></div>` : ''}`;
    $$('[data-ci]', box).forEach(b => b.onclick = () => ccForm({ uid, name, c: { ...x.items.find(r => r.id === Number(b.dataset.ci)), date: dt }, shifts, after: () => reopen(dt) }));
    $$('[data-xa]', box).forEach(b => b.onclick = safe(async () => { if (!await confirmBox('Xóa khoản này?')) return; await post(`/api/luong/adjust/${b.dataset.xa}/delete`); reopen(dt); }));
    $('#lt-add', box)?.addEventListener('click', () => { const s = x?.items.length ? null : x?.plan[0]; ccForm({ uid, name, shifts, date: dt, shiftId: s?.shift_id ?? null, timeIn: s?.start || '', timeOut: s?.end || '', after: () => reopen(dt) }); });
    $('#lt-adj', box)?.addEventListener('click', () => {
      const f = modal(`<h2>Thưởng / phạt ngày ${dmy(dt)}</h2><form id="fd"><p><label>Loại</label><select id="k"><option value="thuong">Thưởng</option><option value="phucap">Phụ cấp</option><option value="tru">Phạt / trừ</option></select></p>
        <p><label>Số tiền</label><input id="amt" type="number" min="1" inputmode="numeric" required></p><p><label>Lý do</label><input id="why" maxlength="90" required></p>
        <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
      $('#fd', f).onsubmit = safe(async e => { e.preventDefault(); await post('/api/luong/adjust', { user_id: uid, month: ccMonth, kind: $('#k', f).value, amount: $('#amt', f).value, note: `${dt.slice(8)}/${dt.slice(5, 7)} ${$('#why', f).value.trim()}` }); f.close(); toast('Đã lưu'); reopen(dt); });
    });
  };
  $$('.lt-cell', m).forEach(b => b.onclick = () => show(b.dataset.d));
  if (sel) show(sel);
  $('#ltds', m).onclick = () => { m.close(); onList(uid); };
  $('#ltxl', m).onclick = safe(async () => {
    const { buildXlsx } = await import('/xlsx-lite.js');
    const rows = d.days.flatMap(x => x.items.length ? x.items.map(r => [x.date, dow(x.date), LT[x.status][0], r.shift_name || 'Ngoài ca', hhmm(r.in_at), r.out_at ? hhmm(r.out_at) : '', r.hours, r.amount, r.late_min, r.fine]) : [[x.date, dow(x.date), LT[x.status][0], x.shifts.join(', '), '', '', 0, 0, 0, 0]]);
    for (const a of d.adjustments) rows.push([adjDay(a) || 'Cả tháng', '', KIND[a.kind], a.note || '', '', '', 0, 0, 0, 0, a.kind === 'tru' ? 0 : a.amount, a.kind === 'tru' ? a.amount : 0]);
    rows.push(['Tổng', '', '', '', '', '', d.hours, d.amount, '', d.fine, d.adjustments.filter(a => a.kind !== 'tru').reduce((s, a) => s + a.amount, 0), d.adjustments.filter(a => a.kind === 'tru').reduce((s, a) => s + a.amount, 0)]);
    download(new Blob([buildXlsx([sheetOf('Lich_thang', [['Ngày', 'text'], ['Thứ', 'text'], ['Trạng thái', 'text'], ['Ca', 'text'], ['Giờ vào', 'text'], ['Giờ ra', 'text'], ['Giờ làm', 'qty'], ['Tiền công', 'money'], ['Phút trễ', 'int'], ['Phạt trễ', 'money'], ['Thưởng, phụ cấp', 'money'], ['Phạt, trừ', 'money']], rows.map(r => [...r, ...Array(12 - r.length).fill(0)]))])], { type: XLSX_T }), `keng-nv_lich-${name.replace(/\s+/g, '-')}_${ccMonth}.xlsx`);
  });
}
function slip(item, done) {
  const p = item.slip, sec = item.sec, lk = !!sec?.locked, main = item.is_main, adj = sec?.adjustments || [];
  const m = modal(`<h2>${esc(p.name)} · ${monthLabel(lgMonth)} ${slipBadge(p)}</h2><p class="muted" style="margin-top:-6px">${esc(item.position || '')}</p>${payslipHtml(p)}
    ${main ? (p.bank_acc ? `<div class="bank-box"><div><div class="muted">Tài khoản nhận lương</div><b>${esc(p.bank_name)} · <span id="acc">${esc(p.bank_acc)}</span></b><div class="muted">${esc(p.bank_holder)}</div></div><div class="row-btn"><button class="sm" id="cpAcc">${ic('save')} Copy STK</button>${p.due > 0 ? '<button class="sm" id="cpDue">Copy số tiền</button>' : ''}</div></div>` : '<p class="muted">Nhân viên này chưa có số tài khoản. Nhập ở mục Nhân viên.</p>')
      : '<p class="muted">Đây là phần lương tại chi nhánh này. Quản lý chi nhánh chính của nhân viên sẽ gửi phiếu và trả lương.</p>'}
    ${main ? `<div class="row-btn" style="margin:14px 0"><button id="png">${ic('upload')} Xuất PNG</button><button id="pdf">${ic('upload')} Xuất PDF</button>${lk && p.locked ? `<button id="sendOne" class="primary">${ic('send')} ${p.sent_at ? 'Xác nhận lại' : 'Xác nhận phiếu'}</button>` : ''}</div>` : ''}
    <h2 style="margin-top:18px">Thưởng, phụ cấp, khoản trừ (chi nhánh này)</h2>
    ${adj.length ? `<ul class="list">${adj.map(a => `<li><div><b>${esc(a.note || a.kind)}</b><div class="muted">${a.kind === 'tru' ? 'Khoản trừ' : a.kind === 'phucap' ? 'Phụ cấp' : 'Thưởng'}</div></div><b class="${a.kind === 'tru' ? 'minus' : 'plus'}">${vnd(a.amount)}</b>${lk ? '' : `<button class="sm danger" data-da="${a.id}">Xóa</button>`}</li>`).join('')}</ul>` : ''}
    ${lk ? '<p class="muted">Tháng đã chốt nên không thêm bớt được. Muốn sửa, mở chốt ở Bảng lương.</p>' : `<form id="fa" class="row"><select id="k"><option value="thuong">Thưởng</option><option value="phucap">Phụ cấp</option><option value="tru">Khoản trừ</option></select><input id="amt" inputmode="numeric" placeholder="Số tiền" required><input id="note" placeholder="Ghi chú"><button class="primary">Thêm</button></form>`}
    ${main ? `<h2 style="margin-top:18px">Thanh toán</h2>
    ${p.payments.length ? `<ul class="list">${p.payments.map(x => `<li><div><b>${vnd(x.amount)}</b><div class="muted">${new Date(x.paid_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</div></div><button class="sm danger" data-dp="${x.id}">Xóa</button></li>`).join('')}</ul>` : ''}
    <div class="row"><button id="qr" class="accent">${ic('qr')} Trả lương bằng VietQR</button><button id="paid">${ic('check')} Đánh dấu đã trả</button></div>` : ''}
    <p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p>`, 'dlg-lg');
  const refresh = () => { m.close(); done(); };
  $('#cpAcc', m)?.addEventListener('click', () => copyText(p.bank_acc, 'số tài khoản')); $('#cpDue', m)?.addEventListener('click', () => copyText(String(p.due), 'số tiền'));
  $('#png', m)?.addEventListener('click', safe(async () => { const { exportSlip } = await import('/payslip-export.js'); return exportSlip(p, 'Kẻng BBQ', 'png'); }));
  $('#pdf', m)?.addEventListener('click', safe(async () => { const { exportSlip } = await import('/payslip-export.js'); return exportSlip(p, 'Kẻng BBQ', 'pdf'); }));
  $('#sendOne', m)?.addEventListener('click', safe(async () => { await post('/api/luong/send', { month: lgMonth, user_id: p.user_id }); toast('Đã xác nhận phiếu lương của ' + p.name); refresh(); }));
  $$('[data-da]', m).forEach(b => b.onclick = safe(async () => { await post(`/api/luong/adjust/${b.dataset.da}/delete`); refresh(); }));
  $$('[data-dp]', m).forEach(b => b.onclick = safe(async () => { await post(`/api/luong/pay/${b.dataset.dp}/delete`); refresh(); }));
  $('#fa', m)?.addEventListener('submit', safe(async e => { e.preventDefault(); await post('/api/luong/adjust', { user_id: p.user_id, month: lgMonth, kind: $('#k', m).value, amount: $('#amt', m).value, note: $('#note', m).value }); refresh(); }));
  const payNow = amount => post('/api/luong/pay', { user_id: p.user_id, month: lgMonth, amount }).then(() => toast('Đã ghi nhận thanh toán'));
  $('#paid', m)?.addEventListener('click', safe(async () => { if (p.due <= 0) return toast('Không còn khoản nào cần trả', true); if (!await confirmBox(`Đánh dấu đã trả ${vnd(p.due)} cho ${p.name}?`)) return; await payNow(p.due); refresh(); }));
  $('#qr', m)?.addEventListener('click', safe(async () => {
    if (p.due <= 0) return toast('Không còn khoản nào cần trả', true);
    const q = await api(`/api/luong/qr?amount=${p.due}&note=${encodeURIComponent('Luong T' + lgMonth.slice(5) + ' ' + p.name)}`);
    const d = modal(`<h2>Quét để trả lương</h2><div style="text-align:center">${qrImg(q.text, 240)}<p><b>${vnd(p.due)}</b> cho ${esc(p.name)}</p><p class="muted">Đây là mã chuyển tiền tới tài khoản của chi nhánh đã cài đặt. Nếu muốn chuyển cho nhân viên, dùng nút Copy STK ở phiếu lương rồi dán vào app ngân hàng.</p></div>
      <div class="row"><button data-close>Đóng</button><button class="primary" id="ok">Đã chuyển xong</button></div>`, 'dlg-sm');
    $('#ok', d).onclick = safe(async () => { await payNow(p.due); d.close(); refresh(); });
  }));
}

// ---------- nhân viên của chi nhánh đang chọn (nhóm theo chức vụ) ----------
export async function nhanVien(el) {
  const [list, positions] = await Promise.all([api('/api/users'), getPositions()]), all = ctx.shop.all;
  const view = !ctx.user.perms.includes('nhanvien'); // Leader chỉ xem, không thấy lương
  const posName = id => positions.find(p => p.id === id)?.name || 'Chưa có chức vụ';
  const order = positions.map(p => p.id), rank = u => { const i = order.indexOf(u.position_id); return i < 0 ? order.length : i; };
  const sorted = [...list].sort((a, b) => b.active - a.active || rank(a) - rank(b) || a.name.localeCompare(b.name));
  el.innerHTML = `<div class="page-head"><h1>Nhân viên</h1>${view ? '' : `<div class="row-btn"><button id="inv">${ic('qr')} Mời bằng mã QR</button><button class="primary" id="add">${ic('plus')} Thêm nhân viên</button></div>`}</div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Họ tên</th><th>Chức vụ</th><th>Chi nhánh</th><th>Tài khoản</th>${view ? '' : '<th>Ngân hàng, STK</th><th>Kiểu lương</th><th class="num">Mức lương</th><th></th>'}</tr></thead>
    <tbody>${sorted.map(u => `<tr class="${u.active ? '' : 'off'}"><td><b>${esc(u.name)}</b><div class="muted">${esc(u.phone)}</div></td><td>${esc(posName(u.position_id))}</td>
      <td>${all && u.branches.length ? `<div class="branch-tags">${u.branches.map(b => `<span class="badge ${b.is_main ? 'main' : ''}" title="${b.is_main ? 'Chi nhánh chính' : 'Làm thêm'}">${esc(b.name.replace(/^Kẻng BBQ /, ''))}</span>`).join('')}</div>` : `<span class="badge ${u.is_main ? 'main' : ''}">${u.is_main ? 'Chi nhánh chính' : 'Chi nhánh phụ'}</span>`}</td><td>${esc(u.username)}</td>
      ${view ? '' : `<td>${!u.profile ? '<span class="muted">—</span>' : u.bank_acc ? `${esc(u.bank_name)} <b>${esc(u.bank_acc)}</b>` : '<span class="muted">Chưa có</span>'}</td><td>${PAY[u.pay_type]}</td><td class="num">${vnd(u.rate)}${u.pay_type === 'gio' ? '/giờ' : u.pay_type === 'ca' ? '/ca' : '/tháng'}</td>
      <td class="num">${u.active ? '' : '<span class="badge bad">Đã khóa</span> '}<button class="sm" data-e="${u.id}">Sửa</button></td>`}</tr>`).join('')}</tbody></table></div></div>`;
  const form = u => {
    const prof = !u || u.profile;
    let dirty = false;
    const d = modal(`<h2>${u ? 'Sửa nhân viên' : 'Thêm nhân viên'} · ${esc(ctx.shop.name)}</h2><form id="f">
    ${prof ? `<div class="row"><p><label>Họ tên</label><input id="n" value="${esc(u?.name || '')}" required></p><p><label>Số điện thoại</label><input id="ph" inputmode="tel" value="${esc(u?.phone || '')}"></p></div>` : `<p class="muted">Hồ sơ cá nhân và tài khoản ngân hàng của <b>${esc(u.name)}</b> do quản lý chi nhánh chính cập nhật. Ở đây bạn chỉ sửa chức vụ và mức lương tại chi nhánh này.</p>`}
    ${u ? '' : '<p><label>Tên đăng nhập (chữ không dấu, để trống thì dùng số điện thoại)</label><input id="un" autocomplete="off"></p>'}
    <div class="row"><p><label>Chức vụ tại chi nhánh này</label><select id="pos">${positions.map(p => `<option value="${p.id}" ${u?.position_id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></p>
      <p><label>Kiểu trả lương tại chi nhánh này</label><select id="pt">${Object.entries(PAY).map(([k, v]) => `<option value="${k}" ${u?.pay_type === k ? 'selected' : ''}>${v}</option>`).join('')}</select></p></div>
    <p><label id="rl">Mức lương (₫)</label><input id="rate" inputmode="numeric" value="${u?.rate ?? ''}" placeholder="0"></p>
    ${prof ? `<div class="row"><p><label>Ngân hàng</label><input id="bn" value="${esc(u?.bank_name || '')}" placeholder="Vietcombank"></p><p><label>Số tài khoản</label><input id="ba" inputmode="numeric" value="${esc(u?.bank_acc || '')}"></p></div>
      <p><label>Tên chủ tài khoản</label><input id="bh" value="${esc(u?.bank_holder || '')}" placeholder="NGUYEN VAN A"></p>
      <p><label>${u ? 'Đặt lại mật khẩu (để trống nếu giữ nguyên)' : 'Mật khẩu (tối thiểu 6 ký tự)'}</label><input id="pw" type="password" autocomplete="new-password" ${u ? '' : 'required'} minlength="6"></p>
      ${u ? `<label class="check"><input type="checkbox" id="act" ${u.active ? 'checked' : ''}> Đang làm việc (bỏ chọn để khóa tài khoản, áp dụng cho mọi chi nhánh)</label>` : ''}` : ''}
    ${u && all ? `<div class="br-box"><label>Chi nhánh làm việc</label>${ctx.shop.branches.map(b => { const m = u.branches.find(x => x.id === b.id); return `<div class="check"><input type="checkbox" data-br="${b.id}" ${m ? 'checked' : ''} ${m?.is_main ? 'disabled' : ''} id="br${b.id}"><label for="br${b.id}" style="margin:0">${esc(b.name)}</label>${m ? (m.is_main ? '<span class="badge main">Chính</span>' : `<button type="button" class="sm" data-main="${b.id}">Đặt làm chính</button>`) : ''}</div>`; }).join('')}
      <p class="muted" style="margin-bottom:0">Tích thêm chi nhánh để nhân viên làm ở nhiều nơi. Quản lý từng chi nhánh sẽ đặt chức vụ và mức lương riêng cho chi nhánh của họ.</p></div>` : ''}
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    const lbl = () => { $('#rl', d).textContent = { ca: 'Tiền công mặc định mỗi ca (₫)', gio: 'Lương mỗi giờ (₫)', thang: 'Lương tháng (₫)' }[$('#pt', d).value]; }; $('#pt', d).onchange = lbl; lbl();
    $$('[data-br]', d).forEach(c => c.onchange = safe(async () => { try { await post(`/api/users/${u.id}/branches`, { branch_id: Number(c.dataset.br), on: c.checked }); dirty = true; toast(c.checked ? 'Đã thêm chi nhánh làm việc' : 'Đã bỏ chi nhánh'); } catch (e) { c.checked = !c.checked; throw e; } }));
    $$('[data-main]', d).forEach(b => b.onclick = safe(async () => { await post(`/api/users/${u.id}/branches`, { branch_id: Number(b.dataset.main), main: true }); dirty = true; d.close(); toast('Đã đổi chi nhánh chính'); nhanVien(el); }));
    d.addEventListener('close', () => { if (dirty) nhanVien(el); });
    $('#f', d).onsubmit = safe(async e => { e.preventDefault();
      await post('/api/users', { id: u?.id, name: $('#n', d)?.value, phone: $('#ph', d)?.value, username: $('#un', d)?.value, position_id: $('#pos', d).value, pay_type: $('#pt', d).value, rate: $('#rate', d).value || 0,
        bank_name: $('#bn', d)?.value, bank_acc: $('#ba', d)?.value, bank_holder: $('#bh', d)?.value, password: $('#pw', d)?.value, active: u && prof ? $('#act', d).checked : true });
      dirty = false; d.close(); toast('Đã lưu'); nhanVien(el); }); };
  if (view) return;
  $('#add', el).onclick = () => form(null);
  $$('[data-e]', el).forEach(b => b.onclick = () => form(list.find(u => u.id === Number(b.dataset.e))));
  $('#inv', el).onclick = () => {
    const code = ctx.shop.join_code, url = `${ctx.shop.staff_url || ''}/?join=${code}`;
    modal(`<h2>Mời nhân viên vào ${esc(ctx.shop.name)}</h2><div style="text-align:center">${qrImg(url, 240)}<p>Mã nhóm: <b style="font-size:1.4rem;letter-spacing:.1em">${esc(code)}</b></p><p class="muted">Nhân viên quét mã bằng camera điện thoại, hoặc mở web Kẻng NV và nhập mã. Mã này chỉ dành cho chi nhánh này. Bạn duyệt và chọn chức vụ ở mục Duyệt.</p></div><button data-close style="width:100%">Đóng</button>`, 'dlg-sm');
  };
}

// ---------- ca làm ----------
export async function ca(el) {
  const list = await api('/api/shifts'), view = !ctx.user.perms.includes('ca'); // Leader chỉ xem giờ ca, không thấy tiền công
  el.innerHTML = `<div class="page-head"><h1>Ca làm</h1>${view ? '' : `<button class="primary" id="add">${ic('plus')} Thêm ca</button>`}</div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Tên ca</th><th>Giờ làm</th>${view ? '' : '<th class="num">Tiền công mỗi ca</th><th></th>'}</tr></thead><tbody>
    ${list.map(s => `<tr><td><span class="chip sm on ${shc(s.id)}">${esc(s.name)}</span></td><td>${s.start} – ${s.end}${s.end <= s.start ? ' <span class="badge">qua đêm</span>' : ''}</td>${view ? '' : `<td class="num">${vnd(s.pay)}</td><td class="num"><button class="sm" data-e="${s.id}">Sửa</button> <button class="sm danger" data-d="${s.id}">Xóa</button></td>`}</tr>`).join('') || '<tr><td colspan="4" class="empty">Chưa có ca nào.</td></tr>'}</tbody></table></div>
    <p class="muted">Tiền công mỗi ca dùng cho nhân viên trả lương theo ca. Nhân viên trả theo giờ hoặc theo tháng thì lương tính theo mức riêng của họ.</p></div>`;
  const form = s => { const d = modal(`<h2>${s ? 'Sửa ca' : 'Thêm ca'}</h2><form id="f"><p><label>Tên ca</label><input id="n" value="${esc(s?.name || '')}" required></p>
    <div class="row"><p><label>Giờ bắt đầu</label><input id="a" type="time" value="${s?.start || '08:00'}" required></p><p><label>Giờ kết thúc</label><input id="b" type="time" value="${s?.end || '12:00'}" required></p></div>
    <p><label>Tiền công mỗi ca (₫)</label><input id="p" inputmode="numeric" value="${s?.pay ?? 0}"></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
    $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/shifts', { id: s?.id, name: $('#n', d).value, start: $('#a', d).value, end: $('#b', d).value, pay: $('#p', d).value }); d.close(); ca(el); }); };
  if (view) return;
  $('#add', el).onclick = () => form(null);
  $$('[data-e]', el).forEach(b => b.onclick = () => form(list.find(s => s.id === Number(b.dataset.e))));
  $$('[data-d]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa ca này? Lịch sử đã chấm vẫn được giữ.')) { await post(`/api/shifts/${b.dataset.d}/delete`); ca(el); } }));
}

// ---------- cài đặt ----------
const BANKS = [['970436', 'Vietcombank'], ['970415', 'VietinBank'], ['970418', 'BIDV'], ['970405', 'Agribank'], ['970407', 'Techcombank'], ['970422', 'MB Bank'], ['970416', 'ACB'], ['970432', 'VPBank'], ['970423', 'TPBank'], ['970403', 'Sacombank'], ['970441', 'VIB'], ['970437', 'HDBank']];
export async function caiDat(el) {
  const [s, positions] = await Promise.all([api('/api/settings'), getPositions()]);
  const f = (id, label, v, extra = '') => `<p><label for="${id}">${label}</label><input id="${id}" value="${esc(v)}" ${extra}></p>`;
  el.innerHTML = `<div class="page-head"><h1>Cài đặt</h1><button class="primary" id="save">${ic('save')} Lưu cài đặt</button></div>
    <div class="grid2"><div class="card"><h2>${gi('pin')} Chấm công đúng nơi · ${esc(s.branch_name)}</h2><div class="row">${f('site_lat', 'Vĩ độ', s.site_lat, 'inputmode="decimal"')}${f('site_lng', 'Kinh độ', s.site_lng, 'inputmode="decimal"')}</div>
      <p><button id="here">${ic('pin')} Dùng vị trí hiện tại của máy này</button></p>
      ${f('radius', 'Bán kính cho phép (mét, 0 là không kiểm tra vị trí)', s.radius, 'inputmode="numeric"')}
      <div class="row">${f('early_limit', 'Chấm vào sớm nhất (phút trước ca)', s.early_limit, 'inputmode="numeric"')}${f('grace', 'Cho phép trễ (phút)', s.grace, 'inputmode="numeric"')}</div></div>
      <div class="card"><h2>${gi('cash')} Tính lương</h2><div class="row">${f('late_fine', 'Phạt mỗi lần đi trễ (₫)', s.late_fine, 'inputmode="numeric"')}</div>
        ${f('std_days', 'Ngày công chuẩn của lương tháng', s.std_days, 'inputmode="numeric"')}
        <h2 style="margin-top:20px">${gi('wallet')} Tài khoản của chi nhánh (mã VietQR)</h2>
        <p><label for="bank_bin">Ngân hàng</label><select id="bank_bin"><option value="">Chưa chọn</option>${BANKS.map(([b, n]) => `<option value="${b}" ${s.bank_bin === b ? 'selected' : ''}>${n}</option>`).join('')}</select></p>
        <div class="row">${f('bank_acc', 'Số tài khoản', s.bank_acc, 'inputmode="numeric"')}${f('bank_name', 'Tên chủ tài khoản', s.bank_name)}</div></div></div>
    <div class="card"><h2>${gi('users')} Chức vụ</h2><p class="muted">Dùng để nhóm và sắp thứ tự nhân viên ở Xếp ca tuần, Bảng công, Nhân viên. Thứ tự ở đây là thứ tự hiển thị.</p>
      <ul class="list" id="posList">${positions.map((p, i) => `<li><div><b>${esc(p.name)}</b></div><div class="row-btn"><button class="sm" data-mv="${p.id}:up" ${i ? '' : 'disabled'} aria-label="Lên">${ic('up')}</button><button class="sm" data-mv="${p.id}:down" ${i < positions.length - 1 ? '' : 'disabled'} aria-label="Xuống">${ic('down')}</button><button class="sm" data-rn="${p.id}">Đổi tên</button><button class="sm danger" data-dp="${p.id}">Xóa</button></div></li>`).join('')}</ul>
      <form id="addPos" class="row"><input id="posName" placeholder="Tên chức vụ mới, ví dụ Pha chế" required><button class="primary">${ic('plus')} Thêm chức vụ</button></form></div>
    <div class="card"><h2>${gi('qr')} Mã nhóm</h2><p>Mã hiện tại: <b style="letter-spacing:.1em">${esc(s.join_code)}</b></p><p class="muted">Nhân viên mới nhập mã này (hoặc quét QR ở mục Nhân viên) để xin vào nhóm. Đổi mã khi muốn chặn mã cũ.</p><button id="newcode">Đổi mã nhóm</button></div><div id="critCard"></div>`;
  $('#here', el).onclick = safe(async () => {
    if (!navigator.geolocation) return toast('Máy này không hỗ trợ định vị', true);
    const once = opts => new Promise((ok, fail) => navigator.geolocation.getCurrentPosition(ok, fail, opts));
    let p;
    try {
      p = await once({ enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 });
    } catch (e1) {
      if (e1?.code === 1) throw new Error(/permissions policy/i.test(String(e1.message || '')) ? 'Trang đang giữ bản cũ chặn định vị. Hãy tải lại trang rồi thử lại.' : 'Không lấy được vị trí. Hãy cho phép định vị cho trình duyệt.');
      try { p = await once({ enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }); }
      catch { throw new Error('Không lấy được vị trí. Hãy bật định vị (GPS) trên máy rồi thử lại.'); }
    }
    $('#site_lat', el).value = p.coords.latitude.toFixed(6); $('#site_lng', el).value = p.coords.longitude.toFixed(6); toast('Đã lấy vị trí, nhớ bấm Lưu');
  });
  $('#save', el).onclick = safe(async () => {
    const body = {}; for (const k of ['site_lat', 'site_lng', 'radius', 'early_limit', 'grace', 'late_fine', 'std_days', 'bank_bin', 'bank_acc', 'bank_name']) body[k] = $('#' + k, el).value;
    await post('/api/settings', body); toast('Đã lưu cài đặt');
  });
  critCard($('#critCard', el));
  $('#newcode', el).onclick = safe(async () => { if (await confirmBox('Đổi mã nhóm? Mã cũ sẽ không dùng được nữa.')) { await post('/api/settings', { new_join_code: true }); caiDat(el); } });
  $('#addPos', el).onsubmit = safe(async e => { e.preventDefault(); await post('/api/positions', { name: $('#posName', el).value }); invalidatePositions(); caiDat(el); });
  const renderPos = () => {
    const ul = $('#posList', el); if (!ul) return;
    ul.innerHTML = positions.map((p, i) => `<li><div><b>${esc(p.name)}</b></div><div class="row-btn"><button class="sm" data-mv="${p.id}:up" ${i ? '' : 'disabled'} aria-label="Lên">${ic('up')}</button><button class="sm" data-mv="${p.id}:down" ${i < positions.length - 1 ? '' : 'disabled'} aria-label="Xuống">${ic('down')}</button><button class="sm" data-rn="${p.id}">Đổi tên</button><button class="sm danger" data-dp="${p.id}">Xóa</button></div></li>`).join('');
    $$('[data-mv]', ul).forEach(b => b.onclick = safe(async () => {
      const [idStr, dir] = b.dataset.mv.split(':'), id = Number(idStr);
      const i = positions.findIndex(x => x.id === id), j = dir === 'up' ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= positions.length) return;
      [positions[i], positions[j]] = [positions[j], positions[i]];
      renderPos();
      try {
        await post(`/api/positions/${id}/move`, { dir });
        invalidatePositions();
      } catch (e) {
        [positions[i], positions[j]] = [positions[j], positions[i]];
        renderPos();
        throw e;
      }
    }));
    $$('[data-dp]', ul).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa chức vụ này?')) { await post(`/api/positions/${b.dataset.dp}/delete`); invalidatePositions(); caiDat(el); } }));
    $$('[data-rn]', ul).forEach(b => b.onclick = () => {
      const p = positions.find(x => x.id === Number(b.dataset.rn)), d = modal(`<h2>Đổi tên chức vụ</h2><form id="f"><p><input id="n" value="${esc(p.name)}" required></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
      $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/positions', { id: p.id, name: $('#n', d).value }); invalidatePositions(); d.close(); caiDat(el); });
    });
  };
  renderPos();
}

import { danhGia as danhGiaChung, sc } from '/danhgia.js';
// ---------- đánh giá nhân sự: phần chung ở public-shared/danhgia.js; nhập từ Excel và tiêu chí chỉ dành cho quản lý ----------
export const danhGia = el => danhGiaChung(el, ctx.user.level === 'leader' ? null : evImport);
const loadXlsx = () => window.XLSX ? Promise.resolve() : new Promise((ok, fail) => { const s = document.createElement('script'); s.src = '/vendor/xlsx.mini.min.js'; s.onload = ok; s.onerror = () => fail(new Error('Không tải được bộ đọc Excel')); document.head.append(s); });
const toIso = v => { const m = String(v).trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/) || null; return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}$/.test(String(v).trim()) ? String(v).trim() : null; };
// Đọc đúng cấu trúc sheet "Đánh giá daily": cột A ngày (ghi một lần cho cả nhóm), B tên, C vị trí, rồi các cột điểm theo thứ tự tiêu chí; cột tổng bỏ qua vì app tự tính.
function parseDaily(ws, n) {
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' }), out = []; let day = null;
  for (const r of rows) {
    const d = toIso(r[0]); if (d) day = d;
    const s = r.slice(3, 3 + n).map(v => Number(String(v).replace('%', '').replace(',', '.').trim()));
    if (day && String(r[1]).trim() && s.length === n && r.slice(3, 3 + n).every(v => String(v).trim() !== '') && s.every(Number.isFinite)) out.push({ date: day, name: String(r[1]).trim(), position: String(r[2]).trim(), scores: s });
  }
  return out;
}
async function evImport(box) {
  const crit = await api('/api/eval/criteria'); let parsed = [], wb = null;
  box.innerHTML = `<div class="card"><h2>${gi('upload')} Nhập đánh giá cũ từ file Excel</h2>
    <ol class="steps"><li>Mở Google Sheets, vào <b>Tệp → Tải xuống → Microsoft Excel (.xlsx)</b>.</li><li>Chọn file vừa tải ở dưới. App đọc sheet <b>Đánh giá daily</b> (ngày, tên, vị trí, ${crit.length} cột điểm theo đúng thứ tự tiêu chí ở Cài đặt).</li>
    <li>Kiểm tra bản xem trước rồi bấm Nhập. Nhân viên được ghép theo <b>họ tên</b> (không phân biệt dấu). Tên chưa có trong chi nhánh sẽ được báo lại, bạn tạo nhân viên rồi nhập lại, dòng đã nhập không bị nhân đôi.</li></ol>
    <p><input type="file" id="fl" accept=".xlsx,.xls,.csv"></p><p id="shw" hidden><label>Chọn sheet</label><select id="sh"></select></p><div id="prev"></div></div>`;
  const preview = () => {
    const sel = $('#sh', box).value; parsed = parseDaily(wb.Sheets[sel], crit.length); const names = [...new Set(parsed.map(p => p.name))], dates = parsed.map(p => p.date).sort();
    $('#prev', box).innerHTML = parsed.length ? `<p><b>${parsed.length}</b> dòng đánh giá · <b>${names.length}</b> nhân viên · từ ${dmyFull(dates[0])} đến ${dmyFull(dates.at(-1))}</p>
      <div class="table-wrap"><table class="ev-table"><thead><tr><th>Ngày</th><th>Tên</th><th>Vị trí</th>${crit.map((k, i) => `<th class="num">${i + 1}</th>`).join('')}</tr></thead><tbody>${parsed.slice(0, 6).map(p => `<tr><td>${dmy(p.date)}</td><td>${esc(p.name)}</td><td>${esc(p.position)}</td>${p.scores.map(v => `<td class="num ${sc(v)}">${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="muted">Chỉ hiện 6 dòng đầu. ${dates.at(-1) > today() ? 'Có dòng của ngày chưa tới, các dòng đó sẽ bị bỏ qua.' : ''}</p><button class="primary" id="go">${ic('upload')} Nhập ${parsed.length} dòng vào chi nhánh này</button><div id="res"></div>` : `<p class="empty">Không đọc được dòng đánh giá nào trong sheet này. Kiểm tra lại là sheet "Đánh giá daily" và số cột điểm khớp ${crit.length} tiêu chí.</p>`;
    $('#go', box)?.addEventListener('click', safe(async () => {
      if (!await confirmBox(`Nhập ${parsed.length} dòng đánh giá vào ${ctx.shop.name}? Ngày nào đã có đánh giá của cùng nhân viên sẽ được cập nhật.`)) return;
      $('#go', box).disabled = true; const tot = { imported: 0, updated: 0, invalid: 0, unmatched: new Set(), ambiguous: new Set() };
      try { for (let i = 0; i < parsed.length; i += 200) { const r = await post('/api/eval/import', { rows: parsed.slice(i, i + 200) }); tot.imported += r.imported; tot.updated += r.updated; tot.invalid += r.invalid; r.unmatched.forEach(x => tot.unmatched.add(x)); r.ambiguous.forEach(x => tot.ambiguous.add(x)); } } finally { $('#go', box).disabled = false; }
      $('#res', box).innerHTML = `<div class="card note-lock"><b>Đã nhập ${tot.imported} dòng mới, cập nhật ${tot.updated} dòng.</b>${tot.invalid ? ` ${tot.invalid} dòng bị bỏ vì sai ngày hoặc sai điểm.` : ''}
        ${tot.unmatched.size ? `<p style="margin:10px 0 4px">${tot.unmatched.size} tên chưa có trong chi nhánh này (chưa nhập). Tạo nhân viên đúng họ tên rồi nhập lại:</p><ul class="del-list">${[...tot.unmatched].map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        ${tot.ambiguous.size ? `<p>Trùng tên, chưa ghép được: ${[...tot.ambiguous].map(esc).join(', ')}</p>` : ''}</div>`;
    }));
  };
  $('#fl', box).onchange = safe(async e => {
    const f = e.target.files[0]; if (!f) return; await loadXlsx(); wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
    const sel = $('#sh', box); sel.innerHTML = wb.SheetNames.map(n => `<option>${esc(n)}</option>`).join(''); sel.value = wb.SheetNames.find(n => /daily/i.test(n)) || wb.SheetNames[0]; $('#shw', box).hidden = wb.SheetNames.length < 2; sel.onchange = preview; preview();
  });
}

// ---------- tiêu chí đánh giá (trong Cài đặt) ----------
async function critCard(box) {
  const rows = (await api('/api/eval/criteria')).map(k => ({ ...k })), sum = () => rows.reduce((x, k) => x + (Number(k.weight) || 0), 0);
  const draw = () => {
    box.innerHTML = `<div class="card"><h2>${gi('star')} Tiêu chí đánh giá nhân viên</h2><p class="muted">Dùng cho mục Đánh giá. Mỗi tiêu chí chấm 0, 25, 50, 75 hoặc 100%. Tổng điểm một ngày = tổng (tỷ trọng × điểm). Tổng tỷ trọng phải đúng 100%. Đổi tên hay tỷ trọng không làm thay đổi các đánh giá đã chấm.</p>
      <ul class="list">${rows.map((k, i) => `<li><input data-n="${i}" value="${esc(k.name)}" aria-label="Tên tiêu chí"><input data-w="${i}" inputmode="numeric" value="${k.weight}" style="max-width:76px" aria-label="Tỷ trọng"><span>%</span><button class="sm danger" data-x="${i}" aria-label="Xóa">${ic('x')}</button></li>`).join('')}</ul>
      <div class="row-btn"><button id="addC">${ic('plus')} Thêm tiêu chí</button><span class="badge" id="sumC"></span><button class="primary" id="saveC">${ic('save')} Lưu tiêu chí</button></div></div>`;
    const upd = () => { const s = sum(); $('#sumC', box).textContent = `Tổng ${s}%`; $('#sumC', box).className = 'badge ' + (s === 100 ? 'ok' : 'bad'); $('#saveC', box).disabled = s !== 100; }; upd();
    $$('[data-n]', box).forEach(i => i.oninput = () => { rows[+i.dataset.n].name = i.value; }); $$('[data-w]', box).forEach(i => i.oninput = () => { rows[+i.dataset.w].weight = Number(i.value) || 0; upd(); });
    $$('[data-x]', box).forEach(b => b.onclick = () => { rows.splice(+b.dataset.x, 1); draw(); }); $('#addC', box).onclick = () => { rows.push({ id: 0, name: '', weight: 0 }); draw(); };
    $('#saveC', box).onclick = safe(async () => { await post('/api/eval/criteria', { criteria: rows }); toast('Đã lưu tiêu chí'); critCard(box); });
  };
  draw();
}

// Góp ý của nhân viên gửi cho Tổng: chỉ admin quản lý chuỗi.
const FB = { moi: ['Mới', 'badge accent'], daxem: ['Đã xem', 'badge'], daxuly: ['Đã xử lý', 'badge ok'] };
export async function gopY(el) {
  const list = await api('/api/feedback');
  const card = f => `<div class="card"><div style="display:flex;gap:10px;justify-content:space-between;flex-wrap:wrap"><div><b>${esc(f.name)}</b> <span class="muted">· ${esc(f.branch_name)} · ${dmyFull(new Date(new Date(f.created_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10))} ${hhmm(f.created_at)}</span></div>
    <span class="${FB[f.status][1]}">${FB[f.status][0]}</span></div><p style="white-space:pre-wrap;margin:10px 0">${esc(f.content)}</p>
    <div class="row-btn">${Object.keys(FB).filter(k => k !== f.status).map(k => `<button class="sm" data-f="${f.id}" data-s="${k}">Đánh dấu ${FB[k][0].toLowerCase()}</button>`).join('')}</div></div>`;
  const paint = () => {
    const n = list.filter(f => f.status === 'moi').length;
    el.innerHTML = `<div class="page-head"><h1>Góp ý của nhân viên</h1><span class="muted">${list.length} góp ý${n ? ' · ' + n + ' chưa xem' : ''}</span></div>
      ${list.length ? list.map(card).join('') : '<div class="card empty">Chưa có góp ý nào.</div>'}`;
    $$('[data-f]', el).forEach(b => b.onclick = safe(async () => {
      const id = Number(b.dataset.f), next = b.dataset.s;
      const item = list.find(x => x.id === id); if (!item) return;
      const prev = item.status;
      item.status = next;
      paint();
      try { await post(`/api/feedback/${id}/status`, { status: next }); }
      catch (e) { item.status = prev; paint(); throw e; }
    }));
  };
  paint();
}
