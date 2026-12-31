# Lịch sử phiên bản Kẻng Chấm công (QL Nhân Sự + Kẻng NV)

Hai web QL NHÂN SỰ (`public-admin/`) và KẺNG NV (`public-staff/`) dùng chung một máy chủ dữ liệu nên cùng số phiên bản. Mỗi phiên bản cũ có một bản sao code ở thư mục `keng-nv-vN-backup` cạnh thư mục này (không gồm `node_modules` và `data`).

| Phiên bản | Ngày | Nội dung |
| --- | --- | --- |
| v1 | 2026-12-10 | Một web chung, phân quyền theo vai trò. Chấm công, ca làm, yêu cầu, bảng công, bảng lương, VietQR, Excel. |
| v2 | 2026-12-10 | Tách 2 web riêng (QL Nhân Sự, Kẻng NV). Đăng ký ca (lịch rảnh) mở thứ 6, xếp ca tuần, chức vụ, số tài khoản, tự chốt lương cuối tháng, phiếu lương PDF/PNG. |
| v3 | 2026-12-10 | Nhiều chi nhánh: tài khoản quản lý theo chi nhánh, nhân viên làm nhiều chi nhánh (lương riêng từng nơi), nhận chi nhánh và tài khoản từ KẺNG BBQ TỔNG qua /internal/sync. |
| v4 | 2026-12-10 | Đánh giá nhân sự (7 tiêu chí theo bảng của quán): chấm hằng ngày, tổng quát, nhập Excel, xem từng nhân viên; nhân viên xem đánh giá của mình ở Trang chủ. **Bản hiện tại.** Cập nhật cùng ngày: trên web nhân viên, "Đánh giá của tôi" là mục riêng ở thanh menu (không còn ở Trang chủ), thanh dưới điện thoại hiện đủ 5 mục. |
| v5 | 2026-12-10 | Kẻng NV: "Đánh giá của tôi" thành mục riêng trong menu (30 ngày, 90 ngày, 1 năm, biểu đồ, từng tiêu chí, bấm từng ngày xem chi tiết), bỏ khỏi Trang chủ. Chưa đưa lên web thật (chỉ demo). |

Trang KẺNG BBQ TỔNG (`keng-tong/`) có phiên bản riêng: v1 (chọn trang quản trị), v2 (thêm Chi nhánh và Tài khoản quản lý).

- Chỉnh quy tắc chấm công (v4): phạt đi trễ theo LẦN (mặc định 50.000 đ, không phạt về sớm); về sớm/muộn vẫn chấm bình thường, lương tính theo giờ thực làm; quên ra ca khi quá 90 phút sau giờ hết ca.

## v5 (2026-12-10)
- Phiếu lương: quản lý xác nhận (gửi) từ ngày 1, hạn hết ngày 4 tháng sau; nhân viên chỉ thấy từ đầu ngày 5. Bảng lương có thanh nhắc "đã xác nhận X/Y", báo quá hạn.
- Gửi Góp Ý cho Tổng: nhân viên chọn chi nhánh + nhập nội dung (không giới hạn thực tế); chỉ admin quản lý chuỗi (không gắn chi nhánh) thấy menu "Góp ý", có trạng thái Mới/Đã xem/Đã xử lý; quản lý chi nhánh bị chặn (403).
- Thanh dưới web nhân viên: 5 mục + Thêm (Góp ý nằm trong Thêm).

- Điều chỉnh v5: hạn xác nhận phiếu lương hết ngày 3, nhân viên thấy phiếu từ đầu ngày 4 (thay cho ngày 4/ngày 5).

- Đã lưu bản sao v5: keng-nv-v5-backup (2026-12-10).

