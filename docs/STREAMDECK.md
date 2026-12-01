# Stream Deck で次の区間へ進める

シナリオCSVの `wait` 行で時計が止まったとき、ラップトップ側の Stream Deck のボタンで次の区間へ進めるための設定手順です。`wait` 行の書き方は `scripts/operator-scenario/SCENARIO-AUTHORING-GUIDE.md` を参照してください。

## 仕組み

- Stream Deck はラップトップにつながっていて、ラップトップで Elgato の Stream Deck アプリが動いています。
- アプリは Tailscale 経由でメインPCの Node サーバー `http://emergent-2:3000` を呼びます。短い名前で届かないときは、メインPCの `tailscale status` に出る Tailscale 上の名前に置き換えてください（IPアドレスは書かないこと）。
- シナリオが `wait` 行で止まっていて、かつ生成が動いていないときだけ「NEXT OK」（ready）になります。生成中は NEXT が拒否されます（仕様）。
- `timeoutSec` を付けた wait は、時間が過ぎると生成中でも自動で進みます。

## サーバーのAPI

どちらもヘッダー `X-Streamdeck-Token: <合言葉>` が必要です。

### `GET /api/streamdeck/status`

```json
{"schema":1,"ready":false,"waiting":true,"generating":true,"text":"WAIT 2/3",
 "scenario":{"id":"…","state":"waiting","segment":2,"segments":3,"waitLabel":"…","waitingSec":12,"timeoutSec":null,"elapsedSec":30,"durationSec":90},
 "generation":{"active":true,"lastResult":"completed","lastCaptureId":"…","lastEndedAt":"…"}}
```

`ready` は「待機中 かつ 生成中ではない」ときだけ `true` です。

### `POST /api/streamdeck/next`

| 結果 | 内容 |
|---|---|
| 200 | `{"ok":true,"advanced":true,"segment":3}` 次の区間へ進んだ |
| 409 | `{"ok":false,"reason":"not_waiting"}` 待機中ではない |
| 409 | `{"ok":false,"reason":"generating"}` 生成中なので拒否 |
| 401 | トークンが無い、または違う |
| 503 | サーバーにトークンが設定されていない |

### 合言葉（トークン）

- メインPCとStream Deckの間だけで使う合言葉（パスワードのような文字列）です。知らない機械から勝手に NEXT を押されないためのものです。
- **Claude（AI）のトークンや使用量とは関係ありません。** 作品の本番の動き（撮影・生成・画面・シナリオ・Stream Deck）は Claude を使わないので、Claude の使用量の上限が来てもそのまま動きます。
- 値はメインPCの `.env.local` にある `STREAMDECK_TOKEN` です。この文書にも、リポジトリにも書かないでください。メインPCの `.env.local` から値をコピーして、Stream Deck のプラグイン設定にだけ貼ります。

## セットアップ

1. ラップトップの Stream Deck アプリで、Elgato Marketplace から HTTP リクエストを送れるプラグインを入れます（例: 「API Request」。ほかにも同種のプラグインがあります）。必要な機能は、カスタムヘッダー、POST、定期的な取得（ポーリング）、JSONの項目による判定です。設定項目の名前はプラグインごとに違うので、プラグインの設定画面で読み替えてください。
2. キー1「STATUS/READY」
   - 動作: GET `http://emergent-2:3000/api/streamdeck/status`
   - ヘッダー: `X-Streamdeck-Token` に合言葉
   - 2秒ごとに取得し、JSON の `ready` が `true` ならアイコンを点灯（緑、「NEXT OK」）、それ以外は消灯（暗い表示）にします。
   - 余裕があれば `text`（例: `WAIT 2/3`）をキーに表示します。
3. キー2「NEXT」
   - 動作: POST `http://emergent-2:3000/api/streamdeck/next`、ヘッダーは同じ。
   - プラグインが対応していれば、1つのキーで「状態表示」と「押したら POST」を兼ねても構いません。

## 動作確認

1. ラップトップのターミナルで次を実行し、JSON が返ることを確認します（`…` は合言葉）。
   ```
   curl -H "X-Streamdeck-Token: …" http://emergent-2:3000/api/streamdeck/status
   ```
2. メインPCの MAIN で `wait` 行を含むCSVを読み込み、Play します。
3. `wait` 行に達して時計が止まり、生成が動いていなければ、キー1が点灯します。
4. NEXT キーを押すと、次の区間へ進みます（MAIN の状態表示が「segment n/m」になります）。

## うまくいかないとき

- 401: 合言葉が違う、またはヘッダー名の綴りが違う。`.env.local` の `STREAMDECK_TOKEN` をコピーし直す。
- 503: メインPCの `.env.local` に `STREAMDECK_TOKEN` が設定されていない（設定後にサーバーの再起動が必要）。
- タイムアウト・つながらない: Tailscale がオフ、名前が違う、またはファイアウォール。メインPC側にはラップトップ向けのファイアウォール規則が作成済みなので、まず `tailscale status` で両方がオンラインか確認する。
- 生成中にキーが点灯しない: 仕様です。生成が終わると点灯します（その間 NEXT を押すと 409 `generating` で拒否されます）。
- 409 `not_waiting`: シナリオが `wait` 行で止まっていない。MAIN の状態を確認する。
