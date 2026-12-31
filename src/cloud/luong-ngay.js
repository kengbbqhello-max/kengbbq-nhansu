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
