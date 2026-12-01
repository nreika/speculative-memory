# ノート側の作業: 2台目のカメラ（内蔵カメラ）の1枚を返す口

2026-11-06。MAIN の REFERENCE CUTOUT（参照画像の切り抜き）用。メイン PC 側は実装済みで、ノートのブリッジ `native_input.py`（:8767）だけ未対応。

## 目的
USB カメラをライブ入力に使っている間に、**ノートの内蔵カメラ**から静止画を1枚取り、MAIN でペンで囲んで切り抜き、参照画像として使う。内蔵カメラの画像は **NOW にも履歴にも入れない**（参照専用）。

## 追加する口
```
GET /api/input/aux-frame?cameraIndex=N      （N = 0..3、Authorization: Bearer <既存のトークン>）
```
いまの `/api/input/frame` と同じ認証。クエリは `cameraIndex` だけ。

### 応答（200、JSON）
```json
{"schema":1,"cameraIndex":0,"capturedAt":"2026-11-06T09:00:00.000Z","image":"data:image/jpeg;base64,...","sha256":"<image のバイト列の sha256 hex>","width":1280,"height":720}
```
- `cameraIndex` は要求と同じ値。`image` は JPEG か PNG の data URL（最大 8192×8192）。`sha256`・`width`・`height` は画像の中身と一致させる（メインが検証する）。
- `capturedAt` は撮った時刻。**10秒より古いと拒否される**。

### エラー
- `404`: この口がない（メインは「ノートのブリッジが未対応」と表示する）。
- `409`: そのカメラがライブ入力で使用中、または開けない（メインは「別のカメラを選んで」と表示する）。
- そのほかの 4xx/5xx はそのまま失敗として表示する。

## 実装の注意
- ライブ入力のカメラ（USB）のストリームを止めない・切り替えない。内蔵カメラは別の `cv2.VideoCapture(index)` で開く。開いたままにするか、毎回開いて閉じるかはノート側の判断でよい（毎回開くと1〜2秒かかるが、MAIN の Grab は手動なので問題ない）。
- 要求された index がライブ入力の index と同じなら、409 を返す（同じカメラを二重に開かない）。
- 何もディスクに保存しない。履歴（History）にも記録しない。
- Windows でカメラ番号が入れ替わることがある。MAIN の Laptop camera 0〜3 から選び直せる。

## 確認方法（メイン PC から）
MAIN（`http://127.0.0.1:3000/control/`）の REFERENCE CUTOUT で `Laptop camera N` を選び Grab。内蔵カメラの画像が出れば完了。ライブ入力の映像（INPUT のプレビュー）が止まらないことも確かめる。
