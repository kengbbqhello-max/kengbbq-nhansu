// TỰ SINH từ summary.js (SQLite → Postgres, async).
// Tổng hợp chỉ-đọc cho Dashboard Tổng của KẺNG BBQ TỔNG (GET /internal/summary). Không ghi gì, không trả mật khẩu hay số tài khoản.
// Định dạng chung cho mọi trang: { site, kpis:[{label,value,fmt}], charts:[{title,type,labels,series:[{name,data}]}], tables:[{title,cols,rows}], alerts:[{level,text}] }
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const round = (n, d = 1) => Math.round((n || 0) * 10 ** d) / 10 ** d;

export async function nvSummary(q, { today, days = 7, branch = 0 }) {
  const from = addDays(today, -(days - 1)), b = Number(branch) || 0, bf = col => (b ? ` and ${col} = ${b}` : ''); // b là số nguyên đã ép kiểu, an toàn để nối chuỗi
  const hours = "extract(epoch from (out_at::timestamptz - in_at::timestamptz)) / 3600.0";
  const one = async sql => (await q(sql))[0] || {};
  const staff = (await one(`select count(distinct m.user_id) n from nv_members m join nv_users u on u.id = m.user_id where u.active = 1 and u.role = 'nhanvien'${bf('m.branch_id')}`)).n || 0;
  const working = await q(`select u.name, br.name branch, c.in_at from nv_checkins c join nv_users u on u.id = c.user_id join nv_branches br on br.id = c.branch_id where c.date = '${today}' and c.out_at is null and c.forgot = 0${bf('c.branch_id')} order by c.in_at`);
  const late = await q(`select u.name, br.name branch, c.late_min from nv_checkins c join nv_users u on u.id = c.user_id join nv_branches br on br.id = c.branch_id where c.date = '${today}' and c.late_min > 0${bf('c.branch_id')} order by c.late_min desc`);
  const pending = await q(`select u.name, br.name branch, r.type, r.date, r.amount from nv_requests r join nv_users u on u.id = r.user_id join nv_branches br on br.id = r.branch_id where r.status = 'cho'${bf('r.branch_id')} order by r.created_at`);
  const hrs = (await one(`select sum(${hours}) h from nv_checkins where date between '${from}' and '${today}' and out_at is not null${bf('branch_id')}`)).h;
  const ev = (await one(`select avg(total) a from nv_evals where date between '${from}' and '${today}'${bf('branch_id')}`)).a;
  const forgot = (await one(`select count(*) n from nv_checkins where date between '${from}' and '${today}' and forgot = 1${bf('branch_id')}`)).n;
  const month = today.slice(0, 7), paid = (await one(`select coalesce(sum(p.amount), 0) s from nv_payments p where p.month = '${month}'`)).s; // payments không gắn chi nhánh: chỉ có số toàn chuỗi
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const perDay = async (sql, key) => { const m = Object.fromEntries((await q(sql)).map(r => [r.d, r[key]])); return dates.map(d => round(m[d])); };
  const brRows = await q(`select br.id, br.name, coalesce(sum(case when c.out_at is not null then ${hours} end), 0) h, count(c.id) n, count(c.id) filter (where c.late_min > 0) late from nv_branches br left join nv_checkins c on c.branch_id = br.id and c.date between '${from}' and '${today}' where br.active = 1${b ? ` and br.id = ${b}` : ''} group by br.id order by br.id`);
  // Lịch tuần (thứ 2 đến chủ nhật của tuần này), mỗi chi nhánh một bảng: nhân viên x ngày, ô là tên ca. Chỉ lấy ca đã duyệt.
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7, mon = addDays(today, -dow), week = Array.from({ length: 7 }, (_, i) => addDays(mon, i)), DN = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
  const weekTables = []; for (const br of brRows) { const cells = await q(`select u.name, r.date, sh.name shift, sh.start from nv_roster r join nv_shifts sh on sh.id = r.shift_id join nv_users u on u.id = r.user_id where r.status = 'duyet' and sh.branch_id = ${br.id} and r.date between '${mon}' and '${week[6]}' order by sh.start`), names = [...new Set(cells.map(c => c.name))].sort((a, b) => a.localeCompare(b, 'vi'));
    weekTables.push({ title: 'Lịch tuần ' + week[0].slice(8) + '/' + week[0].slice(5, 7) + ' đến ' + week[6].slice(8) + '/' + week[6].slice(5, 7) + ' · ' + br.name, wide: true, cols: ['Nhân viên', ...week.map((d, i) => DN[i] + ' ' + d.slice(8) + '/' + d.slice(5, 7))], rows: names.map(n => [n, ...week.map(d => cells.filter(c => c.name === n && c.date === d).map(c => c.shift).join(', ') || '—')]) }); }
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
      { title: 'Giờ công theo ngày', type: 'bar', labels: dates, series: [{ name: 'Giờ công', data: await perDay(`select date d, sum(${hours}) v from nv_checkins where date between '${from}' and '${today}' and out_at is not null${bf('branch_id')} group by date`, 'v') }] },
      { title: 'Giờ công theo chi nhánh', type: 'bar', labels: brRows.map(r => r.name), series: [{ name: 'Giờ công', data: brRows.map(r => round(r.h)) }] },
      { title: 'Lượt đi trễ theo ngày', type: 'line', labels: dates, series: [{ name: 'Đi trễ', data: await perDay(`select date d, count(*) v from nv_checkins where date between '${from}' and '${today}' and late_min > 0${bf('branch_id')} group by date`, 'v') }] },
    ],
    tables: [
      { title: 'Đang làm lúc này', cols: ['Nhân viên', 'Chi nhánh', 'Vào ca'], rows: working.map(r => [r.name, r.branch, r.in_at.slice(11, 16)]) },
      { title: 'Yêu cầu chờ duyệt', cols: ['Nhân viên', 'Chi nhánh', 'Loại', 'Ngày', 'Số tiền'], rows: pending.map(r => [r.name, r.branch, r.type === 'ung_luong' ? 'Ứng lương' : 'Chấm bù', r.date, r.amount ? { v: r.amount, fmt: 'vnd' } : '']) },
      { title: 'Đi trễ hôm nay', cols: ['Nhân viên', 'Chi nhánh', 'Trễ (phút)'], rows: late.map(r => [r.name, r.branch, r.late_min]) },
      ...weekTables,
      { title: 'Theo chi nhánh', cols: ['Chi nhánh', 'Lượt chấm công', 'Giờ công', 'Lượt trễ'], rows: brRows.map(r => [r.name, r.n, round(r.h), r.late]) },
    ],
  };
}
