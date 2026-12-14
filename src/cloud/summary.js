// Tổng hợp chỉ-đọc cho Dashboard Tổng của KẺNG BBQ TỔNG (GET /internal/summary).
// Song song hóa toàn bộ truy vấn + gộp lịch tuần đa chi nhánh thành 1 câu SQL (từ 14+N tuần tự xuống 1 đợt song song).
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const round = (n, d = 1) => Math.round((n || 0) * 10 ** d) / 10 ** d;
const vnHm = iso => iso ? new Date(new Date(iso).getTime() + 7 * 3600e3).toISOString().slice(11, 16) : '';

export async function nvSummary(q, { today, days = 7, branch = 0 }) {
  const from = addDays(today, -(days - 1)), b = Number(branch) || 0, bf = col => (b ? ` and ${col} = ${b}` : '');
  const hours = "extract(epoch from (out_at::timestamptz - in_at::timestamptz)) / 3600.0";
  const month = today.slice(0, 7);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7, mon = addDays(today, -dow), week = Array.from({ length: 7 }, (_, i) => addDays(mon, i)), DN = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

  const [staffRow, working, late, pending, rangeAgg, evRow, paidRow, brRows, dayRows, weekCells] = await Promise.all([
    q(`select count(distinct m.user_id) n from nv_members m join nv_users u on u.id = m.user_id where u.active = 1 and u.role = 'nhanvien'${bf('m.branch_id')}`),
    q(`select u.name, br.name branch, c.in_at from nv_checkins c join nv_users u on u.id = c.user_id join nv_branches br on br.id = c.branch_id where c.date = '${today}' and c.out_at is null and c.forgot = 0${bf('c.branch_id')} order by c.in_at`),
    q(`select u.name, br.name branch, c.late_min from nv_checkins c join nv_users u on u.id = c.user_id join nv_branches br on br.id = c.branch_id where c.date = '${today}' and c.late_min > 0${bf('c.branch_id')} order by c.late_min desc`),
    q(`select u.name, br.name branch, r.type, r.date, r.amount from nv_requests r join nv_users u on u.id = r.user_id join nv_branches br on br.id = r.branch_id where r.status = 'cho'${bf('r.branch_id')} order by r.created_at`),
    q(`select sum(case when out_at is not null then ${hours} end) h, count(*) filter (where forgot = 1) forgot from nv_checkins where date between '${from}' and '${today}'${bf('branch_id')}`),
    q(`select avg(total) a from nv_evals where date between '${from}' and '${today}'${bf('branch_id')}`),
    q(b
      ? `select coalesce(sum(p.amount), 0) s from nv_payments p join nv_members m on m.user_id = p.user_id and m.is_main = 1 where p.month = '${month}' and m.branch_id = ${b}`
      : `select coalesce(sum(p.amount), 0) s from nv_payments p where p.month = '${month}'`),
    q(`select br.id, br.name, coalesce(sum(case when c.out_at is not null then ${hours} end), 0) h, count(c.id) n, count(c.id) filter (where c.late_min > 0) late from nv_branches br left join nv_checkins c on c.branch_id = br.id and c.date between '${from}' and '${today}' where br.active = 1${b ? ` and br.id = ${b}` : ''} group by br.id order by br.id`),
    q(`select date d, sum(case when out_at is not null then ${hours} end) h, count(*) filter (where late_min > 0) late from nv_checkins where date between '${from}' and '${today}'${bf('branch_id')} group by date`),
    q(`select sh.branch_id, u.name, r.date, sh.name shift, sh.start from nv_roster r join nv_shifts sh on sh.id = r.shift_id join nv_users u on u.id = r.user_id where r.status = 'duyet' and r.date between '${mon}' and '${week[6]}'${bf('sh.branch_id')} order by sh.start`),
  ]);

  const staff = staffRow[0]?.n || 0;
  const hrs = rangeAgg[0]?.h;
  const forgot = rangeAgg[0]?.forgot || 0;
  const ev = evRow[0]?.a;
  const paid = paidRow[0]?.s || 0;
  const dayMap = new Map(dayRows.map(r => [r.d, r]));
  const byBrCells = new Map();
  for (const c of weekCells) { const arr = byBrCells.get(c.branch_id); if (arr) arr.push(c); else byBrCells.set(c.branch_id, [c]); }

  const weekTables = brRows.map(br => {
    const cells = byBrCells.get(br.id) || [];
    const names = [...new Set(cells.map(c => c.name))].sort((a, b) => a.localeCompare(b, 'vi'));
    return {
      title: 'Lịch tuần ' + week[0].slice(8) + '/' + week[0].slice(5, 7) + ' đến ' + week[6].slice(8) + '/' + week[6].slice(5, 7) + ' · ' + br.name,
      wide: true,
      cols: ['Nhân viên', ...week.map((d, i) => DN[i] + ' ' + d.slice(8) + '/' + d.slice(5, 7))],
      rows: names.map(n => [n, ...week.map(d => cells.filter(c => c.name === n && c.date === d).map(c => c.shift).join(', ') || '—')]),
    };
  });

  const alerts = [];
  if (pending.length) alerts.push({ level: 'warn', text: `${pending.length} yêu cầu (ứng lương, chấm bù) đang chờ duyệt` });
  if (late.length >= 3) alerts.push({ level: 'warn', text: `${late.length} lượt đi trễ hôm nay` });
  if (forgot) alerts.push({ level: 'warn', text: `${forgot} lượt quên chấm công ra trong ${days} ngày` });
  if (ev !== null && ev !== undefined && ev < 60) alerts.push({ level: 'bad', text: `Điểm đánh giá nhân sự trung bình thấp (${round(ev, 1)}/100)` });

  return {
    site: 'nhansu', alerts,
    kpis: [
      { label: 'Nhân viên đang hoạt động', value: staff }, { label: 'Đang làm lúc này', value: working.length }, { label: 'Đi trễ hôm nay', value: late.length },
      { label: 'Yêu cầu chờ duyệt', value: pending.length }, { label: `Giờ công (${days} ngày)`, value: round(hrs), fmt: 'h' }, { label: 'Điểm đánh giá TB (/100)', value: ev === null || ev === undefined ? null : round(ev, 1) }, { label: 'Đã chi lương tháng này', value: paid, fmt: 'vnd' },
    ],
    charts: [
      { title: 'Giờ công theo ngày', type: 'bar', labels: dates, series: [{ name: 'Giờ công', data: dates.map(d => round(dayMap.get(d)?.h)) }] },
      { title: 'Giờ công theo chi nhánh', type: 'bar', labels: brRows.map(r => r.name), series: [{ name: 'Giờ công', data: brRows.map(r => round(r.h)) }] },
      { title: 'Lượt đi trễ theo ngày', type: 'line', labels: dates, series: [{ name: 'Đi trễ', data: dates.map(d => round(dayMap.get(d)?.late)) }] },
    ],
    tables: [
      { title: 'Đang làm lúc này', cols: ['Nhân viên', 'Chi nhánh', 'Vào ca'], rows: working.map(r => [r.name, r.branch, vnHm(r.in_at)]) },
      { title: 'Yêu cầu chờ duyệt', cols: ['Nhân viên', 'Chi nhánh', 'Loại', 'Ngày', 'Số tiền'], rows: pending.map(r => [r.name, r.branch, r.type === 'ung_luong' ? 'Ứng lương' : 'Chấm bù', r.date, r.amount ? { v: r.amount, fmt: 'vnd' } : '']) },
      { title: 'Đi trễ hôm nay', cols: ['Nhân viên', 'Chi nhánh', 'Trễ (phút)'], rows: late.map(r => [r.name, r.branch, r.late_min]) },
      ...weekTables,
      { title: 'Theo chi nhánh', cols: ['Chi nhánh', 'Lượt chấm công', 'Giờ công', 'Lượt trễ'], rows: brRows.map(r => [r.name, r.n, round(r.h), r.late]) },
    ],
  };
}
