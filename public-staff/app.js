// Web KẺNG NV (dành cho nhân viên): 6 mục.
import { bootApp } from '/core.js';
import { trangChu, dangKyCa, lichCa, xinDuyet, danhGia, gopY, booking } from '/pages.js';
import { feedbackKhach } from '/feedback.js';
import { danhGia as danhGiaNhanSu } from '/danhgia.js';

bootApp({
  brand: 'KẺNG NV', sub: 'Nhân viên', home: 'trang-chu', pending: false, join: true, maxTabs: 5,
  tag: 'Kẻng BBQ · chấm công, đăng ký ca và xem lương của bạn',
  authSub: 'Dành cho nhân viên',
  bullets: [['clock', 'Chấm công một chạm trên điện thoại'], ['calendar', 'Đăng ký ca rảnh mỗi tuần'], ['cash', 'Xem lương hiện tại và phiếu lương']],
  items: [
    { id: 'trang-chu', label: 'Trang chủ', icon: 'home' },
    { id: 'dang-ky-ca', label: 'Đăng Ký Ca', short: 'Đăng ký', icon: 'calendar' },
    { id: 'lich-ca', label: 'Lịch ca', icon: 'clipboard' },
    { id: 'xin-duyet', label: 'Xin xét duyệt', short: 'Xin duyệt', icon: 'send' },
    { id: 'danh-gia', label: 'Đánh giá của tôi', short: 'Đánh giá', icon: 'star' },
    { id: 'feedback-khach', label: 'Feedback khách hàng', icon: 'bell' },
    { id: 'danh-gia-nhan-su', label: 'Đánh giá nhân sự', icon: 'checkc', lead: true }, // chỉ nhân viên giữ chức vụ Leader thấy
    { id: 'booking', label: 'Booking khách', short: 'Booking', icon: 'table' },
    { id: 'gop-y', label: 'Gửi góp ý cho Tổng', short: 'Góp ý', icon: 'hand' },
  ],
  pages: { 'trang-chu': trangChu, 'dang-ky-ca': dangKyCa, 'lich-ca': lichCa, 'xin-duyet': xinDuyet, 'danh-gia': danhGia, 'feedback-khach': feedbackKhach, 'danh-gia-nhan-su': el => danhGiaNhanSu(el), 'booking': booking, 'gop-y': gopY },
});

// Lịch ca và Booking tự cập nhật: mỗi 60 giây và khi mở lại app (quản lý đổi lịch là thấy ngay).
const refresh = () => {
  const page = { '#/lich-ca': lichCa, '#/booking': booking }[location.hash], view = document.querySelector('#view');
  if (page && view && !document.hidden && !document.querySelector('dialog[open]')) page(view).catch(() => {});
};
setInterval(refresh, 60000);
document.addEventListener('visibilitychange', refresh);
