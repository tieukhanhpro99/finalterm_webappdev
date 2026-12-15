# Checklist Kiểm Thử Toàn Bộ Tính Năng — Fauve

Tài liệu này liệt kê đầy đủ các ca kiểm thử (test case) thực tế để tự kiểm chứng và demo bảo vệ đồ án Fauve trên **2 thiết bị thật** (ví dụ: Laptop + iPhone 11) kết nối tới Oracle ARM64 VPS (`https://fauve.161.118.245.200.nip.io`).

---

## 1. Tài khoản, Xác thực & Bảo mật Phiên
- [ ] **1.1 Đăng ký tài khoản Chủ phòng mới:**
  - *Thao tác:* Mở trang chủ, chọn tab **Đăng ký**, nhập tên đăng nhập chưa tồn tại, tên hiển thị, mật khẩu `>= 6` ký tự và bấm tạo.
  - *Kỳ vọng:* Tạo tài khoản thành công, tự chuyển vào Dashboard; DevTools (hoặc kiểm tra Response Header) thấy cookie `fauve_sid` có cờ `HttpOnly`, `SameSite=Lax`, `Secure`.
- [ ] **1.2 Đăng nhập / Đăng xuất & Thu hồi phiên:**
  - *Thao tác:* Bấm **Đăng xuất**, kiểm tra cookie bị xóa; dùng cookie cũ gọi API `/api/auth/me` hoặc `/api/rooms` (nếu thử qua `curl`) phải trả `401 Unauthorized`.

## 2. Tạo phòng, Link mời & Phân quyền Khách
- [ ] **2.1 Tạo phòng và tham gia bằng link mời:**
  - *Thao tác:* Trên Laptop (Host), tạo phòng mới → bấm **Link mời** → mở link trên iPhone (hoặc trình duyệt ẩn danh), nhập tên hiển thị → **Vào phòng xem chung**.
  - *Kỳ vọng:* Danh sách **Thành viên** cập nhật realtime cả 2 thiết bị; mặc định Khách có `Quyền vẽ: Tắt`, `Điều khiển: Tắt` (`Chỉ xem`).
- [ ] **2.2 Bảo mật từ chối trái quyền & Cách ly chéo phòng:**
  - *Thao tác:* Khi Khách chưa được cấp quyền, thử đổi nguồn chiếu, bấm phát MP4 hoặc vẽ lên Canvas; hoặc tạo thêm Phòng B và lấy link ảnh của Phòng A mở bằng phiên Khách của Phòng A/B.
  - *Kỳ vọng:* UI khóa thao tác trái quyền; backend chặn mọi lệnh Socket.IO/HTTP trái quyền; Khách Phòng B gọi `/api/media/:id/file` hoặc `/api/rooms/:roomId/...` của Phòng A bị từ chối `403`.
- [ ] **2.3 Cấp và thu hồi quyền trực tiếp:**
  - *Thao tác:* Host vào tab **Thành viên**, bật **Quyền vẽ** rồi **Điều khiển** cho Khách trên điện thoại; sau đó tắt lại.
  - *Kỳ vọng:* Điện thoại vẽ và điều khiển được ngay lập tức (kể cả tự nối lại phiên admin Neko khi vừa nhận quyền điều khiển); khi Host thu hồi quyền, điện thoại lập tức mất khả năng điều khiển/vẽ.

## 3. Trình duyệt dùng chung bền vững theo từng phòng (Neko + Per-Room Profile)
- [ ] **3.1 Mỗi phòng có một hồ sơ Cookie & Lịch sử riêng biệt:**
  - *Thao tác:* Tạo Phòng 1 và Phòng 2. Ở Phòng 1, mở Trình duyệt chung và truy cập một trang web / đăng nhập tài khoản thử; bấm **Dừng browser**, vào Phòng 2 mở Trình duyệt chung kiểm tra lịch sử/đăng nhập, rồi quay lại Phòng 1 mở lại Trình duyệt chung.
  - *Kỳ vọng:* Phòng 2 hoàn toàn sạch (không thấy phiên đăng nhập của Phòng 1). Khi quay lại Phòng 1 mở lại, tab/lịch sử/cookie trước đó vẫn còn nguyên do container được dừng êm (`SIGTERM`) với thư mục đĩa `room_<roomId>` gắn vào `/home/neko/.config/chromium`.
