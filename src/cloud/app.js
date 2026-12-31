// TỰ SINH từ server.js bằng công cụ chuyển đổi (xem README) rồi chỉnh tay; sửa nghiệp vụ ở đây, không sửa server.js (bản chạy trên máy).
// Kẻng Chấm công v3: máy chủ dữ liệu nhân sự nhiều chi nhánh, phục vụ HAI web riêng biệt dùng chung dữ liệu:
//   - QL NHÂN SỰ (quản trị, role admin)   → public-admin/   (mỗi quản lý thuộc một chi nhánh, hoặc "tất cả chi nhánh")
//   - KẺNG NV (nhân viên, role nhanvien)   → public-staff/   (một nhân viên có thể làm nhiều chi nhánh)
// Chi nhánh và tài khoản quản lý do trang KẺNG BBQ TỔNG tạo rồi đẩy sang qua /internal/sync (khóa bí mật SYNC_SECRET).
//   node server.js           → dữ liệu thật ở data/chamcong.db
//   node server.js --demo    → dữ liệu mẫu trong bộ nhớ, tắt là mất
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { renderSVG } from 'uqr';
import { edgeCacheJson } from './pg.js';
import { nvSummary } from './summary.js';
import { dayRows, lichThang } from './luong-ngay.js';
import { verifySsoWeb, ssoFail } from './sso.js';
import { signSession, verifySession, persistRevoke, syncRevocations, cookieStr } from './session-cookie.js';


// ---------- giờ Việt Nam ----------
const VN = 7 * 3600e3;
const vn = d => new Date(d.getTime() + VN);
export const dateStr = d => vn(d).toISOString().slice(0, 10);
const hm = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
const toUtc = (date, hhmm) => new Date(`${date}T${hhmm}:00+07:00`);
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const mondayOf = d => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
const addMonth = (m, n) => { const [y, mo] = m.split('-').map(Number), t = y * 12 + mo - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
// Khoảng thời gian thật của một ca trong một ngày (ca đêm qua 12h: giờ ra nằm ngày hôm sau).
const shiftSpan = (date, sh) => {
  const start = toUtc(date, sh.start); let end = toUtc(date, sh.end);
  if (hm(sh.end) <= hm(sh.start)) end = new Date(end.getTime() + 86400e3);
  return { start, end };
};

// ---------- quyền: quản lý làm được mọi việc trong chi nhánh của mình, nhân viên chỉ làm việc của mình ----------
export const PERMS = {
  dashboard: 'Xem tổng quan', duyet: 'Duyệt yêu cầu', xepca: 'Xếp ca tuần', bangcong: 'Xem và sửa bảng công',
  luong: 'Bảng lương, trả lương', nhanvien: 'Quản lý nhân viên', ca: 'Quản lý ca làm', chamthay: 'Chấm công thay nhân viên', danhgia: 'Đánh giá nhân viên',
  feedback: 'Feedback khách hàng', xemnv: 'Xem danh sách nhân viên (không thấy lương)', xemca: 'Xem giờ ca (không thấy tiền công)',
};
const LEADER_ADMIN_PERMS = ['dashboard', 'xemnv', 'xemca', 'danhgia']; // vai Leader của tài khoản QL Nhân Sự: không lương, không xếp ca, không bảng công, không duyệt; chỉ xem và đánh giá
const ALL = Object.keys(PERMS);
export const ROLES = { admin: 'Quản lý nhân sự', nhanvien: 'Nhân viên' };
const SITE_ROLE = { admin: 'admin', staff: 'nhanvien' };
const BRANCH_SETTINGS = {
  join_code: '', site_lat: '', site_lng: '', radius: '0', early_limit: '30', grace: '5', late_fine: '50000', std_days: '26',
  bank_bin: '', bank_acc: '', bank_name: '',
};
const DEFAULT_POSITIONS = ['Quản lý ca', 'Thu ngân', 'Phục vụ', 'Bếp'];
const LEAD_POSITIONS = [['Leader', 'leader'], ['Trưởng ca', 'truongca']]; // chức vụ hệ thống (cột positions.kind): đổi tên được nhưng không xóa được
const LEAD_PERMS = ['danhgia']; // việc Leader (nhân viên giữ chức vụ Leader) làm được trên web nhân viên, trong chi nhánh mình làm Leader
// Bảng đánh giá mặc định: chép từ bảng đánh giá nhân sự daily của quán (7 tiêu chí, tổng 100%).
const DEFAULT_CRITERIA = [['Kỷ luật tốt', 10], ['Tác phong nhanh nhẹn', 10], ['Làm đúng quy trình', 25], ['Chất lượng công việc', 25], ['Tinh thần hỗ trợ công việc', 10], ['Có đóng góp KPI chung', 10], ['Thái độ công việc tốt / vui vẻ / năng động / sáng tạo', 10]];
const DEFAULT_SHIFTS = [['Ca sáng', '07:00', '12:00', 150000], ['Ca chiều', '12:00', '17:00', 150000], ['Ca tối', '17:00', '22:00', 180000]];

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m, s = 400) => new HttpError(s, m);
const amap = (arr, f) => Promise.all(arr.map(f)); // map có await bên trong callback
const afind = async (arr, f) => { for (const x of arr) if (await f(x)) return x; };
const asome = async (arr, f) => !!(await afind(arr, f));

