# Fauve · Thiết kế luồng xem chung

## Phân tích mã nguồn

App.tsx chọn màn hình theo phiên Zustand và tham số `join` hoặc `room`. AuthPage nhận mã mời trước khi đăng nhập. DashboardPage lấy phòng từ API và có thể đọc dữ liệu đã lưu khi ngoại tuyến. RoomPage kết nối Socket.IO, quản lý nguồn chiếu và truyền quyền đến StageView cùng RoomDrawer. Việc tải tệp qua uploadStore và máy chủ được giữ nguyên.

Ba điểm gây mất thời gian trong giao diện cũ là lời chào giống nhau ở cả ba chế độ đăng nhập, nút tải tệp nằm sâu trong ngăn bên và hàng tab phải cuộn ngang trên điện thoại. Bản sửa dùng tiêu đề theo từng tác vụ, đưa bộ chọn tệp gốc của trình duyệt ra màn hình chờ và hiển thị bốn nhóm chức năng cùng lúc. Sau khi chọn tệp, RoomPage mở thư viện. Nút Chiếu đóng ngăn bên để người dùng thấy kết quả ngay.

RoomPage được tải bằng React.lazy. Trong bản build kiểm tra, JavaScript đầu vào giảm từ 515,81 xuống 345,70 kB trước gzip. Mã phòng chiếu nằm trong tệp riêng 170,68 kB. Service worker vẫn lưu cả hai tệp và ảnh minh họa để dùng ngoại tuyến.

## Bố cục và nhận diện

Máy tính dành một nửa trang đăng nhập cho cảnh minh họa. Điện thoại thu cảnh thành dải ảnh và ẩn khi chiều cao không quá 740 px.

```
Màn hình rộng                       Điện thoại
┌─────────────────┬──────────────┐   ┌──────────────┐
│ Fauve           │ Ngôn ngữ     │   │ Fauve     VI │
│ Hồ lúc hoàng hôn│ Tiêu đề      │   │ Dải ảnh      │
│ Nét vẽ và tên   │ Chọn chế độ  │   │ Chọn chế độ  │
│ người góp ý     │ Biểu mẫu     │   │ Biểu mẫu     │
└─────────────────┴──────────────┘   └──────────────┘
```

Vòng bút quanh thuyền và con trỏ có tên minh họa chức năng góp ý cùng nhau. Các chi tiết đó chỉ có trên trang đăng nhập. Khi đã chiếu nội dung, vùng xem giữ nền đen và hệ tọa độ vẽ hiện có. Dùng phông hệ thống, tiêu đề đăng nhập 32–41,6 px ở cỡ chữ mặc định, nội dung biểu mẫu 16 px và mã phòng dùng chữ đơn cách.

## Bảng màu của Fauve

Đây là màu do dự án chọn. Bảng màu mẫu của Apple Design dùng xanh dương cho hành động chính. Fauve giữ màu cam để đồng bộ với biểu tượng phát.

| Biến CSS | Sáng | Tối |
| --- | --- | --- |
| `--bg-cell` | `#ffffff` | `#1c1c1e` |
| `--bg-grouped` | `#f5f5f8` | `#101014` |
| `--label` | `#191921` | `#ffffff` |
| `--label-2` | `#54545f` | `#c2c2cc` |
| `--placeholder` | `#62626d` | `#bdbdc8` |
| `--accent` | `#f97316` | `#ff9f0a` |
| `--accent-fill` | `#c13e12` | `#c13e12` |
| `--accent-text` | `#a5320c` | `#ffac70` |
| `--fill-2` | `rgba(120, 120, 128, 0.12)` | `rgba(120, 120, 128, 0.24)` |

### Độ tương phản tính bằng contrast.mjs

| Cặp đo | Sáng | Tối |
| --- | ---: | ---: |
| Chữ chính trên nền nhóm | 16,05 | 18,98 |
| Chữ phụ trên thẻ | 7,47 | 9,63 |
| Chữ phụ trên nền nhóm | 6,87 | 10,74 |
| Chữ gợi ý trên nền trường mặc định | 4,84 | 7,78 |
| Chữ trắng trên nút cam | 5,30 | 5,30 |
| Chữ nhấn trên nền nút phụ | 5,96 | 6,92 |
| Chữ nhấn trên thẻ | 6,86 | 9,23 |

Để đo lại, sao chép CSS sang tệp tạm và chuẩn hóa bộ chọn chế độ tối theo cú pháp mà trình đọc CSS của skill nhận diện. Lệnh dưới đây chạy ở thư mục gốc. Các tỷ lệ này chỉ áp dụng cho các cặp nêu trên, không bao gồm chữ phủ lên video tùy ý.

