// Web QL NHÂN SỰ (trang quản trị nhân sự của chuỗi Kẻng BBQ).
import { bootApp } from '/core.js';
import { tongQuan, duyet, xepCa, bangCong, bangLuong, nhanVien, danhGia, gopY, ca, caiDat } from '/pages.js';
import { feedbackKhach, thongKeKhach } from '/khach.js'; // dùng chung (public-shared)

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
    { id: 'thong-ke-khach', label: 'Thống kê khách hàng', icon: 'users', perm: 'thongke' },
    { id: 'gop-y', label: 'Góp ý', icon: 'hand', chain: true },
    { id: 'ca', label: 'Ca làm', icon: 'tag', perm: 'xemca' },
    { id: 'cai-dat', label: 'Cài đặt', icon: 'gear', perm: 'ca' },
  ],
  pages: { 'tong-quan': tongQuan, 'duyet': duyet, 'xep-ca': xepCa, 'bang-cong': bangCong, 'bang-luong': bangLuong, 'nhan-vien': nhanVien, 'danh-gia': danhGia, 'feedback-khach': feedbackKhach, 'thong-ke-khach': thongKeKhach, 'gop-y': gopY, 'ca': ca, 'cai-dat': caiDat },
});
