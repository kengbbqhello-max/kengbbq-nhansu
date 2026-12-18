// Dự kiến tiền công theo lịch xếp (cùng cách tính với bảng lương; chưa gồm phạt, thưởng, trừ).
export const shiftHours = s => { const m = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)), d = m(s.end) - m(s.start); return (d > 0 ? d : d + 1440) / 60; }; // ca qua đêm
export function dayCost(user, shifts, stdDays = 26) {
  if (!shifts.length) return 0;
  if (user.pay_type === 'thang') return Math.round(user.rate / stdDays); // lương tháng: một ngày công, dù làm mấy ca
  return shifts.reduce((x, s) => x + (user.pay_type === 'gio' ? Math.round(shiftHours(s) * user.rate) : s.pay || user.rate), 0);
}
