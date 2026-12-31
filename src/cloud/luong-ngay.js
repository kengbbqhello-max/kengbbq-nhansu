// Lương tạm tính từng ngày của một nhân viên: cùng cách tính với bảng lương (sectionLive), tách theo từng lần chấm công.
// cks: dòng chấm công đã xong (kèm shift_name, shift_pay, pay_type, rate). cfg(branch_id) → { std, fine, name }.
export function dayRows(cks, cfg) {
  const seenDay = new Set();
  return cks.map(c => {
    const { std, fine, name } = cfg(c.branch_id), h = Math.max(0, (new Date(c.out_at) - new Date(c.in_at)) / 3600e3);
    let amount = 0;
    if (c.pay_type === 'ca') amount = c.shift_pay || c.rate;
    else if (c.pay_type === 'gio') amount = Math.round(h * c.rate);
    else if (c.pay_type === 'thang' && !seenDay.has(c.branch_id + c.date)) { amount = Math.round(c.rate / std); seenDay.add(c.branch_id + c.date); } // lương tháng: một ngày công tính một lần
    return { date: c.date, branch_id: c.branch_id, branch_name: name, shift_name: c.shift_name || '', in_at: c.in_at, out_at: c.out_at,
      hours: Math.round(h * 100) / 100, amount, late_min: c.late_min || 0, fine: c.late_min ? fine : 0, forgot: c.forgot ? 1 : 0 };
  });
}

// Lịch tháng của một nhân viên ở MỘT chi nhánh: trạng thái + giờ + tiền từng ngày (cho quản lý xem ở Bảng lương).
// cks: mọi lần chấm công của tháng (kể cả chưa ra), roster: ca đã xếp {date, shift_name}, td: hôm nay (YYYY-MM-DD).
// Trạng thái: dang (đang làm) > quen (quên ra) > di (đi làm) > chua (có ca đã qua mà không chấm) > sap (có ca chưa tới).
export function lichThang(cks, roster, cfg, td) {
  const outs = cks.filter(c => c.out_at), done = dayRows(outs, cfg).map((r, i) => ({ ...r, id: outs[i].id, shift_id: outs[i].shift_id, note: outs[i].note })), days = {};
  const day = d => days[d] ||= { date: d, status: '', hours: 0, amount: 0, fine: 0, late_min: 0, items: [], shifts: [], plan: [] };
  for (const r of done) { const x = day(r.date); x.hours += r.hours; x.amount += r.amount; x.fine += r.fine; x.late_min += r.late_min; x.items.push(r); x.status = r.forgot ? 'quen' : 'di'; }
  for (const c of cks.filter(c => !c.out_at)) { // chưa ra mà đã qua ngày thì coi là quên chấm ra (vẫn hiện để quản lý sửa)
    const x = day(c.date); x.status = c.date >= td ? 'dang' : 'quen'; x.items.push({ id: c.id, shift_id: c.shift_id, note: c.note, date: c.date, shift_name: c.shift_name || '', in_at: c.in_at, out_at: null, hours: 0, amount: 0, late_min: c.late_min || 0, fine: 0, open: 1 }); }
  for (const r of roster) { const x = day(r.date); x.shifts.push(r.shift_name); x.plan.push({ shift_id: r.shift_id, start: r.start, end: r.end }); if (!x.status) x.status = r.date < td ? 'chua' : 'sap'; }
  const list = Object.values(days).map(x => ({ ...x, hours: Math.round(x.hours * 100) / 100 })).sort((a, b) => a.date.localeCompare(b.date));
  return { days: list, hours: Math.round(list.reduce((a, x) => a + x.hours, 0) * 100) / 100, amount: list.reduce((a, x) => a + x.amount, 0), fine: list.reduce((a, x) => a + x.fine, 0), worked: list.filter(x => x.items.some(i => i.out_at)).length };
}