## v6 (2026-12-10)
- **Feedback khách hàng** (thay tab "Feedback daily" trên Google Sheet): web nhân viên có mục "Feedback khách hàng" (chọn chi nhánh nếu làm nhiều chi nhánh; ngày, loại Khen/Chê/Đóng góp, phân loại, nội dung, phương án, đã cảm ơn). Người nhập sửa/xóa được trong 7 ngày; nhân viên khác cùng chi nhánh chỉ điền phương án và tick đã cảm ơn. QL Nhân Sự có menu "Feedback khách hàng": lọc theo ngày/loại/phân loại, thống kê Khen/Chê/Đóng góp, sửa/xóa/thêm, xuất Excel, nhập từ file Excel của sheet cũ (dòng thiếu ngày hoặc ngày nhảy lùi có ô chọn lại ngày; nhập lại không bị nhân đôi).
- **Thống kê khách** (thay tab "Thống kê khách theo ngày"): chỉ có trên QL Nhân Sự (quản lý chi nhánh và tài khoản tất cả chi nhánh, như Đánh giá; chưa có vai trò leader riêng). Nhập doanh thu, lượt bàn, số khách, tỉ lệ nam/nữ, phần đông khách; app tự tính khách/bàn, doanh thu/bàn, doanh thu/đầu người (thiếu số liệu thì để trống, không lỗi #DIV/0!). Tổng kết theo khoảng ngày, xuất Excel, nhập từ file Excel của sheet cũ.
- Dữ liệu: bảng mới `cust_feedback` và `cust_stats` (không đụng bảng `feedback` là góp ý cho Tổng). Quyền mới `feedback`, `thongke`. 16/16 test đạt. Chưa đưa lên web thật (chỉ demo).
- Bản sao trước khi sửa: keng-nv-v5c-backup.

## v7 (2026-12-10)
- Đổi tên menu: "Feedback khách hàng", "Thống kê khách hàng" (cả web nhân viên và web quản lý).
- **Đăng nhập bằng số điện thoại hoặc tên đăng nhập** (cả hai web): `0901 000 003`, `+84901000003` đều nhận. Admin tạo nhân viên để trống tên đăng nhập thì dùng số điện thoại; tự đăng ký bằng mã nhóm cũng vậy. Số điện thoại không được trùng giữa hai người và không trùng tên đăng nhập của người khác (báo 409); dữ liệu cũ bị trùng số thì đăng nhập bằng SĐT báo rõ, đăng nhập bằng tên đăng nhập vẫn được. Số điện thoại cũ được chuẩn hóa khi mở app.
- **Chức vụ Leader và Trưởng ca**: tự có trong mọi chi nhánh (chi nhánh cũ được thêm khi mở app), cột mới `positions.kind`, không xóa được. **Chỉ Leader** có thêm 2 mục trên web KẺNG NV: "Đánh giá nhân sự" (chấm hằng ngày + tổng quát, được chấm cả chính mình) và "Thống kê khách hàng" (không có nhập Excel). Leader không vào web QL Nhân Sự và không có quyền quản lý nào khác (tiêu chí, nhập Excel, xếp ca, lương, ứng lương, chấm bù, nhân viên, cài đặt đều 403). Quyền chỉ áp dụng ở chi nhánh mình giữ chức Leader (làm Leader nhiều chi nhánh thì có ô chọn chi nhánh). Trưởng ca hiện chỉ là nhãn, chưa có quyền thêm.
- Code: đánh giá nhân sự chuyển sang `public-shared/danhgia.js` (admin và nhân viên dùng chung), `khach.js` chuyển sang `public-shared/`. Demo: Thảo (thao, 0901000001) là Leader Q1, Đức (duc) là Trưởng ca Q3. 18/18 test đạt. Chưa đưa lên web thật.
- Bản sao trước khi sửa: keng-nv-v6-backup.

## v7 (2026-12-10)
- Thêm cổng đọc `GET /internal/summary` (chỉ đọc, có khóa SYNC_SECRET) cho Dashboard Tổng của KẺNG BBQ TỔNG: giờ công, đi trễ, yêu cầu chờ duyệt, điểm đánh giá, lương đã chi. Không đổi giao diện, dữ liệu hay cổng cũ. Code ở `summary.js`, test ở `test/summary.test.js`.
- Bản sao trước khi sửa: keng-nv-v6b-backup.
- v7 (cập nhật cùng ngày): `/internal/summary` có thêm bảng "Lịch tuần" (thứ 2 đến chủ nhật, ca đã duyệt) cho từng chi nhánh.

- Mỗi ca một màu riêng (8 màu theo mã ca) trên Xếp ca tuần, Lịch ca, Đăng ký ca, Tổng quan, Ca làm. Sửa lỗi lưới Xếp ca tuần / Chấm vào thay bị trống (từ v3).

- Đã duyệt (2026-12-11): ca có màu riêng + sửa lưới Xếp ca trống. Bản sao: keng-nv-mau-ca-backup.

- Chấm công (web nhân viên): thêm "Tiền đang làm trong ca" chạy live mỗi giây khi đang trong ca (trả theo giờ), hiện tiền cố định của ca nếu trả theo ca, ẩn nếu trả theo tháng. Chỉ để tham khảo, lương thật vẫn lấy từ bảng lương.

- Đã duyệt (2026-12-11), chờ deploy chung: thêm tiền live trong ca. Bản sao: keng-nv-live-money-backup.

- Mục Góp ý (web nhân viên): thêm "Lịch sử góp ý của bạn" kèm trạng thái Đã đọc / Chưa đọc (đã đọc khi quản lý chuỗi đánh dấu Đã xem hoặc Đã xử lý). Sửa ngày giờ góp ý hiển thị theo giờ Việt Nam.

- Vai Leader cho tài khoản QL Nhân Sự (tạo ở trang Tổng, chọn Vai trò = Leader + chi nhánh, tùy chọn gắn tên đăng nhập Kẻng NV của chính Leader): chỉ thấy Tổng quan (ẩn tổng lương), Nhân viên (ẩn lương/ngân hàng), Ca làm (ẩn tiền công), Đánh giá (chỉ chấm người có ca trong ngày + chính mình, không sửa tiêu chí, không nhập Excel). Không có Duyệt, Xếp ca, Bảng công, Bảng lương, Cài đặt, Góp ý; máy chủ chặn 403. Test: test/leader.test.js. Lead (QL Khách Hàng) và Leader là một vai: hiển thị chung nhãn "Leader" ở trang Tổng, mã riêng từng trang (lead / leader).

- Bản cloud (src/cloud/app.js) đã port vai Leader; cột mới nv_users.level, link_user có sẵn trong supabase/01-tao-bang-nv.sql, còn cơ sở dữ liệu đã tạo trước đó thì chạy supabase/02-vai-leader.sql một lần. Test: test/cloud-leader.test.js (npm run test:cloud).

- 2026-12-12: đã deploy vai Leader lên web thật (commit fb69f46); Supabase đã thêm cột.

- Sửa lỗi: trên điện thoại, tài khoản Leader chỉ thấy "Tổng quan" ở thanh dưới (mất Đánh giá, Nhân viên, Ca làm). Đã duyệt và deploy 2026-12-12.

- 2026-12-12 (đã code, CHỜ DUYỆT demo, chưa deploy): bỏ Thống kê khách (bảng cust_stats giữ lại để chép sang QL Khách Hàng); web nhân viên có mục Booking khách (chi nhánh mình, hôm nay + 7 ngày; chỉ Leader thấy số điện thoại và đổi trạng thái; cần biến KH_URL); Lịch ca và Booking tự cập nhật mỗi 60 giây.

- Lịch ngày đã qua bị khóa (cả quản lý chi nhánh và tổng), kể cả khi chép tuần. Chờ duyệt demo.

- 2026-12-16 (đã duyệt, deploy 2026-12-16): Xếp ca có dòng "Dự kiến lương" theo ngày (người, giờ, tiền) + tổng tuần, và xem trước trong hộp chọn ca. Tính ở trình duyệt (public-admin/du-kien.js), không đổi máy chủ.

- 2026-12-25 (đã duyệt, deploy 2026-12-25): Booking trên web nhân viên có bộ lọc chi nhánh (Tất cả / từng chi nhánh, kèm số booking) cho người làm nhiều chi nhánh.

- 2026-12-25 (CHỜ DUYỆT demo, chưa deploy): Đánh giá nhân sự: điểm mặc định 0 (nhắc khi lưu người còn 0 điểm); Leader của QL Nhân Sự được thêm/bỏ người bất kỳ trong ngày (không còn giới hạn người có ca). Sửa ở src/cloud/app.js và server.js.

- ĐÃ DEPLOY: "Lương theo ngày" ở web Kẻng NV (mục Lương + nút ở Trang chủ): từng ngày/ca, giờ, tiền công, phạt trễ, tổng khớp phiếu lương; API /api/luong/days; src/cloud/luong-ngay.js; test/luong-ngay.test.js.

- ĐÃ DUYỆT, deploy: Bảng lương (QL Nhân Sự) → bấm nhân viên → "Xem lịch tháng": ô màu theo trạng thái + giờ công + tiền, bấm ngày xem ca, tải Excel; API /api/luong/lich; lichThang() trong src/cloud/luong-ngay.js.

- ĐÃ DUYỆT, deploy: Lịch tháng CHUYỂN sang Bảng công (bấm nhân viên): bấm ngày → Sửa/Thêm chấm công (quyền chấm công) và Thưởng/phạt theo ngày (ghi chú "dd/mm lý do" trong nv_adjustments, không đổi DB); tháng đã chốt thì khóa.

- ĐÃ DUYỆT, deploy: Lương theo ngày (web nhân viên) đổi danh sách thành lịch tháng tô màu trạng thái (dùng chung public-shared/lich.js với Bảng công), sửa thanh đổi tháng trên điện thoại.
