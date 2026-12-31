// Lịch tháng dùng chung (Bảng công của quản lý và mục Lương của nhân viên): ô tô màu theo trạng thái, hiện giờ công và tiền.
import { num } from '/core.js';

export const LT = { di: ['Đi làm', 'lt-di'], dang: ['Đang làm', 'lt-dang'], quen: ['Quên chấm ra', 'lt-quen'], chua: ['Chưa chấm', 'lt-chua'], sap: ['Có ca sắp tới', 'lt-sap'] };
export const KIND = { thuong: 'Thưởng', phucap: 'Phụ cấp', tru: 'Phạt' };
export const kfmt = n => Math.abs(n) >= 1000 ? (Math.round(n / 100) / 10).toString().replace('.', ',') + 'K' : String(n);
export const adjNet = list => list.reduce((s, a) => s + (a.kind === 'tru' ? -a.amount : a.amount), 0);
// Thưởng/phạt của một ngày là khoản cộng trừ trong tháng có ghi chú bắt đầu bằng "dd/mm ".
export const adjDay = (a, mo) => { const x = /^(\d\d)\/(\d\d) /.exec(a.note || ''); return x && x[2] === mo.slice(5) ? mo + '-' + x[1] : ''; };

export function lichLuoi(mo, days, adjustments, td) {
  const by = Object.fromEntries(days.map(x => [x.date, x])), adjOf = dt => adjustments.filter(a => adjDay(a, mo) === dt);
  const lead = (new Date(mo + '-01T00:00:00Z').getUTCDay() + 6) % 7, n = new Date(Date.UTC(+mo.slice(0, 4), +mo.slice(5), 0)).getUTCDate();
  const cell = i => {
    const dt = mo + '-' + String(i).padStart(2, '0'), x = by[dt], has = x && (x.hours || x.amount), adj = adjOf(dt);
    const money = has || adj.length ? kfmt((x ? x.amount - x.fine : 0) + adjNet(adj)) + (adj.length ? '*' : '') : '';
    return `<button type="button" class="lt-cell ${LT[x?.status]?.[1] || ''} ${dt === td ? 'lt-today' : ''}" data-d="${dt}"><b>${i}</b><span>${has ? num(x.hours) + 'h' : ''}</span><span>${money}</span>${x?.late_min ? '<i class="lt-dot"></i>' : ''}</button>`;
  };
  const html = `<div class="lt-grid">${['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map(x => `<small class="muted">${x}</small>`).join('')}${'<i></i>'.repeat(lead)}${Array.from({ length: n }, (_, i) => cell(i + 1)).join('')}</div>
    <div class="lt-legend">${Object.values(LT).map(([t, c]) => `<span><i class="lt-sw ${c}"></i>${t}</span>`).join('')}<span><i class="lt-dot"></i>Đi trễ</span></div>`;
  return { html, by, adjOf };
}