- [ ] **3.2 Xóa hồ sơ trình duyệt phòng:**
  - *Thao tác:* Khi browser đang chạy, thử bấm xóa hồ sơ phòng (nếu có); sau đó bấm **Dừng browser** rồi mới xóa hồ sơ.
  - *Kỳ vọng:* Đang chạy bị chặn (`409`); sau khi dừng sẽ xóa sạch cookie/history của phòng đó mà không ảnh hưởng phòng khác.
- [ ] **3.3 Chặn SSRF qua thanh URL:**
  - *Thao tác:* Nhập `http://127.0.0.1:3001`, `http://169.254.169.254/latest/meta-data`, hoặc `http://localhost:8080` vào thanh **Đi tới**.
  - *Kỳ vọng:* Hệ thống từ chối trước khi gửi lệnh tới trình duyệt (`URL nội bộ/private bị chặn`).

## 4. Điều khiển Trình duyệt trên PC/Mac (XKey) & Điện thoại (iPhone Safari)
- [ ] **4.1 Fullscreen Chromium không hở viền đen:**
  - *Thao tác:* Mở Trình duyệt chung và xem khung chiếu `1280×720`.
  - *Kỳ vọng:* Cửa sổ Chromium được Openbox phóng tối đa kín khung hình, không bị khoảng đen dư bên phải hoặc bên dưới.
- [ ] **4.2 Gõ tiếng Việt với XKey / OpenKey trên PC/Mac:**
  - *Thao tác:* Bấm chuột vào thanh tìm kiếm YouTube/Google bên trong trình duyệt Neko và gõ liên tục: `resonance`, `tiếng việt có dấu thật mượt`, `đường về nhà`.
  - *Kỳ vọng:* `re + s -> ré` không bị lặp ký tự (`réééé...`), chữ có dấu xuất hiện đúng dấu tiếng Việt nhờ `control/paste` chuẩn NFC theo hàng đợi tuần tự.
- [ ] **4.3 Thao tác chạm, Tab, URL, Bàn phím ảo & Cuộn trang trên iPhone:**
  - *Thao tác:* Cấp quyền `Điều khiển` cho iPhone; thử chạm mở video, bấm `+ Tab`, nhập URL bằng nút **URL**, gõ chữ tiếng Việt qua nút **Bàn phím ảo** (hoặc **Phím** trong fullscreen), vuốt **lên** để cuộn **xuống**, chuyển tab bằng `⇄`, đóng tab bằng `×`.
  - *Kỳ vọng:* Điện thoại tự giành quyền điều khiển Neko mượt mà; không bị tự zoom màn hình khi gõ (kể cả khi xoay ngang); tốc độ cuộn mượt theo nấc và đúng chiều vuốt lên → cuộn xuống; bật **Toàn màn hình** hiện chế độ Cinema Mode với đầy đủ nút vẽ & nút tab nổi.
- [ ] **4.4 Chặn SSRF tầng mạng từ container Neko:**
  - *Thao tác:* Gõ `http://169.254.169.254/latest/meta-data` trên thanh **Đi tới** (tầng app); và kiểm chứng từ bên trong container Neko/subnet `172.28.0.0/24` không thể kết nối tới `169.254.169.254` hoặc cổng nội bộ host (`172.28.0.1:8080`, `3001`), trong khi web công cộng (`https://www.google.com`) vẫn mở bình thường.
  - *Kỳ vọng:* Tầng URL từ chối trước; tầng `iptables` (`DOCKER-USER` + `INPUT`) chặn kết nối mới tới metadata/LAN/host từ container Neko mà không ảnh hưởng web công cộng hay proxy `fauve-app`.

## 5. Upload đa tệp, Hàng đợi, Resumable (`tus`) & Kiểm tra định dạng
- [ ] **5.1 Upload đồng thời không gián đoạn vùng chiếu:**
  - *Thao tác:* Chọn 1 video MP4 (~20–100 MB) và 2 ảnh JPEG/PNG cùng lúc. Trong lúc MP4 đang tải, bấm chiếu ngay 1 ảnh đã xong và vẽ Laser.
  - *Kỳ vọng:* Hàng đợi cấp app chạy tối đa `2` upload song song, ưu tiên tệp nhỏ xong trước, chuyển chế độ chiếu mượt mà không hủy lượt upload đang chạy.
