# Zalo OA Chat Exporter (extension)

Kéo & giải mã **lịch sử hội thoại OA** (`oa.zalo.me`) về file JSON, chạy bằng **chính phiên đăng nhập** của bạn ngay trong trình duyệt.

> [!WARNING]
> Chỉ dùng cho OA của **chính bạn**, dữ liệu nội bộ. Đây là tự động hoá trang OA → có thể chạm điều khoản Zalo và làm OA bị gắn cờ nếu chạy quá nhanh. Dữ liệu là **thông tin khách hàng** (Nghị định 13/2023) — giữ nội bộ, bảo mật. Chạy chậm, có throttle.

## Cơ chế (tóm tắt)

- Chạy **same-origin** trên `oa.zalo.me` → request tự mang **cookie phiên**, không cần copy cookie.
- Tự **mã hoá param** và **giải mã response** bằng WebCrypto, tái hiện class `Dq` của OA:
  AES-CBC, PKCS7, IV cố định `0b16212c63584d420b16212c63584d42`, key = bytes UTF-8 của **Ek**.
- Endpoint dùng:
  - `POST /chat/api/v3/conversation/get-list` — param `{limit:20, offset, oaId, flags:[], type:2}`, tăng `offset` 20/lần, dừng khi `conversations:[]`.
  - `POST /chat/api/v3/message/get-list` — lô **đầu** param `{limit:20, oaId, convId, position:"BEFORE"}` (KHÔNG có cursorToken); lô sau thêm `cursorToken` = token của tin **cũ nhất** trong lô trước. Dừng khi `isEnd:true`.

## Cài

1. Chrome → `chrome://extensions` → bật **Developer mode**.
2. **Load unpacked** → chọn thư mục `oa-exporter/`.
3. Mở tab `oa.zalo.me` (đã đăng nhập OA), rồi bấm icon extension.

## Dùng

1. **Ek**: dán key giải mã (lấy từ API/trang). Extension nhớ lại cho lần sau.
2. **oaId**: tự nhận từ URL (`?oaid=`), sửa được.
3. **Bỏ qua N hội thoại**: điểm bắt đầu. Kéo theo lô: lần 1 để 0, lần 2 để 20 (kéo từ hội thoại 21)...
4. **Số hội thoại kéo lần này**: 0 = tới hết; đặt số nhỏ (vd 3) để **thử trước**, hoặc 20 để kéo từng lô.
5. **3 loại delay (ms)** để tránh rate-limit:
   - **Delay tin**: giữa các trang tin trong 1 hội thoại (gọi nhiều nhất → để vừa phải, vd 800).
   - **Delay đổi hội thoại**: nghỉ sau khi xong 1 hội thoại (vd 1500).
   - **Delay trang DS**: giữa các lần lấy thêm 20 hội thoại (vd 1500).
6. **Ghi file mỗi N**: tự tải 1 file NDJSON sau mỗi N hội thoại xong (0 = tắt auto). Với 20k nên để lớn (100–500) tránh sinh quá nhiều file.
7. **Bắt đầu** → xem tiến độ. Cuối cùng bấm **Tải NDJSON / CSV / log** để lấy toàn bộ từ DB.

- Chạy nền kể cả khi đóng popup — **giữ tab oa.zalo.me mở**.
- Đứt/đóng máy → mở lại, bấm **Bắt đầu** để **chạy tiếp**. Hội thoại đã có tin **tự bỏ qua** → an toàn khi lặp/đứt.
- **Xoá** để xoá toàn bộ DB, chạy lại từ đầu.

## Lưu trữ & log

- **Kho chính = IndexedDB** (`zalo_oa_export`), bền qua reload/crash, chống trùng theo `messageId`, query được theo `convId`/`timestamp`.
  - store `conversations` (keyPath `convId`), `messages` (keyPath `messageId`; index `convId`, `timestamp`), `logs`, `meta`.
- **Log chạy + log lỗi** ghi vào store `logs` (kèm `console`). Hội thoại lỗi được **bỏ qua, không dừng cả run**, và ghi vào log để retry.
- **Tự ghi file theo batch**: sau mỗi `flushEvery` hội thoại → tải 1 file `zoa_msgs_convA-B_*.ndjson` (mỗi dòng 1 tin).

## Định dạng xuất

Mỗi nút xuất ra **2 file**: danh sách hội thoại + tin nhắn.

- **NDJSON** (chính) — `zoa_conversations_*.ndjson` (1 hội thoại/dòng) và `zoa_messages_*.ndjson` (1 tin/dòng). Nhẹ RAM, dễ import DB.
- **CSV** — `zoa_conversations_*.csv` (`convId, userId, convType, displayName, aliasName, timestamp, totalUnread, avatar`) và `zoa_messages_*.csv` (`convId, messageId, timestamp, owner, ownerId, ownerType, type, isAdmin, message`).
- **Log** — NDJSON các dòng log chạy/lỗi.

Muốn đổ vào DB công ty (MySQL/Postgres/BigQuery): import thẳng file NDJSON/CSV phía server.

## Lưu ý khi chạy thật (kiểm ở lần đầu)

- **Lô tin đầu** của mỗi hội thoại gọi **không kèm** `cursorToken` (= lấy tin mới nhất), lô sau mới thêm. Nếu lần đầu ra 0 tin, báo lại để chỉnh.
- Nếu response không có field `data` như kỳ vọng, số hội thoại sẽ ra 0 → kiểm tra lại tên field envelope.
- **Ek đổi theo phiên**: nếu đang chạy mà tin giải ra rỗng/lỗi, lấy Ek mới rồi Bắt đầu lại (hội thoại đã xong tự bỏ qua, chỉ kéo phần thiếu).
