// Kẻng Chấm công v3: máy chủ dữ liệu nhân sự nhiều chi nhánh, phục vụ HAI web riêng biệt dùng chung dữ liệu:
//   - QL NHÂN SỰ (quản trị, role admin)   → public-admin/   (mỗi quản lý thuộc một chi nhánh, hoặc "tất cả chi nhánh")
//   - KẺNG NV (nhân viên, role nhanvien)   → public-staff/   (một nhân viên có thể làm nhiều chi nhánh)
// Chi nhánh và tài khoản quản lý do trang KẺNG BBQ TỔNG tạo rồi đẩy sang qua /internal/sync (khóa bí mật SYNC_SECRET).
//   node server.js           → dữ liệu thật ở data/chamcong.db
//   node server.js --demo    → dữ liệu mẫu trong bộ nhớ, tắt là mất
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { renderSVG } from 'uqr';
import { nvSummary } from './summary.js';
import { dayRows, lichThang } from './src/cloud/luong-ngay.js';
import { verifySso, ssoFail } from './sso.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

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
const date = (v, name = 'ngày') => { if (!DATE.test(String(v))) throw bad(`${name} không hợp lệ`); return String(v); };
const month = v => { if (!MONTH.test(String(v))) throw bad('Tháng không hợp lệ'); return String(v); };
const time = (v, name = 'giờ') => { if (!TIME.test(String(v))) throw bad(`${name} không hợp lệ (dạng 08:30)`); return String(v); };
const oneOf = (v, list, name) => { if (!list.includes(v)) throw bad(`${name} không hợp lệ`); return v; };
const USERNAME = /^[a-z0-9._-]{3,30}$/;
// Số điện thoại: chỉ giữ chữ số, đầu 84 hoặc +84 đổi thành 0 (0901 000 003, +84901000003 đều là 0901000003)
const normPhone = v => { let d = String(v ?? '').replace(/\D/g, ''); if (/^84\d{9,10}$/.test(d)) d = '0' + d.slice(2); return d; };
const PHONE = /^0\d{9,10}$/;

const SCHEMA = `
create table if not exists branches (id integer primary key, name text not null, address text default '', active integer not null default 1);
create table if not exists users (id integer primary key autoincrement, username text unique not null, name text not null, phone text default '',
  role text not null default 'nhanvien', pass text not null, active integer not null default 1, pending integer not null default 0, created_at text not null,
  branch_id integer, bank_name text default '', bank_acc text default '', bank_holder text default '');
create table if not exists positions (id integer primary key autoincrement, branch_id integer not null, name text not null, sort integer not null default 0, unique (branch_id, name));
create table if not exists members (user_id integer not null, branch_id integer not null, position_id integer, pay_type text not null default 'ca', rate integer not null default 0, is_main integer not null default 0, primary key (user_id, branch_id));
create table if not exists shifts (id integer primary key autoincrement, branch_id integer not null, name text not null, start text not null, end text not null, pay integer not null default 0, active integer not null default 1);
create table if not exists roster (id integer primary key autoincrement, user_id integer not null, date text not null, shift_id integer not null, status text not null default 'duyet', unique (user_id, date, shift_id));
create table if not exists avail (user_id integer not null, date text not null, shift_id integer not null, primary key (user_id, date, shift_id));
create table if not exists avail_week (user_id integer not null, week text not null, submitted_at text not null, note text default '', primary key (user_id, week));
create table if not exists avail_unlock (user_id integer not null, week text not null, primary key (user_id, week));
create table if not exists checkins (id integer primary key autoincrement, user_id integer not null, branch_id integer not null, date text not null, shift_id integer, in_at text not null, out_at text,
  in_lat real, in_lng real, out_lat real, out_lng real, late_min integer not null default 0, early_min integer not null default 0,
  forgot integer not null default 0, suspect integer not null default 0, device text, by_user_id integer, manual integer not null default 0, note text default '');
create index if not exists ix_checkins on checkins (date, user_id);
create table if not exists requests (id integer primary key autoincrement, user_id integer not null, branch_id integer not null, type text not null, date text not null, shift_id integer,
  time_in text, time_out text, amount integer, reason text default '', status text not null default 'cho', decided_by integer, decided_at text, created_at text not null);
create table if not exists adjustments (id integer primary key autoincrement, user_id integer not null, branch_id integer not null, month text not null, kind text not null, amount integer not null, note text default '');
create table if not exists payments (id integer primary key autoincrement, user_id integer not null, month text not null, amount integer not null, paid_at text not null);
create table if not exists payslips (user_id integer not null, branch_id integer not null, month text not null, data text not null, locked_at text not null, primary key (user_id, branch_id, month));
create table if not exists feedback (id integer primary key, user_id integer not null, branch_id integer not null, content text not null, created_at text not null, status text not null default 'moi');
create table if not exists payslip_sent (user_id integer not null, month text not null, sent_at text not null, primary key (user_id, month));
create table if not exists locks (branch_id integer not null, month text not null, state text not null, primary key (branch_id, month));
create table if not exists eval_criteria (id integer primary key autoincrement, branch_id integer not null, name text not null, weight integer not null, sort integer not null default 0, active integer not null default 1);
create table if not exists evals (id integer primary key autoincrement, user_id integer not null, branch_id integer not null, date text not null, position text default '', scores text not null, total real not null, created_by integer, created_at text not null, unique (user_id, branch_id, date));
create index if not exists ix_evals on evals (branch_id, date);
create table if not exists cust_feedback (id integer primary key autoincrement, branch_id integer not null, date text not null, kind text not null, category text not null, content text not null, solution text not null default '', thanked integer not null default 0, created_by integer, created_at text not null);
create index if not exists ix_cfb on cust_feedback (branch_id, date);
create table if not exists cust_stats (branch_id integer not null, date text not null, revenue integer, tables_n integer, guests integer, gender text not null default '', crowd text not null default '', created_by integer, created_at text not null, primary key (branch_id, date));
create table if not exists settings (branch_id integer not null, key text not null, value text not null, primary key (branch_id, key));
create table if not exists sessions (token text primary key, user_id integer not null, created_at text not null);
`;

