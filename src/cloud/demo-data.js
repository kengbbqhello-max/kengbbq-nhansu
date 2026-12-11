// TỰ SINH từ demo-data.js (async). Chỉ dùng cho demo trên máy.
// Dữ liệu mẫu cho bản demo: 2 chi nhánh, mỗi chi nhánh có quản lý và nhân viên riêng, 1 nhân viên làm cả 2 chi nhánh.
// Nằm trong bộ nhớ, tắt là mất, không đụng dữ liệu thật.
export async function seedDemo({ run, q, hashPw, addDays, dateStr, toUtc, shiftSpan, upsertBranch, setSetting }) {
  const nowIso = new Date().toISOString(), pw = await hashPw('demo1234');
  await upsertBranch({ id: 1, name: 'Kẻng BBQ Quận 1', address: '12 Lê Lợi, Quận 1' });
  await upsertBranch({ id: 2, name: 'Kẻng BBQ Quận 3', address: '88 Võ Văn Tần, Quận 3' });
  // Quận 3 mở muộn hơn một giờ, nên có ca trùng giờ với Quận 1 để thử chặn xếp trùng
  for (const s of await q('select id, name from nv_shifts where branch_id = 2')) { const [a, b] = { 'Ca sáng': ['08:00', '13:00'], 'Ca chiều': ['13:00', '18:00'], 'Ca tối': ['18:00', '23:00'] }[s.name]; await run('update nv_shifts set start = ?, "end" = ? where id = ?', a, b, s.id); }
  for (const b of [1, 2]) { await setSetting(b, 'bank_bin', '970436'); await setSetting(b, 'bank_acc', b === 1 ? '0123456789' : '0987000111'); await setSetting(b, 'bank_name', b === 1 ? 'KENG BBQ Q1' : 'KENG BBQ Q3'); }
  for (const [u, n, b] of [['ql1', 'Phạm Quản Lý Q1', 1], ['ql2', 'Hoàng Quản Lý Q3', 2]])
    await run("insert into nv_users (username, name, role, pass, branch_id, created_at) values (?, ?, 'admin', ?, ?, ?)", u, n, pw, b, nowIso);

  const pos = async (b, name) => (await q('select id from nv_positions where branch_id = ? and name = ?', b, name))[0].id;
  const staff = async (username, name, phone, bank, memberships) => {
    const id = Number((await run("insert into nv_users (username, name, phone, role, pass, created_at, bank_name, bank_acc, bank_holder) values (?,?,?,'nhanvien',?,?,?,?,?)",
      username, name, phone, pw, nowIso, bank[0], bank[1], name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toUpperCase())).lastInsertRowid);
    for (const [i, [b, p, type, rate]] of memberships.entries()) await run('insert into nv_members (user_id, branch_id, position_id, pay_type, rate, is_main) values (?,?,?,?,?,?)', id, b, await pos(b, p), type, rate, i === 0 ? 1 : 0);
    return id;
  };
  const lan = await staff('lan', 'Nguyễn Thị Lan', '0901000003', ['Vietcombank', '0071000123456'], [[1, 'Phục vụ', 'ca', 150000]]);
  const minh = await staff('minh', 'Lê Quang Minh', '0901000004', ['Techcombank', '19036789012'], [[1, 'Bếp', 'gio', 28000]]);
  const huong = await staff('huong', 'Võ Thu Hương', '0901000005', ['MB Bank', '0987654321'], [[1, 'Thu ngân', 'ca', 160000], [2, 'Thu ngân', 'gio', 30000]]); // làm cả 2 chi nhánh, lương khác nhau
  const thao = await staff('thao', 'Trần Thanh Thảo', '0901000001', ['BIDV', '21410001234567'], [[1, 'Leader', 'thang', 9000000]]);
  const ngoc = await staff('ngoc', 'Đỗ Bích Ngọc', '0901000007', ['ACB', '12345678'], [[2, 'Phục vụ', 'ca', 140000]]);
  const duc = await staff('duc', 'Phan Minh Đức', '0901000008', ['VPBank', '9876543210'], [[2, 'Trưởng ca', 'gio', 26000]]);
  await run("insert into nv_users (username, name, phone, role, pass, pending, created_at) values ('tam', 'Đặng Văn Tâm', '0901000006', 'nhanvien', ?, 1, ?)", pw, nowIso);
  await run('insert into nv_members (user_id, branch_id, is_main) values ((select id from nv_users where username = \'tam\'), 1, 1)');

  const shiftsOf = async b => await q('select * from nv_shifts where branch_id = ? order by id', b), today = dateStr(new Date());
  const monday = (() => { const d = new Date(today + 'T00:00:00Z'); return addDays(today, -((d.getUTCDay() + 6) % 7)); })();
  const overlaps = async (uid, d, sh) => (await q(`select r.date rdate, s.* from nv_roster r join nv_shifts s on s.id = r.shift_id where r.user_id = ? and r.date between ? and ?`, uid, addDays(d, -1), addDays(d, 1)))
    .some(r => { const a = shiftSpan(d, sh), b = shiftSpan(r.rdate, r); return r.id !== sh.id && a.start < b.end && b.start < a.end; });
  const ins = async (uid, date, sh) => { if (!await overlaps(uid, date, sh)) await run("insert into nv_roster (user_id, date, shift_id, status) values (?,?,?, 'duyet') on conflict do nothing", uid, date, sh.id); };
  const plan = [[1, [lan, minh, huong, thao]], [2, [ngoc, duc]]];
  for (let w = -4; w <= 0; w++) for (let d = 0; d < 7; d++) {
    const date = addDays(monday, w * 7 + d);
    for (const [b, list] of plan) { const sh = await shiftsOf(b); for (const [i, uid] of list.entries()) { if ((d + i) % 7 === 6) continue; await ins(uid, date, sh[(d + i) % 3]); if ((d + i) % 4 === 0 && uid !== thao) await ins(uid, date, sh[(d + i + 1) % 3]); } }
    if (d % 3 === 1) await ins(huong, date, (await shiftsOf(2))[2]); // Hương chạy thêm ca tối ở Quận 3 (bị bỏ qua nếu trùng giờ với Quận 1)
  }
  // chấm công cho các ngày đã qua (có đi trễ, 1 ca quên ra)
  for (const r of await q("select r.*, s.branch_id from nv_roster r join nv_shifts s on s.id = r.shift_id where r.status = 'duyet' and r.date < ? order by r.date", today)) {
    const sh = (await q('select * from nv_shifts where id = ?', r.shift_id))[0], late = (r.id * 7) % 9 === 0 ? 8 + (r.id % 12) : 0;
    const inAt = new Date(toUtc(r.date, sh.start).getTime() + (late || -3) * 60000);
    let outAt = toUtc(r.date, sh.end); if (outAt <= inAt) outAt = new Date(outAt.getTime() + 86400e3);
    const forgot = r.id % 37 === 0;
    await run('insert into nv_checkins (user_id, branch_id, date, shift_id, in_at, out_at, late_min, forgot) values (?,?,?,?,?,?,?,?)', r.user_id, sh.branch_id, r.date, sh.id, inAt.toISOString(), forgot ? null : outAt.toISOString(), late > 5 ? late : 0, forgot ? 1 : 0);
  }
  const open = (await q("select r.*, s.branch_id from nv_roster r join nv_shifts s on s.id = r.shift_id where r.date = ? and r.status = 'duyet' limit 1", today))[0];
  if (open) await run('insert into nv_checkins (user_id, branch_id, date, shift_id, in_at) values (?,?,?,?,?)', open.user_id, open.branch_id, today, open.shift_id, new Date(Date.now() - 40 * 60000).toISOString());

  // đăng ký ca tuần sau: Lan, Minh, Ngọc đã gửi; Hương và Đức được mở cửa để thử (thật ra cửa mở từ thứ 6)
  const nextMon = addDays(monday, 7);
  const submit = async (uid, branches, note, pick) => { for (let d = 0; d < 7; d++) for (const b of branches) for (const [k, s] of (await shiftsOf(b)).entries()) { if (pick(d, k)) await run('insert into nv_avail values (?,?,?) on conflict do nothing', uid, addDays(nextMon, d), s.id); } await run('insert into nv_avail_week values (?,?,?,?)', uid, nextMon, nowIso, note); };
  await submit(lan, [1], 'Thứ 6 mình đi học buổi sáng', (d, k) => !(d === 4 && k === 0) && d !== 6);
  await submit(minh, [1], '', (d, k) => k >= 1 && d < 6);
  await submit(ngoc, [2], '', (d, k) => d % 2 === 0 || k === 2);
  for (const uid of [huong, duc]) await run('insert into nv_avail_unlock values (?, ?)', uid, nextMon);

  await run("insert into nv_requests (user_id, branch_id, type, date, shift_id, time_in, time_out, reason, created_at) values (?, 1, 'bu_cong', ?, ?, '07:00', '12:00', 'Quên ra ca hôm qua', ?)", lan, addDays(today, -1), (await shiftsOf(1))[0].id, nowIso);
  await run("insert into nv_requests (user_id, branch_id, type, date, amount, reason, created_at) values (?, 1, 'ung_luong', ?, 500000, 'Ứng tiền thuê trọ', ?)", huong, today, nowIso);
  await run("insert into nv_requests (user_id, branch_id, type, date, shift_id, time_in, time_out, reason, created_at) values (?, 2, 'bu_cong', ?, ?, '08:00', '13:00', 'Quên chấm vào', ?)", ngoc, addDays(today, -2), (await shiftsOf(2))[0].id, nowIso);
  const mo = today.slice(0, 7);
  await run("insert into nv_adjustments (user_id, branch_id, month, kind, amount, note) values (?, 1, ?, 'thuong', 200000, 'Thưởng chuyên cần')", lan, mo);
  await run("insert into nv_adjustments (user_id, branch_id, month, kind, amount, note) values (?, 2, ?, 'tru', 50000, 'Làm vỡ ly')", duc, mo);
  // feedback khách và thống kê khách mẫu (theo sheet của quán); ngày -5 cố ý thiếu số bàn/khách để thử chỗ trống
  const FB = [['Chê', 'Đồ ăn', 'Lòng bò ăn bị dai khách nhai không nổi', 'Đổi món khác và xin lỗi khách'], ['Khen', 'Nhân viên', 'Nhân viên nhiệt tình, chụp hình đẹp', ''], ['Đóng góp', 'Cơ sở vật chất', 'Nên gắn thêm máy hút khói cho bàn nhỏ', 'Cảm ơn khách đã góp ý'], ['Chê', 'Đồ ăn', 'Salad dầu giấm nhạt', ''], ['Khen', 'Không gian', 'Không gian chill, view thoáng mát', '']];
  for (const b of [1, 2]) for (const [i, f] of FB.entries()) await run('insert into nv_cust_feedback (branch_id, date, kind, category, content, solution, thanked, created_by, created_at) values (?,?,?,?,?,?,?,?,?)', b, addDays(today, -(i % 4)), f[0], f[1], f[2], f[3], i % 2, b === 1 ? lan : ngoc, nowIso);
  const GE = ['Nam nữ cân bằng', 'Nữ nhiều hơn Nam', 'Nam nhiều hơn nữ'], CR = ['HSSV', 'Nhân viên văn phòng', 'Cặp đôi', 'Gia đình'];
  for (const b of [1, 2]) for (let i = 1; i <= 14; i++) {
    const t = 18 + (i * 7 + b) % 25, g = Math.round(t * 2.6), gap = i === 5;
    await run('insert into nv_cust_stats (branch_id, date, revenue, tables_n, guests, gender, crowd, created_by, created_at) values (?,?,?,?,?,?,?,?,?)', b, addDays(today, -i), t * 480000 + i * 13000, gap ? null : t, gap ? null : g, gap ? '' : GE[i % 3], gap ? '' : CR[i % 4], null, nowIso);
  }
  // đánh giá hằng ngày 3 tuần qua theo mẫu của quán: đa số 100, thỉnh thoảng 75 hoặc 50
  for (const b of [1, 2]) {
    const crit = await q('select id, name, weight from nv_eval_criteria where branch_id = ? order by sort', b);
    for (const c of await q('select distinct user_id, date from nv_checkins where branch_id = ? and date between ? and ? and out_at is not null', b, addDays(today, -21), addDays(today, -1))) {
      const k = (c.user_id * 7 + Number(c.date.slice(8)) * 3) % 11, sc = crit.map((x, i) => ({ id: x.id, name: x.name, weight: x.weight, score: k < 2 && i % 3 === k % 3 ? 75 : k === 2 && i === 3 ? 50 : 100 }));
      const pos = (await q('select p.name from nv_members m join nv_positions p on p.id = m.position_id where m.user_id = ? and m.branch_id = ?', c.user_id, b))[0]?.name || '';
      await run('insert into nv_evals (user_id, branch_id, date, position, scores, total, created_at) values (?,?,?,?,?,?,?) on conflict do nothing', c.user_id, b, c.date, pos, JSON.stringify(sc), Math.round(sc.reduce((x, y) => x + y.weight * y.score, 0)) / 100, nowIso);
    }
  }
}