- [ ] **5.2 Giao thức `tus` 1.0.0 — Tạm dừng / Tiếp tục / Khôi phục rớt mạng:**
  - *Thao tác:* Upload một tệp MP4 (`>= 5 MB`), khi đạt ~30–50% bấm **Tạm dừng** (hoặc bật/tắt Wi-Fi/4G giả lập rớt mạng ngắn), rồi bấm **Tiếp tục**.
  - *Kỳ vọng:* Giao thức `tus` gọi `HEAD` lấy đúng offset đã nhận trên `.part` và `PATCH` tiếp phần còn lại mà không phải tải lại từ 0%.
- [ ] **5.3 Kiểm tra định dạng thực (Magic Bytes) & Hạn mức dung lượng:**
  - *Thao tác:* Đổi tên một file `.txt` thành `fake.mp4` rồi upload; hoặc thử upload file vượt `maxImageBytes` (`10 MB`) / `maxMp4Bytes` (`500 MB`, hạn mức mặc định mỗi tài khoản `2 GB`).
  - *Kỳ vọng:* Backend kiểm tra magic bytes, từ chối file giả mạo và dọn sạch file tạm; hiển thị thông báo rõ ràng.

## 6. Chú thích & Vẽ trực tiếp (`Laser`, `Bút`, `Dạ quang`)
- [ ] **6.1 Chuẩn hóa tọa độ `contentRect` đa thiết bị:**
  - *Thao tác:* Chiếu một ảnh dọc `9:16` hoặc video ngang `16:9`. Host chuyển sang **Chú thích** → dùng **Bút** khoanh chính xác một chi tiết (ví dụ: logo hoặc khuôn mặt) trên Laptop. Sau đó xoay ngang/dọc iPhone và thu phóng cửa sổ trình duyệt Laptop.
  - *Kỳ vọng:* Vòng khoanh trên cả Laptop và iPhone luôn bám chính xác điểm chi tiết (không bị lệch theo dải đen letterbox/pillarbox).
- [ ] **6.2 Laser, Hoàn tác & Xóa nét:**
  - *Thao tác:* Rê **Laser** quanh màn hình, sau đó vẽ 2 nét bằng **Bút** và **Dạ quang**, bấm **Hoàn tác** 1 lần rồi bấm **Xóa**.
  - *Kỳ vọng:* Tia Laser đồng bộ mượt và tự mờ dần; Hoàn tác đúng nét cuối; Xóa sạch lớp vẽ trực tiếp trên mọi máy.

## 7. Đồng bộ MP4, HTTP Range `206` & Quay lại đúng mốc góp ý
- [ ] **7.1 Phát / Tạm dừng / Tua MP4 đồng bộ & HTTP Range `206`:**
  - *Thao tác:* Chiếu clip MP4; mở DevTools → Network kiểm tra request `/api/media/:id/file` khi tua video. Host bấm Phát / Tua / Tạm dừng.
  - *Kỳ vọng:* Request media trả `HTTP 206 Partial Content` kèm `Content-Range`; hai máy tự căn về đúng vị trí (ngưỡng tự chỉnh `0.35s`, lệnh tua áp dụng ngay).
- [ ] **7.2 Kiểm thử bù lệch đồng hồ hệ thống 2 giây (`?clockSkewMs=2000`):**
  - *Thao tác:* Mở trang phòng trên 1 trình duyệt có thêm query `?clockSkewMs=2000` (hoặc kiểm tra test tự động). Bấm Phát/Tua MP4 từ máy kia.
  - *Kỳ vọng:* Nhờ `clock:sync` 3 mẫu chọn RTT thấp nhất, máy có đồng hồ lệch `2000ms` vẫn tự bù sai số và phát khớp với máy còn lại.
