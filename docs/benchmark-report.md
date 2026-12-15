# Báo cáo Đo đạc Hiệu năng & Đồng bộ — Fauve (Oracle Cloud ARM64)

- **Thời điểm đo:** `2026-12-12T09:37:43.575Z`
- **Môi trường đích:** `https://fauve.161.118.245.200.nip.io` (Oracle Cloud ARM64 `aarch64`, 4 vCPU Ampere, 23 GiB RAM, Ubuntu Kernel `7.0.0-1015-oracle`, Caddy HTTPS + Docker Compose)
- **Môi trường đo:** Kết nối Internet thực tế từ máy client macOS tới VPS Oracle qua TLS/WebSocket (`scripts/benchmark-live.mjs`, chạy với 2 kết nối Socket.IO độc lập: Host + Guest).
- **Trạng thái hệ thống:** `GET /api/health` → `HTTP 200` (`nekoMode: "docker"`); dịch vụ đồng trú `https://amp.namkhanh61.com/` → `HTTP 200`.

---

## 1. Số liệu độ trễ đồng bộ & truyền tải (Live WAN → Oracle ARM64)

| Chỉ số đo | Số mẫu (N) | Min (ms) | Trung bình (ms) | p50 (ms) | p95 (ms) | Max (ms) | Ghi chú |
|---|---:|---:|---:|---:|---:|---:|---|
| **Clock Sync RTT** (`clock:sync`) | 30 (10×3 mẫu) | 63.55 | 66.30 | 65.64 | 69.88 | 73.71 | Chọn mẫu RTT thấp nhất để tính offset |
| **Laser Relay Latency** (`laser:move`) | 30 | 64.07 | 67.28 | 66.35 | 73.37 | 73.47 | End-to-end từ Host → Server → Guest |
| **MP4 Playback Sync Relay** (`playback:command` → `playback:state`) | 10 | 66.63 | 72.55 | 70.08 | 87.62 | 87.62 | Phát / tua đồng bộ kèm `stateVersion` |
| **HTTP Range 206 Seek** (`Range: bytes=...`, 64 KiB) | 10 | 58.01 | 106.95 | 61.69 | 276.84 | 276.84 | Xác thực trả về đúng `HTTP 206` |

- **Upload MP4 mẫu 256 KiB** (`POST /api/rooms/:roomId/media` qua HTTPS): `447.23 ms`.
- **Kiểm tra bảo mật truy cập tệp chéo phòng:**
  - Chưa đăng nhập gọi `/api/media/:id/file` → `HTTP 401`
  - Khách của Phòng B gọi tệp thuộc Phòng A → `HTTP 403`

---

## 2. Tài nguyên VPS Oracle ARM64 (`docker stats --no-stream`)

Đo khi `fauve-app` và 1 container trình duyệt dùng chung `fauve-neko-407cedb6` (`ghcr.io/m1k1o/neko/chromium:3`, 1280×720@30, Openbox + WebRTC UDP/TCP 52000) đang hoạt động:

| Container | CPU (%) | RAM sử dụng | Tỉ lệ RAM hệ thống |
|---|---:|---:|---:|
| `fauve-app` (Fastify + Socket.IO + SQLite) | `0.00%` | `32.9 MiB / 23.41 GiB` | `0.14%` |
| `fauve-neko-407cedb6` (Chromium + Neko WebRTC) | `44.74%` | `606.2 MiB / 23.41 GiB` | `2.53%` |

*(Tổng bộ nhớ máy chủ: `23 GiB` RAM, đang dùng `2.9 GiB`, còn khả dụng `20 GiB` → đủ dư địa chạy đồng thời tối đa 4 container Neko theo cấu hình `NEKO_MAX_CONTAINERS=4`.)*

---

## 3. Kiểm thử tự động (Unit & Integration Suite)

- Chạy lệnh `npm test`: **12/12 test đạt** (`0` thất bại, `0` bỏ qua):
  - **Server (5 tests / 4 suites):**
    - Cookie `HttpOnly; SameSite=Lax`, cô lập khách chéo phòng (`403`), kiểm tra định dạng tệp, HTTP Range `206`, thu hồi phiên khi logout.
    - Hồ sơ trình duyệt riêng theo phòng (`room_<id>`), chặn xóa khi browser đang chạy (`409`), lưu trữ chat, truyền tín hiệu WebRTC Call Mesh.
    - Quyền mặc định `Chỉ xem`, cấp/thu hồi quyền, chặn lệnh cũ theo `stateVersion`, đồng bộ lệch đồng hồ hệ thống `2000 ms`, chặn SSRF URL nội bộ.
    - Giao thức `tus` 1.0.0 resumable upload (`POST` / `HEAD` / `PATCH` / `409` offset mismatch / `DELETE` / `Range 206`).
  - **Client (7 tests / 2 suites):**
    - Chuẩn hóa vùng chiếu `contentRect` (16:9 letterbox trên điện thoại dọc, 9:16 pillarbox trên desktop 1280×720, round-trip không lệch).
    - Ánh xạ DOM key sang X11 KeySym (`domKeyToX11Keysym`).

---

## 4. Cách tái lập phép đo trên máy cục bộ

```bash
node scripts/benchmark-live.mjs
```

Script tự tạo phiên Host/Guest tạm thời, đo đủ các thông số trên qua kết nối thực tế tới `https://fauve.161.118.245.200.nip.io`, sau đó tự xóa tệp mẫu và đăng xuất phiên tạm.