```sh
css=$(mktemp -d)/theme.css
sed '/^@media (prefers-color-scheme: dark) {$/,/^}/s/^  :root {/  :root:not([data-theme="light"]) {/' client/src/index.css > "$css"
node .agents/skills/apple-design/scripts/contrast.mjs "$css" --tokens docs/fauve-ui.md
```

## Cơ sở thiết kế

Các mục dưới đây thuộc bộ tài liệu trong `.agents/skills/apple-design/references/hig/`.

- `layout.md › Visual hierarchy` và `Adaptability` hướng dẫn sắp xếp nội dung theo tác vụ và diện tích khả dụng.
- `toolbars.md › Best practices` hướng dẫn chọn các mục cần hiển thị khi chiều rộng hạn chế.
- `typography.md › Conveying hierarchy` và `buttons.md › Style` hướng dẫn phân cấp tiêu đề và hành động chính.
- `accessibility.md › Vision`, `color.md › Inclusive color` và `dark-mode.md › Best practices` là cơ sở để kiểm tra độ tương phản, ghép nhãn với biểu tượng và theo giao diện hệ thống.

## Phòng xem chung và tài khoản

Khi chưa có nguồn chiếu, người dùng chọn trình duyệt, màn hình hoặc tệp. Sau khi bắt đầu chiếu, thanh điều khiển xuất hiện cùng nội dung. Trên máy tính, nút ở cuối thanh tiêu đề thu gọn bảng bên. Trên điện thoại dọc, bốn mục nằm dưới vùng chiếu. Với cửa sổ thấp hơn 560 px, nút bảng bên chuyển lên thanh tiêu đề.

```
Máy tính                                Điện thoại dọc
┌─────────────────────────┬───────────┐  ┌─────────────────────┐
│ Tên phòng · Mã mời      │ Gọi · Mời │  │ Tên · Mã mời · Gọi │
├─────────────────────────┼───────────┤  ├─────────────────────┤
│ Điều khiển · Chú thích  │ Bốn mục   │  │ Chế độ · Công cụ   │
│ Bút · Màu · Lưu góp ý   │           │  │                     │
│                         │ Nội dung  │  │     Vùng chiếu      │
│       Vùng chiếu        │ mục chọn  │  │                     │
│                         │           │  ├─────────────────────┤
│ Điều khiển phát         │           │  │ Điều khiển phát     │
└─────────────────────────┴───────────┘  │ Ghi chú · Tệp · Chat│
                                         │ Thành viên          │
                                         └─────────────────────┘
```

- **Chú thích.** DrawingTools dùng chung cho chế độ thường và toàn màn hình. Nút màu hiển thị cả màu lẫn độ dày hiện tại. Với ảnh và MP4 nhỏ, kích thước phần tử phủ toàn vùng chiếu và `object-fit: contain` giữ tỷ lệ theo cùng phép tính với AnnotationCanvas. MiniStrokePreview giới hạn vùng SVG theo tỷ lệ ảnh xem trước để nét vẽ không tràn vào viền đen.
- **Chat.** Tin của cùng người gửi trong khoảng dưới hai phút được nhóm chung. Enter gửi, Shift + Enter xuống dòng. Nếu người dùng đang đọc lịch sử, nút xem tin mới thay cho việc cuộn tự động. Bản nháp được giữ lại nếu máy chủ không xác nhận gửi thành công.
- **Thành viên.** Danh sách và công tắc phân quyền nằm trước nhóm cuộc gọi. Số liệu kết nối nằm trong mục có thể mở rộng.
- **Hồ sơ và bảo mật.** Hai mục riêng trong cùng cửa sổ. Đóng cửa sổ sẽ bỏ các trường chưa lưu. Sheet dùng phần tử dialog của trình duyệt để quản lý tiêu điểm, phím Escape và cửa sổ trên cùng trong chế độ toàn màn hình. Tham khảo `sheets.md › Best practices`, `alerts.md › Best practices` và `text-fields.md › Best practices`.
- **Ngoại tuyến.** Khi chưa có dữ liệu, giao diện chỉ dẫn cách tải ghi chú. Khi có dữ liệu, chọn thẻ ghi chú để xem khung hình đã lưu.

Các lựa chọn về bố cục, ánh xạ phím và ngưỡng kích thước trong phần này là quyết định thiết kế cho Fauve. Chế độ Demo mô phỏng trình duyệt tại máy phát triển. Cần kiểm tra riêng phiên Neko thật và cuộc gọi trên thiết bị có camera, micro.