- [ ] **7.3 Lưu góp ý theo mốc thời gian & Nhảy về đúng đoạn (`annotation:jump`):**
  - *Thao tác:* Tua MP4 tới `00:24`, tạm dừng, chuyển sang **Chú thích**, khoanh 1 điểm và bấm **Lưu góp ý** với nội dung *"Kiểm tra khung hình ở 00:24"*. Phát tiếp tới `00:45`, rồi bấm vào thẻ góp ý vừa lưu ở ngăn **Ghi chú**.
  - *Kỳ vọng:* Cả 2 thiết bị nhảy ngay về đúng giây `00:24` và hiện lại đúng vòng khoanh + thumbnail xem trước.

## 8. Gọi Thoại / Video Call (WebRTC Mesh + TURN) & Chat + Emoji
- [ ] **8.1 Gọi thoại & Video nhóm 2–4 người (cùng mạng và khác mạng Wi-Fi ↔ 4G):**
  - *Thao tác:* Laptop nối **Wi-Fi** bấm **Thoại** hoặc **Video**, iPhone dùng **4G/5G** (khác mạng NAT) tham gia cuộc gọi trong cùng phòng; thử tắt/bật Mic, tắt/bật Camera và kéo thanh âm lượng riêng của từng thành viên trong `CallDock`.
  - *Kỳ vọng:* Client lấy STUN + TURN (`coturn`) từ `/api/rtc/ice-servers`, kết nối WebRTC xuyên NAT thành công giữa Wi-Fi và 4G; nghe/nhìn rõ, chỉnh riêng âm lượng từng người độc lập với âm lượng video/browser chính.
- [ ] **8.2 Chat thời gian thực & Thả Reaction nổi:**
  - *Thao tác:* Vào tab **Chat**, gửi tin nhắn văn bản và bấm thả emoji reaction (🔥, ❤️, 😂...).
  - *Kỳ vọng:* Tin nhắn lưu SQLite (tải lại trang vẫn còn); emoji bay nổi trên góc màn hình chiếu ở cả chế độ thường lẫn Toàn màn hình.

## 9. PWA Cài đặt, Chế độ Ngoại tuyến & Cô lập Cache theo Tài khoản
- [ ] **9.1 Cài đặt PWA & Mở ghi chú khi mất mạng:**
  - *Thao tác:* Cài Fauve vào màn hình chính (hoặc giữ tab đã mở xong), bật **Chế độ máy bay / Tắt mạng** trên điện thoại hoặc DevTools → Offline, rồi mở lại Fauve.
  - *Kỳ vọng:* App shell khởi chạy ngay từ Service Worker Workbox; Dashboard vẫn hiển thị danh sách **Phòng gần đây** của chính tài khoản đang đăng nhập từ IndexedDB và cho phép bấm **Xem ghi chú ngoại tuyến** để đọc toàn bộ góp ý kèm ảnh thumbnail có vẽ sẵn vòng khoanh.
- [ ] **9.2 Đăng xuất A → Đăng nhập B / Ngoại tuyến không lộ dữ liệu của A:**
  - *Thao tác:* Tài khoản A đăng nhập, mở phòng để cache ghi chú offline, rồi bấm **Đăng xuất**. Sau đó tắt mạng (Offline) hoặc đăng nhập tài khoản B trên cùng trình duyệt/máy rồi kiểm tra Dashboard ngoại tuyến.
  - *Kỳ vọng:* Khi A đăng xuất, `fauve_offline_session` và IndexedDB `fauve-offline-v2` được dọn sạch; tài khoản B chỉ thấy dữ liệu cache gắn `ownerKey` của riêng B, không thấy phòng hay ghi chú nào của A.

## 10. Song ngữ Anh/Việt (`VI / EN`) & Số liệu trực tiếp (Slide 7)
- [ ] **10.1 Chuyển đổi ngôn ngữ tức thì:**
  - *Thao tác:* Bấm nút chuyển **VI / EN** trên thanh tiêu đề Dashboard hoặc trong Phòng chiếu.
  - *Kỳ vọng:* Toàn bộ giao diện xác thực, dashboard, thanh công cụ chiếu, ngăn ghi chú/tệp/chat/thành viên và thanh gọi thoại chuyển sang tiếng Anh/Việt mượt mà không cần tải lại trang.