// ---------- kiểm tra dữ liệu vào ----------
const str = (v, name, { max = 200, req = true } = {}) => {
  const s = String(v ?? '').trim();
  if (req && !s) throw bad(`Thiếu ${name}`);
  if (s.length > max) throw bad(`${name} quá dài`);
  return s;
};
const int = (v, name, { min = 0, max = 1e10 } = {}) => {
  const n = Math.round(Number(String(v ?? '').replace(/[.,\s]/g, '')));
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${name} không hợp lệ`);
  return n;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/, MONTH = /^\d{4}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const date = (v, name = 'ngày') => {
  const s = String(v);
  if (!DATE.test(s) || !Number.isFinite(Date.parse(s + 'T00:00:00Z')) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s) throw bad(`${name} không hợp lệ`);
  return s;
};
const month = v => { if (!MONTH.test(String(v))) throw bad('Tháng không hợp lệ'); return String(v); };
const time = (v, name = 'giờ') => { if (!TIME.test(String(v))) throw bad(`${name} không hợp lệ (dạng 08:30)`); return String(v); };
const oneOf = (v, list, name) => { if (!list.includes(v)) throw bad(`${name} không hợp lệ`); return v; };
const USERNAME = /^[a-z0-9._-]{3,30}$/;
// Số điện thoại: chỉ giữ chữ số, đầu 84 hoặc +84 đổi thành 0 (0901 000 003, +84901000003 đều là 0901000003)
const normPhone = v => { let d = String(v ?? '').replace(/\D/g, ''); if (/^84\d{9,10}$/.test(d)) d = '0' + d.slice(2); return d; };
const PHONE = /^0\d{9,10}$/;


const distance = (a, b, c, d) => { // mét, công thức haversine
  const R = 6371000, r = x => x * Math.PI / 180, dl = r(c - a), dg = r(d - b);
  const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

// ---------- VietQR (chuẩn EMV, quét bằng mọi app ngân hàng) ----------
const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
export const crc16 = s => { let c = 0xFFFF; for (const ch of Buffer.from(s)) { c ^= ch << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF; } return c.toString(16).toUpperCase().padStart(4, '0'); };
export function vietQr({ bin, acc, amount, note }) {
  const clean = String(note || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').replace(/[^A-Za-z0-9 ]/g, '').slice(0, 25);
  const body = tlv('00', '01') + tlv('01', '12')
    + tlv('38', tlv('00', 'A000000727') + tlv('01', tlv('00', bin) + tlv('01', acc)) + tlv('02', 'QRIBFTTA'))
    + tlv('53', '704') + (amount > 0 ? tlv('54', String(amount)) : '') + tlv('58', 'VN') + (clean ? tlv('62', tlv('08', clean)) : '') + '6304';
  return body + crc16(body);
}

// =====================================================================================
export function createApp({ demo = false, staffUrl = '', syncSecret = '', sessionSecret = '', clock = null, site: fixedSite = 'admin', khUrl = 'https://kengbbq-khachhang.pages.dev', directPg = false } = {}) {
  const scSecret = sessionSecret || syncSecret;
  const scScope = s => (s === 'staff' ? 'nv_staff' : 'nv_admin');
  const als = new AsyncLocalStorage(), cur = () => als.getStore().db;
  const q = (sql, ...a) => cur().all(sql, ...a);
  const q1 = (sql, ...a) => cur().get(sql, ...a);
  const ID_TABLES = new Set(['nv_users', 'nv_positions', 'nv_shifts', 'nv_roster', 'nv_checkins', 'nv_requests', 'nv_adjustments', 'nv_payments', 'nv_feedback', 'nv_eval_criteria', 'nv_evals', 'nv_cust_feedback']);
  const run = async (sql, ...a) => { // giống SQLite: trả { lastInsertRowid, changes }
    const m = /^\s*insert\s+into\s+(\w+)/i.exec(sql);
    if (m && ID_TABLES.has(m[1]) && !/on conflict/i.test(sql)) return { lastInsertRowid: await cur().insert(sql, ...a), changes: 1 };
    return cur().run(sql, ...a);
  };
  const tx = fn => { const st = als.getStore(); return st.inTx ? fn() : st.db.tx(t => als.run({ ...st, db: t, inTx: true }, fn)); };
  // Mật khẩu băm bcrypt ngay trong Postgres (Worker gói Free chỉ có 10ms CPU).
  const hashPw = async pw => (await q1("select extensions.crypt(?, extensions.gen_salt('bf', 10)) h", pw)).h;
  const checkPw = async (pw, h) => /^\$2[aby]\$/.test(String(h)) ? (await q1('select extensions.crypt(?, ?) = ? ok', pw, h, h)).ok : false;
  const now = () => clock ? clock() : new Date(); // clock: chỉ để test giả lập ngày
  const permsOf = u => u.role !== 'admin' ? [] : u.level === 'leader' ? LEADER_ADMIN_PERMS : ALL;
  const isLeaderAdmin = u => u.role === 'admin' && u.level === 'leader';
  const can = (u, k) => u.perms.includes(k);
  const need = (u, k) => { if (!can(u, k)) throw bad('Bạn không có quyền làm việc này', 403); };

  // ---------- chi nhánh ----------
  const S = async b => { const o = { ...BRANCH_SETTINGS }; for (const r of await q('select key, value from nv_settings where branch_id = ?', b)) o[r.key] = r.value; return o; };
  const setSetting = async (b, k, v) => await run('insert into nv_settings values (?, ?, ?) on conflict (branch_id, key) do update set value = excluded.value', b, k, v);
  const branchName = async id => (await q1('select name from nv_branches where id = ?', id))?.name || '';
  async function upsertBranch({ id, name, address = '', active = 1 }) {
    const act = active ? 1 : 0;
    const had = await q1('select 1 from nv_branches where id = ?', id);
    await run(`insert into nv_branches (id, name, address, active) values (?, ?, ?, ?)
      on conflict(id) do update set name = excluded.name, address = excluded.address, active = excluded.active
      where (nv_branches.name, nv_branches.address, nv_branches.active) is distinct from (excluded.name, excluded.address, excluded.active)`, id, name, address, act);
    if (had) return;
    await setSetting(id, 'join_code', crypto.randomBytes(3).toString('hex').toUpperCase());
    await run('insert into nv_positions (branch_id, name, sort) select ?, u.n, u.s from unnest(?::text[], ?::int[]) as u(n, s)',
      id, DEFAULT_POSITIONS, DEFAULT_POSITIONS.map((_, i) => i + 1));
    await run('insert into nv_shifts (branch_id, name, start, "end", pay) select ?, u.n, u.s, u.e, u.p from unnest(?::text[], ?::text[], ?::text[], ?::int[]) as u(n, s, e, p)',
      id, DEFAULT_SHIFTS.map(x => x[0]), DEFAULT_SHIFTS.map(x => x[1]), DEFAULT_SHIFTS.map(x => x[2]), DEFAULT_SHIFTS.map(x => x[3]));
    await run('insert into nv_eval_criteria (branch_id, name, weight, sort) select ?, u.n, u.w, u.s from unnest(?::text[], ?::int[], ?::int[]) as u(n, w, s)',
      id, DEFAULT_CRITERIA.map(x => x[0]), DEFAULT_CRITERIA.map(x => x[1]), DEFAULT_CRITERIA.map((_, i) => i + 1));
    await ensureLead(id);
  }
  // Mọi chi nhánh đều có chức vụ Leader và Trưởng ca (chi nhánh cũ được thêm khi mở app; đã có chức vụ trùng tên thì chỉ gắn nhãn).
  async function ensureLead(b) {
    for (const [name, kind] of LEAD_POSITIONS) {
      const old = await q1('select id from nv_positions where branch_id = ? and (kind = ? or name = ?) order by kind = ? desc limit 1', b, kind, name, kind);
      if (old) await run('update nv_positions set kind = ? where id = ?', kind, old.id);
      else await run('insert into nv_positions (branch_id, name, sort, kind) values (?, ?, ?, ?)', b, name, ((await q1('select max(sort) m from nv_positions where branch_id = ?', b)).m || 0) + 1, kind);
    }
  }
  // Quản lý có chi nhánh cố định (users.branch_id) hoặc xem được mọi chi nhánh (null) và chọn bằng header X-Branch.
  const bidOf = async (user, req) => {
    if (user.role !== 'admin') return null;
    if (user.branch_id) return (await q1('select id from nv_branches where id = ? and active = 1', user.branch_id))?.id ?? null;
    const h = Number(req.headers['x-branch']);
    return (h && await q1('select id from nv_branches where id = ? and active = 1', h) ? h : (await q1('select id from nv_branches where active = 1 order by id'))?.id) ?? null;
  };
  const adminBranches = async user => user.branch_id ? await q('select id, name from nv_branches where id = ? and active = 1', user.branch_id) : await q('select id, name from nv_branches where active = 1 order by id');
  const staffBranches = async uid => await q('select b.id, b.name, m.is_main, m.position_id, m.pay_type, m.rate, p.kind pos_kind from nv_members m join nv_branches b on b.id = m.branch_id left join nv_positions p on p.id = m.position_id where m.user_id = ? and b.active = 1 order by m.is_main desc, b.id', uid);
  const mainBranch = async uid => (await q1('select branch_id from nv_members where user_id = ? and is_main = 1', uid))?.branch_id ?? null;
  const memberOf = async (uid, b) => await q1('select * from nv_members where user_id = ? and branch_id = ?', uid, b);
  const needMember = async (uid, b) => { const m = await memberOf(uid, b); if (!m) throw bad('Nhân viên này không thuộc chi nhánh đang chọn', 404); return m; };
  const posName = async id => id ? (await q1('select name from nv_positions where id = ?', id))?.name || '' : '';

  const tools = { run, q, q1, hashPw, addDays, dateStr, toUtc, shiftSpan, upsertBranch, setSetting };

  // ---------- phiên đăng nhập: mỗi web một cookie riêng, chỉ nhận đúng loại tài khoản ----------
  const parseCookie = h => Object.fromEntries(String(h || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
  const slimUser = u => ({ id: u.id, username: u.username, name: u.name, phone: u.phone || '', role: u.role, level: u.level || '', branch_id: u.branch_id ?? null, link_user: u.link_user ?? null, perms: permsOf(u) });
  const userFrom = async (req, site, { forceDb = false, hdr = null } = {}) => {
    const ck = parseCookie(req.headers.cookie), t = ck[`sid_${site}`], sc = ck[`sc_${site}`];
    if (!t) return null;
    const scope = scScope(site);
    if (!forceDb && scSecret && sc) {
      const st = als.getStore();
      await syncRevocations(cur(), scope, { request: st?.request, waitUntil: st?.waitUntil });
      const cached = await verifySession(scSecret, scope, t, sc);
      if (cached && cached.role === SITE_ROLE[site]) return cached;
    }
    const u = await q1('select u.* from nv_sessions s join nv_users u on u.id = s.user_id where s.token = ? and u.active = 1 and u.pending = 0 and u.role = ?', t, SITE_ROLE[site]);
    if (u && scSecret && hdr) {
      const sv = await signSession(scSecret, scope, t, slimUser(u), 180);
      if (sv) {
        hdr.append('Set-Cookie', `sid_${site}=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 86400}`);
        hdr.append('Set-Cookie', cookieStr(`sc_${site}`, sv, { maxAge: 180 }));
      }
    } else if (!u && sc && hdr) {
      hdr.append('Set-Cookie', cookieStr(`sc_${site}`, '', { maxAge: 0 }));
    }
    return u ? { ...u, perms: permsOf(u) } : null;
  };
  const pub = u => ({ id: u.id, username: u.username, name: u.name, phone: u.phone, role: u.role, level: u.level || '', perms: u.perms, branch_id: u.branch_id ?? null });

  // ---------- công việc dùng chung ----------
  const shiftOf = async id => id ? await q1('select * from nv_shifts where id = ?', id) : null;
  const lateMinutes = (inAt, sh, dateKey, grace) => { if (!sh) return 0; const m = Math.round((new Date(inAt) - shiftSpan(dateKey, sh).start) / 60000); return m > grace ? m : 0; };
  const earlyMinutes = (outAt, sh, dateKey, grace) => { if (!sh) return 0; const m = Math.round((shiftSpan(dateKey, sh).end - new Date(outAt)) / 60000); return m > grace ? m : 0; };
  const hasGps = s => Number(s.radius) > 0 && s.site_lat !== '' && s.site_lng !== '';
  const gpsCheck = (s, lat, lng) => {
    if (!hasGps(s)) return;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw bad('Chưa lấy được vị trí. Hãy bật định vị (GPS) cho trình duyệt rồi thử lại.');
    const d = Math.round(distance(Number(s.site_lat), Number(s.site_lng), lat, lng));
    if (d > Number(s.radius)) throw bad(`Bạn đang cách nơi làm việc ${d} m, vượt giới hạn ${s.radius} m nên chưa chấm công được.`);
  };
  const numOrNull = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
  // Hai ca của cùng một người ở HAI chi nhánh khác nhau không được trùng giờ.
  async function conflict(uid, d, shift) {
    const a = shiftSpan(d, shift);
    for (const r of await q(`select r.date rdate, sh.*, b.name bname from nv_roster r join nv_shifts sh on sh.id = r.shift_id join nv_branches b on b.id = sh.branch_id
        where r.user_id = ? and r.date between ? and ? and r.status = 'duyet' and sh.branch_id <> ?`, uid, addDays(d, -1), addDays(d, 1), shift.branch_id)) {
      const sp = shiftSpan(r.rdate, r); if (a.start < sp.end && sp.start < a.end) return r;
    }
    return null;
  }

  const CLOCK_COOLDOWN_MS = 60_000;
  const openLimit = (o, sh) => (sh ? shiftSpan(o.date, sh).end.getTime() + 90 * 60000 : new Date(o.in_at).getTime() + 16 * 3600e3);
  const autoCloseInfo = (o, sh) => {
    const limit = openLimit(o, sh);
    const tag = sh ? 'Hệ thống tự đóng do quên chấm ra quá 90p' : 'Hệ thống tự đóng do quên chấm ra quá 16h';
    const cur = String(o.note || '');
    const note = (cur.includes('Hệ thống tự đóng') ? cur : cur ? `${cur} · ${tag}` : tag).slice(0, 200);
    return { limit, outAt: new Date(limit).toISOString(), note };
  };

  async function clockIn(u, { lat, lng, device }, { by = null, bid = null, byName = '' } = {}) {
    const t = now(), today = dateStr(t), proxy = bid !== null;
    const used = new Set((await q('select shift_id from nv_checkins where user_id = ? and date = ?', u.id, today)).map(r => r.shift_id));
    const rows = (await q(`select sh.* from nv_roster r join nv_shifts sh on sh.id = r.shift_id where r.user_id = ? and r.date = ? and r.status = 'duyet' ${proxy ? 'and sh.branch_id = ' + bid : ''} order by sh.start`, u.id, today)).filter(r => !used.has(r.id));
    let pick = null, branch = null;
    if (proxy) { pick = rows.find(sh => t <= shiftSpan(today, sh).end) || rows[0] || null; branch = pick?.branch_id ?? bid; }
    else {
      pick = await afind(rows, async sh => { const sp = shiftSpan(today, sh); return t >= sp.start.getTime() - Number((await S(sh.branch_id)).early_limit) * 60000 && t <= sp.end; }) || null;
      if (pick) { branch = pick.branch_id; gpsCheck(await S(branch), lat, lng); }
      else {
        const upcoming = await afind(rows, async sh => t < shiftSpan(today, sh).start.getTime() - Number((await S(sh.branch_id)).early_limit) * 60000);
        if (upcoming) {
          const sp = shiftSpan(today, upcoming), early = Number((await S(upcoming.branch_id)).early_limit) * 60000;
          throw bad(`Chưa đến giờ vào ca. ${upcoming.name} (${await branchName(upcoming.branch_id)}) bắt đầu lúc ${upcoming.start}, bạn chấm được từ ${new Date(sp.start.getTime() - early).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })}.`);
        }
        const gio = (await q("select branch_id from nv_members where user_id = ? and pay_type = 'gio' order by is_main desc", u.id)).map(r => r.branch_id); // trả theo giờ thì được chấm không cần ca
        if (gio.length) {
          let err; for (const b of gio) { try { gpsCheck(await S(b), lat, lng); branch = b; break; } catch (e) { err ||= e; } }
          if (branch === null) throw err;
        } else {
          if (!rows.length) throw bad('Hôm nay bạn chưa có ca. Hãy chờ quản lý xếp ca, hoặc gửi xin duyệt chấm công bù.');
          throw bad('Đã quá giờ ca nên không chấm vào được nữa. Hãy gửi xin duyệt chấm công bù.');
        }
      }
    }
    const dev = String(device || '').slice(0, 64) || null;
    const suspect = dev && await q1('select 1 from nv_checkins where date = ? and device = ? and user_id <> ?', today, dev, u.id) ? 1 : 0;
    const inAt = t.toISOString(), late = lateMinutes(inAt, pick, today, Number((await S(branch)).grace));
    const note = proxy ? (byName ? `Chấm vào thay: ${byName}` : 'Chấm vào thay').slice(0, 200) : '';
    const r = await run('insert into nv_checkins (user_id, branch_id, date, shift_id, in_at, in_lat, in_lng, late_min, suspect, device, by_user_id, note) values (?,?,?,?,?,?,?,?,?,?,?,?)',
      u.id, branch, today, pick?.id ?? null, inAt, numOrNull(lat), numOrNull(lng), late, suspect, dev, by, note);
    return { action: 'in', id: Number(r.lastInsertRowid), shift: pick?.name || null, branch: await branchName(branch), late_min: late, suspect };
  }
  async function clockOut(open, { lat, lng }, { free = false, by = null, byName = '' } = {}) {
    const s = await S(open.branch_id), t = now();
    if (!free) gpsCheck(s, lat, lng);
    const sh = await shiftOf(open.shift_id), outAt = t.toISOString(), early = earlyMinutes(outAt, sh, open.date, Number(s.grace));
    if (free && by) {
      const tag = byName ? `Chấm ra thay: ${byName}` : 'Chấm ra thay';
      const note = (open.note ? `${open.note} · ${tag}` : tag).slice(0, 200);
      await run('update nv_checkins set out_at = ?, out_lat = ?, out_lng = ?, early_min = ?, by_user_id = coalesce(by_user_id, ?), note = ? where id = ?', outAt, numOrNull(lat), numOrNull(lng), early, by, note, open.id);
    } else {
      await run('update nv_checkins set out_at = ?, out_lat = ?, out_lng = ?, early_min = ? where id = ?', outAt, numOrNull(lat), numOrNull(lng), early, open.id);
    }
    return { action: 'out', id: open.id, early_min: early };
  }
  const openOf = async uid => {
    const o = await q1('select * from nv_checkins where user_id = ? and out_at is null and forgot = 0 order by id desc', uid);
    if (!o) return null;
    const sh = await shiftOf(o.shift_id), { limit, outAt, note } = autoCloseInfo(o, sh); // quên ra ca: quá 90 phút sau giờ hết ca (không ca: 16 giờ)
    if (now().getTime() > limit) { await run('update nv_checkins set out_at = ?, forgot = 1, note = ? where id = ?', outAt, note, o.id); return null; }
    return o;
  };

  // ---------- tính lương: mỗi chi nhánh một "phần", phiếu lương = tổng các phần ----------
  async function sectionLive(user, m, mo) {
    const b = m.branch_id, s = await S(b), std = Number(s.std_days) || 26, fine = Number(s.late_fine) || 0;
    const cks = await q('select c.*, sh.pay as shift_pay from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id where c.user_id = ? and c.branch_id = ? and c.date between ? and ? and c.out_at is not null', user.id, b, mo + '-01', mo + '-31');
    const days = new Set(cks.map(c => c.date));
    let hours = 0, base = 0, lateMin = 0, earlyMin = 0, lateCount = 0;
    for (const c of cks) {
      const h = Math.max(0, (new Date(c.out_at) - new Date(c.in_at)) / 3600e3);
      hours += h; lateMin += c.late_min; earlyMin += c.early_min; if (c.late_min) lateCount++;
      if (m.pay_type === 'ca') base += c.shift_pay || m.rate; else if (m.pay_type === 'gio') base += Math.round(h * m.rate);
    }
    if (m.pay_type === 'thang') base = Math.round(m.rate * Math.min(1, days.size / std));
    const adj = await q('select * from nv_adjustments where user_id = ? and branch_id = ? and month = ? order by id', user.id, b, mo);
    const plus = adj.filter(a => a.kind !== 'tru').reduce((x, a) => x + a.amount, 0), minus = adj.filter(a => a.kind === 'tru').reduce((x, a) => x + a.amount, 0), lateFine = lateCount * fine;
    return { branch_id: b, branch_name: await branchName(b), position: await posName(m.position_id), pay_type: m.pay_type, rate: m.rate, days: days.size, hours: Math.round(hours * 100) / 100,
      late_count: lateCount, late_min: lateMin, early_min: earlyMin, base, plus, minus, late_fine: lateFine, subtotal: Math.max(0, base + plus - minus - lateFine), adjustments: adj, locked: false };
  }
  // Phần đã chốt dùng bản chụp lúc chốt (thưởng, trừ… không đổi nữa).
  async function sectionOf(user, b, mo) {
    const snap = await q1('select * from nv_payslips where user_id = ? and branch_id = ? and month = ?', user.id, b, mo);
    if (snap) return { ...JSON.parse(snap.data), locked: true, locked_at: snap.locked_at };
    const m = await memberOf(user.id, b); return m ? await sectionLive(user, m, mo) : null;
  }
  // full = true: cả phiếu (chi nhánh chính, nhân viên tự xem). full = false: chỉ phần của chi nhánh phụ.
  async function slip(user, mo, { bid = null, full = true } = {}) {
    const ids = [...new Set([...(await q('select branch_id from nv_members where user_id = ?', user.id)).map(r => r.branch_id), ...(await q('select branch_id from nv_payslips where user_id = ? and month = ?', user.id, mo)).map(r => r.branch_id)])].sort((a, b) => a - b);
    let sections = (await amap(ids, async b => await sectionOf(user, b, mo))).filter(Boolean);
    if (!full) sections = sections.filter(s => s.branch_id === bid);
    const total = sections.reduce((x, s) => x + s.subtotal, 0), sent = await q1('select sent_at from nv_payslip_sent where user_id = ? and month = ?', user.id, mo);
    const advance = full ? (await q("select coalesce(sum(amount), 0) n from nv_requests where user_id = ? and type = 'ung_luong' and status = 'duyet' and date between ? and ?", user.id, mo + '-01', mo + '-31'))[0].n : 0;
    const pays = full ? await q('select * from nv_payments where user_id = ? and month = ? order by id', user.id, mo) : [], paid = pays.reduce((x, p) => x + p.amount, 0);
    return { user_id: user.id, name: user.name, position: await posName((await q1('select position_id from nv_members where user_id = ? and is_main = 1', user.id))?.position_id), bank_name: full ? user.bank_name || '' : '', bank_acc: full ? user.bank_acc || '' : '', bank_holder: full ? user.bank_holder || '' : '',
      month: mo, full, sections, days: sections.reduce((x, s) => x + s.days, 0), hours: Math.round(sections.reduce((x, s) => x + s.hours, 0) * 100) / 100, total, advance, paid, payments: pays, due: full ? total - advance - paid : null,
      locked: sections.length > 0 && sections.every(s => s.locked), locked_at: sections.find(s => s.locked_at)?.locked_at || null, sent_at: sent?.sent_at || null };
  }
  // Phiếu lương: quản lý xác nhận (gửi) từ ngày 1 đến hết ngày 3 tháng sau; nhân viên chỉ thấy từ đầu ngày 4.
  const releaseDate = mo => addMonth(mo, 1) + '-04', deadlineDate = mo => addMonth(mo, 1) + '-03', released = mo => dateStr(now()) >= releaseDate(mo);
  const isLocked = async (b, mo) => { await autoLock(); return (await q1('select state from nv_locks where branch_id = ? and month = ?', b, mo))?.state === 'locked'; };
  const assertOpen = async (b, mo) => { if (await isLocked(b, mo)) throw bad(`Tháng ${mo.slice(5)}/${mo.slice(0, 4)} của chi nhánh này đã chốt lương. Hãy mở chốt ở Bảng lương nếu cần sửa.`, 409); };
  // Batch tính phiếu lương cho nhiều nhân viên cùng lúc (gộp CTE cấu hình, hỗ trợ singleBranch/preloaded/ignoreSnaps cho dashboard & lockBranch).
  async function batchSlips(users, mo, { bid = null, fullFn = () => true, singleBranch = false, includeLabels = true, preloaded = null, ignoreSnaps = false } = {}) {
    if (!users.length) return new Map();
    const uids = users.map(u => u.id), from = mo + '-01', to = mo + '-31';
    let allMem, allSnaps, allCks, allAdj, allSent, allAdv, allPays, allSet, allBr, allPos;
    if (singleBranch && bid !== null) {
      const [m, sn, ck, ad, st, br, po] = await Promise.all([
        preloaded?.allMem ? Promise.resolve(preloaded.allMem) : q('select * from nv_members where user_id = any(?::int[]) and branch_id = ?', uids, bid),
        ignoreSnaps ? Promise.resolve([]) : (preloaded?.allSnaps ? Promise.resolve(preloaded.allSnaps) : q('select * from nv_payslips where user_id = any(?::int[]) and branch_id = ? and month = ?', uids, bid, mo)),
        preloaded?.allCks ? Promise.resolve(preloaded.allCks) : q('select c.*, sh.pay as shift_pay from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id where c.user_id = any(?::int[]) and c.branch_id = ? and c.date between ? and ? and c.out_at is not null', uids, bid, from, to),
        preloaded?.allAdj ? Promise.resolve(preloaded.allAdj) : q('select * from nv_adjustments where user_id = any(?::int[]) and branch_id = ? and month = ? order by id', uids, bid, mo),
        preloaded?.allSet ? Promise.resolve(preloaded.allSet) : q('select branch_id, key, value from nv_settings where branch_id = ?', bid),
        includeLabels ? (preloaded?.allBr ? Promise.resolve(preloaded.allBr) : q('select id, name from nv_branches where id = ?', bid)) : Promise.resolve([]),
        includeLabels ? (preloaded?.allPos ? Promise.resolve(preloaded.allPos) : q('select id, name from nv_positions where branch_id = ?', bid)) : Promise.resolve([]),
      ]);
      allMem = m; allSnaps = sn; allCks = ck; allAdj = ad; allSet = st; allBr = br; allPos = po;
      allSent = []; allAdv = []; allPays = [];
    } else {
      const [m, sn, ck, ad, meta] = await Promise.all([
        q('select * from nv_members where user_id = any(?::int[])', uids),
        ignoreSnaps ? Promise.resolve([]) : q('select * from nv_payslips where user_id = any(?::int[]) and month = ?', uids, mo),
        q('select c.*, sh.pay as shift_pay from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id where c.user_id = any(?::int[]) and c.date between ? and ? and c.out_at is not null', uids, from, to),
        q('select * from nv_adjustments where user_id = any(?::int[]) and month = ? order by id', uids, mo),
        q1(`select
          (select coalesce(json_agg(t), '[]'::json) from (select user_id, sent_at from nv_payslip_sent where user_id = any(?::int[]) and month = ?) t) as sent,
          (select coalesce(json_agg(t), '[]'::json) from (select user_id, coalesce(sum(amount), 0) n from nv_requests where user_id = any(?::int[]) and type = 'ung_luong' and status = 'duyet' and date between ? and ? group by user_id) t) as adv,
          (select coalesce(json_agg(t), '[]'::json) from (select * from nv_payments where user_id = any(?::int[]) and month = ? order by id) t) as pays,
          (select coalesce(json_agg(t), '[]'::json) from (select branch_id, key, value from nv_settings) t) as settings,
          (select coalesce(json_agg(t), '[]'::json) from (select id, name from nv_branches) t) as branches,
          (select coalesce(json_agg(t), '[]'::json) from (select id, name from nv_positions) t) as positions`,
          uids, mo, uids, from, to, uids, mo),
      ]);
      allMem = m; allSnaps = sn; allCks = ck; allAdj = ad;
      allSent = meta?.sent || []; allAdv = (meta?.adv || []).map(a => ({ user_id: Number(a.user_id), n: Number(a.n) || 0 })); allPays = (meta?.pays || []).map(p => ({ ...p, amount: Number(p.amount) || 0 }));
      allSet = meta?.settings || []; allBr = meta?.branches || []; allPos = meta?.positions || [];
    }
    const brMap = new Map(allBr.map(b => [b.id, b.name]));
    const posMap = new Map(allPos.map(p => [p.id, p.name]));
    const setMap = new Map();
    for (const r of allSet) { let o = setMap.get(r.branch_id); if (!o) { o = { ...BRANCH_SETTINGS }; setMap.set(r.branch_id, o); } o[r.key] = r.value; }
    const snapMap = new Map(allSnaps.map(s => [`${s.user_id}:${s.branch_id}`, s]));
    const memMap = new Map(), memList = new Map();
    for (const m of allMem) { memMap.set(`${m.user_id}:${m.branch_id}`, m); (memList.get(m.user_id) || memList.set(m.user_id, []).get(m.user_id)).push(m); }
    const ckMap = new Map();
    for (const c of allCks) { const k = `${c.user_id}:${c.branch_id}`; (ckMap.get(k) || ckMap.set(k, []).get(k)).push(c); }
    const adjMap = new Map();
    for (const a of allAdj) { const k = `${a.user_id}:${a.branch_id}`; (adjMap.get(k) || adjMap.set(k, []).get(k)).push(a); }
    const sentMap = new Map(allSent.map(s => [s.user_id, s.sent_at]));
    const advMap = new Map(allAdv.map(a => [a.user_id, a.n]));
    const payMap = new Map();
    for (const p of allPays) (payMap.get(p.user_id) || payMap.set(p.user_id, []).get(p.user_id)).push(p);

    const out = new Map();
    for (const user of users) {
      const full = !!fullFn(user);
      const uMems = memList.get(user.id) || [];
      const bIds = [...new Set([...uMems.map(m => m.branch_id), ...allSnaps.filter(s => s.user_id === user.id).map(s => s.branch_id)])].sort((a, b) => a - b);
      let sections = bIds.map(b => {
        const snap = snapMap.get(`${user.id}:${b}`);
        if (snap) return { ...JSON.parse(snap.data), locked: true, locked_at: snap.locked_at };
        const m = memMap.get(`${user.id}:${b}`);
        if (!m) return null;
        const s = setMap.get(b) || BRANCH_SETTINGS, std = Number(s.std_days) || 26, fine = Number(s.late_fine) || 0;
        const cks = ckMap.get(`${user.id}:${b}`) || [];
        const days = new Set(cks.map(c => c.date));
        let hours = 0, base = 0, lateMin = 0, earlyMin = 0, lateCount = 0;
        for (const c of cks) {
          const h = Math.max(0, (new Date(c.out_at) - new Date(c.in_at)) / 3600e3);
          hours += h; lateMin += c.late_min; earlyMin += c.early_min; if (c.late_min) lateCount++;
          if (m.pay_type === 'ca') base += c.shift_pay || m.rate; else if (m.pay_type === 'gio') base += Math.round(h * m.rate);
        }
        if (m.pay_type === 'thang') base = Math.round(m.rate * Math.min(1, days.size / std));
        const adj = adjMap.get(`${user.id}:${b}`) || [];
        const plus = adj.filter(a => a.kind !== 'tru').reduce((x, a) => x + a.amount, 0), minus = adj.filter(a => a.kind === 'tru').reduce((x, a) => x + a.amount, 0), lateFine = lateCount * fine;
        return { branch_id: b, branch_name: brMap.get(b) || '', position: posMap.get(m.position_id) || '', pay_type: m.pay_type, rate: m.rate, days: days.size, hours: Math.round(hours * 100) / 100,
          late_count: lateCount, late_min: lateMin, early_min: earlyMin, base, plus, minus, late_fine: lateFine, subtotal: Math.max(0, base + plus - minus - lateFine), adjustments: adj, locked: false };
      }).filter(Boolean);
      if (!full && bid !== null) sections = sections.filter(s => s.branch_id === bid);
      const total = sections.reduce((x, s) => x + s.subtotal, 0);
      const advance = full ? (advMap.get(user.id) || 0) : 0;
      const pays = full ? (payMap.get(user.id) || []) : [], paid = pays.reduce((x, p) => x + p.amount, 0);
      const mainMem = uMems.find(m => m.is_main);
      out.set(user.id, {
        user_id: user.id, name: user.name, position: mainMem ? (posMap.get(mainMem.position_id) || '') : '',
        bank_name: full ? user.bank_name || '' : '', bank_acc: full ? user.bank_acc || '' : '', bank_holder: full ? user.bank_holder || '' : '',
        month: mo, full, sections, days: sections.reduce((x, s) => x + s.days, 0), hours: Math.round(sections.reduce((x, s) => x + s.hours, 0) * 100) / 100,
        total, advance, paid, payments: pays, due: full ? total - advance - paid : null,
        locked: sections.length > 0 && sections.every(s => s.locked), locked_at: sections.find(s => s.locked_at)?.locked_at || null, sent_at: sentMap.get(user.id) || null,
      });
    }
    return out;
  }
  const membersOf = async (b, mo = null) => await q(`select u.*, m.position_id, m.pay_type, m.rate, m.is_main from nv_members m join nv_users u on u.id = m.user_id
    where m.branch_id = ? and u.role = 'nhanvien' and u.pending = 0 ${mo ? "and (u.active = 1 or u.id in (select user_id from nv_checkins where branch_id = m.branch_id and date between '" + mo + "-01' and '" + mo + "-31'))" : ''}
    order by coalesce((select sort from nv_positions where id = m.position_id), 999), u.name`, b);
  async function lockBranch(b, mo) {
    const users = await membersOf(b, mo);
    const slips = await batchSlips(users, mo, { bid: b, fullFn: () => false, singleBranch: true, includeLabels: true, ignoreSnaps: true });
    const ts = now().toISOString();
    const uids = [], datas = [];
    for (const u of users) {
      const sec = slips.get(u.id)?.sections.find(s => s.branch_id === b);
      if (sec) { uids.push(u.id); datas.push(JSON.stringify(sec)); }
    }
    await tx(async () => {
      if (uids.length) {
        await run(`insert into nv_payslips (user_id, branch_id, month, data, locked_at)
          select u.uid, ?, ?, u.d, ? from unnest(?::int[], ?::text[]) as u(uid, d)
          on conflict (user_id, branch_id, month) do update set data = excluded.data, locked_at = excluded.locked_at`, b, mo, ts, uids, datas);
      }
      await run("insert into nv_locks values (?, ?, 'locked') on conflict (branch_id, month) do update set state = excluded.state", b, mo);
    });
  }
  // Tự chốt các tháng đã qua của mọi chi nhánh: chạy ở yêu cầu đầu tiên của mỗi ngày (tháng mới bắt đầu là tháng cũ được chốt).
  let lastAutoLock = '';
  const autoLock = async () => {
    const today = dateStr(now()); if (lastAutoLock === today) return; lastAutoLock = today;
    // một truy vấn tìm (chi nhánh, tháng) có chấm công mà chưa chốt trong 12 tháng trước; hỏi từng tháng một thì database ở xa mất vài giây
    const month = today.slice(0, 7);
    for (const r of await q('select distinct c.branch_id b, substr(c.date, 1, 7) mo from nv_checkins c join nv_branches br on br.id = c.branch_id and br.active = 1 where c.date >= ? and c.date < ? and not exists (select 1 from nv_locks l where l.branch_id = c.branch_id and l.month = substr(c.date, 1, 7)) order by 1, 2 desc', addMonth(month, -12) + '-01', month + '-01')) await lockBranch(r.b, r.mo);
  };

  // ---------- đăng ký ca (lịch rảnh): mở từ thứ 6 đến hết Chủ nhật, cho tuần sau ----------
  const nextWeek = () => addDays(mondayOf(dateStr(now())), 7);
  const availOpen = async (uid, week) => {
    if (await q1('select 1 from nv_avail_unlock where user_id = ? and week = ?', uid, week)) return true;
    const t = dateStr(now()); return week === nextWeek() && t >= addDays(week, -3) && t <= addDays(week, -1);
  };
  const weekParam = v => { const w = v ? date(v, 'tuần') : nextWeek(); if (mondayOf(w) !== w) throw bad('Tuần phải bắt đầu từ thứ 2'); return w; };

  // ---------- các API ----------
  const exactRoutes = new Map(), paramRoutes = [];
  const R = (method, pattern, fn, { open = false } = {}) => {
    const item = { method, fn, open };
    if (pattern.includes(':')) paramRoutes.push({ ...item, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') });
    else exactRoutes.set(method + ' ' + pattern, item);
  };
  const B = async c => { const b = await bidOf(c.user, c.req); if (!b) throw bad('Chưa có chi nhánh nào cho tài khoản này. Hãy tạo chi nhánh ở trang KẺNG BBQ TỔNG.', 409); return b; };

  // Quản lý cần đúng quyền. Leader (nhân viên giữ chức vụ Leader) chỉ làm được việc trong LEAD_PERMS, và chỉ ở chi nhánh mình làm Leader.
  const leadBranches = async uid => await q("select b.id, b.name from nv_members m join nv_positions p on p.id = m.position_id join nv_branches b on b.id = m.branch_id where m.user_id = ? and p.kind = 'leader' and b.active = 1 order by b.id", uid);
  const leadBid = async (user, req) => { const brs = await leadBranches(user.id), h = Number(req.headers['x-branch']); return brs.length ? (brs.find(b => b.id === h) || brs[0]).id : null; };
  const scope = async (c, perm) => {
    if (c.user.role === 'admin') { need(c.user, perm); return await B(c); }
    const b = LEAD_PERMS.includes(perm) ? await leadBid(c.user, c.req) : null;
    if (!b) throw bad('Bạn không có quyền làm việc này', 403);
    return b;
  };

  // Số điện thoại và tên đăng nhập đều dùng để đăng nhập nên không được trùng nhau giữa hai người.
  const phoneOf = (v, req = false) => { const p = normPhone(v); if (!p) { if (req) throw bad('Thiếu số điện thoại'); return ''; } if (!PHONE.test(p)) throw bad('Số điện thoại không hợp lệ (10 hoặc 11 chữ số, bắt đầu bằng 0)'); return p; };
  const checkLoginIds = async (username, phone, selfId = 0) => {
    if (phone && await q1('select 1 from nv_users where phone = ? and id <> ?', phone, selfId)) throw bad('Số điện thoại này đã có tài khoản khác', 409);
    if (phone && await q1('select 1 from nv_users where username = ? and id <> ?', phone, selfId)) throw bad('Số điện thoại này trùng với tên đăng nhập của người khác', 409);
    if (username && PHONE.test(username) && username !== phone && await q1('select 1 from nv_users where phone = ? and id <> ?', username, selfId)) throw bad('Tên đăng nhập này trùng với số điện thoại của người khác', 409);
    if (username && await q1('select 1 from nv_users where username = ? and id <> ?', username, selfId)) throw bad('Tên đăng nhập đã có người dùng', 409);
  };
  const usernameOf = (v, phone) => { const u = String(v ?? '').trim().toLowerCase() || phone; if (!u) throw bad('Thiếu tên đăng nhập (hoặc số điện thoại)'); if (!USERNAME.test(u)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -'); return u; };

  // đăng nhập
  const nvHint = site => (demo ? (site === 'admin' ? 'Tài khoản demo: admin (tất cả chi nhánh), ql1 (Quận 1), ql2 (Quận 3) · Mật khẩu: demo1234' : 'Tài khoản demo: lan, minh, huong (làm 2 chi nhánh), ngoc, duc (Trưởng ca), thao (Leader) · Mật khẩu: demo1234. Có thể đăng nhập bằng số điện thoại, ví dụ 0901000003') : '');
  const nvMe = async c => {
    const { user } = c;
    if (user.role === 'admin') {
      const branches = await adminBranches(user);
      const h = Number(c.req.headers['x-branch']);
      const cur = user.branch_id ? branches[0] : (branches.find(b => b.id === h) || branches[0]);
      const bid = cur?.id ?? null, s = bid ? await S(bid) : BRANCH_SETTINGS;
      return { user: pub(user), shop: { name: cur?.name || 'Chưa có chi nhánh', bid, branches, all: !user.branch_id, gps: hasGps(s), bank: !!(s.bank_bin && s.bank_acc), join_code: s.join_code, staff_url: staffUrl }, roles: ROLES, perm_names: PERMS };
    }
    const brs = await staffBranches(user.id), main = brs.find(b => b.is_main) || brs[0];
    const lead = brs.filter(b => b.pos_kind === 'leader').map(b => ({ id: b.id, name: b.name })).sort((a, b) => a.id - b.id);
    const h = Number(c.req.headers['x-branch']);
    const lead_bid = lead.length ? (lead.find(b => b.id === h) || lead[0]).id : null;
    return { user: pub(user), shop: { name: main?.name || 'Kẻng BBQ', branches: brs.map(b => ({ id: b.id, name: b.name })), multi: brs.length > 1, lead, lead_bid }, roles: ROLES, perm_names: PERMS };
  };
  R('GET', '/api/auth/hint', ({ site }) => ({ demo, hint: nvHint(site) }), { open: true });
  R('GET', '/api/auth/session', async c => (c.user ? { authenticated: true, ...(await nvMe(c)) } : { authenticated: false, user: null, demo, hint: nvHint(c.site) }), { open: true });
  R('POST', '/api/auth/login', async ({ body, site }, res) => {
    const id = str(body.username, 'tên đăng nhập hoặc số điện thoại', { max: 40 }).toLowerCase(), ph = normPhone(id);
    let u = await q1('select * from nv_users where username = ?', id);
    if (!u && PHONE.test(ph)) { const byPhone = await q('select * from nv_users where phone = ?', ph); if (byPhone.length > 1) throw bad('Số điện thoại này dùng cho nhiều tài khoản, hãy đăng nhập bằng tên đăng nhập', 409); u = byPhone[0]; }
    if (!u || !await checkPw(String(body.password ?? ''), u.pass)) throw bad('Sai tên đăng nhập, số điện thoại hoặc mật khẩu', 401);
    if (u.role !== SITE_ROLE[site]) throw bad(site === 'staff' ? 'Đây là web của nhân viên. Quản lý hãy đăng nhập ở web QL Nhân Sự.' : 'Đây là web QL Nhân Sự. Nhân viên hãy đăng nhập ở web Kẻng NV.', 403);
    if (u.pending) throw bad('Tài khoản đang chờ quản lý duyệt vào nhóm', 403);
    if (!u.active) throw bad('Tài khoản đã bị khóa', 403);
    const token = crypto.randomBytes(24).toString('hex');
    await run('insert into nv_sessions values (?, ?, ?)', token, u.id, now().toISOString());
    res.setHeader('Set-Cookie', `sid_${site}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 86400}`);
    if (scSecret) {
      const sv = await signSession(scSecret, scScope(site), token, slimUser(u), 180);
      if (sv) res.setHeader('Set-Cookie', cookieStr(`sc_${site}`, sv, { maxAge: 180 }));
    }
    return { ok: true };
  }, { open: true });
  R('POST', '/api/auth/logout', async ({ req, site }, res) => {
    const t = parseCookie(req.headers.cookie)[`sid_${site}`];
    if (t) {
      const row = await q1('delete from nv_sessions where token = ? returning user_id', t);
      if (row?.user_id) await persistRevoke(cur(), scScope(site), row.user_id);
    }
    res.setHeader('Set-Cookie', `sid_${site}=; HttpOnly; Path=/; Max-Age=0`);
    res.setHeader('Set-Cookie', cookieStr(`sc_${site}`, '', { maxAge: 0 }));
    return { ok: true };
  }, { open: true });
  R('POST', '/api/auth/join', async ({ body, site }) => {
    if (site !== 'staff') throw bad('Chỉ xin vào nhóm ở web nhân viên', 403);
    const br = await q1("select s.branch_id from nv_settings s join nv_branches b on b.id = s.branch_id where s.key = 'join_code' and s.value = ? and b.active = 1", String(body.code ?? '').trim().toUpperCase());
    if (!br) throw bad('Mã nhóm không đúng');
    const phone = phoneOf(body.phone), username = usernameOf(body.username, phone);
    const pw = String(body.password ?? ''); if (pw.length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự');
    await checkLoginIds(username, phone);
    const pwHash = await hashPw(pw);
    await tx(async () => {
      const id = Number((await run("insert into nv_users (username, name, phone, role, pass, pending, created_at) values (?, ?, ?, 'nhanvien', ?, 1, ?)",
        username, str(body.name, 'họ tên', { max: 80 }), phone, pwHash, now().toISOString())).lastInsertRowid);
      await run('insert into nv_members (user_id, branch_id, is_main) values (?, ?, 1)', id, br.branch_id);
    });
    return { ok: true };
  }, { open: true });
  R('GET', '/api/auth/me', nvMe);
  R('POST', '/api/auth/password', async ({ req, user, body, site }, res) => {
    if (!await checkPw(String(body.old_password ?? ''), user.pass)) throw bad('Mật khẩu hiện tại không đúng');
    const n = String(body.new_password ?? ''); if (n.length < 6) throw bad('Mật khẩu mới tối thiểu 6 ký tự');
    const curTok = parseCookie(req.headers.cookie)[`sid_${site}`];
    await run('update nv_users set pass = ? where id = ?', await hashPw(n), user.id);
    if (curTok) await run('delete from nv_sessions where user_id = ? and token <> ?', user.id, curTok);
    await persistRevoke(cur(), scScope(site), user.id);
    if (scSecret && curTok) {
      const sv = await signSession(scSecret, scScope(site), curTok, slimUser(user), 180);
      if (sv) res.setHeader('Set-Cookie', cookieStr(`sc_${site}`, sv, { maxAge: 180 }));
    }
    return { ok: true };
  });

  // chấm công của tôi
  // Tiền ca đang làm: theo giờ thì chạy theo thời gian, theo ca thì tiền cố định của ca, theo tháng thì không có.
  const liveOf = async open => { const m = open && await memberOf(open.user_id, open.branch_id); if (!m || m.pay_type === 'thang') return null;
    return m.pay_type === 'gio' ? { type: 'gio', rate: m.rate } : { type: 'ca', amount: (await shiftOf(open.shift_id))?.pay || m.rate }; };
  R('GET', '/api/today', async ({ user }) => {
    const t = now(), today = dateStr(t);
    const [brs, openRaw, shifts, checkins] = await Promise.all([
      staffBranches(user.id),
      q1('select c.*, sh.start sh_start, sh."end" sh_end, sh.pay sh_pay from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id where c.user_id = ? and c.out_at is null and c.forgot = 0 order by c.id desc limit 1', user.id),
      q(`select r.id roster_id, r.status, sh.id shift_id, sh.name, sh.start, sh."end", sh.branch_id, b.name branch_name from nv_roster r join nv_shifts sh on sh.id = r.shift_id join nv_branches b on b.id = sh.branch_id where r.user_id = ? and r.date = ? order by sh.start`, user.id, today),
      q('select c.*, sh.name shift_name from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id where c.user_id = ? and c.date = ? order by c.id', user.id, today),
    ]);
    let open = null, openShiftPay = null;
    if (openRaw) {
      const sh = openRaw.sh_start ? { start: openRaw.sh_start, end: openRaw.sh_end, pay: openRaw.sh_pay } : null;
      const { limit, outAt, note } = autoCloseInfo(openRaw, sh);
      if (t.getTime() > limit) {
        await run('update nv_checkins set out_at = ?, forgot = 1, note = ? where id = ?', outAt, note, openRaw.id);
        for (const ck of checkins) if (ck.id === openRaw.id) { ck.out_at = outAt; ck.forgot = 1; ck.note = note; }
      } else {
        const { sh_start, sh_end, sh_pay, ...cleanOpen } = openRaw;
        open = cleanOpen;
        openShiftPay = sh_pay;
      }
    }
    const ref = open?.branch_id ?? shifts[0]?.branch_id ?? brs[0]?.id;
    const setIds = [...new Set([...brs.map(b => b.id), ...(ref ? [ref] : [])])];
    const setRows = setIds.length ? await q('select branch_id, key, value from nv_settings where branch_id = any(?::int[])', setIds) : [];
    const setMap = new Map(setIds.map(id => [id, { ...BRANCH_SETTINGS }]));
    for (const r of setRows) { const o = setMap.get(r.branch_id); if (o) o[r.key] = r.value; }
    const rs = ref ? (setMap.get(ref) || BRANCH_SETTINGS) : BRANCH_SETTINGS;
    let live = null;
    if (open) {
      const m = brs.find(b => b.id === open.branch_id) || await memberOf(open.user_id, open.branch_id);
      if (m && m.pay_type !== 'thang') live = m.pay_type === 'gio' ? { type: 'gio', rate: m.rate } : { type: 'ca', amount: openShiftPay || m.rate };
    }
    return { now: t.toISOString(), date: today, shifts, multi: brs.length > 1, checkins, open,
      gps_required: brs.some(b => hasGps(setMap.get(b.id) || BRANCH_SETTINGS)), radius: hasGps(rs) ? Number(rs.radius) : 0, live };
  });
  R('POST', '/api/clock', async ({ user, body }) => await tx(async () => {
    await run('select pg_advisory_xact_lock(?)', 904200000 + user.id);
    const last = await q1('select in_at, out_at from nv_checkins where user_id = ? order by id desc limit 1', user.id);
    const lastTs = last ? Math.max(Date.parse(last.in_at) || 0, last.out_at ? (Date.parse(last.out_at) || 0) : 0) : 0;
    const elapsed = now().getTime() - lastTs;
    if (lastTs && elapsed >= 0 && elapsed < CLOCK_COOLDOWN_MS) {
      const wait = Math.max(1, Math.ceil((CLOCK_COOLDOWN_MS - elapsed) / 1000));
      throw bad(`Bạn vừa chấm công xong, vui lòng chờ ${wait} giây rồi thử lại.`, 429);
    }
    const open = await openOf(user.id);
    return open ? await clockOut(open, body) : await clockIn(user, body);
  }));
  R('POST', '/api/chamthay', async c => {
    need(c.user, 'chamthay'); const bid = await B(c);
    const target = await q1("select * from nv_users where id = ? and active = 1 and pending = 0 and role = 'nhanvien'", int(c.body.user_id, 'nhân viên', { min: 1 })); if (!target) throw bad('Không tìm thấy nhân viên', 404);
    await needMember(target.id, bid);
    const open = await openOf(target.id);
    if (open && open.branch_id !== bid) throw bad('Nhân viên này đang làm ở chi nhánh khác');
    return open ? await clockOut(open, {}, { free: true, by: c.user.id, byName: c.user.name }) : await clockIn(target, {}, { by: c.user.id, bid, byName: c.user.name });
  });

  // chức vụ (của chi nhánh đang chọn)
  R('GET', '/api/positions', async c => { const bid = c.user.role === 'admin' ? (need(c.user, can(c.user, 'xemnv') && !can(c.user, 'xepca') ? 'xemnv' : 'xepca'), await B(c)) : await scope(c, 'danhgia'); return await q('select * from nv_positions where branch_id = ? order by sort, id', bid); });
  R('POST', '/api/positions', async c => {
    need(c.user, 'nhanvien'); const bid = await B(c), { body } = c, name = str(body.name, 'tên chức vụ', { max: 40 });
    if (await q1('select 1 from nv_positions where branch_id = ? and name = ? and id <> ?', bid, name, Number(body.id) || 0)) throw bad('Đã có chức vụ này');
    if (body.id) { await run('update nv_positions set name = ? where id = ? and branch_id = ?', name, int(body.id, 'chức vụ', { min: 1 }), bid); return { ok: true }; }
    return { id: Number((await run('insert into nv_positions (branch_id, name, sort) values (?, ?, ?)', bid, name, ((await q1('select max(sort) m from nv_positions where branch_id = ?', bid)).m || 0) + 1)).lastInsertRowid) };
  });
  R('POST', '/api/positions/:id/move', async c => {
    need(c.user, 'nhanvien'); const bid = await B(c), list = (await q('select id from nv_positions where branch_id = ? order by sort, id', bid)).map(r => r.id), i = list.indexOf(int(c.params.id, 'chức vụ', { min: 1 })), j = i + (c.body.dir === 'up' ? -1 : 1);
    if (i < 0 || j < 0 || j >= list.length) return { ok: true };
    [list[i], list[j]] = [list[j], list[i]]; await tx(async () => { for (const [k, id] of list.entries()) await run('update nv_positions set sort = ? where id = ?', k + 1, id); }); return { ok: true };
  });
  R('POST', '/api/positions/:id/delete', async c => {
    need(c.user, 'nhanvien'); const bid = await B(c), id = int(c.params.id, 'chức vụ', { min: 1 });
    if (await q1("select 1 from nv_positions where id = ? and kind <> ''", id)) throw bad('Đây là chức vụ hệ thống (Leader, Trưởng ca), không xóa được');
    if (await q1('select 1 from nv_members where position_id = ?', id)) throw bad('Còn nhân viên đang giữ chức vụ này, hãy chuyển họ sang chức vụ khác trước');
    await run('delete from nv_positions where id = ? and branch_id = ?', id, bid); return { ok: true };
  });

  // ca làm (của chi nhánh), lịch làm
  R('GET', '/api/shifts', async c => {
    if (c.user.role === 'admin') return (await q('select * from nv_shifts where branch_id = ? and active = 1 order by start, id', await B(c))).map(sh => can(c.user, 'ca') ? sh : { ...sh, pay: 0 });
    const brs = await staffBranches(c.user.id); // nhân viên thấy ca của mọi chi nhánh mình làm
    return (await q(`select sh.*, b.name branch_name from nv_shifts sh join nv_branches b on b.id = sh.branch_id where sh.active = 1 and sh.branch_id in (${brs.map(b => b.id).join(',') || 0}) order by sh.start, sh.id`)).map(s => ({ ...s, multi: brs.length > 1 }));
  });
  R('POST', '/api/shifts', async c => {
    need(c.user, 'ca'); const bid = await B(c), { body } = c;
    const name = str(body.name, 'tên ca', { max: 40 }), start = time(body.start, 'giờ bắt đầu'), end = time(body.end, 'giờ kết thúc'), pay = int(body.pay, 'tiền công');
    if (body.id) { await run('update nv_shifts set name = ?, start = ?, "end" = ?, pay = ? where id = ? and branch_id = ?', name, start, end, pay, int(body.id, 'ca', { min: 1 }), bid); return { ok: true }; }
    return { id: Number((await run('insert into nv_shifts (branch_id, name, start, "end", pay) values (?, ?, ?, ?, ?)', bid, name, start, end, pay)).lastInsertRowid) };
  });
  R('POST', '/api/shifts/:id/delete', async c => { need(c.user, 'ca'); await run('update nv_shifts set active = 0 where id = ? and branch_id = ?', int(c.params.id, 'ca', { min: 1 }), await B(c)); return { ok: true }; });
  R('GET', '/api/roster', async c => {
    const from = date(c.query.from, 'từ ngày'), to = date(c.query.to, 'đến ngày');
    if (c.query.all) { need(c.user, 'xepca'); return await q("select r.* from nv_roster r join nv_shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date between ? and ? and r.status = 'duyet'", await B(c), from, to); }
    return await q("select * from nv_roster where user_id = ? and date between ? and ? and status = 'duyet'", c.user.id, from, to);
  });
  // Lịch cả chi nhánh trong một tuần (nhân viên nào cũng xem được chi nhánh mình làm).
  R('GET', '/api/roster/week', async ({ user, query }) => {
    const from = date(query.from, 'từ ngày'), brs = await staffBranches(user.id), bid = Number(query.branch) || brs.find(b => b.is_main)?.id || brs[0]?.id;
    const curBr = brs.find(b => b.id === bid);
    if (!curBr) throw bad('Bạn không thuộc chi nhánh này', 403);
    const [users, rows] = await Promise.all([
      q("select u.id, u.name, coalesce(p.name, '') position from nv_members m join nv_users u on u.id = m.user_id left join nv_positions p on p.id = m.position_id where m.branch_id = ? and u.role = 'nhanvien' and u.active = 1 and u.pending = 0 order by coalesce(p.sort, 999), u.name", bid),
      q("select r.user_id, r.date, r.shift_id from nv_roster r join nv_shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date between ? and ? and r.status = 'duyet'", bid, from, addDays(from, 6)),
    ]);
    return { branch: { id: bid, name: curBr.name }, branches: brs.map(b => ({ id: b.id, name: b.name })), users, rows };
  });
  R('POST', '/api/roster/set', async c => {
    need(c.user, 'xepca'); const bid = await B(c), { body } = c;
    const uid = int(body.user_id, 'nhân viên', { min: 1 }), d = date(body.date), ids = [...new Set((Array.isArray(body.shift_ids) ? body.shift_ids : []).map(x => int(x, 'ca', { min: 1 })))];
    await needMember(uid, bid);
    if (d < dateStr(now())) throw bad('Ngày đã qua, lịch bị khóa', 409);
    const shifts = ids.length ? await q('select * from nv_shifts where id = any(?::int[]) and branch_id = ? and active = 1', ids, bid) : [];
    if (shifts.length !== ids.length) throw bad('Ca không thuộc chi nhánh này');
    for (const s of shifts) { const x = await conflict(uid, d, s); if (x) throw bad(`Trùng giờ với ${x.name} (${x.bname}) ${x.start}–${x.end}. Một người không làm 2 chi nhánh cùng lúc.`); }
    await tx(async () => {
      await run('delete from nv_roster where user_id = ? and date = ? and shift_id in (select id from nv_shifts where branch_id = ?) and not (shift_id = any(?::int[]))', uid, d, bid, ids);
      if (ids.length) {
        await run("insert into nv_roster (user_id, date, shift_id, status) select ?, ?, u.s, 'duyet' from unnest(?::int[]) as u(s) on conflict(user_id, date, shift_id) do update set status = 'duyet'", uid, d, ids);
      }
    });
    return { ok: true };
  });
  R('POST', '/api/roster/copy-week', async c => {
    need(c.user, 'xepca'); const bid = await B(c), from = date(c.body.from), to = date(c.body.to);
    const delta = Math.round((Date.parse(to) - Date.parse(from)) / 86400e3), td = dateStr(now());
    const [srcRows, shList] = await Promise.all([
      q("select r.* from nv_roster r join nv_shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date between ? and ? and r.status = 'duyet'", bid, from, addDays(from, 6)),
      q('select * from nv_shifts where branch_id = ?', bid),
    ]);
    if (!srcRows.length) return { copied: 0, skipped: 0 };
    const shMap = new Map(shList.map(s => [s.id, s]));
    const uids = [...new Set(srcRows.map(r => r.user_id))];
    const toEnd = addDays(to, 6);
    const otherRows = await q("select r.user_id, r.date, sh.branch_id, sh.start, sh.\"end\" from nv_roster r join nv_shifts sh on sh.id = r.shift_id where r.user_id = any(?::int[]) and r.date between ? and ? and r.status = 'duyet' and sh.branch_id <> ?", uids, addDays(to, -1), addDays(toEnd, 1), bid);
    const otherSpansByU = new Map();
    for (const o of otherRows) { (otherSpansByU.get(o.user_id) || otherSpansByU.set(o.user_id, []).get(o.user_id)).push(shiftSpan(o.date, o)); }
    const insU = [], insD = [], insS = []; let skipped = 0;
    for (const r of srcRows) {
      const d = addDays(r.date, delta), sh = shMap.get(r.shift_id);
      if (d < td || !sh) { skipped++; continue; }
      const sSpan = shiftSpan(d, sh), others = otherSpansByU.get(r.user_id) || [];
      if (others.some(oSpan => sSpan.start < oSpan.end && oSpan.start < sSpan.end)) { skipped++; continue; }
      insU.push(r.user_id); insD.push(d); insS.push(r.shift_id);
    }
    let n = 0;
    if (insU.length) {
      n = Number((await run("insert into nv_roster (user_id, date, shift_id, status) select u.uid, u.d, u.sid, 'duyet' from unnest(?::int[], ?::text[], ?::int[]) as u(uid, d, sid) on conflict do nothing", insU, insD, insS)).changes);
    }
    return { copied: n, skipped };
  });

  // đăng ký ca (lịch rảnh) của nhân viên
  R('GET', '/api/avail', async ({ user, query }) => {
    const week = weekParam(query.week);
    const [w, open, items] = await Promise.all([
      q1('select * from nv_avail_week where user_id = ? and week = ?', user.id, week),
      availOpen(user.id, week),
      q('select date, shift_id from nv_avail where user_id = ? and date between ? and ?', user.id, week, addDays(week, 6)),
    ]);
    return { week, open, is_next: week === nextWeek(), opens_on: addDays(week, -3), closes_on: addDays(week, -1), submitted_at: w?.submitted_at || null, note: w?.note || '', items };
  });
  R('POST', '/api/avail', async ({ user, body }) => {
    const week = weekParam(body.week);
    const [open, brs, allShifts] = await Promise.all([
      availOpen(user.id, week),
      staffBranches(user.id),
      q('select id, branch_id from nv_shifts where active = 1'),
    ]);
    if (!open) throw bad(week === nextWeek() && dateStr(now()) < addDays(week, -3) ? `Đăng ký ca mở vào thứ 6 (${addDays(week, -3).slice(8)}/${addDays(week, -3).slice(5, 7)}) hằng tuần.` : 'Đã hết hạn đăng ký ca tuần này. Hãy nhờ quản lý mở lại.');
    const mine = new Set(brs.map(b => b.id)), shifts = new Set(allShifts.filter(s => mine.has(s.branch_id)).map(s => s.id)), valid = new Set(Array.from({ length: 7 }, (_, i) => addDays(week, i)));
    const rawItems = (Array.isArray(body.items) ? body.items : []).map(i => ({ date: date(i?.date), shift_id: int(i?.shift_id, 'ca', { min: 1 }) })).filter(i => valid.has(i.date) && shifts.has(i.shift_id));
    const items = [...new Map(rawItems.map(i => [`${i.date}|${i.shift_id}`, i])).values()];
    const note = str(body.note, 'ghi chú', { max: 200, req: false }), end = addDays(week, 6), ts = now().toISOString();
    // Tách DELETE và bulk INSERT thành 2 câu trong cùng transaction (không gộp Writable CTE trên cùng bảng nv_avail:
    // các nhánh CTE dùng chung snapshot/CommandId nên INSERT ... ON CONFLICT DO NOTHING bỏ qua dòng vừa xóa ở nhánh del).
    // Ghi nv_avail_week trước để khóa dòng (user_id, week), tuần tự hóa nếu gửi đúp đồng thời.
    await tx(async () => {
      await run(`insert into nv_avail_week (user_id, week, submitted_at, note) values (?, ?, ?, ?)
        on conflict (user_id, week) do update set submitted_at = excluded.submitted_at, note = excluded.note`,
        user.id, week, ts, note);
      await run('delete from nv_avail where user_id = ? and date between ? and ?', user.id, week, end);
      if (items.length) {
        await run('insert into nv_avail (user_id, date, shift_id) select ?, u.d, u.s from unnest(?::text[], ?::int[]) as u(d, s) on conflict do nothing',
          user.id, items.map(i => i.date), items.map(i => i.shift_id));
      }
    });
    return { ok: true, count: items.length };
  });
  R('GET', '/api/avail/all', async c => {
    need(c.user, 'xepca'); const bid = await B(c), week = weekParam(c.query.week);
    const [weeks, items, unlocked] = await Promise.all([
      q('select w.user_id, w.submitted_at, w.note from nv_avail_week w join nv_members m on m.user_id = w.user_id where w.week = ? and m.branch_id = ?', week, bid),
      q('select a.* from nv_avail a join nv_shifts sh on sh.id = a.shift_id where sh.branch_id = ? and a.date between ? and ? order by a.date, sh.start, sh.id', bid, week, addDays(week, 6)),
      q('select u.user_id from nv_avail_unlock u join nv_members m on m.user_id = u.user_id where u.week = ? and m.branch_id = ?', week, bid),
    ]);
    return { week, weeks, items, unlocked: unlocked.map(r => r.user_id), open_now: week === nextWeek() && dateStr(now()) >= addDays(week, -3) && dateStr(now()) <= addDays(week, -1) };
  });
  R('POST', '/api/avail/unlock', async c => {
    need(c.user, 'xepca'); const uid = int(c.body.user_id, 'nhân viên', { min: 1 }); await needMember(uid, await B(c));
    await run('insert into nv_avail_unlock values (?, ?) on conflict do nothing', uid, weekParam(c.body.week)); return { ok: true };
  });

  // xin xét duyệt: nhân viên chỉ gửi ứng lương hoặc chấm bù; quản lý chi nhánh duyệt ở mục Duyệt
  R('GET', '/api/requests', async c => {
    const sql = `select r.*, u.name user_name, sh.name shift_name, b.name branch_name from nv_requests r join nv_users u on u.id = r.user_id join nv_branches b on b.id = r.branch_id left join nv_shifts sh on sh.id = r.shift_id`;
    if (c.query.all) { need(c.user, 'duyet'); return await q(sql + ` where r.branch_id = ? ${c.query.status ? 'and r.status = ?' : ''} order by r.id desc limit 300`, await B(c), ...(c.query.status ? [c.query.status] : [])); }
    return await q(sql + ' where r.user_id = ? order by r.id desc limit 100', c.user.id);
  });
  R('POST', '/api/requests', async ({ user, body }) => {
    const type = oneOf(body.type, ['bu_cong', 'ung_luong'], 'loại yêu cầu'), d = date(body.date), reason = str(body.reason, 'lý do', { max: 300, req: type !== 'ung_luong' });
    let f = { shift_id: null, time_in: null, time_out: null, amount: null }, branch = await mainBranch(user.id);
    if (!branch) throw bad('Tài khoản chưa thuộc chi nhánh nào');
    if (type === 'bu_cong') {
      f.time_in = time(body.time_in, 'giờ vào'); f.time_out = time(body.time_out, 'giờ ra');
      if (d > dateStr(now())) throw bad('Chỉ chấm bù cho ngày hôm nay hoặc đã qua');
      if (body.shift_id) { const sh = await shiftOf(int(body.shift_id, 'ca', { min: 1 })); if (!sh || !await memberOf(user.id, sh.branch_id)) throw bad('Ca không hợp lệ'); f.shift_id = sh.id; branch = sh.branch_id; }
    } else f.amount = int(body.amount, 'số tiền ứng', { min: 1000 });
    return { id: Number((await run('insert into nv_requests (user_id, branch_id, type, date, shift_id, time_in, time_out, amount, reason, created_at) values (?,?,?,?,?,?,?,?,?,?)',
      user.id, branch, type, d, f.shift_id, f.time_in, f.time_out, f.amount, reason, now().toISOString())).lastInsertRowid) };
  });
  R('POST', '/api/requests/:id/cancel', async ({ user, params }) => { await run("delete from nv_requests where id = ? and user_id = ? and status = 'cho'", int(params.id, 'yêu cầu', { min: 1 }), user.id); return { ok: true }; });
  R('POST', '/api/requests/:id/decide', async c => {
    need(c.user, 'duyet'); const bid = await B(c), { user, body } = c;
    const r = await q1("select * from nv_requests where id = ? and branch_id = ? and status = 'cho'", int(c.params.id, 'yêu cầu', { min: 1 }), bid); if (!r) throw bad('Yêu cầu không còn chờ duyệt', 404);
    if (body.approve) await assertOpen(bid, r.date.slice(0, 7));
    await tx(async () => {
      if (body.approve && r.type === 'bu_cong') {
        const sh = await shiftOf(r.shift_id), inAt = toUtc(r.date, r.time_in);
        let outAt = toUtc(r.date, r.time_out); if (outAt <= inAt) outAt = new Date(outAt.getTime() + 86400e3);
        const g = Number((await S(bid)).grace), ex = r.shift_id ? await q1('select id from nv_checkins where user_id = ? and date = ? and shift_id = ?', r.user_id, r.date, r.shift_id) : null;
        const late = lateMinutes(inAt.toISOString(), sh, r.date, g), early = earlyMinutes(outAt.toISOString(), sh, r.date, g);
        if (ex) await run('update nv_checkins set in_at = ?, out_at = ?, late_min = ?, early_min = ?, forgot = 0, manual = 1, note = ? where id = ?', inAt.toISOString(), outAt.toISOString(), late, early, 'Chấm bù: ' + r.reason, ex.id);
        else await run('insert into nv_checkins (user_id, branch_id, date, shift_id, in_at, out_at, late_min, early_min, manual, by_user_id, note) values (?,?,?,?,?,?,?,?,1,?,?)', r.user_id, bid, r.date, r.shift_id, inAt.toISOString(), outAt.toISOString(), late, early, user.id, 'Chấm bù: ' + r.reason);
      }
      await run('update nv_requests set status = ?, decided_by = ?, decided_at = ? where id = ?', body.approve ? 'duyet' : 'tu_choi', user.id, now().toISOString(), r.id);
    });
    return { ok: true };
  });
  const pendingCount = async b => (await q1("select (select count(*) from nv_users u join nv_members m on m.user_id = u.id where u.pending = 1 and m.branch_id = ?) + (select count(*) from nv_requests where status = 'cho' and branch_id = ?) n", b, b)).n;
  R('GET', '/api/duyet', async c => {
    need(c.user, 'duyet'); const bid = await B(c);
    const [joins, requests] = await Promise.all([
      q('select u.id, u.username, u.name, u.phone, u.created_at from nv_users u join nv_members m on m.user_id = u.id where u.pending = 1 and m.branch_id = ? order by u.id', bid),
      q('select r.*, u.name user_name, sh.name shift_name from nv_requests r join nv_users u on u.id = r.user_id left join nv_shifts sh on sh.id = r.shift_id where r.status = \'cho\' and r.branch_id = ? order by r.id', bid),
    ]);
    return { joins, requests };
  });
  R('GET', '/api/pending', async c => ({ n: can(c.user, 'duyet') && await bidOf(c.user, c.req) ? await pendingCount(await bidOf(c.user, c.req)) : 0 }));

  // nhân viên của chi nhánh đang chọn
  const userRow = async (u, all) => { // chi nhánh phụ không thấy ngân hàng, tên chi nhánh khác
    const profile = !!u.is_main || all;
    return { id: u.id, username: u.username, name: u.name, phone: u.phone, active: u.active, position_id: u.position_id, pay_type: u.pay_type, rate: u.rate, is_main: !!u.is_main, profile,
      bank_name: profile ? u.bank_name : '', bank_acc: profile ? u.bank_acc : '', bank_holder: profile ? u.bank_holder : '',
      branches: all ? (await staffBranches(u.id)).map(b => ({ id: b.id, name: b.name, is_main: !!b.is_main })) : [] };
  };
  R('GET', '/api/users', async c => {
    const lead = !can(c.user, 'xepca'); need(c.user, lead ? 'xemnv' : 'xepca'); const bid = await B(c), all = !c.user.branch_id && !lead;
    const mems = await membersOf(bid);
    const brMap = new Map();
    if (all && mems.length) {
      const allB = await q('select m.user_id, b.id, b.name, m.is_main from nv_members m join nv_branches b on b.id = m.branch_id where m.user_id = any(?::int[]) and b.active = 1 order by m.is_main desc, b.id', mems.map(u => u.id));
      for (const b of allB) (brMap.get(b.user_id) || brMap.set(b.user_id, []).get(b.user_id)).push({ id: b.id, name: b.name, is_main: !!b.is_main });
    }
    return mems.map(u => {
      if (lead) return { id: u.id, username: u.username, name: u.name, phone: u.phone, active: u.active, position_id: u.position_id, pay_type: '', rate: 0, is_main: !!u.is_main, profile: false, bank_name: '', bank_acc: '', bank_holder: '', branches: [] };
      const profile = !!u.is_main || all;
      return { id: u.id, username: u.username, name: u.name, phone: u.phone, active: u.active, position_id: u.position_id, pay_type: u.pay_type, rate: u.rate, is_main: !!u.is_main, profile, bank_name: profile ? u.bank_name : '', bank_acc: profile ? u.bank_acc : '', bank_holder: profile ? u.bank_holder : '', branches: all ? (brMap.get(u.id) || []) : [] };
    });
  });
  R('POST', '/api/users', async c => {
    need(c.user, 'nhanvien'); const bid = await B(c), { body, user } = c, all = !user.branch_id;
    const pay = oneOf(body.pay_type, ['ca', 'gio', 'thang'], 'kiểu trả lương'), rate = int(body.rate ?? 0, 'mức lương'), pos = int(body.position_id, 'chức vụ', { min: 1 });
    if (!await q1('select 1 from nv_positions where id = ? and branch_id = ?', pos, bid)) throw bad('Chức vụ không thuộc chi nhánh này');
    const prof = () => ({ name: str(body.name, 'họ tên', { max: 80 }), phone: phoneOf(body.phone), bank: ['bank_name', 'bank_acc', 'bank_holder'].map(k => str(body[k], 'thông tin ngân hàng', { max: 60, req: false })) });
    if (body.id) {
      const id = int(body.id, 'nhân viên', { min: 1 }), m = await needMember(id, bid);
      await run('update nv_members set position_id = ?, pay_type = ?, rate = ? where user_id = ? and branch_id = ?', pos, pay, rate, id, bid);
      if (m.is_main || all) {
        const p = prof(); if (p.bank[1] && !/^\d{4,25}$/.test(p.bank[1])) throw bad('Số tài khoản chỉ gồm chữ số');
        await checkLoginIds('', p.phone, id);
        await run('update nv_users set name = ?, phone = ?, active = ?, bank_name = ?, bank_acc = ?, bank_holder = ? where id = ?', p.name, p.phone, body.active ? 1 : 0, ...p.bank, id);
        if (body.password) { const pw = String(body.password); if (pw.length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); await run('update nv_users set pass = ? where id = ?', await hashPw(pw), id); await run('delete from nv_sessions where user_id = ?', id); }
        if (!body.active) await run('delete from nv_sessions where user_id = ?', id);
      }
      await persistRevoke(cur(), 'nv_staff', id);
      return { ok: true };
    }
    const p = prof(), username = usernameOf(body.username, p.phone);
    const pw = String(body.password ?? ''); if (pw.length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự');
    if (p.bank[1] && !/^\d{4,25}$/.test(p.bank[1])) throw bad('Số tài khoản chỉ gồm chữ số');
    await checkLoginIds(username, p.phone);
    const pwHash = await hashPw(pw);
    return await tx(async () => {
      const id = Number((await run("insert into nv_users (username, name, phone, role, pass, created_at, bank_name, bank_acc, bank_holder) values (?,?,?,'nhanvien',?,?,?,?,?)", username, p.name, p.phone, pwHash, now().toISOString(), ...p.bank)).lastInsertRowid);
      await run('insert into nv_members (user_id, branch_id, position_id, pay_type, rate, is_main) values (?,?,?,?,?,1)', id, bid, pos, pay, rate);
      return { id };
    });
  });
  // Chỉ tài khoản "tất cả chi nhánh" gán thêm chi nhánh làm việc hoặc đổi chi nhánh chính cho nhân viên.
  R('POST', '/api/users/:id/branches', async ({ user, params, body }) => {
    if (user.branch_id) throw bad('Chỉ tài khoản quản lý tất cả chi nhánh mới gán chi nhánh cho nhân viên', 403);
    const uid = int(params.id, 'nhân viên', { min: 1 }), b = int(body.branch_id, 'chi nhánh', { min: 1 });
    if (!await q1("select 1 from nv_users where id = ? and role = 'nhanvien'", uid) || !await q1('select 1 from nv_branches where id = ? and active = 1', b)) throw bad('Không tìm thấy', 404);
    await tx(async () => {
      if (body.main) { if (!await memberOf(uid, b)) throw bad('Hãy gán nhân viên vào chi nhánh này trước'); await run('update nv_members set is_main = case when branch_id = ? then 1 else 0 end where user_id = ?', b, uid); }
      else if (body.on === false) { const m = await memberOf(uid, b); if (m?.is_main) throw bad('Không bỏ được chi nhánh chính. Hãy đổi chi nhánh chính trước.'); await run('delete from nv_members where user_id = ? and branch_id = ?', uid, b); }
      else if (!await memberOf(uid, b)) await run("insert into nv_members (user_id, branch_id, position_id, pay_type, rate, is_main) values (?, ?, (select id from nv_positions where branch_id = ? order by sort limit 1), 'ca', 0, 0)", uid, b, b);
    });
    await persistRevoke(cur(), 'nv_staff', uid);
    return { ok: true };
  });
  R('POST', '/api/users/:id/join', async c => {
    need(c.user, 'duyet'); const bid = await B(c), id = int(c.params.id, 'nhân viên', { min: 1 });
    if (!await q1('select 1 from nv_users u join nv_members m on m.user_id = u.id where u.id = ? and u.pending = 1 and m.branch_id = ?', id, bid)) throw bad('Không tìm thấy yêu cầu', 404);
    if (c.body.approve) {
      const pos = int(c.body.position_id, 'chức vụ', { min: 1 }); if (!await q1('select 1 from nv_positions where id = ? and branch_id = ?', pos, bid)) throw bad('Chức vụ không thuộc chi nhánh này');
      await run('update nv_members set position_id = ? where user_id = ? and branch_id = ?', pos, id, bid); await run('update nv_users set pending = 0 where id = ?', id);
    } else { await run('delete from nv_members where user_id = ?', id); await run('delete from nv_users where id = ? and pending = 1', id); }
    return { ok: true };
  });

  // bảng công
  R('GET', '/api/bangcong', async c => {
    need(c.user, 'bangcong'); await autoLock(); const bid = await B(c), mo = month(c.query.month);
    const [mems, checkins, locked, pos] = await Promise.all([
      membersOf(bid, mo),
      q(`select c.*, sh.name shift_name, sh.start shift_start, sh."end" shift_end, bu.name by_name from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id left join nv_users bu on bu.id = c.by_user_id where c.branch_id = ? and c.date between ? and ? order by c.date, c.in_at`, bid, mo + '-01', mo + '-31'),
      isLocked(bid, mo),
      q('select id, name from nv_positions where branch_id = ?', bid),
    ]);
    const nowMs = now().getTime();
    for (const r of checkins) {
      if (!r.out_at && !r.forgot) {
        const sh = r.shift_start ? { start: r.shift_start, end: r.shift_end } : null;
        const { limit, outAt, note } = autoCloseInfo(r, sh);
        if (nowMs > limit) {
          r.out_at = outAt; r.forgot = 1; r.note = note;
          await run('update nv_checkins set out_at = ?, forgot = 1, note = ? where id = ?', outAt, note, r.id);
        }
      }
    }
    const posMap = new Map(pos.map(p => [p.id, p.name]));
    return { users: mems.map(u => ({ id: u.id, name: u.name, position: posMap.get(u.position_id) || '', pay_type: u.pay_type })), checkins, locked };
  });
  const writeCheckin = async (body, bid) => {
    const uid = int(body.user_id, 'nhân viên', { min: 1 }), d = date(body.date), sid = body.shift_id ? int(body.shift_id, 'ca', { min: 1 }) : null;
    await needMember(uid, bid); const sh = await shiftOf(sid); if (sh && sh.branch_id !== bid) throw bad('Ca không thuộc chi nhánh này');
    const inAt = toUtc(d, time(body.time_in, 'giờ vào')); let outAt = null;
    if (body.time_out) { outAt = toUtc(d, time(body.time_out, 'giờ ra')); if (outAt <= inAt) outAt = new Date(outAt.getTime() + 86400e3); }
    const g = Number((await S(bid)).grace), late = lateMinutes(inAt.toISOString(), sh, d, g), early = outAt ? earlyMinutes(outAt.toISOString(), sh, d, g) : 0;
    await assertOpen(bid, d.slice(0, 7));
    return [uid, d, sid, inAt.toISOString(), outAt?.toISOString() ?? null, late, early, str(body.note, 'ghi chú', { max: 200, req: false })];
  };
  R('POST', '/api/checkins', async c => {
    need(c.user, 'bangcong'); const bid = await B(c), [uid, d, sid, i, o, late, early, note] = await writeCheckin(c.body, bid);
    return { id: Number((await run('insert into nv_checkins (user_id, branch_id, date, shift_id, in_at, out_at, late_min, early_min, manual, by_user_id, note) values (?,?,?,?,?,?,?,?,1,?,?)', uid, bid, d, sid, i, o, late, early, c.user.id, note)).lastInsertRowid) };
  });
  R('POST', '/api/checkins/:id', async c => {
    need(c.user, 'bangcong'); const bid = await B(c), id = int(c.params.id, 'bản ghi', { min: 1 }), old = await q1('select date from nv_checkins where id = ? and branch_id = ?', id, bid); if (!old) throw bad('Không tìm thấy', 404);
    await assertOpen(bid, old.date.slice(0, 7)); const [uid, d, sid, i, o, late, early, note] = await writeCheckin(c.body, bid);
    await run('update nv_checkins set user_id = ?, date = ?, shift_id = ?, in_at = ?, out_at = ?, late_min = ?, early_min = ?, forgot = 0, manual = 1, by_user_id = ?, note = ? where id = ?', uid, d, sid, i, o, late, early, c.user.id, note, id);
    return { ok: true };
  });
  R('POST', '/api/checkins/:id/delete', async c => {
    need(c.user, 'bangcong'); const bid = await B(c), id = int(c.params.id, 'bản ghi', { min: 1 }), old = await q1('select date from nv_checkins where id = ? and branch_id = ?', id, bid);
    if (old) { await assertOpen(bid, old.date.slice(0, 7)); await run('delete from nv_checkins where id = ?', id); } return { ok: true };
  });

  // lương, phiếu lương
  R('GET', '/api/luong', async c => {
    need(c.user, 'luong'); await autoLock(); const bid = await B(c), mo = month(c.query.month);
    const [mems, locked] = await Promise.all([membersOf(bid, mo), isLocked(bid, mo)]);
    const slips = await batchSlips(mems, mo, { bid, fullFn: u => !!u.is_main });
    const list = mems.map(u => { const full = !!u.is_main, s = slips.get(u.id), sec = s.sections.find(x => x.branch_id === bid) || null; return { user_id: u.id, name: u.name, position: sec?.position || s.position || '', is_main: full, sec, slip: s }; });
    const mains = list.filter(p => p.is_main), td = dateStr(now()), sent = mains.filter(p => p.slip.sent_at).length;
    return { locked, list, confirm: { total: mains.length, sent, deadline: deadlineDate(mo), release: releaseDate(mo), overdue: sent < mains.length && td > deadlineDate(mo) } };
  });
  R('GET', '/api/luong/me', async ({ user, query }) => { await autoLock(); return await slip(user, month(query.month)); });
  // Lương tạm tính từng ngày của chính nhân viên + phần cộng/trừ cuối tháng lấy từ phiếu lương (khớp tổng).
  R('GET', '/api/luong/days', async ({ user, query }) => {
    await autoLock(); const mo = month(query.month);
    const [cks, p] = await Promise.all([q(`select c.date, c.branch_id, c.in_at, c.out_at, c.late_min, c.forgot, c.id, c.shift_id, sh.name shift_name, sh.pay shift_pay, m.pay_type, m.rate from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id left join nv_members m on m.user_id = c.user_id and m.branch_id = c.branch_id where c.user_id = ? and c.date between ? and ? and (c.out_at is not null or c.forgot = 0) order by c.date, c.in_at`, user.id, mo + '-01', mo + '-31'), slip(user, mo)]);
    const cf = {}; for (const b of new Set(cks.map(c => c.branch_id))) { const s = await S(b); cf[b] = { std: Number(s.std_days) || 26, fine: Number(s.late_fine) || 0, name: await branchName(b) }; }
    const roster = await q(`select r.date, r.shift_id, sh.name shift_name, sh.start, sh."end" from nv_roster r join nv_shifts sh on sh.id = r.shift_id where r.user_id = ? and r.status = 'duyet' and r.date between ? and ? order by r.date, sh.start`, user.id, mo + '-01', mo + '-31');
    return { month: mo, rows: dayRows(cks.filter(c => c.out_at), b => cf[b]), days: lichThang(cks, roster, b => cf[b], dateStr(now())).days, adjustments: p.sections.flatMap(s => s.adjustments || []), sections: p.sections.map(s => ({ branch_name: s.branch_name, base: s.base, late_fine: s.late_fine, plus: s.plus, minus: s.minus, subtotal: s.subtotal })), total: p.total, advance: p.advance, paid: p.paid, due: p.due, locked: p.locked };
  });
// Lịch tháng của một nhân viên tại chi nhánh đang chọn: trạng thái, giờ, tiền từng ngày (quản lý có quyền lương).
  R('GET', '/api/luong/lich', async c => {
    need(c.user, 'luong'); const bid = await B(c), mo = month(c.query.month), uid = int(c.query.user_id, 'nhân viên', { min: 1 }), m = await needMember(uid, bid);
    const cks = await q(`select c.date, c.branch_id, c.in_at, c.out_at, c.late_min, c.forgot, c.id, c.shift_id, c.note, sh.name shift_name, sh.pay shift_pay, ? pay_type, ? rate from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id where c.user_id = ? and c.branch_id = ? and c.date between ? and ? and (c.out_at is not null or c.forgot = 0) order by c.date, c.in_at`, m.pay_type, m.rate, uid, bid, mo + '-01', mo + '-31');
    const roster = await q(`select r.date, r.shift_id, sh.start, sh."end", sh.name shift_name from nv_roster r join nv_shifts sh on sh.id = r.shift_id where r.user_id = ? and sh.branch_id = ? and r.status = 'duyet' and r.date between ? and ? order by r.date, sh.start`, uid, bid, mo + '-01', mo + '-31');
    const s = await S(bid), cf = { std: Number(s.std_days) || 26, fine: Number(s.late_fine) || 0, name: await branchName(bid) };
    const adj = await q('select id, kind, amount, note from nv_adjustments where user_id = ? and branch_id = ? and month = ? order by id', uid, bid, mo);
    return { month: mo, user_id: uid, pay_type: m.pay_type, locked: !!(await isLocked(bid, mo)), adjustments: adj, ...lichThang(cks, roster, () => cf, dateStr(now())) };
  });
  R('POST', '/api/luong/adjust', async c => {
    need(c.user, 'luong'); const bid = await B(c), mo = month(c.body.month), uid = int(c.body.user_id, 'nhân viên', { min: 1 }); await needMember(uid, bid); await assertOpen(bid, mo);
    return { id: Number((await run('insert into nv_adjustments (user_id, branch_id, month, kind, amount, note) values (?,?,?,?,?,?)', uid, bid, mo, oneOf(c.body.kind, ['thuong', 'phucap', 'tru'], 'loại'), int(c.body.amount, 'số tiền', { min: 1 }), str(c.body.note, 'ghi chú', { max: 100, req: false }))).lastInsertRowid) };
  });
  R('POST', '/api/luong/adjust/:id/delete', async c => {
    need(c.user, 'luong'); const bid = await B(c), id = int(c.params.id, 'mã', { min: 1 }), a = await q1('select month from nv_adjustments where id = ? and branch_id = ?', id, bid);
    if (a) { await assertOpen(bid, a.month); await run('delete from nv_adjustments where id = ?', id); } return { ok: true };
  });
  R('POST', '/api/luong/pay', async c => {
    need(c.user, 'luong'); const bid = await B(c), uid = int(c.body.user_id, 'nhân viên', { min: 1 });
    if (await mainBranch(uid) !== bid) throw bad('Chỉ quản lý chi nhánh chính của nhân viên mới ghi nhận trả lương', 403);
    return { id: Number((await run('insert into nv_payments (user_id, month, amount, paid_at) values (?,?,?,?)', uid, month(c.body.month), int(c.body.amount, 'số tiền', { min: 1 }), now().toISOString())).lastInsertRowid) };
  });
  R('POST', '/api/luong/pay/:id/delete', async c => {
    need(c.user, 'luong'); const p = await q1('select * from nv_payments where id = ?', int(c.params.id, 'mã', { min: 1 }));
    if (p && await mainBranch(p.user_id) !== await B(c)) throw bad('Chỉ quản lý chi nhánh chính của nhân viên mới sửa thanh toán', 403);
    if (p) await run('delete from nv_payments where id = ?', p.id); return { ok: true };
  });
  R('POST', '/api/luong/lock', async c => { need(c.user, 'luong'); const mo = month(c.body.month); if (mo > dateStr(now()).slice(0, 7)) throw bad('Chưa chốt được tháng chưa tới'); await lockBranch(await B(c), mo); return { ok: true }; });
  R('POST', '/api/luong/unlock', async c => {
    need(c.user, 'luong'); const bid = await B(c), mo = month(c.body.month);
    await tx(async () => { await run('delete from nv_payslips where branch_id = ? and month = ?', bid, mo); await run("insert into nv_locks values (?, ?, 'unlocked') on conflict (branch_id, month) do update set state = excluded.state", bid, mo);
      await run('delete from nv_payslip_sent where month = ? and user_id in (select user_id from nv_members where branch_id = ?)', mo, bid); }); // phải gửi lại phiếu sau khi chốt lại
    return { ok: true };
  });
  R('POST', '/api/luong/send', async c => {
    need(c.user, 'luong'); const bid = await B(c), mo = month(c.body.month); if (!await isLocked(bid, mo)) throw bad('Hãy chốt tháng này trước khi gửi phiếu lương');
    const only = c.body.user_id ? int(c.body.user_id, 'nhân viên', { min: 1 }) : null;
    const targets = (await membersOf(bid, mo)).filter(u => u.is_main && (!only || u.id === only));
    if (!targets.length) return { sent: 0, skipped: 0 };
    const uids = targets.map(u => u.id);
    const [mems, snaps] = await Promise.all([
      q('select user_id, branch_id from nv_members where user_id = any(?::int[])', uids),
      q('select user_id, branch_id from nv_payslips where user_id = any(?::int[]) and month = ?', uids, mo),
    ]);
    const snapSet = new Set(snaps.map(s => `${s.user_id}:${s.branch_id}`));
    const ready = [], ts = now().toISOString();
    let skipped = 0;
    for (const u of targets) {
      const bIds = [...new Set([...mems.filter(m => m.user_id === u.id).map(m => m.branch_id), ...snaps.filter(s => s.user_id === u.id).map(s => s.branch_id)])];
      if (bIds.length > 0 && bIds.every(b => snapSet.has(`${u.id}:${b}`))) ready.push(u.id);
      else skipped++;
    }
    if (ready.length) {
      await run('insert into nv_payslip_sent (user_id, month, sent_at) select u.uid, ?, ? from unnest(?::int[]) as u(uid) on conflict (user_id, month) do update set sent_at = excluded.sent_at', mo, ts, ready);
    }
    return { sent: ready.length, skipped };
  });
  R('GET', '/api/luong/qr', async c => {
    need(c.user, 'luong'); const s = await S(await B(c));
    if (!s.bank_bin || !s.bank_acc) throw bad('Chưa nhập tài khoản ngân hàng của chi nhánh trong Cài đặt');
    return { text: vietQr({ bin: s.bank_bin, acc: s.bank_acc, amount: int(c.query.amount ?? 0, 'số tiền'), note: str(c.query.note, 'nội dung', { max: 60, req: false }) }), bank_name: s.bank_name, acc: s.bank_acc };
  });
  // góp ý cho Tổng: nhân viên gửi, chỉ admin quản lý chuỗi (không gắn chi nhánh nào) mới xem
  const chainOnly = u => { if (u.role !== 'admin' || u.branch_id) throw bad('Bạn không có quyền xem góp ý', 403); };
  // lịch sử góp ý của chính nhân viên: chỉ thấy nội dung mình gửi và đã đọc hay chưa
  R('GET', '/api/feedback/mine', async ({ user }) => { if (user.role !== 'nhanvien') throw bad('Chỉ nhân viên gửi góp ý', 403);
    return (await q("select f.id, f.content, f.created_at, f.status <> 'moi' as read, b.name branch_name from nv_feedback f join nv_branches b on b.id = f.branch_id where f.user_id = ? order by f.id desc", user.id)).map(r => ({ ...r, read: !!r.read })); });
  R('GET', '/api/feedback/options', async ({ user }) => { if (user.role !== 'nhanvien') throw bad('Chỉ nhân viên gửi góp ý', 403); return (await staffBranches(user.id)).map(b => ({ id: b.id, name: b.name })); });
  R('POST', '/api/feedback', async ({ user, body }) => {
    if (user.role !== 'nhanvien') throw bad('Chỉ nhân viên gửi góp ý', 403);
    const bid = int(body.branch_id, 'chi nhánh', { min: 1 }); await needMember(user.id, bid);
    return { id: Number((await run('insert into nv_feedback (user_id, branch_id, content, created_at) values (?,?,?,?)', user.id, bid, str(body.content, 'nội dung góp ý', { max: 100000 }), now().toISOString())).lastInsertRowid) };
  });
  R('GET', '/api/feedback', async ({ user }) => { chainOnly(user);
    return await q('select f.id, f.content, f.created_at, f.status, u.name, u.phone, b.name branch_name from nv_feedback f join nv_users u on u.id = f.user_id join nv_branches b on b.id = f.branch_id order by f.id desc'); });
  R('POST', '/api/feedback/:id/status', async ({ user, params, body }) => { chainOnly(user);
    await run('update nv_feedback set status = ? where id = ?', oneOf(body.status, ['moi', 'daxem', 'daxuly'], 'trạng thái'), int(params.id, 'góp ý', { min: 1 })); return { ok: true }; });

  // nhân viên xem phiếu lương quản lý đã gửi (batch 1 đợt theo mảng tháng, bỏ N+1 slip())
  R('GET', '/api/payslips', async ({ user }) => {
    await autoLock();
    const sent = (await q('select month, sent_at from nv_payslip_sent where user_id = ? order by month desc', user.id)).filter(r => released(r.month));
    if (!sent.length) return [];
    const months = sent.map(r => r.month), minMo = months.at(-1), maxMo = months[0];
    const [mems, snaps, cks, adjs, advs, pays, setRows] = await Promise.all([
      q('select * from nv_members where user_id = ?', user.id),
      q('select * from nv_payslips where user_id = ? and month = any(?::text[])', user.id, months),
      q('select c.*, sh.pay as shift_pay from nv_checkins c left join nv_shifts sh on sh.id = c.shift_id where c.user_id = ? and c.date between ? and ? and c.out_at is not null', user.id, minMo + '-01', maxMo + '-31'),
      q('select * from nv_adjustments where user_id = ? and month = any(?::text[])', user.id, months),
      q("select substr(date, 1, 7) mo, coalesce(sum(amount), 0) n from nv_requests where user_id = ? and type = 'ung_luong' and status = 'duyet' and date between ? and ? group by 1", user.id, minMo + '-01', maxMo + '-31'),
      q('select month, coalesce(sum(amount), 0) paid from nv_payments where user_id = ? and month = any(?::text[]) group by month', user.id, months),
      q('select branch_id, key, value from nv_settings'),
    ]);
    const memMap = new Map(mems.map(m => [m.branch_id, m]));
    const snapMap = new Map(snaps.map(s => [`${s.month}:${s.branch_id}`, s]));
    const setMap = new Map();
    for (const r of setRows) { let o = setMap.get(r.branch_id); if (!o) { o = { ...BRANCH_SETTINGS }; setMap.set(r.branch_id, o); } o[r.key] = r.value; }
    const ckMap = new Map();
    for (const c of cks) { const k = `${c.date.slice(0, 7)}:${c.branch_id}`; (ckMap.get(k) || ckMap.set(k, []).get(k)).push(c); }
    const adjMap = new Map();
    for (const a of adjs) { const k = `${a.month}:${a.branch_id}`; (adjMap.get(k) || adjMap.set(k, []).get(k)).push(a); }
    const advMap = new Map(advs.map(a => [a.mo, Number(a.n) || 0]));
    const payMap = new Map(pays.map(p => [p.month, Number(p.paid) || 0]));
    return sent.map(r => {
      const mo = r.month;
      const bIds = [...new Set([...mems.map(m => m.branch_id), ...snaps.filter(s => s.month === mo).map(s => s.branch_id)])];
      let total = 0;
      for (const b of bIds) {
        const snap = snapMap.get(`${mo}:${b}`);
        if (snap) { total += Number(JSON.parse(snap.data).subtotal) || 0; continue; }
        const m = memMap.get(b); if (!m) continue;
        const s = setMap.get(b) || BRANCH_SETTINGS, std = Number(s.std_days) || 26, fine = Number(s.late_fine) || 0;
        const list = ckMap.get(`${mo}:${b}`) || [];
        const days = new Set(list.map(c => c.date));
        let base = 0, lateCount = 0;
        for (const c of list) {
          const h = Math.max(0, (new Date(c.out_at) - new Date(c.in_at)) / 3600e3);
          if (c.late_min) lateCount++;
          if (m.pay_type === 'ca') base += c.shift_pay || m.rate; else if (m.pay_type === 'gio') base += Math.round(h * m.rate);
        }
        if (m.pay_type === 'thang') base = Math.round(m.rate * Math.min(1, days.size / std));
        const adj = adjMap.get(`${mo}:${b}`) || [];
        const plus = adj.filter(a => a.kind !== 'tru').reduce((x, a) => x + a.amount, 0), minus = adj.filter(a => a.kind === 'tru').reduce((x, a) => x + a.amount, 0);
        total += Math.max(0, base + plus - minus - lateCount * fine);
      }
      const advance = advMap.get(mo) || 0, paid = payMap.get(mo) || 0;
      return { month: mo, sent_at: r.sent_at, total, advance, paid, due: total - advance - paid };
    });
  });
  R('GET', '/api/payslips/:month', async ({ user, params }) => {
    await autoLock();
    const mo = month(params.month); if (!await q1('select 1 from nv_payslip_sent where user_id = ? and month = ?', user.id, mo)) throw bad('Phiếu lương này chưa được gửi', 404);
    if (!released(mo)) throw bad('Phiếu lương sẽ hiện từ ngày 4 hàng tháng', 404);
    return await slip(user, mo);
  });

  // tổng quan chi nhánh: 1 đợt song song duy nhất (tối đa 4 câu SQL, vừa khít pg.Pool max = 4)
  R('GET', '/api/dashboard', async c => {
    need(c.user, 'dashboard'); await autoLock(); const bid = await B(c), { query } = c;
    const days = oneOf(String(query.days || 7), ['7', '30', '90'], 'khoảng ngày') * 1, t = now(), today = dateStr(t), mo = today.slice(0, 7), from = addDays(today, -(days - 1)), nw = nextWeek();
    const minDate = from < mo + '-01' ? from : mo + '-01', needCost = can(c.user, 'luong');
    const [allCks, allStaff, countsRow, payPre] = await Promise.all([
      q(`select c.id, c.user_id, c.branch_id, c.date, c.shift_id, c.in_at, c.out_at, c.late_min, c.early_min, c.forgot, c.suspect, c.note, u.name, sh.name shift_name, sh.start sh_start, sh."end" sh_end, sh.pay as shift_pay
         from nv_checkins c join nv_users u on u.id = c.user_id left join nv_shifts sh on sh.id = c.shift_id
         where c.branch_id = ? and (c.date >= ? or (c.out_at is null and c.forgot = 0)) order by c.in_at`, bid, minDate),
      membersOf(bid),
      q1(`select
        (select count(distinct r.user_id) from nv_roster r join nv_shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date = ? and r.status = 'duyet') as rostered_today,
        ((select count(*) from nv_users u join nv_members m on m.user_id = u.id where u.pending = 1 and m.branch_id = ?) + (select count(*) from nv_requests where status = 'cho' and branch_id = ?)) as pending,
        (select count(*) from nv_avail_week aw join nv_members m on m.user_id = aw.user_id join nv_users u on u.id = m.user_id where aw.week = ? and m.branch_id = ? and u.role = 'nhanvien' and u.pending = 0 and u.active = 1) as avail_submitted`,
        bid, today, bid, bid, nw, bid),
      needCost ? q1(`select
        (select coalesce(json_agg(t), '[]'::json) from (select * from nv_payslips where branch_id = ? and month = ?) t) as snaps,
        (select coalesce(json_agg(t), '[]'::json) from (select * from nv_adjustments where branch_id = ? and month = ? order by id) t) as adj,
        (select coalesce(json_agg(t), '[]'::json) from (select branch_id, key, value from nv_settings where branch_id = ?) t) as settings`,
        bid, mo, bid, mo, bid) : Promise.resolve(null),
    ]);
    for (const k of allCks) {
      if (k.out_at === null && !k.forgot) {
        const sh = k.sh_start ? { start: k.sh_start, end: k.sh_end } : null;
        const { limit, outAt, note } = autoCloseInfo(k, sh);
        if (t.getTime() > limit) {
          k.out_at = outAt; k.forgot = 1; k.note = note;
          await run('update nv_checkins set out_at = ?, forgot = 1, note = ? where id = ?', outAt, note, k.id);
        }
      }
    }
    const working = allCks.filter(k => k.out_at === null && !k.forgot).map(({ id, user_id, shift_id, in_at, late_min, suspect, name, shift_name }) => ({ id, user_id, shift_id, in_at, late_min, suspect, name, shift_name }));
    const rows = allCks.filter(k => k.out_at !== null && k.date >= from && k.date <= today);
    const monthRows = allCks.filter(k => k.out_at !== null && k.date >= mo + '-01' && k.date <= mo + '-31');
    const todayCks = allCks.filter(k => k.date === today);
    const checkedToday = new Set(todayCks.map(k => k.user_id)).size;
    const lateToday = todayCks.filter(k => k.late_min > 0).length;
    const perDay = []; for (let i = 0; i < days; i++) { const d = addDays(from, i), r = rows.filter(x => x.date === d); perDay.push({ date: d, hours: Math.round(r.reduce((x, k) => x + (new Date(k.out_at) - new Date(k.in_at)) / 3600e3, 0) * 10) / 10, people: new Set(r.map(k => k.user_id)).size }); }
    const top = {}; for (const k of monthRows) top[k.name] = (top[k.name] || 0) + (new Date(k.out_at) - new Date(k.in_at)) / 3600e3;
    const staff = allStaff.filter(u => u.active);
    let cost = null;
    if (needCost) {
      const slips = await batchSlips(staff, mo, {
        bid, fullFn: () => false, singleBranch: true, includeLabels: false,
        preloaded: {
          allMem: staff.map(u => ({ user_id: u.id, branch_id: bid, position_id: u.position_id, pay_type: u.pay_type, rate: u.rate, is_main: u.is_main })),
          allSnaps: payPre?.snaps || [], allCks: monthRows, allAdj: payPre?.adj || [], allSet: payPre?.settings || [],
        },
      });
      cost = staff.reduce((x, u) => x + (slips.get(u.id)?.sections.find(s => s.branch_id === bid)?.subtotal || 0), 0);
    }
    return {
      staff: staff.length, working, rostered_today: countsRow.rostered_today,
      checked_today: checkedToday, late_today: lateToday,
      pending: countsRow.pending, cost, month: mo,
      avail: { week: nw, submitted: countsRow.avail_submitted, total: staff.length },
      per_day: perDay, on_time: { on: monthRows.filter(k => !k.late_min).length, late: monthRows.filter(k => k.late_min).length },
      top: Object.entries(top).map(([name, hours]) => ({ name, hours: Math.round(hours * 10) / 10 })).sort((a, b) => b.hours - a.hours).slice(0, 6),
    };
  });

  // cài đặt của chi nhánh đang chọn
  R('GET', '/api/settings', async c => { need(c.user, 'ca'); const bid = await B(c); const [s, name] = await Promise.all([S(bid), branchName(bid)]); return { ...s, branch_id: bid, branch_name: name }; });
  R('POST', '/api/settings', async c => {
    need(c.user, 'ca'); const bid = await B(c), { body } = c;
    await tx(async () => {
      for (const k of Object.keys(BRANCH_SETTINGS).filter(k => k !== 'join_code')) if (k in body) {
        let v = String(body[k] ?? '').trim();
        if (['radius', 'early_limit', 'grace', 'late_fine', 'std_days'].includes(k)) v = String(int(v || 0, k));
        if ((k === 'site_lat' || k === 'site_lng') && v !== '' && !Number.isFinite(Number(v))) throw bad('Tọa độ không hợp lệ');
        if ((k === 'bank_bin' || k === 'bank_acc') && v && !/^\d{4,25}$/.test(v)) throw bad('Mã ngân hàng và số tài khoản chỉ gồm chữ số');
        await setSetting(bid, k, v.slice(0, 100));
      }
      if (body.new_join_code) await setSetting(bid, 'join_code', crypto.randomBytes(3).toString('hex').toUpperCase());
    });
    return { ok: true };
  });
  R('GET', '/api/qr.svg', ({ query }, res) => {
    res.setHeader('Content-Type', 'image/svg+xml'); res.setHeader('Cache-Control', 'private, max-age=3600');
    return { raw: renderSVG(str(query.text, 'nội dung', { max: 600 }), { ecc: 'M', border: 2, pixelSize: 4 }) };
  });

  // ---------- đánh giá nhân sự hằng ngày (theo bảng đánh giá của quán: 7 tiêu chí có tỷ trọng, thang 0/25/50/75/100) ----------
  const SCORES = [0, 25, 50, 75, 100];
  const criteriaOf = async b => await q('select id, name, weight from nv_eval_criteria where branch_id = ? and active = 1 order by sort, id', b);
  const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
  const evalTotal = list => Math.round(list.reduce((x, c) => x + c.weight * c.score, 0)) / 100; // tổng điểm ngày = Σ tỷ trọng × điểm, tính ở máy chủ
  const evalRow = e => ({ id: e.id, date: e.date, branch_id: e.branch_id, branch_name: e.branch_name, position: e.position, total: e.total, scores: JSON.parse(e.scores) });
  const avgOf = (rows, f) => rows.length ? Math.round(rows.reduce((x, r) => x + f(r), 0) / rows.length * 100) / 100 : null;
  function summarize(rows) { // rows: evals của MỘT người. ĐTB = trung bình điểm ngày; mỗi tiêu chí = trung bình điểm của tiêu chí đó (gom theo tên)
    const by = {}; for (const r of rows) for (const s of r.scores) (by[s.name] ||= []).push(s.score);
    return { count: rows.length, avg: avgOf(rows, r => r.total), criteria: Object.entries(by).map(([name, v]) => ({ name, avg: Math.round(v.reduce((x, n) => x + n, 0) / v.length * 100) / 100 })) };
  }
  R('GET', '/api/eval/criteria', async c => { need(c.user, 'danhgia'); return await criteriaOf(await B(c)); });
  const notLeader = u => { if (isLeaderAdmin(u)) throw bad('Leader không có quyền này', 403); };
  R('POST', '/api/eval/criteria', async c => {
    notLeader(c.user); need(c.user, 'danhgia'); const bid = await B(c), list = (Array.isArray(c.body.criteria) ? c.body.criteria : []).map(x => ({ id: Number(x.id) || 0, name: str(x.name, 'tên tiêu chí', { max: 80 }), weight: int(x.weight, 'tỷ trọng', { max: 100 }) }));
    if (!list.length) throw bad('Cần ít nhất một tiêu chí');
    if (list.reduce((x, k) => x + k.weight, 0) !== 100) throw bad('Tổng tỷ trọng các tiêu chí phải đúng 100%');
    await tx(async () => {
      const keep = new Set(list.map(k => k.id).filter(Boolean));
      for (const old of await criteriaOf(bid)) if (!keep.has(old.id)) await run('update nv_eval_criteria set active = 0 where id = ?', old.id); // tiêu chí bị xóa vẫn giữ trong các đánh giá cũ
      for (const [i, k] of list.entries()) { if (k.id && await q1('select 1 from nv_eval_criteria where id = ? and branch_id = ?', k.id, bid)) await run('update nv_eval_criteria set name = ?, weight = ?, sort = ?, active = 1 where id = ?', k.name, k.weight, i + 1, k.id); else await run('insert into nv_eval_criteria (branch_id, name, weight, sort) values (?, ?, ?, ?)', bid, k.name, k.weight, i + 1); }
    });
    return { ok: true };
  });
  // Danh sách chấm trong một ngày: 1 đợt song song, bỏ N+1 posName().
  R('GET', '/api/eval/day', async c => {
    const bid = await scope(c, 'danhgia'), d = date(c.query.date), lead = isLeaderAdmin(c.user);
    const [mem, cks, rost, evals, criteria, posList, selfMem] = await Promise.all([
      membersOf(bid),
      q('select user_id from nv_checkins where branch_id = ? and date = ?', bid, d),
      q("select r.user_id from nv_roster r join nv_shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date = ? and r.status = 'duyet'", bid, d),
      q('select * from nv_evals where branch_id = ? and date = ?', bid, d),
      criteriaOf(bid),
      q('select id, name from nv_positions where branch_id = ?', bid),
      lead && c.user.link_user ? memberOf(c.user.link_user, bid) : Promise.resolve(null),
    ]);
    const worked = new Set([...cks, ...rost].map(r => r.user_id));
    if (lead && selfMem) worked.add(c.user.link_user);
    const posMap = new Map(posList.map(p => [p.id, p.name]));
    const ev = new Map(evals.map(e => [e.user_id, e]));
    const row = u => { const e = ev.get(u.id), sc = e ? JSON.parse(e.scores) : null; return { user_id: u.id, name: u.name, position: e?.position ?? (posMap.get(u.position_id) || ''), eval: e ? { total: e.total, scores: Object.fromEntries(sc.map(s => [s.id, s.score])) } : null }; };
    return {
      criteria,
      rows: mem.filter(u => worked.has(u.id) || ev.has(u.id)).map(row),
      others: mem.filter(u => u.active && !worked.has(u.id) && !ev.has(u.id)).map(u => ({ user_id: u.id, name: u.name, position: posMap.get(u.position_id) || '' })),
    };
  });
  R('POST', '/api/eval/save', async c => {
    const bid = await scope(c, 'danhgia'), d = date(c.body.date), items = Array.isArray(c.body.items) ? c.body.items : [];
    if (d > dateStr(now())) throw bad('Chưa chấm được cho ngày chưa tới');
    const [crit, mems, posList] = await Promise.all([
      criteriaOf(bid),
      q('select user_id, position_id from nv_members where branch_id = ?', bid),
      q('select id, name from nv_positions where branch_id = ?', bid),
    ]);
    if (!crit.length || crit.reduce((x, k) => x + k.weight, 0) !== 100) throw bad('Tiêu chí đánh giá của chi nhánh chưa đủ 100%. Hãy chỉnh trong Cài đặt.');
    const memMap = new Map(mems.map(m => [m.user_id, m]));
    const posMap = new Map(posList.map(p => [p.id, p.name]));
    const delSet = new Set(), upMap = new Map();
    for (const it of items) {
      const uid = int(it.user_id, 'nhân viên', { min: 1 }), m = memMap.get(uid);
      if (!m) throw bad('Nhân viên không thuộc chi nhánh này', 404);
      if (it.remove) { upMap.delete(uid); delSet.add(uid); continue; }
      const sc = crit.map(k => { const v = Number(it.scores?.[k.id]); if (!SCORES.includes(v)) throw bad(`Điểm "${k.name}" phải là 0, 25, 50, 75 hoặc 100`); return { id: k.id, name: k.name, weight: k.weight, score: v }; });
      delSet.delete(uid);
      upMap.set(uid, { pos: str(it.position, 'vị trí', { max: 40, req: false }) || posMap.get(m.position_id) || '', sc: JSON.stringify(sc), tot: evalTotal(sc) });
    }
    const delIds = [...delSet], upEntries = [...upMap.entries()];
    const ts = now().toISOString();
    await tx(async () => {
      if (delIds.length) await run('delete from nv_evals where branch_id = ? and date = ? and user_id = any(?::int[])', bid, d, delIds);
      if (upEntries.length) {
        await run(`insert into nv_evals (user_id, branch_id, date, position, scores, total, created_by, created_at)
          select u.uid, ?, ?, u.pos, u.sc, u.tot, ?, ? from unnest(?::int[], ?::text[], ?::text[], ?::double precision[]) as u(uid, pos, sc, tot)
          on conflict (user_id, branch_id, date) do update set position = excluded.position, scores = excluded.scores, total = excluded.total, created_by = excluded.created_by, created_at = excluded.created_at`,
          bid, d, c.user.id, ts, upEntries.map(([uid]) => uid), upEntries.map(([, v]) => v.pos), upEntries.map(([, v]) => v.sc), upEntries.map(([, v]) => v.tot));
      }
    });
    return { saved: upEntries.length };
  });
  R('GET', '/api/eval/summary', async c => {
    const bid = await scope(c, 'danhgia'), from = date(c.query.from, 'từ ngày'), to = date(c.query.to, 'đến ngày');
    const [rawRows, crit] = await Promise.all([
      q('select e.*, u.name from nv_evals e join nv_users u on u.id = e.user_id where e.branch_id = ? and e.date between ? and ? order by e.date', bid, from, to),
      criteriaOf(bid),
    ]);
    const rows = rawRows.map(e => ({ ...evalRow(e), user_id: e.user_id, name: e.name }));
    const users = [...new Set(rows.map(r => r.user_id))];
    const list = users.map(id => { const mine = rows.filter(r => r.user_id === id); return { user_id: id, name: mine[0].name, position: mine.at(-1).position, ...summarize(mine) }; }).sort((a, b) => b.avg - a.avg);
    return { criteria: crit.map(k => ({ name: k.name, weight: k.weight })), list, days: new Set(rows.map(r => r.date)).size };
  });
  R('GET', '/api/eval/list', async c => {
    const bid = await scope(c, 'danhgia'), uid = int(c.query.user_id, 'nhân viên', { min: 1 }); await needMember(uid, bid);
    return (await q('select e.*, b.name branch_name from nv_evals e join nv_branches b on b.id = e.branch_id where e.user_id = ? and e.branch_id = ? and e.date between ? and ? order by e.date desc', uid, bid, date(c.query.from, 'từ ngày'), date(c.query.to, 'đến ngày'))).map(evalRow);
  });
  // Nhập đánh giá cũ (từ file Excel của quán): ghép theo tên nhân viên, không tự đoán; tên chưa khớp được báo lại.
  R('POST', '/api/eval/import', async c => {
    notLeader(c.user); need(c.user, 'danhgia'); const bid = await B(c), rows = Array.isArray(c.body.rows) ? c.body.rows : [];
    if (rows.length > 500) throw bad('Mỗi lần nhập tối đa 500 dòng');
    const [crit, mems, posList] = await Promise.all([criteriaOf(bid), membersOf(bid), q('select id, name from nv_positions where branch_id = ?', bid)]);
    if (!crit.length || crit.reduce((x, k) => x + k.weight, 0) !== 100) throw bad('Tiêu chí đánh giá của chi nhánh chưa đủ 100%. Hãy chỉnh trong Cài đặt.');
    const posMap = new Map(posList.map(p => [p.id, p.name]));
    const byName = new Map(); for (const u of mems) (byName.get(norm(u.name)) || byName.set(norm(u.name), []).get(norm(u.name))).push(u);
    const unmatched = new Set(), ambiguous = new Set(); let invalid = 0; const today = dateStr(now());
    const parsed = [];
    for (const r of rows) {
      const u = byName.get(norm(r.name)); if (!u) { unmatched.add(String(r.name ?? '').trim()); continue; } if (u.length > 1) { ambiguous.add(u[0].name); continue; }
      const d = String(r.date ?? ''), s = Array.isArray(r.scores) ? r.scores.map(Number) : [];
      if (!DATE.test(d) || d > today || s.length !== crit.length || s.some(v => !SCORES.includes(v))) { invalid++; continue; }
      const sc = crit.map((k, i) => ({ id: k.id, name: k.name, weight: k.weight, score: s[i] }));
      parsed.push({ uid: u[0].id, date: d, pos: String(r.position ?? '').trim().slice(0, 40) || posMap.get(u[0].position_id) || '', sc: JSON.stringify(sc), tot: evalTotal(sc) });
    }
    let imported = 0, updated = 0;
    if (parsed.length) {
      const dates = [...new Set(parsed.map(p => p.date))];
      const existing = await q('select user_id, date from nv_evals where branch_id = ? and date = any(?::text[])', bid, dates);
      const exSet = new Set(existing.map(e => `${e.user_id}:${e.date}`));
      // Gom trùng key trong cùng batch (dòng sau ghi đè dòng trước, tránh PG error 21000).
      const dedup = new Map();
      for (const p of parsed) {
        const k = `${p.uid}:${p.date}`;
        if (exSet.has(k)) updated++; else { imported++; exSet.add(k); }
        dedup.set(k, p);
      }
      const list = [...dedup.values()], ts = now().toISOString();
      await run(`insert into nv_evals (user_id, branch_id, date, position, scores, total, created_by, created_at)
        select u.uid, ?, u.d, u.pos, u.sc, u.tot, ?, ? from unnest(?::int[], ?::text[], ?::text[], ?::text[], ?::double precision[]) as u(uid, d, pos, sc, tot)
        on conflict (user_id, branch_id, date) do update set position = excluded.position, scores = excluded.scores, total = excluded.total, created_by = excluded.created_by, created_at = excluded.created_at`,
        bid, c.user.id, ts, list.map(x => x.uid), list.map(x => x.date), list.map(x => x.pos), list.map(x => x.sc), list.map(x => x.tot));
    }
    return { imported, updated, invalid, unmatched: [...unmatched], ambiguous: [...ambiguous] };
  });
  // nhân viên xem đánh giá của chính mình (mọi chi nhánh mình làm), không thấy người khác
  R('GET', '/api/my-eval', async ({ user, query }) => {
    const days = oneOf(String(query.days || 30), ['30', '90', '365'], 'khoảng ngày') * 1, from = addDays(dateStr(now()), -days);
    const rows = (await q('select e.*, b.name branch_name from nv_evals e join nv_branches b on b.id = e.branch_id where e.user_id = ? and e.date >= ? order by e.date desc', user.id, from)).map(evalRow);
    const brs = [...new Set(rows.map(r => r.branch_id))];
    return { days, ...summarize(rows), by_branch: brs.map(b => ({ branch_name: rows.find(r => r.branch_id === b).branch_name, ...summarize(rows.filter(r => r.branch_id === b)) })), list: rows };
  });

  // ---------- Feedback khách hàng (nhân viên nhập) + Thống kê khách theo ngày (quản lý chi nhánh nhập) ----------
  const CF_KINDS = ['Khen', 'Chê', 'Đóng góp'], CF_CATS = ['Đồ ăn', 'Nhân viên', 'Không gian', 'Cơ sở vật chất', 'APP/ Phần mềm', 'Khác'];
  const CS_GENDER = ['Nam nhiều hơn nữ', 'Nữ nhiều hơn Nam', 'Nam nữ cân bằng'], CS_CROWD = ['HSSV', 'Nhân viên văn phòng', 'Cặp đôi', 'Gia đình', 'Khác'];
  const canon = (v, list, name, req = true) => { const s = String(v ?? '').trim(); if (!s && !req) return ''; const f = list.find(x => norm(x) === norm(s)); if (!f) throw bad(`${name} không hợp lệ`); return f; };
  const CF_WINDOW = 7; // nhân viên chỉ ghi và sửa feedback trong 7 ngày gần nhất
  const cfbIn = (body, d = null) => ({ date: d ?? date(body.date), kind: canon(body.kind, CF_KINDS, 'loại đánh giá'), category: canon(body.category, CF_CATS, 'phân loại vấn đề'),
    content: str(body.content, 'nội dung feedback', { max: 1000 }), solution: str(body.solution, 'phương án', { max: 1000, req: false }), thanked: body.thanked ? 1 : 0 });
  const cfbSelect = 'select f.*, u.name author from nv_cust_feedback f left join nv_users u on u.id = f.created_by';
  const cfbOut = (f, uid = null) => ({ id: f.id, date: f.date, kind: f.kind, category: f.category, content: f.content, solution: f.solution, thanked: !!f.thanked, author: f.author || '', mine: uid !== null && f.created_by === uid });
  const staffWindow = () => addDays(dateStr(now()), -(CF_WINDOW - 1));
  const staffOnly = u => { if (u.role !== 'nhanvien') throw bad('Chỉ nhân viên dùng mục này', 403); };
  R('GET', '/api/cfb/options', async ({ user }) => { staffOnly(user); return { branches: (await staffBranches(user.id)).map(b => ({ id: b.id, name: b.name })), kinds: CF_KINDS, cats: CF_CATS, days: CF_WINDOW }; });
  R('GET', '/api/cfb', async ({ user, query }) => { staffOnly(user); const bid = int(query.branch_id, 'chi nhánh', { min: 1 }); await needMember(user.id, bid);
    return (await q(cfbSelect + ' where f.branch_id = ? and f.date >= ? order by f.date desc, f.id desc', bid, staffWindow())).map(f => cfbOut(f, user.id)); });
  R('POST', '/api/cfb', async ({ user, body }) => { staffOnly(user);
    const bid = int(body.branch_id, 'chi nhánh', { min: 1 }); await needMember(user.id, bid);
    const f = cfbIn(body), t = dateStr(now()); if (f.date > t || f.date < staffWindow()) throw bad(`Ngày feedback phải trong ${CF_WINDOW} ngày gần nhất và không là ngày chưa tới`);
    return { id: Number((await run('insert into nv_cust_feedback (branch_id, date, kind, category, content, solution, thanked, created_by, created_at) values (?,?,?,?,?,?,?,?,?)', bid, f.date, f.kind, f.category, f.content, f.solution, f.thanked, user.id, now().toISOString())).lastInsertRowid) };
  });
  // Người nhập sửa được cả dòng; nhân viên khác cùng chi nhánh chỉ điền phương án và tick đã cảm ơn.
  R('POST', '/api/cfb/:id/update', async ({ user, params, body }) => { staffOnly(user);
    const row = await q1('select * from nv_cust_feedback where id = ?', int(params.id, 'feedback', { min: 1 })); if (!row) throw bad('Không tìm thấy feedback', 404);
    await needMember(user.id, row.branch_id); if (row.date < staffWindow()) throw bad(`Feedback quá ${CF_WINDOW} ngày, chỉ quản lý sửa được`, 403);
    if (row.created_by === user.id) { const f = cfbIn(body, row.date); await run('update nv_cust_feedback set kind = ?, category = ?, content = ?, solution = ?, thanked = ? where id = ?', f.kind, f.category, f.content, f.solution, f.thanked, row.id); }
    else await run('update nv_cust_feedback set solution = ?, thanked = ? where id = ?', str(body.solution, 'phương án', { max: 1000, req: false }), body.thanked ? 1 : 0, row.id);
    return { ok: true };
  });
  R('POST', '/api/cfb/:id/delete', async ({ user, params }) => { staffOnly(user);
    const row = await q1('select * from nv_cust_feedback where id = ?', int(params.id, 'feedback', { min: 1 })); if (!row) throw bad('Không tìm thấy feedback', 404);
    if (row.created_by !== user.id) throw bad('Chỉ người nhập mới xóa được', 403); if (row.date < staffWindow()) throw bad(`Feedback quá ${CF_WINDOW} ngày, chỉ quản lý xóa được`, 403);
    await run('delete from nv_cust_feedback where id = ?', row.id); return { ok: true };
  });
  // quản lý
  R('GET', '/api/cfb-admin', async c => { need(c.user, 'feedback'); const bid = await B(c), from = date(c.query.from, 'từ ngày'), to = date(c.query.to, 'đến ngày');
    return { kinds: CF_KINDS, cats: CF_CATS, list: (await q(cfbSelect + ' where f.branch_id = ? and f.date between ? and ? order by f.date desc, f.id desc', bid, from, to)).map(f => cfbOut(f)) }; });
  R('POST', '/api/cfb-admin/save', async c => { need(c.user, 'feedback'); const bid = await B(c), f = cfbIn(c.body), id = Number(c.body.id) || 0;
    if (f.date > dateStr(now())) throw bad('Chưa ghi được cho ngày chưa tới');
    if (id) { if (!await q1('select 1 from nv_cust_feedback where id = ? and branch_id = ?', id, bid)) throw bad('Không tìm thấy feedback', 404);
      await run('update nv_cust_feedback set date = ?, kind = ?, category = ?, content = ?, solution = ?, thanked = ? where id = ?', f.date, f.kind, f.category, f.content, f.solution, f.thanked, id); return { id }; }
    return { id: Number((await run('insert into nv_cust_feedback (branch_id, date, kind, category, content, solution, thanked, created_by, created_at) values (?,?,?,?,?,?,?,?,?)', bid, f.date, f.kind, f.category, f.content, f.solution, f.thanked, c.user.id, now().toISOString())).lastInsertRowid) };
  });
  R('POST', '/api/cfb-admin/:id/delete', async c => { need(c.user, 'feedback'); await run('delete from nv_cust_feedback where id = ? and branch_id = ?', int(c.params.id, 'feedback', { min: 1 }), await B(c)); return { ok: true }; });
  // Nhập feedback cũ từ sheet "Feedback daily": dòng đã có (cùng ngày + nội dung) thì bỏ qua, nhập lại không bị nhân đôi.
  R('POST', '/api/cfb-admin/import', async c => { need(c.user, 'feedback'); const bid = await B(c), rows = Array.isArray(c.body.rows) ? c.body.rows : [], today = dateStr(now());
    if (rows.length > 500) throw bad('Mỗi lần nhập tối đa 500 dòng');
    let imported = 0, duplicate = 0, invalid = 0;
    const valid = [];
    for (const r of rows) {
      let f; try { f = cfbIn(r); } catch { invalid++; continue; }
      if (f.date > today) { invalid++; continue; }
      valid.push(f);
    }
    if (valid.length) {
      const dates = [...new Set(valid.map(f => f.date))];
      const ex = await q('select date, content from nv_cust_feedback where branch_id = ? and date = any(?::text[])', bid, dates);
      const seen = new Set(ex.map(e => `${e.date}\0${e.content}`));
      const toIns = [];
      for (const f of valid) {
        const k = `${f.date}\0${f.content}`;
        if (seen.has(k)) { duplicate++; continue; }
        seen.add(k); toIns.push(f);
      }
      if (toIns.length) {
        const ts = now().toISOString();
        await run(`insert into nv_cust_feedback (branch_id, date, kind, category, content, solution, thanked, created_by, created_at)
          select ?, u.d, u.k, u.cat, u.ct, u.sol, u.th, ?, ? from unnest(?::text[], ?::text[], ?::text[], ?::text[], ?::text[], ?::int[]) as u(d, k, cat, ct, sol, th)`,
          bid, c.user.id, ts, toIns.map(x => x.date), toIns.map(x => x.kind), toIns.map(x => x.category), toIns.map(x => x.content), toIns.map(x => x.solution), toIns.map(x => x.thanked));
        imported = toIns.length;
      }
    }
    return { imported, duplicate, invalid };
  });

  // ---------- booking khách của chi nhánh: dữ liệu ở QL Khách Hàng; nhân viên chỉ xem, Leader được đổi trạng thái và thấy số điện thoại ----------
  const khCall = async (p, body) => {
    let res, d;
    try { res = await fetch(khUrl.replace(/\/$/, '') + p, { method: body ? 'POST' : 'GET', headers: { 'X-Sync-Secret': syncSecret, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000) }); d = await res.json(); }
    catch { throw bad('Chưa kết nối được QL Khách Hàng', 502); }
    if (!res.ok) throw bad(d.error || 'QL Khách Hàng báo lỗi', res.status === 404 ? 404 : 502);
    return d;
  };
  const BK_STATUS = ['moi', 'xacnhan', 'daden', 'khongden', 'huy'];
  R('GET', '/api/bookings', async ({ user }) => {
    staffOnly(user);
    const from = dateStr(now()), to = addDays(from, 7);
    if (directPg) {
      try {
        const rows = await q(
          `with mb as (
             select m.branch_id, coalesce(p.kind, '') = 'leader' as is_lead, b.name as nb_name
             from nv_members m join nv_branches b on b.id = m.branch_id left join nv_positions p on p.id = m.position_id
             where m.user_id = ? and b.active = 1
           )
           select bk.id, bk.branch_id, coalesce(kb.name, mb.nb_name, '') branch, bk.date, bk.time, bk.name,
                  case when mb.is_lead then bk.phone else '' end as phone, bk.guests, bk.note, bk.status, mb.is_lead as lead
           from mb join kh_bookings bk on bk.branch_id = mb.branch_id
           left join kh_branches kb on kb.id = bk.branch_id
           where bk.date between ? and ?
           order by bk.date, bk.time, bk.id`,
          user.id, from, to
        );
        return { list: rows.map(b => ({ ...b, lead: !!b.lead })) };
      } catch (e) { if (e?.code !== '42P01') throw e; }
    }
    const brs = await staffBranches(user.id), ids = brs.map(b => b.id), lead = new Set(brs.filter(b => b.pos_kind === 'leader').map(b => b.id));
    if (!ids.length) return { list: [] };
    const d = await khCall(`/internal/bookings?branches=${ids.join(',')}&from=${from}&to=${to}`);
    return { list: d.list.map(b => ({ ...b, phone: lead.has(b.branch_id) ? b.phone : '', lead: lead.has(b.branch_id) })) };
  });
  R('POST', '/api/bookings/:id/status', async ({ user, params, body }) => {
    staffOnly(user); const bid = int(body.branch_id, 'chi nhánh', { min: 1 }), id = int(params.id, 'booking', { min: 1 }), status = String(body.status);
    if (!(await leadBranches(user.id)).some(b => b.id === bid)) throw bad('Chỉ Leader của chi nhánh được đổi trạng thái booking', 403);
    if (directPg) {
      if (!BK_STATUS.includes(status)) throw bad('Trạng thái không hợp lệ');
      try {
        const row = await q1('update kh_bookings set status = ? where id = ? and branch_id = ? returning id', status, id, bid);
        if (!row) throw bad('Không tìm thấy booking', 404);
        return { ok: true };
      } catch (e) { if (e?.code !== '42P01') throw e; }
    }
    await khCall('/internal/booking-status', { id, branch_id: bid, status });
    return { ok: true };
  });

  // ---------- nhận chi nhánh và tài khoản quản lý từ trang KẺNG BBQ TỔNG ----------
  async function sync(body) {
    const branches = (Array.isArray(body.branches) ? body.branches : []).map(b => ({ id: int(b.id, 'chi nhánh', { min: 1 }), name: str(b.name, 'tên chi nhánh', { max: 80 }), address: str(b.address, 'địa chỉ', { max: 200, req: false }), active: b.active !== false }));
    const a = body.account;
    let pwHash = null;
    if (a) {
      const username = str(a.username, 'tên đăng nhập', { max: 30 }).toLowerCase(); if (!USERNAME.test(username)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -');
      if (a.password) { if (String(a.password).length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); pwHash = await hashPw(String(a.password)); }
    }
    let revokedId = null;
    await tx(async () => {
      for (const b of branches) await upsertBranch(b);
      if (!a) return;
      const username = str(a.username, 'tên đăng nhập', { max: 30 }).toLowerCase();
      const bid = a.branch_id ? int(a.branch_id, 'chi nhánh', { min: 1 }) : null; if (bid && !await q1('select 1 from nv_branches where id = ?', bid)) throw bad('Chi nhánh chưa có ở QL Nhân Sự');
      const old = await q1('select * from nv_users where username = ?', username), name = str(a.name, 'họ tên', { max: 80 });
      if (old && old.role !== 'admin') throw bad('Tên đăng nhập này đã là của một nhân viên', 409);
      const level = a.role === 'leader' ? 'leader' : '';
      if (level && !bid) throw bad('Leader phải gắn một chi nhánh');
      let link = null; const lu = String(a.link_username ?? '').trim().toLowerCase();
      if (level && lu) { const st = await q1("select id from nv_users where username = ? and role = 'nhanvien'", lu); if (!st || !await memberOf(st.id, bid)) throw bad('Không tìm thấy nhân viên có tên đăng nhập này ở chi nhánh đã chọn'); link = st.id; }
      if (old) {
        await run('update nv_users set name = ?, branch_id = ?, active = ?, level = ?, link_user = ? where id = ?', name, bid, a.active === false ? 0 : 1, level, link, old.id);
        if (pwHash) await run('update nv_users set pass = ? where id = ?', pwHash, old.id);
        if (a.active === false || pwHash) await run('delete from nv_sessions where user_id = ?', old.id);
        revokedId = old.id;
      } else {
        if (!pwHash) throw bad('Mật khẩu tối thiểu 6 ký tự');
        await run("insert into nv_users (username, name, role, pass, branch_id, created_at, level, link_user) values (?, ?, 'admin', ?, ?, ?, ?, ?)", username, name, pwHash, bid, now().toISOString(), level, link);
      }
    });
    if (revokedId) await persistRevoke(cur(), 'nv_admin', revokedId);
    return { ok: true };
  }

  // ---------- Cloudflare: mỗi yêu cầu gọi handle(request, { db, assets }) ----------
  const json = (status, data, headers = {}) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
  const secretOk = request => {
    const got = Buffer.from(String(request.headers.get('x-sync-secret') || '')), want = Buffer.from(syncSecret);
    if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho QL Nhân Sự', 503);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw bad('Khóa bí mật không đúng', 403);
  };
  const readBody = async (request, max = 100e3) => {
    const text = await request.text(); if (text.length > max) throw bad('Dữ liệu quá lớn', 413);
    try { return text ? JSON.parse(text) : {}; } catch { throw bad('Dữ liệu gửi lên không đúng dạng'); }
  };
  const site = fixedSite;
  async function handle(request, { db, assets, waitUntil }) {
    return als.run({ db, request, waitUntil }, async () => {
      const url = new URL(request.url), P = url.pathname, M = request.method, secure = url.protocol === 'https:' ? '; Secure' : '';
      try {
        if (site === 'admin' && P === '/internal/sync' && M === 'POST') { secretOk(request); return json(200, await sync(await readBody(request))); } // chỉ trang KẺNG BBQ TỔNG gọi, bằng khóa bí mật chung
        if (site === 'admin' && P === '/internal/khach' && M === 'GET') { // QL Khách Hàng đọc feedback khách (chỉ đọc)
          secretOk(request); const from = date(url.searchParams.get('from'), 'từ ngày'), to = date(url.searchParams.get('to'), 'đến ngày');
          return json(200, { feedback: (await q(cfbSelect + ' where f.date between ? and ? order by f.date desc, f.id desc', from, to)).map(f => ({ ...cfbOut(f), branch_id: f.branch_id })) });
        }
        if (site === 'admin' && P === '/internal/summary' && M === 'GET') { // Dashboard Tổng đọc số liệu tổng hợp (chỉ đọc)
          secretOk(request);
          const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90), branch = Number(url.searchParams.get('branch')) || 0, fresh = url.searchParams.get('fresh') === '1';
          const out = await edgeCacheJson(request, waitUntil, `nv:sum:${days}:${branch}`, 300, () => nvSummary(q, { today: dateStr(now()), days, branch }), { bypass: fresh, swrMs: 30_000 });
          return json(200, out);
        }
        if (site === 'admin' && P === '/sso' && M === 'GET') { // KẺNG BBQ TỔNG: đăng nhập một lần bằng mã 30 giây ký SYNC_SECRET; không có tên tài khoản trong mã thì vào bằng tài khoản quản lý chuỗi
          try {
            const p = await verifySsoWeb(url.searchParams.get('code'), syncSecret, 'nhansu');
            const token = crypto.randomBytes(24).toString('hex'), createdAt = now().toISOString();
            const wantsHtml = (request.headers.get('accept') || '').includes('text/html') && typeof assets === 'function';
            const uSql = p.a
              ? "with u as (select * from nv_users where username = ? and role = 'admin' and active = 1 and pending = 0 limit 1), ins as (insert into nv_sessions (token, user_id, created_at) select ?, u.id, ? from u returning user_id) select u.* from u join ins on ins.user_id = u.id"
              : "with u as (select * from nv_users where role = 'admin' and active = 1 and pending = 0 and branch_id is null order by (username = 'admin') desc, id limit 1), ins as (insert into nv_sessions (token, user_id, created_at) select ?, u.id, ? from u returning user_id) select u.* from u join ins on ins.user_id = u.id";
            const uArgs = p.a ? [p.a, token, createdAt] : [token, createdAt];
            const [u, assetRes, allBr, allSet] = wantsHtml
              ? await Promise.all([
                  q1(uSql, ...uArgs),
                  Promise.resolve().then(() => assets(new Request(new URL('/', request.url)))).catch(() => null),
                  q('select id, name from nv_branches where active = 1 order by id'),
                  q('select branch_id, key, value from nv_settings'),
                ])
              : [await q1(uSql, ...uArgs), null, null, null];
            if (!u) throw Object.assign(new Error('Trang này chưa có tài khoản quản lý chuỗi'), { status: 403 });
            const cookie = `sid_admin=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=5184000${secure}`;
            const scVal = scSecret ? await signSession(scSecret, 'nv_admin', token, slimUser(u), 180) : '';
            const ssoCookies = [cookie, ...(scVal ? [cookieStr('sc_admin', scVal, { maxAge: 180, secure: url.protocol === 'https:' })] : [])];
            if (wantsHtml && assetRes?.ok && (assetRes.headers.get('content-type') || '').includes('text/html')) {
              const html = await assetRes.text();
              if (html.includes('</head>')) {
                const user = { ...u, perms: permsOf(u) };
                const branches = user.branch_id ? allBr.filter(b => b.id === user.branch_id) : allBr;
                const cur = branches[0], bid = cur?.id ?? null;
                const s = { ...BRANCH_SETTINGS };
                if (bid) for (const r of allSet) if (r.branch_id === bid) s[r.key] = r.value;
                const mePayload = { user: pub(user), shop: { name: cur?.name || 'Chưa có chi nhánh', bid, branches, all: !user.branch_id, gps: hasGps(s), bank: !!(s.bank_bin && s.bank_acc), join_code: s.join_code, staff_url: staffUrl }, roles: ROLES, perm_names: PERMS };
                const safeJson = v => JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
                const boot = `<script>history.replaceState(null,"","/");try{sessionStorage.setItem("me:v1",JSON.stringify(Object.assign(${safeJson(mePayload)},{_ssoAt:Date.now()})));}catch{}</script>`;
                const h = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
                for (const c of ssoCookies) h.append('Set-Cookie', c);
                return new Response(html.replace('</head>', boot + '</head>'), { status: 200, headers: h });
              }
            }
            const rh = new Headers({ Location: '/', 'Cache-Control': 'no-store' });
            for (const c of ssoCookies) rh.append('Set-Cookie', c);
            return new Response(null, { status: 302, headers: rh });
          } catch (e) { return new Response(ssoFail(e.status ? e.message : 'Lỗi máy chủ'), { status: e.status || 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }); }
        }
        if (!P.startsWith('/api/')) return assets ? assets(request) : new Response('Không tìm thấy', { status: 404 });
        const exact = exactRoutes.get(M + ' ' + P);
        const route = exact ? { r: exact, m: { groups: {} } } : paramRoutes.map(r => r.method === M && { r, m: r.re.exec(P) }).find(x => x && x.m);
        if (!route) throw bad('Không tìm thấy', 404);
        let body = {};
        if (M === 'POST') {
          const maxBody = ['/api/eval/import', '/api/cfb-admin/import', '/api/feedback'].includes(P) ? 1_000_000 : 100e3;
          body = await readBody(request, maxBody);
          const origin = request.headers.get('origin'); if (origin && new URL(origin).host !== url.host) throw bad('Nguồn gửi không hợp lệ', 403); // chặn gửi chéo trang
        }
        const hdr = new Headers(), res = { setHeader: (k, v) => hdr.append(k, v), getHeader: k => hdr.get(k) };
        const isSession = P === '/api/auth/session' && M === 'GET';
        const forceDb = (M !== 'GET' && M !== 'HEAD') || P === '/api/auth/me' || isSession || P === '/api/auth/password' || P === '/api/luong/me' || P === '/api/luong/days' || P === '/api/payslips' || P.startsWith('/api/payslips/');
        const req = { headers: Object.fromEntries(request.headers) }, user = (route.r.open && !isSession) ? null : await userFrom(req, site, { forceDb, hdr });
        if (!route.r.open && !user) {
          const eh = new Headers({ 'Cache-Control': 'no-store' });
          for (const c of hdr.getSetCookie()) eh.append('Set-Cookie', c + secure);
          return Response.json({ error: 'Vui lòng đăng nhập' }, { status: 401, headers: eh });
        }
        const out = await route.r.fn({ req, user, body, site, query: Object.fromEntries(url.searchParams), params: route.m.groups || {} }, res);
        const h = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' }); for (const c of hdr.getSetCookie()) h.append('Set-Cookie', c + secure);
        if (out?.raw) {
          const rh = new Headers({ 'Content-Type': hdr.get('Content-Type') || 'application/octet-stream', 'Cache-Control': hdr.get('Cache-Control') || 'no-store' });
          for (const c of hdr.getSetCookie()) rh.append('Set-Cookie', c + secure);
          return new Response(out.raw, { headers: rh });
        }
        return new Response(JSON.stringify(out ?? { ok: true }), { status: 200, headers: h });
      } catch (e) {
        if (e instanceof HttpError) return json(e.status, { error: e.message });
        console.error(e); return json(500, { error: 'Lỗi máy chủ', code: String(e?.code ?? e?.name ?? '').slice(0, 40) });
      }
    });
  }
  return { handle, tools, withDb: (db, fn) => als.run({ db }, fn) };
}