const hashPw = pw => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const checkPw = (pw, h) => {
  const [salt, key] = String(h).split(':'); if (!salt || !key) return false;
  const a = crypto.scryptSync(pw, salt, 32), b = Buffer.from(key, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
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
export function createApp({ dbPath = ':memory:', demo = false, seed, staffUrl = '', syncSecret = '', clock = null, khUrl = '' } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on;'); db.exec(SCHEMA);
  const q = (sql, ...a) => db.prepare(sql).all(...a);
  const q1 = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  if (!q('pragma table_info(positions)').some(c => c.name === 'kind')) db.exec("alter table positions add column kind text not null default ''"); // nâng cấp dữ liệu cũ
  const tx = fn => { db.exec('begin'); try { const r = fn(); db.exec('commit'); return r; } catch (e) { db.exec('rollback'); throw e; } };
  const now = () => clock ? clock() : new Date(); // clock: chỉ để test giả lập ngày
  if (!q('pragma table_info(users)').some(c => c.name === 'level')) { db.exec("alter table users add column level text not null default ''"); db.exec('alter table users add column link_user integer'); } // vai Leader của tài khoản quản lý + hồ sơ nhân viên của chính họ
  const permsOf = u => u.role !== 'admin' ? [] : u.level === 'leader' ? LEADER_ADMIN_PERMS : ALL;
  const isLeaderAdmin = u => u.role === 'admin' && u.level === 'leader';
  const can = (u, k) => u.perms.includes(k);
  const need = (u, k) => { if (!can(u, k)) throw bad('Bạn không có quyền làm việc này', 403); };

  // ---------- chi nhánh ----------
  const S = b => { const o = { ...BRANCH_SETTINGS }; for (const r of q('select key, value from settings where branch_id = ?', b)) o[r.key] = r.value; return o; };
  const setSetting = (b, k, v) => run('insert or replace into settings values (?, ?, ?)', b, k, v);
  const branchName = id => q1('select name from branches where id = ?', id)?.name || '';
  function upsertBranch({ id, name, address = '', active = 1 }) {
    const had = q1('select 1 from branches where id = ?', id);
    run('insert into branches (id, name, address, active) values (?, ?, ?, ?) on conflict(id) do update set name = excluded.name, address = excluded.address, active = excluded.active', id, name, address, active ? 1 : 0);
    if (had) return;
    setSetting(id, 'join_code', crypto.randomBytes(3).toString('hex').toUpperCase());
    DEFAULT_POSITIONS.forEach((n, i) => run('insert into positions (branch_id, name, sort) values (?, ?, ?)', id, n, i + 1));
    for (const [n, s, e, p] of DEFAULT_SHIFTS) run('insert into shifts (branch_id, name, start, end, pay) values (?, ?, ?, ?, ?)', id, n, s, e, p);
    DEFAULT_CRITERIA.forEach(([n, w], i) => run('insert into eval_criteria (branch_id, name, weight, sort) values (?, ?, ?, ?)', id, n, w, i + 1));
    ensureLead(id);
  }
  // Mọi chi nhánh đều có chức vụ Leader và Trưởng ca (chi nhánh cũ được thêm khi mở app; đã có chức vụ trùng tên thì chỉ gắn nhãn).
  function ensureLead(b) {
    for (const [name, kind] of LEAD_POSITIONS) {
      const old = q1('select id from positions where branch_id = ? and (kind = ? or name = ?) order by kind = ? desc limit 1', b, kind, name, kind);
      if (old) run('update positions set kind = ? where id = ?', kind, old.id);
      else run('insert into positions (branch_id, name, sort, kind) values (?, ?, ?, ?)', b, name, (q1('select max(sort) m from positions where branch_id = ?', b).m || 0) + 1, kind);
    }
  }
  for (const b of q('select id from branches')) ensureLead(b.id);
  for (const u of q("select id, phone from users where phone <> ''")) if (normPhone(u.phone) !== u.phone) run('update users set phone = ? where id = ?', normPhone(u.phone), u.id);
  // Quản lý có chi nhánh cố định (users.branch_id) hoặc xem được mọi chi nhánh (null) và chọn bằng header X-Branch.
  const bidOf = (user, req) => {
    if (user.role !== 'admin') return null;
    if (user.branch_id) return q1('select id from branches where id = ? and active = 1', user.branch_id)?.id ?? null;
    const h = Number(req.headers['x-branch']);
    return (h && q1('select id from branches where id = ? and active = 1', h) ? h : q1('select id from branches where active = 1 order by id')?.id) ?? null;
  };
  const adminBranches = user => user.branch_id ? q('select id, name from branches where id = ? and active = 1', user.branch_id) : q('select id, name from branches where active = 1 order by id');
  const staffBranches = uid => q('select b.id, b.name, m.is_main, m.position_id, m.pay_type, m.rate from members m join branches b on b.id = m.branch_id where m.user_id = ? and b.active = 1 order by m.is_main desc, b.id', uid);
  const mainBranch = uid => q1('select branch_id from members where user_id = ? and is_main = 1', uid)?.branch_id ?? null;
  const memberOf = (uid, b) => q1('select * from members where user_id = ? and branch_id = ?', uid, b);
  const needMember = (uid, b) => { const m = memberOf(uid, b); if (!m) throw bad('Nhân viên này không thuộc chi nhánh đang chọn', 404); return m; };
  const posName = id => id ? q1('select name from positions where id = ?', id)?.name || '' : '';

  let firstAdminNote = '';
  if (!q1('select 1 from users')) {
    const pw = demo ? 'demo1234' : crypto.randomBytes(5).toString('hex');
    run("insert into users (username, name, role, pass, created_at) values ('admin', 'Quản lý chuỗi', 'admin', ?, ?)", hashPw(pw), now().toISOString());
    if (!demo) firstAdminNote = pw;
  }
  if (seed) seed({ db, run, q, q1, hashPw, addDays, dateStr, toUtc, shiftSpan, upsertBranch, setSetting });

  // ---------- phiên đăng nhập: mỗi web một cookie riêng, chỉ nhận đúng loại tài khoản ----------
  const parseCookie = h => Object.fromEntries(String(h || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
  const userFrom = (req, site) => {
    const t = parseCookie(req.headers.cookie)[`sid_${site}`]; if (!t) return null;
    const u = q1('select u.* from sessions s join users u on u.id = s.user_id where s.token = ? and u.active = 1 and u.pending = 0 and u.role = ?', t, SITE_ROLE[site]);
    return u ? { ...u, perms: permsOf(u) } : null;
  };
  const pub = u => ({ id: u.id, username: u.username, name: u.name, phone: u.phone, role: u.role, level: u.level || '', perms: u.perms, branch_id: u.branch_id ?? null });

  // ---------- công việc dùng chung ----------
  const shiftOf = id => id ? q1('select * from shifts where id = ?', id) : null;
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
  function conflict(uid, d, shift) {
    const a = shiftSpan(d, shift);
    for (const r of q(`select r.date rdate, sh.*, b.name bname from roster r join shifts sh on sh.id = r.shift_id join branches b on b.id = sh.branch_id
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

  function clockIn(u, { lat, lng, device }, { by = null, bid = null, byName = '' } = {}) {
    const t = now(), today = dateStr(t), proxy = bid !== null;
    const used = new Set(q('select shift_id from checkins where user_id = ? and date = ?', u.id, today).map(r => r.shift_id));
    const rows = q(`select sh.* from roster r join shifts sh on sh.id = r.shift_id where r.user_id = ? and r.date = ? and r.status = 'duyet' ${proxy ? 'and sh.branch_id = ' + bid : ''} order by sh.start`, u.id, today).filter(r => !used.has(r.id));
    let pick = null, branch = null;
    if (proxy) { pick = rows.find(sh => t <= shiftSpan(today, sh).end) || rows[0] || null; branch = pick?.branch_id ?? bid; }
    else {
      pick = rows.find(sh => { const sp = shiftSpan(today, sh); return t >= sp.start.getTime() - Number(S(sh.branch_id).early_limit) * 60000 && t <= sp.end; }) || null;
      if (pick) { branch = pick.branch_id; gpsCheck(S(branch), lat, lng); }
      else {
        const upcoming = rows.find(sh => t < shiftSpan(today, sh).start.getTime() - Number(S(sh.branch_id).early_limit) * 60000);
        if (upcoming) {
          const sp = shiftSpan(today, upcoming), early = Number(S(upcoming.branch_id).early_limit) * 60000;
          throw bad(`Chưa đến giờ vào ca. ${upcoming.name} (${branchName(upcoming.branch_id)}) bắt đầu lúc ${upcoming.start}, bạn chấm được từ ${new Date(sp.start.getTime() - early).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })}.`);
        }
        const gio = q("select branch_id from members where user_id = ? and pay_type = 'gio' order by is_main desc", u.id).map(r => r.branch_id); // trả theo giờ thì được chấm không cần ca
        if (gio.length) {
          let err; for (const b of gio) { try { gpsCheck(S(b), lat, lng); branch = b; break; } catch (e) { err ||= e; } }
          if (branch === null) throw err;
        } else {
          if (!rows.length) throw bad('Hôm nay bạn chưa có ca. Hãy chờ quản lý xếp ca, hoặc gửi xin duyệt chấm công bù.');
          throw bad('Đã quá giờ ca nên không chấm vào được nữa. Hãy gửi xin duyệt chấm công bù.');
        }
      }
    }
    const dev = String(device || '').slice(0, 64) || null;
    const suspect = dev && q1('select 1 from checkins where date = ? and device = ? and user_id <> ?', today, dev, u.id) ? 1 : 0;
    const inAt = t.toISOString(), late = lateMinutes(inAt, pick, today, Number(S(branch).grace));
    const note = proxy ? (byName ? `Chấm vào thay: ${byName}` : 'Chấm vào thay').slice(0, 200) : '';
    const r = run('insert into checkins (user_id, branch_id, date, shift_id, in_at, in_lat, in_lng, late_min, suspect, device, by_user_id, note) values (?,?,?,?,?,?,?,?,?,?,?,?)',
      u.id, branch, today, pick?.id ?? null, inAt, numOrNull(lat), numOrNull(lng), late, suspect, dev, by, note);
    return { action: 'in', id: Number(r.lastInsertRowid), shift: pick?.name || null, branch: branchName(branch), late_min: late, suspect };
  }
  function clockOut(open, { lat, lng }, { free = false, by = null, byName = '' } = {}) {
    const s = S(open.branch_id), t = now();
    if (!free) gpsCheck(s, lat, lng);
    const sh = shiftOf(open.shift_id), outAt = t.toISOString(), early = earlyMinutes(outAt, sh, open.date, Number(s.grace));
    if (free && by) {
      const tag = byName ? `Chấm ra thay: ${byName}` : 'Chấm ra thay';
      const note = (open.note ? `${open.note} · ${tag}` : tag).slice(0, 200);
      run('update checkins set out_at = ?, out_lat = ?, out_lng = ?, early_min = ?, by_user_id = coalesce(by_user_id, ?), note = ? where id = ?', outAt, numOrNull(lat), numOrNull(lng), early, by, note, open.id);
    } else {
      run('update checkins set out_at = ?, out_lat = ?, out_lng = ?, early_min = ? where id = ?', outAt, numOrNull(lat), numOrNull(lng), early, open.id);
    }
    return { action: 'out', id: open.id, early_min: early };
  }
  const openOf = uid => {
    const o = q1('select * from checkins where user_id = ? and out_at is null and forgot = 0 order by id desc', uid);
    if (!o) return null;
    const sh = shiftOf(o.shift_id), { limit, outAt, note } = autoCloseInfo(o, sh); // quên ra ca: quá 90 phút sau giờ hết ca (không ca: 16 giờ)
    if (now().getTime() > limit) { run('update checkins set out_at = ?, forgot = 1, note = ? where id = ?', outAt, note, o.id); return null; }
    return o;
  };

  // ---------- tính lương: mỗi chi nhánh một "phần", phiếu lương = tổng các phần ----------
  function sectionLive(user, m, mo) {
    const b = m.branch_id, s = S(b), std = Number(s.std_days) || 26, fine = Number(s.late_fine) || 0;
    const cks = q('select c.*, sh.pay as shift_pay from checkins c left join shifts sh on sh.id = c.shift_id where c.user_id = ? and c.branch_id = ? and c.date between ? and ? and c.out_at is not null', user.id, b, mo + '-01', mo + '-31');
    const days = new Set(cks.map(c => c.date));
    let hours = 0, base = 0, lateMin = 0, earlyMin = 0, lateCount = 0;
    for (const c of cks) {
      const h = Math.max(0, (new Date(c.out_at) - new Date(c.in_at)) / 3600e3);
      hours += h; lateMin += c.late_min; earlyMin += c.early_min; if (c.late_min) lateCount++;
      if (m.pay_type === 'ca') base += c.shift_pay || m.rate; else if (m.pay_type === 'gio') base += Math.round(h * m.rate);
    }
    if (m.pay_type === 'thang') base = Math.round(m.rate * Math.min(1, days.size / std));
    const adj = q('select * from adjustments where user_id = ? and branch_id = ? and month = ? order by id', user.id, b, mo);
    const plus = adj.filter(a => a.kind !== 'tru').reduce((x, a) => x + a.amount, 0), minus = adj.filter(a => a.kind === 'tru').reduce((x, a) => x + a.amount, 0), lateFine = lateCount * fine;
    return { branch_id: b, branch_name: branchName(b), position: posName(m.position_id), pay_type: m.pay_type, rate: m.rate, days: days.size, hours: Math.round(hours * 100) / 100,
      late_count: lateCount, late_min: lateMin, early_min: earlyMin, base, plus, minus, late_fine: lateFine, subtotal: Math.max(0, base + plus - minus - lateFine), adjustments: adj, locked: false };
  }
  // Phần đã chốt dùng bản chụp lúc chốt (thưởng, trừ… không đổi nữa).
  function sectionOf(user, b, mo) {
    const snap = q1('select * from payslips where user_id = ? and branch_id = ? and month = ?', user.id, b, mo);
    if (snap) return { ...JSON.parse(snap.data), locked: true, locked_at: snap.locked_at };
    const m = memberOf(user.id, b); return m ? sectionLive(user, m, mo) : null;
  }
  // full = true: cả phiếu (chi nhánh chính, nhân viên tự xem). full = false: chỉ phần của chi nhánh phụ.
  function slip(user, mo, { bid = null, full = true } = {}) {
    const ids = [...new Set([...q('select branch_id from members where user_id = ?', user.id).map(r => r.branch_id), ...q('select branch_id from payslips where user_id = ? and month = ?', user.id, mo).map(r => r.branch_id)])].sort((a, b) => a - b);
    let sections = ids.map(b => sectionOf(user, b, mo)).filter(Boolean);
    if (!full) sections = sections.filter(s => s.branch_id === bid);
    const total = sections.reduce((x, s) => x + s.subtotal, 0), sent = q1('select sent_at from payslip_sent where user_id = ? and month = ?', user.id, mo);
    const advance = full ? q("select coalesce(sum(amount), 0) n from requests where user_id = ? and type = 'ung_luong' and status = 'duyet' and date between ? and ?", user.id, mo + '-01', mo + '-31')[0].n : 0;
    const pays = full ? q('select * from payments where user_id = ? and month = ? order by id', user.id, mo) : [], paid = pays.reduce((x, p) => x + p.amount, 0);
    return { user_id: user.id, name: user.name, position: posName(q1('select position_id from members where user_id = ? and is_main = 1', user.id)?.position_id), bank_name: full ? user.bank_name || '' : '', bank_acc: full ? user.bank_acc || '' : '', bank_holder: full ? user.bank_holder || '' : '',
      month: mo, full, sections, days: sections.reduce((x, s) => x + s.days, 0), hours: Math.round(sections.reduce((x, s) => x + s.hours, 0) * 100) / 100, total, advance, paid, payments: pays, due: full ? total - advance - paid : null,
      locked: sections.length > 0 && sections.every(s => s.locked), locked_at: sections.find(s => s.locked_at)?.locked_at || null, sent_at: sent?.sent_at || null };
  }
  // Phiếu lương: quản lý xác nhận (gửi) từ ngày 1 đến hết ngày 3 tháng sau; nhân viên chỉ thấy từ đầu ngày 4.
  const releaseDate = mo => addMonth(mo, 1) + '-04', deadlineDate = mo => addMonth(mo, 1) + '-03', released = mo => dateStr(now()) >= releaseDate(mo);
  const isLocked = (b, mo) => q1('select state from locks where branch_id = ? and month = ?', b, mo)?.state === 'locked';
  const assertOpen = (b, mo) => { if (isLocked(b, mo)) throw bad(`Tháng ${mo.slice(5)}/${mo.slice(0, 4)} của chi nhánh này đã chốt lương. Hãy mở chốt ở Bảng lương nếu cần sửa.`, 409); };
  const membersOf = (b, mo = null) => q(`select u.*, m.position_id, m.pay_type, m.rate, m.is_main from members m join users u on u.id = m.user_id
    where m.branch_id = ? and u.role = 'nhanvien' and u.pending = 0 ${mo ? "and (u.active = 1 or u.id in (select user_id from checkins where branch_id = m.branch_id and date like '" + mo + "%'))" : ''}
    order by coalesce((select sort from positions where id = m.position_id), 999), u.name`, b);
  function lockBranch(b, mo) {
    tx(() => {
      for (const u of membersOf(b, mo)) run('insert or replace into payslips values (?, ?, ?, ?, ?)', u.id, b, mo, JSON.stringify(sectionLive(u, memberOf(u.id, b), mo)), now().toISOString());
      run("insert or replace into locks values (?, ?, 'locked')", b, mo);
    });
  }
  // Tự chốt các tháng đã qua của mọi chi nhánh: chạy ở yêu cầu đầu tiên của mỗi ngày (tháng mới bắt đầu là tháng cũ được chốt).
  let lastAutoLock = '';
  const autoLock = () => {
    const today = dateStr(now()); if (lastAutoLock === today) return; lastAutoLock = today;
    // một truy vấn tìm (chi nhánh, tháng) có chấm công mà chưa chốt trong 12 tháng trước; hỏi từng tháng một thì database ở xa mất vài giây
    const month = today.slice(0, 7);
    for (const r of q('select distinct c.branch_id b, substr(c.date, 1, 7) mo from checkins c join branches br on br.id = c.branch_id and br.active = 1 where c.date >= ? and c.date < ? and not exists (select 1 from locks l where l.branch_id = c.branch_id and l.month = substr(c.date, 1, 7)) order by 1, 2 desc', addMonth(month, -12) + '-01', month + '-01')) lockBranch(r.b, r.mo);
  };

  // ---------- đăng ký ca (lịch rảnh): mở từ thứ 6 đến hết Chủ nhật, cho tuần sau ----------
  const nextWeek = () => addDays(mondayOf(dateStr(now())), 7);
  const availOpen = (uid, week) => {
    if (q1('select 1 from avail_unlock where user_id = ? and week = ?', uid, week)) return true;
    const t = dateStr(now()); return week === nextWeek() && t >= addDays(week, -3) && t <= addDays(week, -1);
  };
  const weekParam = v => { const w = v ? date(v, 'tuần') : nextWeek(); if (mondayOf(w) !== w) throw bad('Tuần phải bắt đầu từ thứ 2'); return w; };

  // ---------- các API ----------
  const routes = [];
  const R = (method, pattern, fn, { open = false } = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, open });
  const B = c => { const b = bidOf(c.user, c.req); if (!b) throw bad('Chưa có chi nhánh nào cho tài khoản này. Hãy tạo chi nhánh ở trang KẺNG BBQ TỔNG.', 409); return b; };

  // Quản lý cần đúng quyền. Leader (nhân viên giữ chức vụ Leader) chỉ làm được việc trong LEAD_PERMS, và chỉ ở chi nhánh mình làm Leader.
  const leadBranches = uid => q("select b.id, b.name from members m join positions p on p.id = m.position_id join branches b on b.id = m.branch_id where m.user_id = ? and p.kind = 'leader' and b.active = 1 order by b.id", uid);
  const leadBid = (user, req) => { const brs = leadBranches(user.id), h = Number(req.headers['x-branch']); return brs.length ? (brs.find(b => b.id === h) || brs[0]).id : null; };
  const scope = (c, perm) => {
    if (c.user.role === 'admin') { need(c.user, perm); return B(c); }
    const b = LEAD_PERMS.includes(perm) ? leadBid(c.user, c.req) : null;
    if (!b) throw bad('Bạn không có quyền làm việc này', 403);
    return b;
  };

  // Số điện thoại và tên đăng nhập đều dùng để đăng nhập nên không được trùng nhau giữa hai người.
  const phoneOf = (v, req = false) => { const p = normPhone(v); if (!p) { if (req) throw bad('Thiếu số điện thoại'); return ''; } if (!PHONE.test(p)) throw bad('Số điện thoại không hợp lệ (10 hoặc 11 chữ số, bắt đầu bằng 0)'); return p; };
  const checkLoginIds = (username, phone, selfId = 0) => {
    if (phone && q1('select 1 from users where phone = ? and id <> ?', phone, selfId)) throw bad('Số điện thoại này đã có tài khoản khác', 409);
    if (phone && q1('select 1 from users where username = ? and id <> ?', phone, selfId)) throw bad('Số điện thoại này trùng với tên đăng nhập của người khác', 409);
    if (username && PHONE.test(username) && username !== phone && q1('select 1 from users where phone = ? and id <> ?', username, selfId)) throw bad('Tên đăng nhập này trùng với số điện thoại của người khác', 409);
    if (username && q1('select 1 from users where username = ? and id <> ?', username, selfId)) throw bad('Tên đăng nhập đã có người dùng', 409);
  };
  const usernameOf = (v, phone) => { const u = String(v ?? '').trim().toLowerCase() || phone; if (!u) throw bad('Thiếu tên đăng nhập (hoặc số điện thoại)'); if (!USERNAME.test(u)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -'); return u; };

  // đăng nhập
  const nvHint = site => (demo ? (site === 'admin' ? 'Tài khoản demo: admin (tất cả chi nhánh), ql1 (Quận 1), ql2 (Quận 3) · Mật khẩu: demo1234' : 'Tài khoản demo: lan, minh, huong (làm 2 chi nhánh), ngoc, duc (Trưởng ca), thao (Leader) · Mật khẩu: demo1234. Có thể đăng nhập bằng số điện thoại, ví dụ 0901000003') : '');
  const nvMe = c => {
    const { user } = c;
    if (user.role === 'admin') {
      const bid = bidOf(user, c.req), s = bid ? S(bid) : BRANCH_SETTINGS;
      return { user: pub(user), shop: { name: bid ? branchName(bid) : 'Chưa có chi nhánh', bid, branches: adminBranches(user), all: !user.branch_id, gps: hasGps(s), bank: !!(s.bank_bin && s.bank_acc), join_code: s.join_code, staff_url: staffUrl }, roles: ROLES, perm_names: PERMS };
    }
    const brs = staffBranches(user.id), main = brs.find(b => b.is_main) || brs[0];
    return { user: pub(user), shop: { name: main?.name || 'Kẻng BBQ', branches: brs.map(b => ({ id: b.id, name: b.name })), multi: brs.length > 1, lead: leadBranches(user.id), lead_bid: leadBid(user, c.req) }, roles: ROLES, perm_names: PERMS };
  };
  R('GET', '/api/auth/hint', ({ site }) => ({ demo, hint: nvHint(site) }), { open: true });
  R('GET', '/api/auth/session', c => (c.user ? { authenticated: true, ...nvMe(c) } : { authenticated: false, user: null, demo, hint: nvHint(c.site) }), { open: true });
  R('POST', '/api/auth/login', ({ body, site }, res) => {
    const id = str(body.username, 'tên đăng nhập hoặc số điện thoại', { max: 40 }).toLowerCase(), ph = normPhone(id);
    let u = q1('select * from users where username = ?', id);
    if (!u && PHONE.test(ph)) { const byPhone = q('select * from users where phone = ?', ph); if (byPhone.length > 1) throw bad('Số điện thoại này dùng cho nhiều tài khoản, hãy đăng nhập bằng tên đăng nhập', 409); u = byPhone[0]; }
    if (!u || !checkPw(String(body.password ?? ''), u.pass)) throw bad('Sai tên đăng nhập, số điện thoại hoặc mật khẩu', 401);
    if (u.role !== SITE_ROLE[site]) throw bad(site === 'staff' ? 'Đây là web của nhân viên. Quản lý hãy đăng nhập ở web QL Nhân Sự.' : 'Đây là web QL Nhân Sự. Nhân viên hãy đăng nhập ở web Kẻng NV.', 403);
    if (u.pending) throw bad('Tài khoản đang chờ quản lý duyệt vào nhóm', 403);
    if (!u.active) throw bad('Tài khoản đã bị khóa', 403);
    const token = crypto.randomBytes(24).toString('hex');
    run('insert into sessions values (?, ?, ?)', token, u.id, now().toISOString());
    res.setHeader('Set-Cookie', `sid_${site}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 86400}`);
    return { ok: true };
  }, { open: true });
  R('POST', '/api/auth/logout', ({ req, site }, res) => {
    const t = parseCookie(req.headers.cookie)[`sid_${site}`]; if (t) run('delete from sessions where token = ?', t);
    res.setHeader('Set-Cookie', `sid_${site}=; HttpOnly; Path=/; Max-Age=0`); return { ok: true };
  }, { open: true });
  R('POST', '/api/auth/join', ({ body, site }) => {
    if (site !== 'staff') throw bad('Chỉ xin vào nhóm ở web nhân viên', 403);
    const br = q1("select s.branch_id from settings s join branches b on b.id = s.branch_id where s.key = 'join_code' and s.value = ? and b.active = 1", String(body.code ?? '').trim().toUpperCase());
    if (!br) throw bad('Mã nhóm không đúng');
    const phone = phoneOf(body.phone), username = usernameOf(body.username, phone);
    const pw = String(body.password ?? ''); if (pw.length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự');
    checkLoginIds(username, phone);
    tx(() => {
      const id = Number(run("insert into users (username, name, phone, role, pass, pending, created_at) values (?, ?, ?, 'nhanvien', ?, 1, ?)",
        username, str(body.name, 'họ tên', { max: 80 }), phone, hashPw(pw), now().toISOString()).lastInsertRowid);
      run('insert into members (user_id, branch_id, is_main) values (?, ?, 1)', id, br.branch_id);
    });
    return { ok: true };
  }, { open: true });
  R('GET', '/api/auth/me', nvMe);
  R('POST', '/api/auth/password', ({ user, body }) => {
    if (!checkPw(String(body.old_password ?? ''), user.pass)) throw bad('Mật khẩu hiện tại không đúng');
    const n = String(body.new_password ?? ''); if (n.length < 6) throw bad('Mật khẩu mới tối thiểu 6 ký tự');
    run('update users set pass = ? where id = ?', hashPw(n), user.id); return { ok: true };
  });

  // chấm công của tôi
  // Tiền ca đang làm: theo giờ thì chạy theo thời gian, theo ca thì tiền cố định của ca, theo tháng thì không có.
  const liveOf = open => { const m = open && memberOf(open.user_id, open.branch_id); if (!m || m.pay_type === 'thang') return null;
    return m.pay_type === 'gio' ? { type: 'gio', rate: m.rate } : { type: 'ca', amount: shiftOf(open.shift_id)?.pay || m.rate }; };
  R('GET', '/api/today', ({ user }) => {
    const t = now(), today = dateStr(t), brs = staffBranches(user.id), open = openOf(user.id) || null;
    const shifts = q(`select r.id roster_id, r.status, sh.id shift_id, sh.name, sh.start, sh.end, sh.branch_id, b.name branch_name from roster r join shifts sh on sh.id = r.shift_id join branches b on b.id = sh.branch_id where r.user_id = ? and r.date = ? order by sh.start`, user.id, today);
    const ref = open?.branch_id ?? shifts[0]?.branch_id ?? brs[0]?.id, rs = ref ? S(ref) : BRANCH_SETTINGS;
    return { now: t.toISOString(), date: today, shifts, multi: brs.length > 1, checkins: q('select c.*, sh.name shift_name from checkins c left join shifts sh on sh.id = c.shift_id where c.user_id = ? and c.date = ? order by c.id', user.id, today), open,
      gps_required: brs.some(b => hasGps(S(b.id))), radius: hasGps(rs) ? Number(rs.radius) : 0, live: liveOf(open) };
  });
  R('POST', '/api/clock', ({ user, body }) => {
    const last = q1('select in_at, out_at from checkins where user_id = ? order by id desc limit 1', user.id);
    const lastTs = last ? Math.max(Date.parse(last.in_at) || 0, last.out_at ? (Date.parse(last.out_at) || 0) : 0) : 0;
    const elapsed = now().getTime() - lastTs;
    if (lastTs && elapsed >= 0 && elapsed < CLOCK_COOLDOWN_MS) {
      const wait = Math.max(1, Math.ceil((CLOCK_COOLDOWN_MS - elapsed) / 1000));
      throw bad(`Bạn vừa chấm công xong, vui lòng chờ ${wait} giây rồi thử lại.`, 429);
    }
    const open = openOf(user.id);
    return open ? clockOut(open, body) : clockIn(user, body);
  });
  R('POST', '/api/chamthay', c => {
    need(c.user, 'chamthay'); const bid = B(c);
    const target = q1("select * from users where id = ? and active = 1 and pending = 0 and role = 'nhanvien'", int(c.body.user_id, 'nhân viên', { min: 1 })); if (!target) throw bad('Không tìm thấy nhân viên', 404);
    needMember(target.id, bid);
    const open = openOf(target.id);
    if (open && open.branch_id !== bid) throw bad('Nhân viên này đang làm ở chi nhánh khác');
    return open ? clockOut(open, {}, { free: true, by: c.user.id, byName: c.user.name }) : clockIn(target, {}, { by: c.user.id, bid, byName: c.user.name });
  });

  // chức vụ (của chi nhánh đang chọn)
  R('GET', '/api/positions', c => { const bid = c.user.role === 'admin' ? (need(c.user, can(c.user, 'xemnv') && !can(c.user, 'xepca') ? 'xemnv' : 'xepca'), B(c)) : scope(c, 'danhgia'); return q('select * from positions where branch_id = ? order by sort, id', bid); });
  R('POST', '/api/positions', c => {
    need(c.user, 'nhanvien'); const bid = B(c), { body } = c, name = str(body.name, 'tên chức vụ', { max: 40 });
    if (q1('select 1 from positions where branch_id = ? and name = ? and id <> ?', bid, name, Number(body.id) || 0)) throw bad('Đã có chức vụ này');
    if (body.id) { run('update positions set name = ? where id = ? and branch_id = ?', name, int(body.id, 'chức vụ', { min: 1 }), bid); return { ok: true }; }
    return { id: Number(run('insert into positions (branch_id, name, sort) values (?, ?, ?)', bid, name, (q1('select max(sort) m from positions where branch_id = ?', bid).m || 0) + 1).lastInsertRowid) };
  });
  R('POST', '/api/positions/:id/move', c => {
    need(c.user, 'nhanvien'); const bid = B(c), list = q('select id from positions where branch_id = ? order by sort, id', bid).map(r => r.id), i = list.indexOf(int(c.params.id, 'chức vụ', { min: 1 })), j = i + (c.body.dir === 'up' ? -1 : 1);
    if (i < 0 || j < 0 || j >= list.length) return { ok: true };
    [list[i], list[j]] = [list[j], list[i]]; tx(() => list.forEach((id, k) => run('update positions set sort = ? where id = ?', k + 1, id))); return { ok: true };
  });
  R('POST', '/api/positions/:id/delete', c => {
    need(c.user, 'nhanvien'); const bid = B(c), id = int(c.params.id, 'chức vụ', { min: 1 });
    if (q1("select 1 from positions where id = ? and kind <> ''", id)) throw bad('Đây là chức vụ hệ thống (Leader, Trưởng ca), không xóa được');
    if (q1('select 1 from members where position_id = ?', id)) throw bad('Còn nhân viên đang giữ chức vụ này, hãy chuyển họ sang chức vụ khác trước');
    run('delete from positions where id = ? and branch_id = ?', id, bid); return { ok: true };
  });

  // ca làm (của chi nhánh), lịch làm
  R('GET', '/api/shifts', c => {
    if (c.user.role === 'admin') return q('select * from shifts where branch_id = ? and active = 1 order by start, id', B(c)).map(sh => can(c.user, 'ca') ? sh : { ...sh, pay: 0 });
    const brs = staffBranches(c.user.id); // nhân viên thấy ca của mọi chi nhánh mình làm
    return q(`select sh.*, b.name branch_name from shifts sh join branches b on b.id = sh.branch_id where sh.active = 1 and sh.branch_id in (${brs.map(b => b.id).join(',') || 0}) order by sh.start, sh.id`).map(s => ({ ...s, multi: brs.length > 1 }));
  });
  R('POST', '/api/shifts', c => {
    need(c.user, 'ca'); const bid = B(c), { body } = c;
    const name = str(body.name, 'tên ca', { max: 40 }), start = time(body.start, 'giờ bắt đầu'), end = time(body.end, 'giờ kết thúc'), pay = int(body.pay, 'tiền công');
    if (body.id) { run('update shifts set name = ?, start = ?, end = ?, pay = ? where id = ? and branch_id = ?', name, start, end, pay, int(body.id, 'ca', { min: 1 }), bid); return { ok: true }; }
    return { id: Number(run('insert into shifts (branch_id, name, start, end, pay) values (?, ?, ?, ?, ?)', bid, name, start, end, pay).lastInsertRowid) };
  });
  R('POST', '/api/shifts/:id/delete', c => { need(c.user, 'ca'); run('update shifts set active = 0 where id = ? and branch_id = ?', int(c.params.id, 'ca', { min: 1 }), B(c)); return { ok: true }; });
  R('GET', '/api/roster', c => {
    const from = date(c.query.from, 'từ ngày'), to = date(c.query.to, 'đến ngày');
    if (c.query.all) { need(c.user, 'xepca'); return q("select r.* from roster r join shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date between ? and ? and r.status = 'duyet'", B(c), from, to); }
    return q("select * from roster where user_id = ? and date between ? and ? and status = 'duyet'", c.user.id, from, to);
  });
  // Lịch cả chi nhánh trong một tuần (nhân viên nào cũng xem được chi nhánh mình làm).
  R('GET', '/api/roster/week', ({ user, query }) => {
    const from = date(query.from, 'từ ngày'), brs = staffBranches(user.id), bid = Number(query.branch) || brs.find(b => b.is_main)?.id || brs[0]?.id;
    if (!brs.some(b => b.id === bid)) throw bad('Bạn không thuộc chi nhánh này', 403);
    return { branch: { id: bid, name: branchName(bid) }, branches: brs.map(b => ({ id: b.id, name: b.name })),
      users: q("select u.id, u.name, coalesce(p.name, '') position from members m join users u on u.id = m.user_id left join positions p on p.id = m.position_id where m.branch_id = ? and u.role = 'nhanvien' and u.active = 1 and u.pending = 0 order by coalesce(p.sort, 999), u.name", bid),
      rows: q("select r.user_id, r.date, r.shift_id from roster r join shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date between ? and ? and r.status = 'duyet'", bid, from, addDays(from, 6)) };
  });
  R('POST', '/api/roster/set', c => {
    need(c.user, 'xepca'); const bid = B(c), { body } = c;
    const uid = int(body.user_id, 'nhân viên', { min: 1 }), d = date(body.date), ids = (Array.isArray(body.shift_ids) ? body.shift_ids : []).map(x => int(x, 'ca', { min: 1 }));
    needMember(uid, bid);
    if (d < dateStr(now())) throw bad('Ngày đã qua, lịch bị khóa', 409);
    const shifts = ids.map(id => { const s = shiftOf(id); if (!s || s.branch_id !== bid || !s.active) throw bad('Ca không thuộc chi nhánh này'); return s; });
    for (const s of shifts) { const x = conflict(uid, d, s); if (x) throw bad(`Trùng giờ với ${x.name} (${x.bname}) ${x.start}–${x.end}. Một người không làm 2 chi nhánh cùng lúc.`); }
    tx(() => {
      for (const r of q('select r.* from roster r join shifts sh on sh.id = r.shift_id where r.user_id = ? and r.date = ? and sh.branch_id = ?', uid, d, bid)) if (!ids.includes(r.shift_id)) run('delete from roster where id = ?', r.id);
      for (const sid of ids) run("insert into roster (user_id, date, shift_id, status) values (?, ?, ?, 'duyet') on conflict(user_id, date, shift_id) do update set status = 'duyet'", uid, d, sid);
    });
    return { ok: true };
  });
  R('POST', '/api/roster/copy-week', c => {
    need(c.user, 'xepca'); const bid = B(c), from = date(c.body.from), to = date(c.body.to); let n = 0, skipped = 0;
    tx(() => { for (const r of q("select r.* from roster r join shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date between ? and ? and r.status = 'duyet'", bid, from, addDays(from, 6))) {
      const d = addDays(r.date, Math.round((Date.parse(to) - Date.parse(from)) / 86400e3)), sh = shiftOf(r.shift_id);
      if (d < dateStr(now()) || conflict(r.user_id, d, sh)) { skipped++; continue; } // ngày đã qua bị khóa
      n += Number(run("insert or ignore into roster (user_id, date, shift_id, status) values (?, ?, ?, 'duyet')", r.user_id, d, r.shift_id).changes);
    } });
    return { copied: n, skipped };
  });

  // đăng ký ca (lịch rảnh) của nhân viên
  R('GET', '/api/avail', ({ user, query }) => {
    const week = weekParam(query.week), w = q1('select * from avail_week where user_id = ? and week = ?', user.id, week);
    return { week, open: availOpen(user.id, week), is_next: week === nextWeek(), opens_on: addDays(week, -3), closes_on: addDays(week, -1), submitted_at: w?.submitted_at || null, note: w?.note || '',
      items: q('select date, shift_id from avail where user_id = ? and date between ? and ?', user.id, week, addDays(week, 6)) };
  });
  R('POST', '/api/avail', ({ user, body }) => {
    const week = weekParam(body.week);
    if (!availOpen(user.id, week)) throw bad(week === nextWeek() && dateStr(now()) < addDays(week, -3) ? `Đăng ký ca mở vào thứ 6 (${addDays(week, -3).slice(8)}/${addDays(week, -3).slice(5, 7)}) hằng tuần.` : 'Đã hết hạn đăng ký ca tuần này. Hãy nhờ quản lý mở lại.');
    const mine = staffBranches(user.id).map(b => b.id), shifts = new Set(q('select id, branch_id from shifts where active = 1').filter(s => mine.includes(s.branch_id)).map(s => s.id)), valid = new Set(Array.from({ length: 7 }, (_, i) => addDays(week, i)));
    const items = (Array.isArray(body.items) ? body.items : []).map(i => ({ date: date(i.date), shift_id: int(i.shift_id, 'ca', { min: 1 }) })).filter(i => valid.has(i.date) && shifts.has(i.shift_id));
    tx(() => {
      run('delete from avail where user_id = ? and date between ? and ?', user.id, week, addDays(week, 6));
      for (const i of items) run('insert or ignore into avail values (?, ?, ?)', user.id, i.date, i.shift_id);
      run('insert or replace into avail_week values (?, ?, ?, ?)', user.id, week, now().toISOString(), str(body.note, 'ghi chú', { max: 200, req: false }));
    });
    return { ok: true, count: items.length };
  });
  R('GET', '/api/avail/all', c => {
    need(c.user, 'xepca'); const bid = B(c), week = weekParam(c.query.week), ids = q("select user_id from members where branch_id = ?", bid).map(r => r.user_id).join(',') || '0';
    return { week, weeks: q(`select user_id, submitted_at, note from avail_week where week = ? and user_id in (${ids})`, week),
      items: q(`select a.* from avail a join shifts sh on sh.id = a.shift_id where sh.branch_id = ? and a.date between ? and ?`, bid, week, addDays(week, 6)),
      unlocked: q(`select user_id from avail_unlock where week = ? and user_id in (${ids})`, week).map(r => r.user_id), open_now: week === nextWeek() && dateStr(now()) >= addDays(week, -3) && dateStr(now()) <= addDays(week, -1) };
  });
  R('POST', '/api/avail/unlock', c => {
    need(c.user, 'xepca'); const uid = int(c.body.user_id, 'nhân viên', { min: 1 }); needMember(uid, B(c));
    run('insert or ignore into avail_unlock values (?, ?)', uid, weekParam(c.body.week)); return { ok: true };
  });

  // xin xét duyệt: nhân viên chỉ gửi ứng lương hoặc chấm bù; quản lý chi nhánh duyệt ở mục Duyệt
  R('GET', '/api/requests', c => {
    const sql = `select r.*, u.name user_name, sh.name shift_name, b.name branch_name from requests r join users u on u.id = r.user_id join branches b on b.id = r.branch_id left join shifts sh on sh.id = r.shift_id`;
    if (c.query.all) { need(c.user, 'duyet'); return q(sql + ` where r.branch_id = ? ${c.query.status ? 'and r.status = ?' : ''} order by r.id desc limit 300`, B(c), ...(c.query.status ? [c.query.status] : [])); }
    return q(sql + ' where r.user_id = ? order by r.id desc limit 100', c.user.id);
  });
  R('POST', '/api/requests', ({ user, body }) => {
    const type = oneOf(body.type, ['bu_cong', 'ung_luong'], 'loại yêu cầu'), d = date(body.date), reason = str(body.reason, 'lý do', { max: 300, req: type !== 'ung_luong' });
    let f = { shift_id: null, time_in: null, time_out: null, amount: null }, branch = mainBranch(user.id);
    if (!branch) throw bad('Tài khoản chưa thuộc chi nhánh nào');
    if (type === 'bu_cong') {
      f.time_in = time(body.time_in, 'giờ vào'); f.time_out = time(body.time_out, 'giờ ra');
      if (d > dateStr(now())) throw bad('Chỉ chấm bù cho ngày hôm nay hoặc đã qua');
      if (body.shift_id) { const sh = shiftOf(int(body.shift_id, 'ca', { min: 1 })); if (!sh || !memberOf(user.id, sh.branch_id)) throw bad('Ca không hợp lệ'); f.shift_id = sh.id; branch = sh.branch_id; }
    } else f.amount = int(body.amount, 'số tiền ứng', { min: 1000 });
    return { id: Number(run('insert into requests (user_id, branch_id, type, date, shift_id, time_in, time_out, amount, reason, created_at) values (?,?,?,?,?,?,?,?,?,?)',
      user.id, branch, type, d, f.shift_id, f.time_in, f.time_out, f.amount, reason, now().toISOString()).lastInsertRowid) };
  });
  R('POST', '/api/requests/:id/cancel', ({ user, params }) => { run("delete from requests where id = ? and user_id = ? and status = 'cho'", int(params.id, 'yêu cầu', { min: 1 }), user.id); return { ok: true }; });
  R('POST', '/api/requests/:id/decide', c => {
    need(c.user, 'duyet'); const bid = B(c), { user, body } = c;
    const r = q1("select * from requests where id = ? and branch_id = ? and status = 'cho'", int(c.params.id, 'yêu cầu', { min: 1 }), bid); if (!r) throw bad('Yêu cầu không còn chờ duyệt', 404);
    if (body.approve) assertOpen(bid, r.date.slice(0, 7));
    tx(() => {
      if (body.approve && r.type === 'bu_cong') {
        const sh = shiftOf(r.shift_id), inAt = toUtc(r.date, r.time_in);
        let outAt = toUtc(r.date, r.time_out); if (outAt <= inAt) outAt = new Date(outAt.getTime() + 86400e3);
        const g = Number(S(bid).grace), ex = r.shift_id ? q1('select id from checkins where user_id = ? and date = ? and shift_id = ?', r.user_id, r.date, r.shift_id) : null;
        const late = lateMinutes(inAt.toISOString(), sh, r.date, g), early = earlyMinutes(outAt.toISOString(), sh, r.date, g);
        if (ex) run('update checkins set in_at = ?, out_at = ?, late_min = ?, early_min = ?, forgot = 0, manual = 1, note = ? where id = ?', inAt.toISOString(), outAt.toISOString(), late, early, 'Chấm bù: ' + r.reason, ex.id);
        else run('insert into checkins (user_id, branch_id, date, shift_id, in_at, out_at, late_min, early_min, manual, by_user_id, note) values (?,?,?,?,?,?,?,?,1,?,?)', r.user_id, bid, r.date, r.shift_id, inAt.toISOString(), outAt.toISOString(), late, early, user.id, 'Chấm bù: ' + r.reason);
      }
      run('update requests set status = ?, decided_by = ?, decided_at = ? where id = ?', body.approve ? 'duyet' : 'tu_choi', user.id, now().toISOString(), r.id);
    });
    return { ok: true };
  });
  const pendingCount = b => q1("select (select count(*) from users u join members m on m.user_id = u.id where u.pending = 1 and m.branch_id = ?) + (select count(*) from requests where status = 'cho' and branch_id = ?) n", b, b).n;
  R('GET', '/api/duyet', c => {
    need(c.user, 'duyet'); const bid = B(c);
    return { joins: q('select u.id, u.username, u.name, u.phone, u.created_at from users u join members m on m.user_id = u.id where u.pending = 1 and m.branch_id = ? order by u.id', bid),
      requests: q(`select r.*, u.name user_name, sh.name shift_name from requests r join users u on u.id = r.user_id left join shifts sh on sh.id = r.shift_id where r.status = 'cho' and r.branch_id = ? order by r.id`, bid) };
  });
  R('GET', '/api/pending', c => ({ n: can(c.user, 'duyet') && bidOf(c.user, c.req) ? pendingCount(bidOf(c.user, c.req)) : 0 }));

  // nhân viên của chi nhánh đang chọn
  const userRow = (u, all) => { // chi nhánh phụ không thấy ngân hàng, tên chi nhánh khác
    const profile = !!u.is_main || all;
    return { id: u.id, username: u.username, name: u.name, phone: u.phone, active: u.active, position_id: u.position_id, pay_type: u.pay_type, rate: u.rate, is_main: !!u.is_main, profile,
      bank_name: profile ? u.bank_name : '', bank_acc: profile ? u.bank_acc : '', bank_holder: profile ? u.bank_holder : '',
      branches: all ? staffBranches(u.id).map(b => ({ id: b.id, name: b.name, is_main: !!b.is_main })) : [] };
  };
  R('GET', '/api/users', c => { const lead = !can(c.user, 'xepca'); need(c.user, lead ? 'xemnv' : 'xepca'); const bid = B(c);
    return membersOf(bid).map(u => { const row = userRow(u, !c.user.branch_id); return lead ? { ...row, pay_type: '', rate: 0, profile: false, bank_name: '', bank_acc: '', bank_holder: '', branches: [] } : row; }); });
  R('POST', '/api/users', c => {
    need(c.user, 'nhanvien'); const bid = B(c), { body, user } = c, all = !user.branch_id;
    const pay = oneOf(body.pay_type, ['ca', 'gio', 'thang'], 'kiểu trả lương'), rate = int(body.rate ?? 0, 'mức lương'), pos = int(body.position_id, 'chức vụ', { min: 1 });
    if (!q1('select 1 from positions where id = ? and branch_id = ?', pos, bid)) throw bad('Chức vụ không thuộc chi nhánh này');
    const prof = () => ({ name: str(body.name, 'họ tên', { max: 80 }), phone: phoneOf(body.phone), bank: ['bank_name', 'bank_acc', 'bank_holder'].map(k => str(body[k], 'thông tin ngân hàng', { max: 60, req: false })) });
    if (body.id) {
      const id = int(body.id, 'nhân viên', { min: 1 }), m = needMember(id, bid);
      run('update members set position_id = ?, pay_type = ?, rate = ? where user_id = ? and branch_id = ?', pos, pay, rate, id, bid);
      if (m.is_main || all) {
        const p = prof(); if (p.bank[1] && !/^\d{4,25}$/.test(p.bank[1])) throw bad('Số tài khoản chỉ gồm chữ số');
        checkLoginIds('', p.phone, id);
        run('update users set name = ?, phone = ?, active = ?, bank_name = ?, bank_acc = ?, bank_holder = ? where id = ?', p.name, p.phone, body.active ? 1 : 0, ...p.bank, id);
        if (body.password) { const pw = String(body.password); if (pw.length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); run('update users set pass = ? where id = ?', hashPw(pw), id); run('delete from sessions where user_id = ?', id); }
        if (!body.active) run('delete from sessions where user_id = ?', id);
      }
      return { ok: true };
    }
    const p = prof(), username = usernameOf(body.username, p.phone);
    const pw = String(body.password ?? ''); if (pw.length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự');
    if (p.bank[1] && !/^\d{4,25}$/.test(p.bank[1])) throw bad('Số tài khoản chỉ gồm chữ số');
    checkLoginIds(username, p.phone);
    return tx(() => {
      const id = Number(run("insert into users (username, name, phone, role, pass, created_at, bank_name, bank_acc, bank_holder) values (?,?,?,'nhanvien',?,?,?,?,?)", username, p.name, p.phone, hashPw(pw), now().toISOString(), ...p.bank).lastInsertRowid);
      run('insert into members (user_id, branch_id, position_id, pay_type, rate, is_main) values (?,?,?,?,?,1)', id, bid, pos, pay, rate);
      return { id };
    });
  });
  // Chỉ tài khoản "tất cả chi nhánh" gán thêm chi nhánh làm việc hoặc đổi chi nhánh chính cho nhân viên.
  R('POST', '/api/users/:id/branches', ({ user, params, body }) => {
    if (user.branch_id) throw bad('Chỉ tài khoản quản lý tất cả chi nhánh mới gán chi nhánh cho nhân viên', 403);
    const uid = int(params.id, 'nhân viên', { min: 1 }), b = int(body.branch_id, 'chi nhánh', { min: 1 });
    if (!q1("select 1 from users where id = ? and role = 'nhanvien'", uid) || !q1('select 1 from branches where id = ? and active = 1', b)) throw bad('Không tìm thấy', 404);
    tx(() => {
      if (body.main) { if (!memberOf(uid, b)) throw bad('Hãy gán nhân viên vào chi nhánh này trước'); run('update members set is_main = case when branch_id = ? then 1 else 0 end where user_id = ?', b, uid); }
      else if (body.on === false) { const m = memberOf(uid, b); if (m?.is_main) throw bad('Không bỏ được chi nhánh chính. Hãy đổi chi nhánh chính trước.'); run('delete from members where user_id = ? and branch_id = ?', uid, b); }
      else if (!memberOf(uid, b)) run("insert into members (user_id, branch_id, position_id, pay_type, rate, is_main) values (?, ?, (select id from positions where branch_id = ? order by sort limit 1), 'ca', 0, 0)", uid, b, b);
    });
    return { ok: true };
  });
  R('POST', '/api/users/:id/join', c => {
    need(c.user, 'duyet'); const bid = B(c), id = int(c.params.id, 'nhân viên', { min: 1 });
    if (!q1('select 1 from users u join members m on m.user_id = u.id where u.id = ? and u.pending = 1 and m.branch_id = ?', id, bid)) throw bad('Không tìm thấy yêu cầu', 404);
    if (c.body.approve) {
      const pos = int(c.body.position_id, 'chức vụ', { min: 1 }); if (!q1('select 1 from positions where id = ? and branch_id = ?', pos, bid)) throw bad('Chức vụ không thuộc chi nhánh này');
      run('update members set position_id = ? where user_id = ? and branch_id = ?', pos, id, bid); run('update users set pending = 0 where id = ?', id);
    } else { run('delete from members where user_id = ?', id); run('delete from users where id = ? and pending = 1', id); }
    return { ok: true };
  });

  // bảng công
  R('GET', '/api/bangcong', c => {
    need(c.user, 'bangcong'); const bid = B(c), mo = month(c.query.month);
    const checkins = q(`select c.*, sh.name shift_name, sh.start shift_start, sh.end shift_end, bu.name by_name from checkins c left join shifts sh on sh.id = c.shift_id left join users bu on bu.id = c.by_user_id where c.branch_id = ? and c.date like ? order by c.date, c.in_at`, bid, mo + '%');
    const nowMs = now().getTime();
    for (const r of checkins) {
      if (!r.out_at && !r.forgot) {
        const sh = r.shift_start ? { start: r.shift_start, end: r.shift_end } : null;
        const { limit, outAt, note } = autoCloseInfo(r, sh);
        if (nowMs > limit) {
          r.out_at = outAt; r.forgot = 1; r.note = note;
          run('update checkins set out_at = ?, forgot = 1, note = ? where id = ?', outAt, note, r.id);
        }
      }
    }
    return {
      users: membersOf(bid, mo).map(u => ({ id: u.id, name: u.name, position: posName(u.position_id), pay_type: u.pay_type })),
      checkins,
      locked: isLocked(bid, mo),
    };
  });
  const writeCheckin = (body, bid) => {
    const uid = int(body.user_id, 'nhân viên', { min: 1 }), d = date(body.date), sid = body.shift_id ? int(body.shift_id, 'ca', { min: 1 }) : null;
    needMember(uid, bid); const sh = shiftOf(sid); if (sh && sh.branch_id !== bid) throw bad('Ca không thuộc chi nhánh này');
    const inAt = toUtc(d, time(body.time_in, 'giờ vào')); let outAt = null;
    if (body.time_out) { outAt = toUtc(d, time(body.time_out, 'giờ ra')); if (outAt <= inAt) outAt = new Date(outAt.getTime() + 86400e3); }
    const g = Number(S(bid).grace), late = lateMinutes(inAt.toISOString(), sh, d, g), early = outAt ? earlyMinutes(outAt.toISOString(), sh, d, g) : 0;
    assertOpen(bid, d.slice(0, 7));
    return [uid, d, sid, inAt.toISOString(), outAt?.toISOString() ?? null, late, early, str(body.note, 'ghi chú', { max: 200, req: false })];
  };
  R('POST', '/api/checkins', c => {
    need(c.user, 'bangcong'); const bid = B(c), [uid, d, sid, i, o, late, early, note] = writeCheckin(c.body, bid);
    return { id: Number(run('insert into checkins (user_id, branch_id, date, shift_id, in_at, out_at, late_min, early_min, manual, by_user_id, note) values (?,?,?,?,?,?,?,?,1,?,?)', uid, bid, d, sid, i, o, late, early, c.user.id, note).lastInsertRowid) };
  });
  R('POST', '/api/checkins/:id', c => {
    need(c.user, 'bangcong'); const bid = B(c), id = int(c.params.id, 'bản ghi', { min: 1 }), old = q1('select date from checkins where id = ? and branch_id = ?', id, bid); if (!old) throw bad('Không tìm thấy', 404);
    assertOpen(bid, old.date.slice(0, 7)); const [uid, d, sid, i, o, late, early, note] = writeCheckin(c.body, bid);
    run('update checkins set user_id = ?, date = ?, shift_id = ?, in_at = ?, out_at = ?, late_min = ?, early_min = ?, forgot = 0, manual = 1, by_user_id = ?, note = ? where id = ?', uid, d, sid, i, o, late, early, c.user.id, note, id);
    return { ok: true };
  });
  R('POST', '/api/checkins/:id/delete', c => {
    need(c.user, 'bangcong'); const bid = B(c), id = int(c.params.id, 'bản ghi', { min: 1 }), old = q1('select date from checkins where id = ? and branch_id = ?', id, bid);
    if (old) { assertOpen(bid, old.date.slice(0, 7)); run('delete from checkins where id = ?', id); } return { ok: true };
  });

  // lương, phiếu lương
  R('GET', '/api/luong', c => {
    need(c.user, 'luong'); const bid = B(c), mo = month(c.query.month);
    const list = membersOf(bid, mo).map(u => { const full = !!u.is_main, s = slip(u, mo, { bid, full }); return { user_id: u.id, name: u.name, position: posName(u.position_id), is_main: full, sec: s.sections.find(x => x.branch_id === bid) || null, slip: s }; });
    const mains = list.filter(p => p.is_main), td = dateStr(now()), sent = mains.filter(p => p.slip.sent_at).length;
    return { locked: isLocked(bid, mo), list, confirm: { total: mains.length, sent, deadline: deadlineDate(mo), release: releaseDate(mo), overdue: sent < mains.length && td > deadlineDate(mo) } };
  });
  R('GET', '/api/luong/me', ({ user, query }) => slip(user, month(query.month)));
  R('GET', '/api/luong/days', ({ user, query }) => {
    const mo = month(query.month), cks = q(`select c.date, c.branch_id, c.in_at, c.out_at, c.late_min, c.forgot, c.id, c.shift_id, sh.name shift_name, sh.pay shift_pay, m.pay_type, m.rate from checkins c left join shifts sh on sh.id = c.shift_id left join members m on m.user_id = c.user_id and m.branch_id = c.branch_id where c.user_id = ? and c.date between ? and ? and (c.out_at is not null or c.forgot = 0) order by c.date, c.in_at`, user.id, mo + '-01', mo + '-31'), p = slip(user, mo);
    const cf = {}; for (const b of new Set(cks.map(c => c.branch_id))) { const s = S(b); cf[b] = { std: Number(s.std_days) || 26, fine: Number(s.late_fine) || 0, name: branchName(b) }; }
    const roster = q(`select r.date, r.shift_id, sh.name shift_name, sh.start, sh."end" from roster r join shifts sh on sh.id = r.shift_id where r.user_id = ? and r.status = 'duyet' and r.date between ? and ? order by r.date, sh.start`, user.id, mo + '-01', mo + '-31');
    return { month: mo, rows: dayRows(cks.filter(c => c.out_at), b => cf[b]), days: lichThang(cks, roster, b => cf[b], dateStr(now())).days, adjustments: p.sections.flatMap(s => s.adjustments || []), sections: p.sections.map(s => ({ branch_name: s.branch_name, base: s.base, late_fine: s.late_fine, plus: s.plus, minus: s.minus, subtotal: s.subtotal })), total: p.total, advance: p.advance, paid: p.paid, due: p.due, locked: p.locked };
  });
// Lịch tháng của một nhân viên tại chi nhánh đang chọn: trạng thái, giờ, tiền từng ngày (quản lý có quyền lương).
  R('GET', '/api/luong/lich', c => {
    need(c.user, 'luong'); const bid = B(c), mo = month(c.query.month), uid = int(c.query.user_id, 'nhân viên', { min: 1 }), m = needMember(uid, bid);
    const cks = q(`select c.date, c.branch_id, c.in_at, c.out_at, c.late_min, c.forgot, c.id, c.shift_id, c.note, sh.name shift_name, sh.pay shift_pay, ? pay_type, ? rate from checkins c left join shifts sh on sh.id = c.shift_id where c.user_id = ? and c.branch_id = ? and c.date between ? and ? and (c.out_at is not null or c.forgot = 0) order by c.date, c.in_at`, m.pay_type, m.rate, uid, bid, mo + '-01', mo + '-31');
    const roster = q(`select r.date, r.shift_id, sh.start, sh."end", sh.name shift_name from roster r join shifts sh on sh.id = r.shift_id where r.user_id = ? and sh.branch_id = ? and r.status = 'duyet' and r.date between ? and ? order by r.date, sh.start`, uid, bid, mo + '-01', mo + '-31');
    const s = S(bid), cf = { std: Number(s.std_days) || 26, fine: Number(s.late_fine) || 0, name: branchName(bid) };
    const adj = q('select id, kind, amount, note from adjustments where user_id = ? and branch_id = ? and month = ? order by id', uid, bid, mo);
    return { month: mo, user_id: uid, pay_type: m.pay_type, locked: !!(isLocked(bid, mo)), adjustments: adj, ...lichThang(cks, roster, () => cf, dateStr(now())) };
  });
  R('POST', '/api/luong/adjust', c => {
    need(c.user, 'luong'); const bid = B(c), mo = month(c.body.month), uid = int(c.body.user_id, 'nhân viên', { min: 1 }); needMember(uid, bid); assertOpen(bid, mo);
    return { id: Number(run('insert into adjustments (user_id, branch_id, month, kind, amount, note) values (?,?,?,?,?,?)', uid, bid, mo, oneOf(c.body.kind, ['thuong', 'phucap', 'tru'], 'loại'), int(c.body.amount, 'số tiền', { min: 1 }), str(c.body.note, 'ghi chú', { max: 100, req: false })).lastInsertRowid) };
  });
  R('POST', '/api/luong/adjust/:id/delete', c => {
    need(c.user, 'luong'); const bid = B(c), id = int(c.params.id, 'mã', { min: 1 }), a = q1('select month from adjustments where id = ? and branch_id = ?', id, bid);
    if (a) { assertOpen(bid, a.month); run('delete from adjustments where id = ?', id); } return { ok: true };
  });
  R('POST', '/api/luong/pay', c => {
    need(c.user, 'luong'); const bid = B(c), uid = int(c.body.user_id, 'nhân viên', { min: 1 });
    if (mainBranch(uid) !== bid) throw bad('Chỉ quản lý chi nhánh chính của nhân viên mới ghi nhận trả lương', 403);
    return { id: Number(run('insert into payments (user_id, month, amount, paid_at) values (?,?,?,?)', uid, month(c.body.month), int(c.body.amount, 'số tiền', { min: 1 }), now().toISOString()).lastInsertRowid) };
  });
  R('POST', '/api/luong/pay/:id/delete', c => {
    need(c.user, 'luong'); const p = q1('select * from payments where id = ?', int(c.params.id, 'mã', { min: 1 }));
    if (p && mainBranch(p.user_id) !== B(c)) throw bad('Chỉ quản lý chi nhánh chính của nhân viên mới sửa thanh toán', 403);
    if (p) run('delete from payments where id = ?', p.id); return { ok: true };
  });
  R('POST', '/api/luong/lock', c => { need(c.user, 'luong'); const mo = month(c.body.month); if (mo > dateStr(now()).slice(0, 7)) throw bad('Chưa chốt được tháng chưa tới'); lockBranch(B(c), mo); return { ok: true }; });
  R('POST', '/api/luong/unlock', c => {
    need(c.user, 'luong'); const bid = B(c), mo = month(c.body.month);
    tx(() => { run('delete from payslips where branch_id = ? and month = ?', bid, mo); run("insert or replace into locks values (?, ?, 'unlocked')", bid, mo);
      run('delete from payslip_sent where month = ? and user_id in (select user_id from members where branch_id = ?)', mo, bid); }); // phải gửi lại phiếu sau khi chốt lại
    return { ok: true };
  });
  R('POST', '/api/luong/send', c => {
    need(c.user, 'luong'); const bid = B(c), mo = month(c.body.month); if (!isLocked(bid, mo)) throw bad('Hãy chốt tháng này trước khi gửi phiếu lương');
    const only = c.body.user_id ? int(c.body.user_id, 'nhân viên', { min: 1 }) : null; let sent = 0, skipped = 0;
    for (const u of membersOf(bid, mo)) {
      if (!u.is_main || (only && u.id !== only)) continue;
      if (!slip(u, mo).locked) { skipped++; continue; } // còn chi nhánh khác chưa chốt
      run('insert or replace into payslip_sent values (?, ?, ?)', u.id, mo, now().toISOString()); sent++;
    }
    return { sent, skipped };
  });
  R('GET', '/api/luong/qr', c => {
    need(c.user, 'luong'); const s = S(B(c));
    if (!s.bank_bin || !s.bank_acc) throw bad('Chưa nhập tài khoản ngân hàng của chi nhánh trong Cài đặt');
    return { text: vietQr({ bin: s.bank_bin, acc: s.bank_acc, amount: int(c.query.amount ?? 0, 'số tiền'), note: str(c.query.note, 'nội dung', { max: 60, req: false }) }), bank_name: s.bank_name, acc: s.bank_acc };
  });
  // góp ý cho Tổng: nhân viên gửi, chỉ admin quản lý chuỗi (không gắn chi nhánh nào) mới xem
  const chainOnly = u => { if (u.role !== 'admin' || u.branch_id) throw bad('Bạn không có quyền xem góp ý', 403); };
  // lịch sử góp ý của chính nhân viên: chỉ thấy nội dung mình gửi và đã đọc hay chưa
  // lịch sử góp ý của chính nhân viên: chỉ thấy nội dung mình gửi và đã đọc hay chưa
  R('GET', '/api/feedback/mine', ({ user }) => { if (user.role !== 'nhanvien') throw bad('Chỉ nhân viên gửi góp ý', 403);
    return q("select f.id, f.content, f.created_at, f.status <> 'moi' as read, b.name branch_name from feedback f join branches b on b.id = f.branch_id where f.user_id = ? order by f.id desc", user.id).map(r => ({ ...r, read: !!r.read })); });
  R('GET', '/api/feedback/options', ({ user }) => { if (user.role !== 'nhanvien') throw bad('Chỉ nhân viên gửi góp ý', 403); return staffBranches(user.id).map(b => ({ id: b.id, name: b.name })); });
  R('POST', '/api/feedback', ({ user, body }) => {
    if (user.role !== 'nhanvien') throw bad('Chỉ nhân viên gửi góp ý', 403);
    const bid = int(body.branch_id, 'chi nhánh', { min: 1 }); needMember(user.id, bid);
    return { id: Number(run('insert into feedback (user_id, branch_id, content, created_at) values (?,?,?,?)', user.id, bid, str(body.content, 'nội dung góp ý', { max: 100000 }), now().toISOString()).lastInsertRowid) };
  });
  R('GET', '/api/feedback', ({ user }) => { chainOnly(user);
    return q('select f.id, f.content, f.created_at, f.status, u.name, u.phone, b.name branch_name from feedback f join users u on u.id = f.user_id join branches b on b.id = f.branch_id order by f.id desc'); });
  R('POST', '/api/feedback/:id/status', ({ user, params, body }) => { chainOnly(user);
    run('update feedback set status = ? where id = ?', oneOf(body.status, ['moi', 'daxem', 'daxuly'], 'trạng thái'), int(params.id, 'góp ý', { min: 1 })); return { ok: true }; });

  // nhân viên xem phiếu lương quản lý đã gửi
  R('GET', '/api/payslips', ({ user }) => q('select month, sent_at from payslip_sent where user_id = ? order by month desc', user.id).filter(r => released(r.month)).map(r => { const p = slip(user, r.month); return { month: r.month, sent_at: r.sent_at, total: p.total, advance: p.advance, paid: p.paid, due: p.due }; }));
  R('GET', '/api/payslips/:month', ({ user, params }) => {
    const mo = month(params.month); if (!q1('select 1 from payslip_sent where user_id = ? and month = ?', user.id, mo)) throw bad('Phiếu lương này chưa được gửi', 404);
    if (!released(mo)) throw bad('Phiếu lương sẽ hiện từ ngày 4 hàng tháng', 404);
    return slip(user, mo);
  });

  // tổng quan chi nhánh
  R('GET', '/api/dashboard', c => {
    need(c.user, 'dashboard'); const bid = B(c), { query } = c;
    const days = oneOf(String(query.days || 7), ['7', '30', '90'], 'khoảng ngày') * 1, t = now(), today = dateStr(t), mo = today.slice(0, 7);
    const rawWorking = q(`select c.id, c.user_id, c.date, c.shift_id, c.in_at, c.late_min, c.suspect, c.note, u.name, sh.name shift_name, sh.start sh_start, sh.end sh_end from checkins c join users u on u.id = c.user_id left join shifts sh on sh.id = c.shift_id where c.out_at is null and c.forgot = 0 and c.branch_id = ? order by c.in_at`, bid);
    const working = [];
    for (const k of rawWorking) {
      const sh = k.sh_start ? { start: k.sh_start, end: k.sh_end } : null;
      const { limit, outAt, note } = autoCloseInfo(k, sh);
      if (t.getTime() > limit) run('update checkins set out_at = ?, forgot = 1, note = ? where id = ?', outAt, note, k.id);
      else working.push({ id: k.id, user_id: k.user_id, shift_id: k.shift_id, in_at: k.in_at, late_min: k.late_min, suspect: k.suspect, name: k.name, shift_name: k.shift_name });
    }
    const from = addDays(today, -(days - 1)), rows = q('select date, in_at, out_at, late_min, user_id from checkins where branch_id = ? and date between ? and ? and out_at is not null', bid, from, today);
    const perDay = []; for (let i = 0; i < days; i++) { const d = addDays(from, i), r = rows.filter(x => x.date === d); perDay.push({ date: d, hours: Math.round(r.reduce((x, k) => x + (new Date(k.out_at) - new Date(k.in_at)) / 3600e3, 0) * 10) / 10, people: new Set(r.map(k => k.user_id)).size }); }
    const monthRows = q('select c.*, u.name from checkins c join users u on u.id = c.user_id where c.branch_id = ? and c.date like ? and c.out_at is not null', bid, mo + '%');
    const top = {}; for (const k of monthRows) top[k.name] = (top[k.name] || 0) + (new Date(k.out_at) - new Date(k.in_at)) / 3600e3;
    const staff = membersOf(bid).filter(u => u.active), nw = nextWeek(), ids = staff.map(u => u.id).join(',') || '0';
    return {
      staff: staff.length, working, rostered_today: q1("select count(distinct r.user_id) n from roster r join shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date = ? and r.status = 'duyet'", bid, today).n,
      checked_today: q1('select count(distinct user_id) n from checkins where branch_id = ? and date = ?', bid, today).n, late_today: q1('select count(*) n from checkins where branch_id = ? and date = ? and late_min > 0', bid, today).n,
      pending: pendingCount(bid), cost: can(c.user, 'luong') ? staff.reduce((x, u) => x + (sectionOf(u, bid, mo)?.subtotal || 0), 0) : null, month: mo,
      avail: { week: nw, submitted: q1(`select count(*) n from avail_week where week = ? and user_id in (${ids})`, nw).n, total: staff.length },
      per_day: perDay, on_time: { on: monthRows.filter(k => !k.late_min).length, late: monthRows.filter(k => k.late_min).length },
      top: Object.entries(top).map(([name, hours]) => ({ name, hours: Math.round(hours * 10) / 10 })).sort((a, b) => b.hours - a.hours).slice(0, 6),
    };
  });

  // cài đặt của chi nhánh đang chọn
  R('GET', '/api/settings', c => { need(c.user, 'ca'); const bid = B(c); return { ...S(bid), branch_id: bid, branch_name: branchName(bid) }; });
  R('POST', '/api/settings', c => {
    need(c.user, 'ca'); const bid = B(c), { body } = c;
    tx(() => {
      for (const k of Object.keys(BRANCH_SETTINGS).filter(k => k !== 'join_code')) if (k in body) {
        let v = String(body[k] ?? '').trim();
        if (['radius', 'early_limit', 'grace', 'late_fine', 'std_days'].includes(k)) v = String(int(v || 0, k));
        if ((k === 'site_lat' || k === 'site_lng') && v !== '' && !Number.isFinite(Number(v))) throw bad('Tọa độ không hợp lệ');
        if ((k === 'bank_bin' || k === 'bank_acc') && v && !/^\d{4,25}$/.test(v)) throw bad('Mã ngân hàng và số tài khoản chỉ gồm chữ số');
        setSetting(bid, k, v.slice(0, 100));
      }
      if (body.new_join_code) setSetting(bid, 'join_code', crypto.randomBytes(3).toString('hex').toUpperCase());
    });
    return { ok: true };
  });
  R('GET', '/api/qr.svg', ({ query }, res) => {
    res.setHeader('Content-Type', 'image/svg+xml'); res.setHeader('Cache-Control', 'private, max-age=3600');
    return { raw: renderSVG(str(query.text, 'nội dung', { max: 600 }), { ecc: 'M', border: 2, pixelSize: 4 }) };
  });

  // ---------- đánh giá nhân sự hằng ngày (theo bảng đánh giá của quán: 7 tiêu chí có tỷ trọng, thang 0/25/50/75/100) ----------
  const SCORES = [0, 25, 50, 75, 100];
  const criteriaOf = b => q('select id, name, weight from eval_criteria where branch_id = ? and active = 1 order by sort, id', b);
  const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
  const evalTotal = list => Math.round(list.reduce((x, c) => x + c.weight * c.score, 0)) / 100; // tổng điểm ngày = Σ tỷ trọng × điểm, tính ở máy chủ
  const evalRow = e => ({ id: e.id, date: e.date, branch_id: e.branch_id, branch_name: e.branch_name, position: e.position, total: e.total, scores: JSON.parse(e.scores) });
  const avgOf = (rows, f) => rows.length ? Math.round(rows.reduce((x, r) => x + f(r), 0) / rows.length * 100) / 100 : null;
  function summarize(rows) { // rows: evals của MỘT người. ĐTB = trung bình điểm ngày; mỗi tiêu chí = trung bình điểm của tiêu chí đó (gom theo tên)
    const by = {}; for (const r of rows) for (const s of r.scores) (by[s.name] ||= []).push(s.score);
    return { count: rows.length, avg: avgOf(rows, r => r.total), criteria: Object.entries(by).map(([name, v]) => ({ name, avg: Math.round(v.reduce((x, n) => x + n, 0) / v.length * 100) / 100 })) };
  }
  R('GET', '/api/eval/criteria', c => { need(c.user, 'danhgia'); return criteriaOf(B(c)); });
  const notLeader = u => { if (isLeaderAdmin(u)) throw bad('Leader không có quyền này', 403); };
  R('POST', '/api/eval/criteria', c => {
    notLeader(c.user); need(c.user, 'danhgia'); const bid = B(c), list = (Array.isArray(c.body.criteria) ? c.body.criteria : []).map(x => ({ id: Number(x.id) || 0, name: str(x.name, 'tên tiêu chí', { max: 80 }), weight: int(x.weight, 'tỷ trọng', { max: 100 }) }));
    if (!list.length) throw bad('Cần ít nhất một tiêu chí');
    if (list.reduce((x, k) => x + k.weight, 0) !== 100) throw bad('Tổng tỷ trọng các tiêu chí phải đúng 100%');
    tx(() => {
      const keep = new Set(list.map(k => k.id).filter(Boolean));
      for (const old of criteriaOf(bid)) if (!keep.has(old.id)) run('update eval_criteria set active = 0 where id = ?', old.id); // tiêu chí bị xóa vẫn giữ trong các đánh giá cũ
      list.forEach((k, i) => { if (k.id && q1('select 1 from eval_criteria where id = ? and branch_id = ?', k.id, bid)) run('update eval_criteria set name = ?, weight = ?, sort = ?, active = 1 where id = ?', k.name, k.weight, i + 1, k.id); else run('insert into eval_criteria (branch_id, name, weight, sort) values (?, ?, ?, ?)', bid, k.name, k.weight, i + 1); });
    });
    return { ok: true };
  });
  // Danh sách chấm trong một ngày: nhân viên có ca hoặc đã chấm công hôm đó (kèm đánh giá đã lưu), và những người còn lại để thêm tay.
  R('GET', '/api/eval/day', c => {
    const bid = scope(c, 'danhgia'), d = date(c.query.date), mem = membersOf(bid);
    const worked = new Set([...q('select user_id from checkins where branch_id = ? and date = ?', bid, d), ...q("select r.user_id from roster r join shifts sh on sh.id = r.shift_id where sh.branch_id = ? and r.date = ? and r.status = 'duyet'", bid, d)].map(r => r.user_id));
    if (isLeaderAdmin(c.user) && c.user.link_user && memberOf(c.user.link_user, bid)) worked.add(c.user.link_user); // Leader luôn thấy chính mình
    const ev = new Map(q('select * from evals where branch_id = ? and date = ?', bid, d).map(e => [e.user_id, e]));
    const row = u => { const e = ev.get(u.id), sc = e ? JSON.parse(e.scores) : null; return { user_id: u.id, name: u.name, position: e?.position ?? posName(u.position_id), eval: e ? { total: e.total, scores: Object.fromEntries(sc.map(s => [s.id, s.score])) } : null }; };
    return { criteria: criteriaOf(bid), rows: mem.filter(u => worked.has(u.id) || ev.has(u.id)).map(row), others: mem.filter(u => u.active && !worked.has(u.id) && !ev.has(u.id)).map(u => ({ user_id: u.id, name: u.name, position: posName(u.position_id) })) };
  });
  R('POST', '/api/eval/save', c => {
    const bid = scope(c, 'danhgia'), d = date(c.body.date), items = Array.isArray(c.body.items) ? c.body.items : [], crit = criteriaOf(bid);
    if (d > dateStr(now())) throw bad('Chưa chấm được cho ngày chưa tới');
    if (!crit.length || crit.reduce((x, k) => x + k.weight, 0) !== 100) throw bad('Tiêu chí đánh giá của chi nhánh chưa đủ 100%. Hãy chỉnh trong Cài đặt.');
    let saved = 0;
    tx(() => { for (const it of items) {
      const uid = int(it.user_id, 'nhân viên', { min: 1 }), m = needMember(uid, bid);
      if (it.remove) { run('delete from evals where user_id = ? and branch_id = ? and date = ?', uid, bid, d); continue; }
      const sc = crit.map(k => { const v = Number(it.scores?.[k.id]); if (!SCORES.includes(v)) throw bad(`Điểm "${k.name}" phải là 0, 25, 50, 75 hoặc 100`); return { id: k.id, name: k.name, weight: k.weight, score: v }; });
      run('insert or replace into evals (user_id, branch_id, date, position, scores, total, created_by, created_at) values (?,?,?,?,?,?,?,?)', uid, bid, d, str(it.position, 'vị trí', { max: 40, req: false }) || posName(m.position_id), JSON.stringify(sc), evalTotal(sc), c.user.id, now().toISOString()); saved++;
    } });
    return { saved };
  });
  R('GET', '/api/eval/summary', c => {
    const bid = scope(c, 'danhgia'), from = date(c.query.from, 'từ ngày'), to = date(c.query.to, 'đến ngày');
    const rows = q('select e.*, u.name from evals e join users u on u.id = e.user_id where e.branch_id = ? and e.date between ? and ? order by e.date', bid, from, to).map(e => ({ ...evalRow(e), user_id: e.user_id, name: e.name }));
    const users = [...new Set(rows.map(r => r.user_id))];
    const list = users.map(id => { const mine = rows.filter(r => r.user_id === id); return { user_id: id, name: mine[0].name, position: mine.at(-1).position, ...summarize(mine) }; }).sort((a, b) => b.avg - a.avg);
    return { criteria: criteriaOf(bid).map(k => ({ name: k.name, weight: k.weight })), list, days: new Set(rows.map(r => r.date)).size };
  });
  R('GET', '/api/eval/list', c => {
    const bid = scope(c, 'danhgia'), uid = int(c.query.user_id, 'nhân viên', { min: 1 }); needMember(uid, bid);
    return q('select e.*, b.name branch_name from evals e join branches b on b.id = e.branch_id where e.user_id = ? and e.branch_id = ? and e.date between ? and ? order by e.date desc', uid, bid, date(c.query.from, 'từ ngày'), date(c.query.to, 'đến ngày')).map(evalRow);
  });
  // Nhập đánh giá cũ (từ file Excel của quán): ghép theo tên nhân viên, không tự đoán; tên chưa khớp được báo lại.
  R('POST', '/api/eval/import', c => {
    notLeader(c.user); need(c.user, 'danhgia'); const bid = B(c), rows = Array.isArray(c.body.rows) ? c.body.rows : [], crit = criteriaOf(bid);
    if (rows.length > 500) throw bad('Mỗi lần nhập tối đa 500 dòng');
    if (!crit.length || crit.reduce((x, k) => x + k.weight, 0) !== 100) throw bad('Tiêu chí đánh giá của chi nhánh chưa đủ 100%. Hãy chỉnh trong Cài đặt.');
    const byName = new Map(); for (const u of membersOf(bid)) (byName.get(norm(u.name)) || byName.set(norm(u.name), []).get(norm(u.name))).push(u);
    const unmatched = new Set(), ambiguous = new Set(); let imported = 0, updated = 0, invalid = 0; const today = dateStr(now());
    tx(() => { for (const r of rows) {
      const u = byName.get(norm(r.name)); if (!u) { unmatched.add(String(r.name ?? '').trim()); continue; } if (u.length > 1) { ambiguous.add(u[0].name); continue; }
      const d = String(r.date ?? ''), s = Array.isArray(r.scores) ? r.scores.map(Number) : [];
      if (!DATE.test(d) || d > today || s.length !== crit.length || s.some(v => !SCORES.includes(v))) { invalid++; continue; }
      const sc = crit.map((k, i) => ({ id: k.id, name: k.name, weight: k.weight, score: s[i] })), had = q1('select 1 from evals where user_id = ? and branch_id = ? and date = ?', u[0].id, bid, d);
      run('insert or replace into evals (user_id, branch_id, date, position, scores, total, created_by, created_at) values (?,?,?,?,?,?,?,?)', u[0].id, bid, d, String(r.position ?? '').trim().slice(0, 40) || posName(u[0].position_id), JSON.stringify(sc), evalTotal(sc), c.user.id, now().toISOString());
      had ? updated++ : imported++;
    } });
    return { imported, updated, invalid, unmatched: [...unmatched], ambiguous: [...ambiguous] };
  });
  // nhân viên xem đánh giá của chính mình (mọi chi nhánh mình làm), không thấy người khác
  R('GET', '/api/my-eval', ({ user, query }) => {
    const days = oneOf(String(query.days || 30), ['30', '90', '365'], 'khoảng ngày') * 1, from = addDays(dateStr(now()), -days);
    const rows = q('select e.*, b.name branch_name from evals e join branches b on b.id = e.branch_id where e.user_id = ? and e.date >= ? order by e.date desc', user.id, from).map(evalRow);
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
  const cfbSelect = 'select f.*, u.name author from cust_feedback f left join users u on u.id = f.created_by';
  const cfbOut = (f, uid = null) => ({ id: f.id, date: f.date, kind: f.kind, category: f.category, content: f.content, solution: f.solution, thanked: !!f.thanked, author: f.author || '', mine: uid !== null && f.created_by === uid });
  const staffWindow = () => addDays(dateStr(now()), -(CF_WINDOW - 1));
  const staffOnly = u => { if (u.role !== 'nhanvien') throw bad('Chỉ nhân viên dùng mục này', 403); };
  R('GET', '/api/cfb/options', ({ user }) => { staffOnly(user); return { branches: staffBranches(user.id).map(b => ({ id: b.id, name: b.name })), kinds: CF_KINDS, cats: CF_CATS, days: CF_WINDOW }; });
  R('GET', '/api/cfb', ({ user, query }) => { staffOnly(user); const bid = int(query.branch_id, 'chi nhánh', { min: 1 }); needMember(user.id, bid);
    return q(cfbSelect + ' where f.branch_id = ? and f.date >= ? order by f.date desc, f.id desc', bid, staffWindow()).map(f => cfbOut(f, user.id)); });
  R('POST', '/api/cfb', ({ user, body }) => { staffOnly(user);
    const bid = int(body.branch_id, 'chi nhánh', { min: 1 }); needMember(user.id, bid);
    const f = cfbIn(body), t = dateStr(now()); if (f.date > t || f.date < staffWindow()) throw bad(`Ngày feedback phải trong ${CF_WINDOW} ngày gần nhất và không là ngày chưa tới`);
    return { id: Number(run('insert into cust_feedback (branch_id, date, kind, category, content, solution, thanked, created_by, created_at) values (?,?,?,?,?,?,?,?,?)', bid, f.date, f.kind, f.category, f.content, f.solution, f.thanked, user.id, now().toISOString()).lastInsertRowid) };
  });
  // Người nhập sửa được cả dòng; nhân viên khác cùng chi nhánh chỉ điền phương án và tick đã cảm ơn.
  R('POST', '/api/cfb/:id/update', ({ user, params, body }) => { staffOnly(user);
    const row = q1('select * from cust_feedback where id = ?', int(params.id, 'feedback', { min: 1 })); if (!row) throw bad('Không tìm thấy feedback', 404);
    needMember(user.id, row.branch_id); if (row.date < staffWindow()) throw bad(`Feedback quá ${CF_WINDOW} ngày, chỉ quản lý sửa được`, 403);
    if (row.created_by === user.id) { const f = cfbIn(body, row.date); run('update cust_feedback set kind = ?, category = ?, content = ?, solution = ?, thanked = ? where id = ?', f.kind, f.category, f.content, f.solution, f.thanked, row.id); }
    else run('update cust_feedback set solution = ?, thanked = ? where id = ?', str(body.solution, 'phương án', { max: 1000, req: false }), body.thanked ? 1 : 0, row.id);
    return { ok: true };
  });
  R('POST', '/api/cfb/:id/delete', ({ user, params }) => { staffOnly(user);
    const row = q1('select * from cust_feedback where id = ?', int(params.id, 'feedback', { min: 1 })); if (!row) throw bad('Không tìm thấy feedback', 404);
    if (row.created_by !== user.id) throw bad('Chỉ người nhập mới xóa được', 403); if (row.date < staffWindow()) throw bad(`Feedback quá ${CF_WINDOW} ngày, chỉ quản lý xóa được`, 403);
    run('delete from cust_feedback where id = ?', row.id); return { ok: true };
  });
  // quản lý
  R('GET', '/api/cfb-admin', c => { need(c.user, 'feedback'); const bid = B(c), from = date(c.query.from, 'từ ngày'), to = date(c.query.to, 'đến ngày');
    return { kinds: CF_KINDS, cats: CF_CATS, list: q(cfbSelect + ' where f.branch_id = ? and f.date between ? and ? order by f.date desc, f.id desc', bid, from, to).map(f => cfbOut(f)) }; });
  R('POST', '/api/cfb-admin/save', c => { need(c.user, 'feedback'); const bid = B(c), f = cfbIn(c.body), id = Number(c.body.id) || 0;
    if (f.date > dateStr(now())) throw bad('Chưa ghi được cho ngày chưa tới');
    if (id) { if (!q1('select 1 from cust_feedback where id = ? and branch_id = ?', id, bid)) throw bad('Không tìm thấy feedback', 404);
      run('update cust_feedback set date = ?, kind = ?, category = ?, content = ?, solution = ?, thanked = ? where id = ?', f.date, f.kind, f.category, f.content, f.solution, f.thanked, id); return { id }; }
    return { id: Number(run('insert into cust_feedback (branch_id, date, kind, category, content, solution, thanked, created_by, created_at) values (?,?,?,?,?,?,?,?,?)', bid, f.date, f.kind, f.category, f.content, f.solution, f.thanked, c.user.id, now().toISOString()).lastInsertRowid) };
  });
  R('POST', '/api/cfb-admin/:id/delete', c => { need(c.user, 'feedback'); run('delete from cust_feedback where id = ? and branch_id = ?', int(c.params.id, 'feedback', { min: 1 }), B(c)); return { ok: true }; });
  // Nhập feedback cũ từ sheet "Feedback daily": dòng đã có (cùng ngày + nội dung) thì bỏ qua, nhập lại không bị nhân đôi.
  R('POST', '/api/cfb-admin/import', c => { need(c.user, 'feedback'); const bid = B(c), rows = Array.isArray(c.body.rows) ? c.body.rows : [], today = dateStr(now());
    if (rows.length > 500) throw bad('Mỗi lần nhập tối đa 500 dòng');
    let imported = 0, duplicate = 0, invalid = 0;
    tx(() => { for (const r of rows) {
      let f; try { f = cfbIn(r); } catch { invalid++; continue; } if (f.date > today) { invalid++; continue; }
      if (q1('select 1 from cust_feedback where branch_id = ? and date = ? and content = ?', bid, f.date, f.content)) { duplicate++; continue; }
      run('insert into cust_feedback (branch_id, date, kind, category, content, solution, thanked, created_by, created_at) values (?,?,?,?,?,?,?,?,?)', bid, f.date, f.kind, f.category, f.content, f.solution, f.thanked, c.user.id, now().toISOString()); imported++;
    } });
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
  R('GET', '/api/bookings', async ({ user }) => {
    staffOnly(user); const ids = staffBranches(user.id).map(b => b.id), lead = new Set(leadBranches(user.id).map(b => b.id)), from = dateStr(now());
    if (!ids.length) return { list: [] };
    const d = await khCall(`/internal/bookings?branches=${ids.join(',')}&from=${from}&to=${addDays(from, 7)}`);
    return { list: d.list.map(b => ({ ...b, phone: lead.has(b.branch_id) ? b.phone : '', lead: lead.has(b.branch_id) })) };
  });
  R('POST', '/api/bookings/:id/status', async ({ user, params, body }) => {
    staffOnly(user); const bid = int(body.branch_id, 'chi nhánh', { min: 1 });
    if (!leadBranches(user.id).some(b => b.id === bid)) throw bad('Chỉ Leader của chi nhánh được đổi trạng thái booking', 403);
    await khCall('/internal/booking-status', { id: int(params.id, 'booking', { min: 1 }), branch_id: bid, status: String(body.status) });
    return { ok: true };
  });

  // ---------- nhận chi nhánh và tài khoản quản lý từ trang KẺNG BBQ TỔNG ----------
  function sync(body) {
    const branches = (Array.isArray(body.branches) ? body.branches : []).map(b => ({ id: int(b.id, 'chi nhánh', { min: 1 }), name: str(b.name, 'tên chi nhánh', { max: 80 }), address: str(b.address, 'địa chỉ', { max: 200, req: false }), active: b.active !== false }));
    const a = body.account;
    tx(() => {
      for (const b of branches) upsertBranch(b);
      if (!a) return;
      const username = str(a.username, 'tên đăng nhập', { max: 30 }).toLowerCase(); if (!USERNAME.test(username)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -');
      const bid = a.branch_id ? int(a.branch_id, 'chi nhánh', { min: 1 }) : null; if (bid && !q1('select 1 from branches where id = ?', bid)) throw bad('Chi nhánh chưa có ở QL Nhân Sự');
      const old = q1('select * from users where username = ?', username), name = str(a.name, 'họ tên', { max: 80 });
      if (old && old.role !== 'admin') throw bad('Tên đăng nhập này đã là của một nhân viên', 409);
      const level = a.role === 'leader' ? 'leader' : '';
      if (level && !bid) throw bad('Leader phải gắn một chi nhánh');
      let link = null; const lu = String(a.link_username ?? '').trim().toLowerCase();
      if (level && lu) { const st = q1("select id from users where username = ? and role = 'nhanvien'", lu); if (!st || !memberOf(st.id, bid)) throw bad('Không tìm thấy nhân viên có tên đăng nhập này ở chi nhánh đã chọn'); link = st.id; }
      if (old) {
        run('update users set name = ?, branch_id = ?, active = ?, level = ?, link_user = ? where id = ?', name, bid, a.active === false ? 0 : 1, level, link, old.id);
        if (a.password) { if (String(a.password).length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); run('update users set pass = ? where id = ?', hashPw(String(a.password)), old.id); }
        if (a.active === false || a.password) run('delete from sessions where user_id = ?', old.id);
      } else {
        if (String(a.password ?? '').length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự');
        run("insert into users (username, name, role, pass, branch_id, created_at, level, link_user) values (?, ?, 'admin', ?, ?, ?, ?, ?)", username, name, hashPw(String(a.password)), bid, now().toISOString(), level, link);
      }
    });
    return { ok: true };
  }

  // ---------- máy chủ: mỗi web một cổng, một thư mục giao diện, dùng chung public-shared ----------
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };
  const DIRS = { admin: ['public-admin', 'public-shared'], staff: ['public-staff', 'public-shared'] };
  function serveStatic(url, res, site) {
    const p = decodeURIComponent(url.pathname) === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    for (const d of DIRS[site]) {
      const dir = path.join(ROOT, d), file = path.join(dir, path.normalize(p));
      if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) continue;
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(file).pipe(res);
    }
    res.writeHead(404); res.end('Không tìm thấy');
  }
  const makeServer = site => http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    const readBody = async () => {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 100e3) throw bad('Dữ liệu quá lớn', 413); chunks.push(c); }
      try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { throw bad('Dữ liệu gửi lên không đúng dạng'); }
    };
    if (site === 'admin' && url.pathname === '/internal/sync' && req.method === 'POST') { // chỉ trang KẺNG BBQ TỔNG gọi, bằng khóa bí mật chung
      try {
        const got = Buffer.from(String(req.headers['x-sync-secret'] || '')), want = Buffer.from(syncSecret);
        if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho QL Nhân Sự', 503);
        if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw bad('Khóa bí mật không đúng', 403);
        return send(200, sync(await readBody()));
      } catch (e) { return send(e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : 'Lỗi máy chủ' }); }
    }
    if (site === 'admin' && url.pathname === '/internal/khach' && req.method === 'GET') { // QL Khách Hàng đọc feedback + thống kê khách (chỉ đọc), cùng khóa SYNC_SECRET
      try {
        const got = Buffer.from(String(req.headers['x-sync-secret'] || '')), want = Buffer.from(syncSecret);
        if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho QL Nhân Sự', 503);
        if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw bad('Khóa bí mật không đúng', 403);
        const from = date(url.searchParams.get('from'), 'từ ngày'), to = date(url.searchParams.get('to'), 'đến ngày');
        return send(200, { feedback: q(cfbSelect + ' where f.date between ? and ? order by f.date desc, f.id desc', from, to).map(f => ({ ...cfbOut(f), branch_id: f.branch_id })) });
      } catch (e) { return send(e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : 'Lỗi máy chủ' }); }
    }
    if (site === 'admin' && url.pathname === '/sso' && req.method === 'GET') { // KẺNG BBQ TỔNG: đăng nhập một lần bằng mã 30 giây ký SYNC_SECRET (xem sso.js); không có tên tài khoản trong mã thì vào bằng tài khoản quản lý chuỗi
      try {
        const p = verifySso(url.searchParams.get('code'), syncSecret, 'nhansu');
        const u = p.a ? q1("select * from users where username = ? and role = 'admin' and active = 1 and pending = 0", p.a) : q1("select * from users where role = 'admin' and active = 1 and pending = 0 and branch_id is null order by (username = 'admin') desc, id limit 1");
        if (!u) throw Object.assign(new Error('Trang này chưa có tài khoản quản lý chuỗi'), { status: 403 });
        const token = crypto.randomBytes(24).toString('hex'); run('insert into sessions values (?, ?, ?)', token, u.id, now().toISOString());
        res.writeHead(302, { Location: '/', 'Set-Cookie': `sid_admin=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=5184000`, 'Cache-Control': 'no-store' }); return res.end();
      } catch (e) { res.writeHead(e.status || 500, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(ssoFail(e.status ? e.message : 'Lỗi máy chủ')); }
    }
    if (site === 'admin' && url.pathname === '/internal/summary' && req.method === 'GET') { // Dashboard Tổng đọc số liệu tổng hợp (chỉ đọc), cùng khóa SYNC_SECRET
      try {
        const got = Buffer.from(String(req.headers['x-sync-secret'] || '')), want = Buffer.from(syncSecret);
        if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho QL Nhân Sự', 503);
        if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw bad('Khóa bí mật không đúng', 403);
        return send(200, nvSummary(q, { today: dateStr(now()), days: Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90), branch: Number(url.searchParams.get('branch')) || 0 }));
      } catch (e) { return send(e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : 'Lỗi máy chủ' }); }
    }
    if (!url.pathname.startsWith('/api/')) return serveStatic(url, res, site);
    try {
      const route = routes.map(r => r.method === req.method && { r, m: r.re.exec(url.pathname) }).find(x => x && x.m);
      if (!route) throw bad('Không tìm thấy', 404);
      let body = {};
      if (req.method === 'POST') {
        body = await readBody();
        const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) throw bad('Nguồn gửi không hợp lệ', 403); // chặn gửi chéo trang
      }
      autoLock();
      const user = userFrom(req, site);
      if (!route.r.open && !user) throw bad('Vui lòng đăng nhập', 401);
      const out = await route.r.fn({ req, user, body, site, query: Object.fromEntries(url.searchParams), params: route.m.groups || {} }, res);
      if (out?.raw) { res.writeHead(200, { 'Content-Type': res.getHeader('Content-Type'), 'Cache-Control': res.getHeader('Cache-Control') }); return res.end(out.raw); }
      send(200, out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      console.error(e); send(500, { error: 'Lỗi máy chủ' });
    }
  });
  return { servers: { admin: makeServer('admin'), staff: makeServer('staff') }, db, firstAdminNote };
}

// ---------- chạy ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes('--demo');
  const ports = { admin: Number(process.env.PORT_ADMIN) || (demo ? 3201 : 3211), staff: Number(process.env.PORT_STAFF) || (demo ? 3202 : 3212) };
  let dbPath = ':memory:';
  if (!demo) { fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true }); dbPath = path.join(ROOT, 'data', 'chamcong.db'); }
  const { seedDemo } = demo ? await import('./demo-data.js') : {};
  const { servers, firstAdminNote } = createApp({ dbPath, demo, seed: seedDemo, staffUrl: process.env.STAFF_URL || `http://localhost:${ports.staff}`, syncSecret: process.env.SYNC_SECRET || (demo ? 'demo-sync-secret' : ''), khUrl: process.env.KH_URL || `http://localhost:${demo ? 3401 : 3411}` });
  if (firstAdminNote) {
    fs.writeFileSync(path.join(ROOT, 'data', 'MAT-KHAU-QUAN-LY.txt'), `Tài khoản: admin (quản lý tất cả chi nhánh)\nMật khẩu: ${firstAdminNote}\nĐăng nhập xong hãy đổi mật khẩu rồi xóa file này.\n`);
    console.log('Lần chạy đầu: đã tạo tài khoản admin, mật khẩu nằm trong data/MAT-KHAU-QUAN-LY.txt');
  }
  servers.admin.listen(ports.admin, () => console.log(`QL NHÂN SỰ${demo ? ' (DEMO)' : ''}: http://localhost:${ports.admin}`));
  servers.staff.listen(ports.staff, () => console.log(`KẺNG NV (nhân viên)${demo ? ' (DEMO)' : ''}: http://localhost:${ports.staff}`));
}