- [ ] **10.2 Bảng đo Telemetry & Sao chép báo cáo Slide 7:**
  - *Thao tác:* Vào ngăn **Thành viên** (hoặc mục **Đo đạc & Số liệu trực tiếp**) trong phòng đang có Neko/MP4 chạy và bấm **Chép bảng số liệu**.
  - *Kỳ vọng:* Hiển thị `Clock Sync RTT`, `Độ lệch sync MP4 (ms)`, `FPS / Bitrate / WebRTC RTT / Jitter / Packet Loss` trực tiếp và copy ra bảng Markdown sẵn sàng dán vào slide.

---

## 11. Quản lý Tài khoản & Phòng (Email, Đổi mật khẩu, Đổi tên/mã mời, Kick, Xóa phòng)
- [ ] **11.1 Đăng ký kèm Email, Đăng nhập bằng Email & Sửa tài khoản:**
  - *Thao tác:* Đăng ký tài khoản mới có nhập Email; đăng xuất rồi đăng nhập lại bằng chính Email đó. Trên Dashboard bấm **Tài khoản** → sửa **Tên hiển thị** hoặc **Email** rồi bấm **Lưu thông tin**.
  - *Kỳ vọng:* Đăng nhập bằng email thành công; tên hiển thị mới cập nhật ngay trên Dashboard và thành viên phòng.
- [ ] **11.2 Đổi mật khẩu & Thu hồi phiên các thiết bị khác:**
  - *Thao tác:* Đăng nhập cùng tài khoản trên 2 trình duyệt; ở trình duyệt 1 vào **Tài khoản** → đổi mật khẩu (hoặc bấm **Đăng xuất máy khác**).
  - *Kỳ vọng:* Trình duyệt 2 bị thu hồi phiên (`401`) khi tải lại; trình duyệt 1 vẫn giữ đăng nhập bình thường.
- [ ] **11.3 Đổi tên phòng, Đổi mã mời, Mời thành viên ra (Kick) & Xóa phòng:**
  - *Thao tác:* Trên thẻ phòng ở Dashboard bấm biểu tượng bút (đổi tên), xoay tròn (tạo mã mời mới); trong phòng vào **Thành viên** bấm biểu tượng `UserX` với 1 khách; cuối cùng bấm **Xóa phòng**.
  - *Kỳ vọng:* Mã cũ hết hiệu lực, phòng cập nhật tên realtime; khách bị kick tự thoát về màn hình đăng nhập; xóa phòng dọn sạch Neko container, tệp upload và hồ sơ browser trên đĩa.

## 12. Trình chiếu Tài liệu Office / PDF (PowerPoint · Word · Excel · PDF)
- [ ] **12.1 Upload & Chuyển đổi trang tài liệu:**
  - *Thao tác:* Ở tab **Tệp**, chọn một file `.pptx`, `.docx`, `.xlsx` hoặc `.pdf` (`<= 50 MB`) rồi đợi upload hoàn tất. Bấm **Chiếu** tài liệu đó.
  - *Kỳ vọng:* Server dùng LibreOffice + `pdftoppm` chuyển thành ảnh từng trang (`DOC · N trang`), giữ nguyên font tiếng Việt; 2 thiết bị cùng xem trang 1 rõ nét.
- [ ] **12.2 Chuyển slide/trang đồng bộ, Vẽ đè & Quay lại đúng trang đã lưu góp ý:**
  - *Thao tác:* Bấm nút `>` hoặc phím mũi tên phải chuyển sang trang 3; chuyển sang **Chú thích**, khoanh một biểu đồ và bấm **Lưu góp ý**. Chuyển sang trang 5 rồi bấm thẻ góp ý ở ngăn **Ghi chú**.
  - *Kỳ vọng:* Mọi người cùng chuyển trang tức thì; bấm góp ý tự động quay về đúng **Trang 3** kèm vòng khoanh chuẩn vị trí (`contentRect`).

## 13. Chia sẻ Màn hình P2P Độ trễ thấp (`WebRTC Screen Share`)
- [ ] **13.1 Chia sẻ màn hình kèm âm thanh & Chế độ Phim / Rõ chữ:**
  - *Thao tác:* Ở tab **Tệp** (hoặc vùng chiếu trống), chọn preset **Phim / Mượt (60fps)** hoặc **Slide / Rõ chữ**, bấm **Bắt đầu chia sẻ** và chọn tab trình duyệt/màn hình (tích *Share audio* nếu chia sẻ phim/nhạc).
  - *Kỳ vọng:* Màn hình xuất hiện gần như tức thì trên máy khác qua WebRTC P2P (`playoutDelayHint = 0`, `3.5 Mbps`), có nút bật/tắt tiếng riêng cho người xem và số liệu FPS/Bitrate/RTT hiển thị trong bảng Telemetry.
