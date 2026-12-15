# Fauve — PWA Xem Chung & Chú Thích Cộng Tác

**Fauve** là Progressive Web App (PWA) cho nhóm 2–4 người cùng xem một trình duyệt dùng chung (Neko), ảnh hoặc video MP4, vẽ trực tiếp (Laser / Bút / Dạ quang) theo đúng tỷ lệ nội dung hiển thị, và lưu góp ý gắn mốc thời gian để quay lại đúng đoạn nội dung.

## Kiến trúc chính
- **Client (`client/`)**: React 19, Vite, TypeScript, Tailwind CSS, Zustand, `vite-plugin-pwa` (Workbox App Shell + IndexedDB offline cache).
- **Server (`server/`)**: Fastify, Socket.IO, Node 24 built-in `node:sqlite`, Cookie session `HttpOnly; SameSite=Lax`, streaming multipart upload + quota reservation, HTTP Range `206 Partial Content`, same-origin Neko WebSocket proxy + SSRF Guard.
- **Shared (`shared/`)**: TypeScript contract dùng chung giữa Client, Server và Socket.IO.
- **Deploy (`deploy/`)**: Cấu hình Docker cho Oracle Cloud ARM64 (4 vCPU Ampere / 32 GB RAM) với `ghcr.io/m1k1o/neko/chromium:3`, `NEKO_WEBRTC_UDPMUX=52000`, Caddy Auto-HTTPS và Coturn fallback.

## Chạy phát triển cục bộ (macOS / Linux)

```bash
npm install
npm run dev
```

- Frontend PWA: `http://localhost:5173`
- Backend API & Socket.IO: `http://localhost:3001` (proxy cùng origin qua Vite `/api` và `/socket.io`)

## Kiểm thử tự động & Build

```bash
npm test
npm run build
```

Xem chi tiết hướng dẫn triển khai & kiểm chứng trên Oracle ARM64 tại [deploy/ORACLE_SETUP.md](deploy/ORACLE_SETUP.md).
