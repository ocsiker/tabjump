# TabJump v0.3 cho Vivaldi (Linux) - bản mod, không cần extension

- **Alt+Q**: tìm tab đang mở. Gõ không cần dấu, tab dùng gần nhất lên đầu, Enter là nhảy tới tab **và chuyển sang đúng workspace** chứa tab.
- **Alt+B**: tìm bookmark.
- Giao diện Sáng / Tối / Tự động (theo theme Vivaldi).

## Cài đặt

```bash
cd mod-v0.3
sudo bash install.sh
```
Thoát hẳn Vivaldi rồi mở lại.

- Script tự thêm hook cho apt (Debian/Ubuntu/Mint) hoặc pacman (Arch): sau mỗi lần Vivaldi cập nhật, mod được cài lại, bạn chỉ cần khởi động lại Vivaldi. Hook chỉ kiểm tra; nếu mod vẫn còn nguyên thì nó không làm gì. Không muốn hook thì cài bằng `sudo bash install.sh --no-hook`.
- Fedora/openSUSE (không có hook): sau mỗi lần Vivaldi cập nhật, chạy `sudo /usr/local/share/vivaldi-tabjump/install.sh --auto`.
- Script cũng tự xoá mod 0.2 và cầu nối (bridge) của bản extension nếu còn sót.
- Nếu đã cài extension TabJump: gỡ nó trong `vivaldi://extensions` để Alt+Q không bị trùng.
- Gỡ mod và hook: `sudo bash install.sh --uninstall`

## Cách dùng

| Phím | Tác dụng |
| --- | --- |
| `Alt+Q` | Mở tìm tab. Bấm tiếp `Alt+Q` để chọn dòng kế. Đang ở bookmark thì chuyển về tab |
| `Alt+B` | Mở tìm bookmark. Đang ở tab thì chuyển sang bookmark |
| Gõ chữ | Tìm theo tiêu đề, tên miền, workspace (bookmark: cả thư mục). Gõ không dấu, gõ tắt được: `ytb` ra YouTube, `gd` ra Google Docs. Chữ khớp được in đậm |
| Không có kết quả | Hiện dòng "Tìm ... trên Google", Enter là mở tab tìm kiếm Google |
| `↑` `↓`, `Tab`, `Shift+Tab`, `PageUp/Down` | Chọn |
| `Enter` / click | Tab: nhảy tới. Bookmark: nếu đã mở thì nhảy tới tab đó, chưa thì mở tab mới |
| `Shift+Enter` | Bookmark: mở ngay ở tab đang xem |
| `Shift+Delete` / chuột giữa / ✕ | Đóng tab |
| `Esc` / click ra ngoài | Đóng popup |
| Nút ◐ dưới popup | Đổi giao diện: Tự động → Sáng → Tối |
| Nút `?` dưới popup | Hiện thông tin chẩn đoán |

Tab đang xem nằm cuối danh sách, nên Alt+Q rồi Enter ngay là quay về tab vừa dùng.

## Khi có lỗi

Mod tự hiện một khung viền cam ở cuối màn hình với thông tin chẩn đoán (có nút Copy). Chụp màn hình khung đó hoặc bấm Copy rồi dán gửi lại.

Đổi phím tắt: sửa `hotkeyTabs` / `hotkeyBookmarks` (vị trí popup: `top`) ở đầu `tabjump.js` rồi chạy lại `install.sh`.

## Về lỗi font ở bản 0.2

Bản này được viết để không thể đụng tới font của Vivaldi:
- File chỉ có ký tự ASCII (chữ tiếng Việt viết dạng `\u...`), thẻ script có `charset="utf-8"`.
- Lúc Vivaldi mở, mod không thêm CSS hay phần tử nào. CSS chỉ được nạp khi bấm Alt+Q/Alt+B, và chỉ áp vào popup của mod.
- Mod chờ giao diện Vivaldi dựng xong rồi mới chạy.
