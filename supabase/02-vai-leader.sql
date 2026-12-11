-- Vai Leader của QL Nhân Sự: chạy MỘT LẦN trên cơ sở dữ liệu đã tạo bằng 01-tao-bang-nv.sql từ trước (bản mới của 01 đã có sẵn 2 cột này).
alter table public.nv_users add column if not exists level text not null default '';
alter table public.nv_users add column if not exists link_user integer;
