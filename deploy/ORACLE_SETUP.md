# Hướng dẫn triển khai & kiểm chứng Fauve trên Oracle Cloud ARM64 (4 vCPU Ampere / 32 GB RAM)

## 1. Cấu hình tường lửa trên Oracle Cloud (VCN + VM iptables)

> **Lưu ý quan trọng theo tài liệu Oracle Platform Images:**
> Trên Ubuntu Platform Image của Oracle Cloud, **KHÔNG bật UFW (`ufw enable`)** và **giữ nguyên cấu hình `iptables` hiện có** để tránh làm gián đoạn kết nối SSH hoặc dịch vụ mạng/iSCSI của OCI. Tham khảo: [Oracle Platform Images](https://docs.oracle.com/en-us/iaas/Content/Compute/References/images.htm).

### 1.1 Mở cổng trên Oracle VCN Security List
Trong **OCI Console -> Networking -> Virtual Cloud Networks -> Subnet -> Security Lists -> Ingress Rules**, thêm các rule:
- `TCP 80` và `TCP 443` từ `0.0.0.0/0` (HTTPS/WSS qua Caddy)
- `UDP 52000-52003` và `TCP 52000-52003` từ `0.0.0.0/0` (WebRTC media cho tối đa `NEKO_MAX_CONTAINERS=4` phòng qua `NEKO_WEBRTC_UDPMUX`/`TCPMUX`)
- *(Tùy chọn nếu dùng TURN fallback)* `UDP/TCP 3478` và `UDP 49152-49200` từ `0.0.0.0/0`

### 1.2 Mở cổng trên `iptables` hiện có của VM Ubuntu
```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -p udp --dport 52000:52003 -j ACCEPT
sudo iptables -I INPUT 6 -p tcp --dport 52000:52003 -j ACCEPT
sudo netfilter-persistent save
```

---

## 2. Bước 1: Kiểm chứng Neko v3 độc lập trước khi chạy full app

Tạo file `.env` trong thư mục `deploy/`:
```bash
ORACLE_PUBLIC_IP=<IP_PUBLIC_CUA_VPS>
FAUVE_DOMAIN=<IP_PUBLIC_CUA_VPS>.nip.io
NEKO_ADMIN_PASSWORD=fauve-admin-secret
NEKO_USER_PASSWORD=fauve-user-secret
```

Chạy stack kiểm chứng Neko v3 ARM64:
```bash
cd deploy
docker compose -f docker-compose.neko-verify.yml up -d
```

### Checklist kiểm chứng Bước 1
1. Mở `https://<FAUVE_DOMAIN>` trên **máy tính** và **điện thoại** trên **2 mạng khác nhau** (VD: Wi-Fi + 4G).
2. Kiểm tra hình ảnh, âm thanh, điều khiển chuột/bàn phím và tự động kết nối lại khi bật/tắt mạng.
3. Đăng nhập thử vào một trang web bên trong Chromium, sau đó chạy:
   ```bash
   docker compose -f docker-compose.neko-verify.yml restart neko
   ```
   Mở lại và xác minh phiên đăng nhập vẫn còn (nhờ volume `neko_verify_profile`).
4. Nếu mạng demo chặn UDP trực tiếp, bật thêm profile TURN:
   ```bash
   docker compose --profile turn up -d coturn
   ```

---

## 3. Chạy toàn bộ hệ thống Fauve (Mốc nộp)

Dừng stack verify trước khi bật stack chính:
```bash
docker compose -f docker-compose.neko-verify.yml down
docker compose up -d --build
```

Sau khi chạy xong, mở `https://<FAUVE_DOMAIN>` trên laptop và điện thoại để:
- Đăng ký tài khoản chủ phòng, tạo phòng và lấy link mời (`/?join=CODE`).
- Kiểm tra cài đặt PWA lên màn hình chính, tải ảnh & MP4 fast-start, thử `Range: bytes=...` trả `206`.
- Đo baseline độ trễ browser, laser và độ lệch MP4 trước khi tinh chỉnh thêm encoder.
