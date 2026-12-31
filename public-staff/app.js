// Web KẺNG NV (dành cho nhân viên): nạp từng màn hình theo nhu cầu để màn hình đăng nhập nhẹ tối đa.
import { bootApp, swrPrefetch } from '/core.js';

let pagesP, fbP, dgP;
const pg = () => (pagesP ??= import('/pages.js'));
const load = name => async el => (await pg())[name](el);
const prefetchTab = a => {
  const id = (a.getAttribute('href') || '').replace(/^#\/?/, '');
  if (!id) return;
  if (id === 'feedback-khach') { fbP ??= import('/feedback.js'); return; }
  if (id === 'danh-gia-nhan-su') { dgP ??= import('/danhgia.js'); return; }
  pg();
  if (id === 'trang-chu') swrPrefetch('/api/today');
  else if (id === 'dang-ky-ca') { swrPrefetch('/api/avail'); swrPrefetch('/api/shifts'); }
  else if (id === 'lich-ca') swrPrefetch('/api/shifts');
  else if (id === 'xin-duyet') swrPrefetch('/api/requests');
  else if (id === 'danh-gia') swrPrefetch('/api/my-eval?days=30');
  else if (id === 'booking') swrPrefetch('/api/bookings');
  else if (id === 'gop-y') { swrPrefetch('/api/feedback/options'); swrPrefetch('/api/feedback/mine'); }
};

bootApp({
  brand: 'KẺNG NV', sub: 'Nhân viên', home: 'trang-chu', pending: false, join: true, maxTabs: 5, prefetch: prefetchTab,
  tag: 'Kẻng BBQ · chấm công, đăng ký ca và xem lương của bạn',
  authSub: 'Dành cho nhân viên',
  bullets: [['clock', 'Chấm công một chạm trên điện thoại'], ['calendar', 'Đăng ký ca rảnh mỗi tuần'], ['cash', 'Xem lương hiện tại và phiếu lương']],
  items: [
    { id: 'trang-chu', label: 'Trang chủ', icon: 'home' },
    { id: 'luong-ngay', label: 'Lương theo ngày', short: 'Lương', icon: 'cash' },
    { id: 'dang-ky-ca', label: 'Đăng Ký Ca', short: 'Đăng ký', icon: 'calendar' },
    { id: 'lich-ca', label: 'Lịch ca', icon: 'clipboard' },
    { id: 'xin-duyet', label: 'Xin xét duyệt', short: 'Xin duyệt', icon: 'send' },
    { id: 'danh-gia', label: 'Đánh giá của tôi', short: 'Đánh giá', icon: 'star' },
    { id: 'feedback-khach', label: 'Feedback khách hàng', icon: 'bell' },
    { id: 'danh-gia-nhan-su', label: 'Đánh giá nhân sự', icon: 'checkc', lead: true }, // chỉ nhân viên giữ chức vụ Leader thấy
    { id: 'booking', label: 'Booking khách', short: 'Booking', icon: 'table' },
    { id: 'gop-y', label: 'Gửi góp ý cho Tổng', short: 'Góp ý', icon: 'hand' },
  ],
  pages: {
    'trang-chu': load('trangChu'), 'luong-ngay': load('luongNgay'), 'dang-ky-ca': load('dangKyCa'), 'lich-ca': load('lichCa'),
    'xin-duyet': load('xinDuyet'), 'danh-gia': load('danhGia'),
    'feedback-khach': async el => (await (fbP ??= import('/feedback.js'))).feedbackKhach(el),
    'danh-gia-nhan-su': async el => (await (dgP ??= import('/danhgia.js'))).danhGia(el),
    'booking': load('booking'), 'gop-y': load('gopY'),
  },
});

// Lịch ca và Booking tự cập nhật: mỗi 60 giây và khi mở lại app (quản lý đổi lịch là thấy ngay).
const refresh = () => {
  if (!pagesP) return;
  const key = { '#/lich-ca': 'lichCa', '#/booking': 'booking' }[location.hash], view = document.querySelector('#view');
  if (key && view && !document.hidden && !document.querySelector('dialog[open]')) pagesP.then(m => m[key](view)).catch(() => {});
};
setInterval(refresh, 60000);
document.addEventListener('visibilitychange', refresh);
