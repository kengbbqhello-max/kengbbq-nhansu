# Kẻng Chấm công v4.1 (QL Nhân Sự đổi màu be + nâu + cam đất; hệ nhân sự nhiều chi nhánh + đánh giá nhân sự: QL Nhân Sự + Kẻng NV)

Một máy chủ dữ liệu, hai web riêng biệt dùng chung dữ liệu, mỗi web có đăng nhập riêng:

| Web | Dành cho | Thư mục giao diện | Cổng demo | Cổng thật |
| --- | --- | --- | --- | --- |
| **QL NHÂN SỰ** | Quản lý theo chi nhánh | `public-admin/` | 3201 | 3211 |
| **KẺNG NV** | Nhân viên | `public-staff/` | 3202 | 3212 |

`public-shared/` chứa phần dùng chung (style, icon, font, logo, `core.js`). Cửa vào của cả chuỗi là web **KẺNG BBQ TỔNG** ở thư mục `keng-tong/`.

## Chi nhánh

- Chi nhánh và tài khoản quản lý do **KẺNG BBQ TỔNG** tạo rồi đẩy sang `/internal/sync` bằng khóa bí mật `SYNC_SECRET` (đặt cùng giá trị ở cả hai nơi). Chưa đặt khóa thì cổng đồng bộ từ chối.
- Quản lý gắn với một chi nhánh chỉ thấy chi nhánh đó. Tài khoản "tất cả chi nhánh" có ô chọn chi nhánh ở đầu trang.
- Mỗi chi nhánh có ca làm, chức vụ, vị trí GPS, tài khoản ngân hàng, mã nhóm và mức trừ riêng.
- Nhân viên làm nhiều chi nhánh: một tài khoản, mỗi chi nhánh một chức vụ và mức lương riêng, một phiếu lương mỗi tháng chia phần theo chi nhánh. Chi nhánh chính gửi phiếu và trả lương, chi nhánh phụ chỉ thấy phần của mình. Hai ca ở hai chi nhánh không được trùng giờ. Chỉ tài khoản "tất cả chi nhánh" gán thêm chi nhánh cho nhân viên.

## Chạy thử (demo, dữ liệu trong bộ nhớ, tắt là mất)

```
npm run demo
```

Mở http://localhost:3201 (QL Nhân Sự) và http://localhost:3202 (Kẻng NV). Tài khoản demo hiện ngay trên trang đăng nhập. Demo có 2 chi nhánh và nhân viên Hương làm cả hai. Cửa đăng ký ca của Hương và Đức mở sẵn để thử (thật ra cửa chỉ mở từ thứ 6).

## Chạy thật

```
SYNC_SECRET=<chuoi-bi-mat> STAFF_URL=<dia-chi-web-nhan-vien> npm start
```

Lần đầu tự tạo tài khoản `admin` (quản lý tất cả chi nhánh), mật khẩu nằm trong `data/MAT-KHAU-QUAN-LY.txt` (đăng nhập xong hãy đổi và xóa file). Dữ liệu ở `data/chamcong.db`, sao lưu bằng cách copy file này. Chưa có chi nhánh nào cho tới khi tạo ở KẺNG BBQ TỔNG.

## Tính năng

**Web nhân viên (4 mục):** Trang chủ (chấm công, Lương hiện tại, Đã ứng, phiếu lương đã gửi) · Đăng Ký Ca (ca rảnh tuần sau, mở từ thứ 6 đến hết Chủ nhật, thấy ca của mọi chi nhánh mình làm) · Lịch ca (ca của mình cả tuần, lịch cả chi nhánh cả tuần theo chức vụ) · Xin xét duyệt (ứng lương, chấm bù).

**QL Nhân Sự:** Tổng quan · Duyệt · Xếp ca tuần (nhóm theo chức vụ, gợi ý lịch rảnh, chép tuần trước) · Bảng công · Bảng lương (tự chốt từng chi nhánh cuối tháng, gửi phiếu, PDF/PNG, VietQR, Copy STK) · Nhân viên · Ca làm · Cài đặt.

## Đánh giá nhân sự (v4)

Chép từ bảng đánh giá daily của quán: 7 tiêu chí có tỷ trọng (tổng 100%), thang 0/25/50/75/100, tổng điểm ngày = tổng (tỷ trọng × điểm). Mỗi chi nhánh có bộ tiêu chí riêng (sửa ở Cài đặt). QL Nhân Sự có mục **Đánh giá**: chấm hằng ngày (mặc định 100, vị trí sửa được theo ngày), tổng quát (ĐTB, trung bình từng tiêu chí, lọc theo vị trí, Excel) và nhập từ file Excel (ghép theo họ tên). Nhân viên thấy **Đánh giá của tôi** ở Trang chủ: chỉ điểm của mình, từng ngày, biểu đồ. Điểm ngày được lưu lúc chấm, đổi tiêu chí về sau không đổi điểm cũ.

## Chưa làm

Chấm công bằng WiFi, chụp ảnh, kiểm quỹ, thu chi, giao việc, khóa app 4 số, bảng so sánh các chi nhánh. Chưa đưa lên cloud.

## Kiểm thử

```
npm test
```
