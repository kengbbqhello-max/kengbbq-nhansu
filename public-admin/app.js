// Web QL NHÂN SỰ (trang quản trị nhân sự của chuỗi Kẻng BBQ): nạp trang theo nhu cầu.
import { bootApp } from '/core.js';

let pagesP, khachP;
const pg = () => (pagesP ??= import('/pages.js'));
const load = name => async el => (await pg())[name](el);

bootApp({
  brand: 'QL NHÂN SỰ', sub: 'Quản lý nhân sự', home: 'tong-quan', pending: true, join: false, branchBar: true,
  tag: 'Kẻng BBQ · xếp ca, bảng công, lương và nhân viên của cả chuỗi',
  authSub: 'Dành cho quản lý nhân sự',
  bullets: [['calendar', 'Xếp ca tuần theo lịch rảnh của nhân viên'], ['table', 'Bảng công theo tháng, sửa và xuất Excel'], ['cash', 'Chốt lương cuối tháng, phiếu lương PDF/PNG']],
  tabOrder: ['tong-quan', 'duyet', 'xep-ca', 'bang-luong'],
  items: [
    { id: 'tong-quan', label: 'Tổng quan', icon: 'chart', perm: 'dashboard' },
    { id: 'duyet', label: 'Duyệt', icon: 'checkc', perm: 'duyet' },
    { id: 'xep-ca', label: 'Xếp ca tuần', short: 'Xếp ca', icon: 'calendar', perm: 'xepca' },
    { id: 'bang-cong', label: 'Bảng công', icon: 'table', perm: 'bangcong' },
    { id: 'bang-luong', label: 'Bảng lương', icon: 'cash', perm: 'luong' },
    { id: 'nhan-vien', label: 'Nhân viên', icon: 'contact', perm: 'xemnv' },
    { id: 'danh-gia', label: 'Đánh giá', icon: 'star', perm: 'danhgia' },
    { id: 'feedback-khach', label: 'Feedback khách hàng', icon: 'bell', perm: 'feedback' },
    { id: 'gop-y', label: 'Góp ý', icon: 'hand', chain: true },
    { id: 'ca', label: 'Ca làm', icon: 'tag', perm: 'xemca' },
    { id: 'cai-dat', label: 'Cài đặt', icon: 'gear', perm: 'ca' },
  ],
  pages: {
    'tong-quan': load('tongQuan'), 'duyet': load('duyet'), 'xep-ca': load('xepCa'),
    'bang-cong': load('bangCong'), 'bang-luong': load('bangLuong'), 'nhan-vien': load('nhanVien'),
    'danh-gia': load('danhGia'), 'feedback-khach': async el => (await (khachP ??= import('/khach.js'))).feedbackKhach(el),
    'gop-y': load('gopY'), 'ca': load('ca'), 'cai-dat': load('caiDat'),
  },
});