- [ ] **13.2 Vẽ chú thích trực tiếp lên màn hình đang chia sẻ & Dừng chia sẻ:**
  - *Thao tác:* Bật chế độ **Chú thích** dùng **Laser / Bút** vẽ trực tiếp lên luồng chia sẻ màn hình, sau đó bấm **Dừng chia sẻ**.
  - *Kỳ vọng:* Nét vẽ khớp vị trí nội dung giữa máy chia sẻ và máy xem; khi dừng chia sẻ toàn phòng trở về trạng thái chờ sạch sẽ.

## 14. Hệ thống Chú thích Thông minh & Tách nhịp Cục bộ (MP4 / Tài liệu / Ảnh)
- [ ] **14.1 Tách nhịp ghi chú cục bộ (`Tách nhịp ghi chú`) & Quay lại trực tiếp (`⚡ Quay lại trực tiếp`):**
  - *Thao tác:* Khi Host đang chiếu MP4 đang chạy hoặc trình chiếu Word/PowerPoint/Excel, Guest có quyền vẽ (không có quyền ĐK) bấm **Tách nhịp ghi chú** (hoặc tự bấm Pause / Tua / Sang trang khác); dùng công cụ **Mũi tên (`arrow`)** hoặc **Khung (`rect`)**, chọn loại **❓ Hỏi đáp** và bấm **Lưu góp ý**. Sau đó bấm **⚡ Quay lại trực tiếp**.
  - *Kỳ vọng:* Video/slide của Host và người khác không bị gián đoạn; nét vẽ nháp chỉ nằm cục bộ trước khi lưu; khi lưu xong nét vẽ + ghim `#1` giữ nguyên ngay tại mốc/trang đó; bấm **Quay lại trực tiếp** video/slide của Guest tự bắt kịp đúng giây/trang hiện tại của Host.
- [ ] **14.2 Giữ nét vẽ hiển thị theo ngữ cảnh, Phản hồi theo luồng (`Replies`), Xử lý (`Resolved`) & Lọc thông minh:**
  - *Thao tác:* Khi video phát qua mốc có góp ý (hoặc chuyển tới đúng trang tài liệu/ảnh), quan sát ghim `#N` và nét vẽ trên màn hình; bấm ghim `#1` hoặc mở tab **Ghi chú** để lọc theo loại / **Chưa xử lý**, gửi câu trả lời trong luồng và bấm **Đánh dấu đã xử lý**.
  - *Kỳ vọng:* Nét vẽ đã lưu tự hiện khi đúng ảnh/trang/khoảng thời gian video (có thể bật/tắt bằng nút con mắt); mọi người nhận được trả lời và trạng thái đã xử lý realtime qua Socket.IO; nút **Xóa phòng** hoạt động bình thường (`200 OK`, không còn lỗi `FST_ERR_CTP_EMPTY_JSON_BODY`).
- [ ] **14.3 Mời Host xem trang / mốc đang xem riêng (`Mời xem trang này`):**
  - *Thao tác:* Khi Host đang chiếu Trang 1, Guest B tự tách nhịp xem riêng Trang 3 (hoặc mở thẻ ghi chú bất kỳ) rồi bấm **Mời xem trang này** / **Mời xem ghi chú này**. Ở máy Host thử bấm **Bỏ qua**, sau đó B mời lại và Host bấm **Đưa phòng tới đây**.
  - *Kỳ vọng:* Host nhận thẻ thông báo nổi trên vùng chiếu; khi bấm **Bỏ qua** phòng giữ nguyên Trang 1 và B nhận toast phản hồi; khi bấm **Đưa phòng tới đây** cả phòng chuyển ngay tới Trang 3 / ghi chú đó và máy B tự thoát chế độ tách nhịp để đồng bộ trực tiếp cùng phòng.
