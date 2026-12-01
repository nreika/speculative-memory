# 引き継ぎメモ（Speculative Memory）

詳細は docs/HANDOVER-DETAIL.md（1回の撮影の流れ、API、設定、画面、運用、ログ、テスト、決定の理由、用語集）。

最終更新: 2026-11-06 16:10 ごろ（10章の変更記録と直近の状態、8章の「直したもの」と残課題、5章の検査・再試行の説明を、11-06 14:45〜16:10 の作業で更新）。別アカウントの Claude Code が、メモリ・会話履歴なしで作業を引き継ぐためのメモ。最初に全部読む。
このリポジトリは GitHub で公開（public）。秘密・個人が写った画像は絶対にコミットしない。
古い経緯（TouchDesigner 時代など）は末尾の「付録: 過去の経緯」にまとめた。旧版は git 履歴にある。

---

## 1. 最初に必ず守ること

これらはユーザーが何度も怒った件から来ている。例外なし。

### 進め方
1. **確認するのは次の4つだけ**: 削除、コミット、公開（push・Funnel・共有）、課金が走る実行。それ以外は決めて、実行して、報告する。「許可聞きすぎ」と言われた。推奨案を選んで進める。
2. **課金 API は使わない**（Gemini など）。既定の構成は全部ローカル（ComfyUI + Ollama）。`GEMINI_API_KEY` が `.env.local` にあっても呼ばない。課金が走る処理を無目的に回さない。課金が実際に起きたときだけ金額を報告する。
   - **例外**: ユーザーが「Gemini で生成して」と明示したときだけ、その回数だけ走らせる（2026-11-06 は 14:57 まで Gemini で走り、その後 Local に戻した。10章）。走らせる前に、自動生成が止まっていること（`submissionHold: true`）を確認する。chain のまま Generate を押すと、結果が出るたびに次の課金が走り続ける。
   - **画面の Recognition / Generation が「Gemini (paid)」になっていないか、最初に必ず見る**（5章「バックエンドの選択」）。ログの起動行の `Generation backend: local` は既定値で、画面の選択を表さない。
3. ユーザーが止めたものは、ユーザーが再開を言うまで動かさない。

### サーバー操作
4. Node サーバー・ComfyUI・Ollama の再起動は、確認なしでやってよい。ただし **Node は必ず `scripts/safe-restart.ps1` で**行う（手で kill しない）。
5. **再起動したら必ず新しい PID と開始時刻を `Get-CimInstance Win32_Process` で確認する**。「再起動した」と報告したのに実は起きていなかった件で、丸一日混乱した。確認前に「反映された」と言わない。
6. 入力選択（input select）が pending の間、およびオペレーターが入力を変えて2分以内は再起動しない。再起動は撮影の合間だけ（スクリプトも撮影中は拒否する）。
7. テストの `/api/generate` POST は必ず `test:true` を付ける（本番の画面に出ないため）。
8. **git は常に `git -c maintenance.auto=false -c gc.auto=0 ...`**（.git に緩いオブジェクトが多く、自動整理で固まる）。

### 公開リポジトリのルール
9. コミットしない物: `.env.local`（APIキー・パスワード）、`captures/`、`logs/`、録画（*.mov）、人が写った写真。データは `C:\Users\nmrei\GitHub\speculative-memory_data` に置く（リポジトリの外）。
10. 秘密（キー・トークン・パスワード・`PUBLIC_*` の値）を画面・ログ・報告に出さない。`.env.local` はキー名だけ見る。個人名・個人の IP も書かない。
11. 壊れた画像（人や腕が重複、顔が崩れた、構図がずれた）を公開しない。検査で落とし、再試行し、だめなら NOW のコピーを出す。

### 生成の考え方（ユーザーが決めたこと）
12. **人物ルール**: 生成画像に人が出てよいのは、直近（約10分以内）に部屋にいた人だけ。出すならその人本人。正面フレームがなければ後ろ姿。**見知らぬ人を作らない**。無人の部屋は自然な状態であり、無人のままでよい。直近の人物が出るかどうかは Presence が決める。遠い人・端の人・後ろ向きの人には顔参照を使わない。
13. 直近の映像にある**物**は出てよい。持っていた物は手放してよい。物の重複は禁止。
14. **Tone** = 大きいが日常の動き。芝居がかった動きにしない。**Presence** = どれだけ存在するか（0 = 無人の部屋 … 1 = 中央）。時間距離（±N 秒）が大きいほど変化も大きくする。
15. 画面に出る文章（プロンプト、キャプション、状況・履歴のテキスト）は**日本語**。UI の枠（ボタン名など）は英語。
16. 展覧会を意味する語（ユーザーが禁止した語）は使わない。「作品」「画面」「Auto の生成」と言う。

### 確認の仕方
17. **自分の目で確かめる前に「反映された」「直った」と言わない。** 実際の画面（スクリーンショット）、アーカイブされたプロンプト、生成 PNG を自分で見る。サブエージェントの報告も鵜呑みにしない。
18. 生成された人物を「勝手に作った人」と判断する前に、直近10分のキャプチャ画像を確認する（本当にいた人かもしれない）。
19. 自律で回すときは、QA ループ（プロンプトと画像を読む）を回し続ける。

### 並列作業
20. サブエージェントを並列で使い、モデルは作業ごとに選ぶ（難しい設計だけ重いモデル、機械的な作業は軽いモデル）。メインのスレッドはいつでもユーザーに返事できるようにしておく。
21. **同じファイルを2つのエージェントに触らせない。**
22. 入力やマッピングを試すエージェントは、終わったら必ず元に戻す。**シナリオが画面レイアウトを持っている間は、実際の出力に触らない。**
23. ユーザーは、途中経過の説明、中間報告、正直な失敗報告を求める。黙って長く作業しない。

---

## 2. 構成

```
ノートPC（カメラ入力 + 状況認識）          メインPC emergent-2（生成 + 配信）
  native_input.py :8767  ── カメラ ───────▶ Node サーバー :3000（scripts/server-bootstrap.mjs）
  MJPEG プレビュー                          ComfyUI（turbo）:8001
  Ollama qwen3-vl:4b :11434 ◀── 状況認識 ── 公開ゲート :3443
                                              └ Tailscale Funnel → https://emergent-2.taila81ee8.ts.net
```

### メインPC（emergent-2）
- **Node :3000**: `scripts/server-bootstrap.mjs` が `server.ts` を起動する。キャプチャ、生成、検査、保存、配信、Control 画面、シナリオ実行を全部担当。ログは `logs/server.log`、`logs/server.err.log`。
- **ComfyUI :8001**（turbo）: モデル `qwen_image_2.1_turbo_int8`、8 steps、cfg 1。実験フォルダ `C:\Users\nmrei\claude-code\qwen21-turbo-lab\`（`launch-comfy8001.ps1`）。ComfyUI Desktop の :8000 は使わない・自動起動もしない。
- **公開ゲート :3443**: Node と同じプロセス内の第2サーバー（`server/publicGate/`）。許可リスト方式で :3000 に中継する。Funnel は :3443 だけ。**:3000 を Funnel に出さない。**
- RTX 4090 24GB。ComfyUI は VRAM を使うので、重いローカル LLM を同時に動かさない。

### ノートPC
- **カメラブリッジ** `native_input.py` :8767（Tailscale 経由）。カメラ映像と MJPEG プレビューを出す。コードはノート側にある（このリポジトリにはない）。トークンはノート側とメインの private 設定にあり、リポジトリに書かない。
- **Ollama** :11434、モデル `qwen3-vl:4b`。メインからだけ受信を許可。呼び出しは `think:false`（付けないと思考で上限に達し回答が空になる）。
- 起動アイコンとログオン自動起動の手順は `docs/LAPTOP-LAUNCHER.md`（メインは対応済み。ノート側の対応状況はノートで確認すること）。

### .env.local のキー名（値は見ない・書かない）
`GENERATION_BACKEND`（local）, `COMFYUI_URL`, `COMFYUI_*`, `OLLAMA_URL`, `VLM_MODEL`, `OLLAMA_KEEP_ALIVE`, `QA_ENABLED`, `PUBLIC_BASE_URL`, `GENERATION_ARCHIVE_DIR`, `REF_FRAMES_*`, `TURBO_*`, `BROWSER_DISPLAY_*`, `OPERATOR_RUNTIME`, `OPERATOR_CONTROL_DIRECTORY`, `TD_CONTROL_*`, `PUBLIC_OUTPUT_PASSWORD`, `PUBLIC_COOKIE_SECRET`, `PUBLIC_CAPTURE_TOKEN`。
`GEMINI_API_KEY` と `TOUCHDESIGNER_UDP_*` は古い構成の名残（使わない）。

### データフォルダ `C:\Users\nmrei\GitHub\speculative-memory_data`
| 場所 | 中身 |
|---|---|
| `captures_sorted/`, `ref-frames/` | キャプチャ済みの NOW 写真、参照フレーム（人が写る。公開しない） |
| `generations/<日付>/<id>/` | 1回の生成のアーカイブ。`NOW`、`A`、`B`、`C` の画像、`prompts.json`（全プロンプトと検査結果）、`README`（キャプション・状況）。落ちたものは `generations/rejected/` |
| `experiments/` | 実験・QA メモ（例 `qa-watch-2026-10-21.md`） |
| `operator-control/` | `scenarios/`（ライブラリ）、`scenarios/browser-imports/<uuid>/`（取り込んだ CSV）、`input-selection.json`、`state.json`、`scenario-events.jsonl` |
| `sequences/<フォルダ>/` | Fixed sequence の連番画像（例 `demo`） |
| `models/` | `yunet/`（顔検出）, `hand_landmarker.task`, `person-detector/` |
| `test_set/`, `recordings/`, `mobile_shots/` ほか | テスト素材・録画 |

リポジトリ内の `models/yolo/` は実験で、**使っていない**。

---

## 3. 起動と停止

- **デスクトップのショートカット「Speculative Memory」** → `scripts/launch-main.ps1`。動いていない ComfyUI :8001 と Node :3000 だけを起動し、MAIN（`http://127.0.0.1:3000/control/`）を開く。2回押しても安全。ログは `logs/launcher.log`。
- **ログオン時の自動起動**: タスク スケジューラ「SpeculativeMemory ComfyUI 8001」「SpeculativeMemory Node 3000」（`scripts/install-autostart.ps1` で登録。外すのは `uninstall-autostart.ps1`）。Windows にログオンするまでは動かない。
- **Node の再起動**: `powershell -NoProfile -File scripts\safe-restart.ps1`。
  - 撮影中、またはサーバー起動から60秒未満は拒否する。
  - 新プロセスを非表示で起動し、旧 PID を止める。30秒以内にポート 3000 と `/api/capture/status` の応答を確認する。停止時刻・復帰時刻・ダウン秒数を出すので報告に入れる。
  - **その後に自分でも確認する**:
    ```
    Get-NetTCPConnection -State Listen -LocalPort 3000,3443 | % { Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" | select ProcessId,CreationDate }
    ```
    開始時刻が「いま」であること。3000 と 3443 は同じ PID。
- **止める**: `scripts/stop-server.ps1`、またはポート 3000 の PID を停止。ComfyUI は :8001 の PID。
- **起動後の確認**: (1) MAIN が開く。(2) `GET /api/td-control/state`（ヘッダー `X-Control-Request: 1` が必要）が返る。(3) MAIN の INPUT にカメラ映像、Ollama が緑。(4) 画面 screen-1〜4（`/control/screen/screen-N`）が開き、フェードで画像が出る。(5) `logs/server.log` 末尾に `[capture] completed` が出る。
- テスト: `npx tsc --noEmit -p .` と、テストファイルごとの `npx tsx --test <file>`。**テストは `node:test` で書かれていて、vitest 用ではない**（`npx vitest run` は全ファイル「No test suite found」と表示するが、読み込みの途中で TAP の結果を出す。数えるなら `grep -c '^ *not ok'`）。`package.json` に test の script はない。vitest でまとめて走らせると見かけの失敗が出る（2026-11-06 に「4件が今日の変更で落ちた」と誤報した。tsx で1本ずつ走らせると合格）。2026-11-06 17:45 時点で本当に落ちているのは services/sceneParams.test.ts の2件だけ（HEAD でも失敗、前から）。

---

## 4. 画面と URL

すべて `http://127.0.0.1:3000` から。

| 画面 | URL | 内容 |
|---|---|---|
| **MAIN（Control）** | `/control/` | 操作の中心。INPUT、生成の Mode、Presence/Tone/時間距離、シナリオ、各種状態。リンク: Mapping、History、Manual v1.1、Scenario Guide |
| Mapping | `/control/mapping/` | screen-1〜10 に何を出すか（now / a / b / c / actual-past / generated-history / fixed 等）、フェード、ラベル・字幕の切替 |
| History | `/control/history/` | 過去の生成のタイムライン。サムネイル |
| 出力画面 | `/control/screen/screen-N` | 作品として見せる画面。ブラウザで全画面にして使う |
| Manual v1.1 | https://claude.ai/artifact/41AkBzwauWM6fzfchKqodU | オペレーター用マニュアル（Claude の Artifact）。**MAIN がここにリンクしている。内容を複製しない**。版は `docs/versions.json` |
| Scenario Guide | `/control/guide/` | シナリオ CSV の作り方。実体は `scripts/operator-scenario/SCENARIO-AUTHORING-GUIDE.md`（v1.1）。v1.0 も同じページから見られる |
| 外部提出 | `/submit/`、`/submit/guide/` | 外部の人がシナリオ CSV を出す画面（7章） |

Mapping と History はこの形のパス（末尾スラッシュあり）。リンクは `server/tdControl/index.html` にある。

### 出力画面に出るもの
- ラベル例: `A · FUTURE +30s · T1.0 P0.7 · 1 min ago`（場面、時間距離、その場面の Tone と Presence、何分前の生成か）。
- 字幕: 日本語のキャプション（その場面の動き・状況）。
- **ダブルクリックで情報表示のオン/オフ**。
- 画面ごとにフェード設定がある。skip された場面は前の画像のまま（黒に落ちない）。
- 画像が古いまま止まっていないか（stale）は、スクリーンショットで時々見る。

### 公開ゲート（:3443、Funnel 経由）で通る URL
許可リスト以外は 404/405。通るのは次だけ。
- `/control/screen/screen-N`（とその JS/CSS）、`/api/browser-outputs/screen-N`、`POST /api/display-errors`
- `/capture/?token=...`（スマホのカメラ）、`/submit/?token=...`、`/submit/guide/`
- 出力にはパスワード（cookie 12時間）が必要。顔ぼかしがオンの出力はサーバー側でぼかした画像を返す。**ブラウザ側のぼかしは匿名化ではない**。顔検出が失敗したときは原画像を出さない。

---

## 5. 生成パイプライン

### バックエンドの選択（Local / Gemini）
- 認識（VLM）と画像生成は、MAIN の左下 **Recognition / Generation** の2つのプルダウンで、それぞれ `Local` か `Gemini (paid)` を選ぶ。保存先は state の `settings.vlmBackend` / `settings.imageBackend`。
- **起動時の既定は `.env.local` の `GENERATION_BACKEND`（local）**。サーバー起動ログの `Generation backend: local` はこの既定値で、画面の選択とは別物。実際にどちらで動いたかは、生成ごとの `generate: backends: vlm=… image=…` 行と、`[usage] … gemini-…` 行（課金の記録）で見る。アーカイブの `README` にも `バックエンド:` と書かれる。
- 状態の確認: `GET /api/td-control/state`（`X-Control-Request: 1`）の `settings.vlmBackend / imageBackend`、`cost.todayJpy / todayCalls`。
- **検査（`combinedInspection.ts`）は Gemini を選んでいても Ollama（ローカル）で動いているように見える**（Gemini の `[usage]` に検査分がないため。接続先のコードまでは追っていない）。
- Gemini 選択時の費用の目安（2026-11-06 の実測）: 人がいるフレームの1回（A・B・C）で約17円（認識・計画 約5円 + 画像2枚 約12円）。無人の部屋で NOW のコピーが出る回は、画像生成がないので約9円（認識・計画のみ。計画をやり直した回）。

1回のキャプチャ（NOW 写真）から A・B（未来）と C（過去）を作る。既定は A=+30秒 / B=+30秒 / C=-30秒。1回で約50〜80秒。

1. **describePeople**（Ollama、毎回）: NOW の人・持ち物・位置・向きを JSON にする。
2. **planScenarios**: 各場面（A/B/C）の動作文と状況文を計画。日本語の字幕と画像用の動作文を作る。
3. **toneEnforce**: Tone に合わない動作（小さすぎ・大きすぎ・芝居がかり）を直す。Tone は場面ごとに設定できる。
4. **composeCoherentEdit**（`server/generation/editPrompt.ts`）: 画像編集用の短いプロンプトを組む（約1k文字）。
   - 動作は**1回だけ**書く。時間距離は1文（span sentence）。Tone 文・Presence 文。
   - 物のルール（出してよい物、重複禁止）。後ろ姿ルール（背中を向けた人は顔を描かない）。
   - **遠い人・端の人・後ろ向きの人には顔参照画像を付けない。**
5. **turbo ComfyUI :8001** で生成（qwen_image_2.1_turbo_int8、8 steps、cfg 1）。cfg 1 なのでネガティブプロンプトは効かない。
6. **検査**（`combinedInspection.ts`、VLM 1回 + CPU）:
   - 人数、`face-on-back`（背中向きの人に顔が出た: YuNet）、body coherence（VLM）、`person_moved` / `person_too_large` / **`person_resized`**（人の大きさが NOW と違う。顔の高さ、取れなければ枠で比べる。60秒以内 0.85〜1.15、5分以内 0.75〜1.33、それより古いと 0.55〜1.6）、**`held_object_mismatch`**（持ち物の動作と絵の不一致。下記）、物の重複数、`framing_drift`（構図ずれ: `scripts/frame-align.py`、ORB、CPU）。
   - **NOW を編集していないコピーは検査を全部省略する**（`無人の部屋: 編集なし（検査を省略）`）。
   - `framing_drift` は、きれいな相似変換のずれなら**先に元の写真の構図へ補正**（`--realign`、ノート `構図のずれを元の写真に合わせて補正`）してから、厳しい閾値（scale 0.06 / ずれ 0.04 / 回転 2度）で判定する。
   - **`held_object_mismatch`**: 持っていた物を「置く」計画なのに絵ではまだ持っている、など。既定は再試行しない。場面にオペレーターの指示があるときだけ1回再試行。それ以外は、字幕を観察した状態に書き換えて出す（ノート `動作と絵が一致しないため字幕を観察に合わせた`）。
   - **`action_not_shown`（動作が見えない）は警告だけ**で落とさない（仕様）。以前は58〜83%が誤判定で却下していた。持ち物の欠落（missing belongings）も警告。
7. 落ちたら**1回だけ再試行** → だめなら「安全な動作」で再生成 → それもだめなら **NOW のコピー**を出す。
8. 保存: `generations/<日付>/<id>/`（`prompts.json` に全プロンプト・検査・skip 理由、`README` に字幕）。画面へはブラウザの出力ソース経由で配信。

### 無人の部屋・直近人物
- NOW が無人でも、直近10分に人がいたなら、**場面ごとに確率**（設定 `EMPTY-ROOM PERSON`）でその人を**後ろ姿**で描く。確率は `captureId:sceneKey` のハッシュで再現できる。
- 直近の人も物の変化もない場面は **skip**（reason: `no_recent_activity` / `no_movable_object` / `chance`）。skip した場面は前の画面をそのまま残す。
- 無人のままの場面は、光の変化など小さな変化だけ。NOW とほぼ同じ画像になる。
- 実装: `emptyRoomDecision.ts`、`behindViewPlacement.ts`、`personFrame.ts`、`history/testRecentPerson.ts`（テスト入力では人物履歴を別経路で作る）。

### 既知の限界
- 絡まった腕（腕が組み合わさる）は検査をすり抜ける。
- 姿勢推定（YOLO pose など）で腕の検査を試したが、精度が足りず**不採用**。
- Tone を 1 にしても、画像の変化はまだ期待より小さい。
- （11-06 に対処済み）無人の部屋の A・B・C は別々の小さな変化になる（最大1場面だけ NOW のコピー）。
- 動作のバリエーションが少ない（同じ「ボトルを胸に」「前に傾く」が繰り返される）。

---

## 6. 入力

MAIN の INPUT で選ぶ。選択の履歴は `logs/server.log` に出る。
- 形式: `[input] <ISO時刻> select queued origin=ui camera` → `[input] ... select origin=queued remote-device -> camera camera#1` → `queued select applied (...)`。
- 起動時は最後の選択（`operator-control/input-selection.json`）を1回だけ再送する（`[input] resync: ...`）。保存がなければ何も選ばない。

| 入力 | 内容 |
|---|---|
| **TSC-001 / 002 / 003** | ノートが再生するテストセット（録画した部屋の連続フレーム）。生成は `test` 扱い。TSC-001 は後半に2人映る。**TSC-003 は F001〜F013 の13フレームをループ再生する。人が映るのは F001・F002・F003・F008 だけ**で、残り（F004〜F007、F009〜F013）は無人の部屋（過去ログの人検出の集計）。無人の画面が出ていても故障ではない（ユーザーは「無人が多いセットは使わない」と言った。ノート側にセットの作り直しを依頼済み、未完）。再生位置は state の `replay.currentFrameId` |
| **cycle** | 上のセットを順に回す |
| **camera**（ノートのカメラ） | ライブ。ブリッジ `:8767`。カメラ番号を MAIN で選べる。**2026-10-21 夜時点は GOPPA = index 1** |
| **remote-device**（スマホ） | 公開ゲートの `/capture/?token=...` から送る |

### リモートデバイス（スマホ）
- **同時に1台だけ**。画像は5/10/20秒ごとに送られ、メモリに最新1枚だけ持つ。**30秒来なければ stale**。MAIN に「Release device」ボタンがある。
- サーバー再起動後は、フレームが実際に届いたときだけ復元する。
- 止まると MAIN に**赤い通知**が出る。選んだまま放置しない（人物履歴に入るため）。

### カメラ入力の注意
- `framing_drift` が多いときは、カメラが実際に動いていることが多い（2026-10-20 に確認した真陽性）。画角を固定する。
- 頭まで画角に入れる。顔が端で切れると、別人の顔を想像で描く。

---

## 7. シナリオ

シナリオ = CSV のタイムライン。設定変更、プロンプト、画面割り当て、生成のタイミングを決める。
- 形式は **`scripts/operator-scenario/SCENARIO-AUTHORING-GUIDE.md`（v1.1）** が正本。列は `seconds,action,target,value`。コマンド表は guide の3章。ここに複製しない。
- 実装: `scripts/operator-scenario/scenario_csv.py` / `scenario_engine.py`（Python）、`server/operatorScenario.ts`、`server/nativeOperator.ts`。
- ライブラリ: データフォルダの `operator-control/scenarios/`。MAIN で取り込むと `browser-imports/<uuid>/` に保存。例は `scripts/operator-scenario/examples/`。

### SCN-DEFAULT
- A と B は +30秒、C は -30秒。A は Tone 1、B は Tone 0。モード chain（1枚終わったらすぐ次）で連続生成。
- 4画面とも `output_fade original`、screen-4 は C を表示。プロンプトは空（余計な指示なし）。
- 600秒で終わり、`loop true` で最初から繰り返す。止めるまで続く。

### 読み込みとチェック
- Load/Import のとき全行をチェックする。エラーがあれば**何も読み込まない**（前のシナリオが残る）。MAIN に赤い `FORMAT ERROR · N`、警告は黄色い `WARNING · N`、行番号つき。
- 結果は state の `scenario.formatErrors / formatWarnings`。MAIN の **Copy ボタン**でエラーをコピーできる（AI に直させるため）。

### 外部提出
- `/submit/?token=...`（公開ゲート経由）から外部の人が CSV を出せる。実装 `server/scenarioSubmit.ts`、`server/publicGate/submitGate.ts`。
- **承認してから再生する**。承認前は再生しない。

### 画面の持ち主はシナリオ
- シナリオを Play すると、そのシナリオが mapping（画面割り当て）を持つ（`ownsLayout: true`）。
- **手動で Mapping を編集するとシナリオから切り離される（detach）。一時停止にはならない。**
- Fixed sequence: `output_sequence` で `sequences/<フォルダ>` の連番画像を指定画面に流す（`フォルダ|frame_sec|start|end`）。
- Stop / End で、シナリオが変えた設定と画面割り当てを元に戻す。Preview only は表示だけで、生成も設定変更もしない。
- **生成中に Play すると待ち行列に入る**（拒否ではない）。
- 1回の生成に約50〜80秒かかる。手動 `generate` 行は90秒以上あける。

---

## 8. 今日までに直した主な不具合と、残っている課題

### 直したもの（2026-10-20〜21、ブランチ上のコミット）
- **再起動スクリプトの嘘の報告**: 「再起動した」のに起きていなかった。`safe-restart.ps1` を作り直し、PID 確認を必須にした。
- **翻訳の無限再帰**: キャプションの日本語化が無限ループしていたのを修正。
- **背中向きの人に顔が出る**: YuNet の `face-on-back` 検査と `backViewFace.ts`。顔検出器を YuNet に統一（ぼかしも同じ）。
- **プロンプトの作り直し**: 約3,273文字 → 約1.2k文字。同じ指示の繰り返し 363 → 0。動作は1回だけ書く。
- **`action_not_shown` の誤却下**（58〜83%）を警告だけにした。
- 人物の位置・大きさの検査（`person_moved` / `person_too_large`）を追加。
- 無人の部屋の生成、Presence/Tone を場面ごとに設定、時間距離ごとに変化量を変える。
- ライブ MJPEG プレビュー（1秒ポーリングをやめた）、出力を `screen-N` の1系統に統一、外部 CSV 提出、リモートデバイスのロック（1台のみ・30秒 stale・赤い通知）。
- 起動アイコン、ログオン自動起動、ロゴ（`docs/brand/`）。

### 直したもの（2026-11-06）
詳細は10章の変更記録と `HANDOVER-DETAIL.md` の11章。
- 旧課題9（無人の NOW コピーが毎回却下される）: 編集なしの NOW は検査を省略。
- 構図ずれの自動補正、`person_resized` 検査、近接撮影のときのプロンプト文。
- `held_object_mismatch`、計画と字幕の改善（動作21種、繰り返し禁止、日本語の整形）。
- MAIN のライブプレビュー監視、指示欄の自動保存、橋渡しの再試行。

1. **QA 第5ラウンドの結果待ち**（`experiments/qa-watch-2026-11-06.md` の round 5。16:03 時点では、人が NOW より約0.85〜0.9 に小さく描かれる例と、チン・ハンド系の繰り返しが B に残る、とある）。
2. **`person_resized` の抜け**: 背中向きで下端に切れた人、約10%小さい例は拾えない。
3. **日本語の字幕の最後の手段（テンプレート）が未作成**。今は直しても壊れていれば1回だけ再翻訳する。
4. `action_not_shown` は警告だけ（仕様。誤判定が多いため）。
5. ノートの**テストセットの作り直し**（人が映るフレーム中心。ノートが落ちていて未着手）。
6. **tailnet 経由の画面の遅さ**: サーバー側で直したはずだが、16:03 JST にも `/api/browser-outputs/screen-5/6` が約5秒かかる記録（`logs/slow-requests.jsonl`）があり、**直ったとは確認できていない**。5分おきに同じ形で出る。
7. Tone 1 でも画像の変化が小さい（旧課題2）。物の重複検査が効いているか（旧4）。後ろ姿を参照に優先する仕組み（旧5）。再生からカメラへの切り替えの直近人物（旧6）。
8. 仕様メモ: 人を指す追記プロンプトは無人フレームでは無視される。試すなら人が映るフレームで。Gemini で人が映るフレームを作ったときの却下の出方は未確認。

### シナリオの参照画像について（ユーザーの質問への調査結果）
- シナリオ CSV の `image` 行（PNG を A/B/C の場面に重ねる。`source_rect` / `target_rect` / `fit` / `opacity` / `feather_px` / `instruction` の列つき）と、`person_refs` / `person_refs_once`（直近にキャプチャした人物の UUID を最大15個。外部の画像は使えない）が、いまある参照画像の仕組み。書式は SCENARIO-AUTHORING-GUIDE の `image` 行と `person_refs` 行。
- 「この画像を見て、こんな雰囲気で」という渡し方（スタイル参照）のコマンドは無い。必要なら新しいコマンドとして追加を提案する。
- コードを読んだだけで、`image` 行が実際にどう見えるかは動かして確認していない。人が写った画像を貼ると、人物ルール（見知らぬ人を作らない）と衝突する。人が写った画像はデータフォルダに置き、リポジトリに入れない。

QA の詳細は `speculative-memory_data\experiments\qa-watch-2026-10-21.md` と `qa-watch-2026-11-06.md`。

---

## 9. ユーザーとの進め方

- 日本語で、短く。専門用語はかみ砕く。ユーザーが使う語（作品、画面、Auto の生成、Tone、Presence）を使う。
- **途中経過を伝える**。長い作業で黙らない。中間報告を出し、失敗は正直に言う。「できた」は自分で画面や画像を見てから。
- **許可を聞きすぎない**。確認するのは削除・コミット・公開・課金だけ（1章）。
- 一項目ずつユーザーにコマンドを実行させて結果を貼らせない。自分で実行して確かめる。
- よくある不満と対策:

  | 不満 | 対策 |
  |---|---|
  | 「再起動したと言ったのに直っていない」 | safe-restart + Get-CimInstance で PID と時刻を確認して報告 |
  | 「直したと言うが画面で見たのか」 | スクリーンショット・PNG・アーカイブのプロンプトを自分で見る |
  | 「知らない人が出ている」 | 直近10分のキャプチャで確認。いないなら生成の不具合として直す |
  | 「許可聞きすぎ」 | 推奨案を選んで実行、報告 |
  | 「課金が勝手に走っている」 | 課金 API を使わない。ローカルだけ |
  | 「同じテキスト・同じ動きばかり」 | QA で繰り返しを数える（残課題 1, 7） |
- コミットは勝手にしない。push はユーザーが決める。

---

## 10. 直近の状態（2026-11-06 16:30 ごろ）

### 変更記録

#### 2026-11-21（21:30〜21:50、未コミット）時間距離の上限を ±600 秒から ±86400 秒へ
- 症状: MAIN で T DISTANCE を 3600 にしても、生成は +10m / −10m で走り、FUTURE CONE も ±10 min だった（`services/sceneParams.ts` の `SCENE_DISTANCE_MAX_SEC = 600` が生成直前に黙って丸めていた。MAIN・operatorState・CSV は ±3600 を受け付けていたので画面だけ 3600 に見えた）。
- 対応: 上限を全経路で **±86400 秒（24 時間）** に統一（`services/sceneParams.ts`、`server/operatorState.ts`、`server/operatorScenarioSettings.ts`、MAIN の入力欄、`scenario_csv.py` / `scenario_engine.py`、Scenario Guide、HANDOVER-DETAIL）。超えた値は ±86400 に丸める。
- 時間の表記に「時間」を追加（`1 hour 30 minutes` / `1時間30分` / `+1h30m`、コーン目盛 `±1 h`）。3600 秒以上でも計画プロンプトの最後の帯（very long time）がそのまま効く。
- 確認: 21:45:17 の生成が `distances=[+1h, +1h, -1h]`、プロンプト「1時間後、」「1 hour later,」、MAIN のコーンが −1 h〜+1 h。
- テスト: `services/sceneParams.test.ts` の 2 件（G-01・background clause）は HEAD でも落ちる以前からのもの。ほかは合格。

#### 2026-11-22（19:00〜19:30、未コミット）ComfyUI の固まりを自動再起動が拾えていなかった
- 症状: ComfyUI :8001 が 06:23 を最後に 1 枚も完成せず（GPU 使用率 1 %、ジョブ 1 件を抱えたまま）、以降 125 回の生成がすべて「Turbo generation timeout」。Auto·Continuous のまま 12 時間、画面には古い画像が残り続けた。19:06 に `scripts/restart-comfyui.ps1` で復旧（110 秒で応答、直後の生成は 59 秒で完了）。
- 原因: 今の生成経路 `server/generation/turboCandidate.ts` はタイムアウトを自前で投げていて、連続タイムアウトで再起動する監視 `comfyWatchdog`（`noteTimeout` / `noteSuccess`）に一度も通知していなかった（旧経路 `comfyClient.ts` だけが通知していた）。ポート監視の方（`server/comfyWatchdog.ts`）はプロセスが生きている限り「正常」と見る。
- 対応: turbo 経路でもタイムアウトを `noteTimeout`、完了を `noteSuccess` で通知（既定 2 回連続で `restart-comfyui.ps1`、再起動中は次の生成を待たせる）。テストは注入した偽の監視で確認（`turboCandidate.test.ts` 末尾）。
- ついでに README の時間表記に「時間」を追加（`generationArchive.ts`: 「24時間先の未来」「1 hour 30 minutes into the future」）。

#### 2026-11-12（17:40〜18:40、未コミット）崩壊画像の QA と安定化
- QA（`speculative-memory_data\experiments\qa-watch-2026-11-12.md`）: 公開 104 枚中 20 枚が破綻（物の複製 6、NOW にいない人 3、構図ずれ 3、体・T ポーズ 4 など）。速度・停止の調査は `stability-2026-11-12.md`（遅さの主因はノートの Ollama の混雑。ComfyUI は 1 枚 5〜9 秒で一定）。
- **`added_person`（新、決定的）**: CPU 人検出で出力の人数が NOW より多く（＋場面が足してよい人数）、NOW の人と重ならない人の枠の中が NOW から大きく変わっている（灰色の平均差 ≥ 38）なら `wrong_person` で却下。`light-detector.py` が参照画像つきで `unmatched` を返す、`lightPeopleDetector.ts` `addedPersonVerdict`。11-11/12 の 247 枚で較正: 本物の追加・分裂 4 件をすべて検出、誤検出 2 件。VLM の人数テスト（11-08 に切った）は切ったまま。
- 構図の拡大縮小の許容 0.06 → **0.04**（ずれは 0.20 のまま）。
- T ポーズ（両腕を真横）を `IMPLAUSIBLE` に追加、`stretch` の型を日常的な伸びに変更（`toneEnforce.ts`）。計画のプロンプトに「手の届く物だけ扱う」（`vlmClient.ts`、奥の机のルービックキューブが手に複製された件）。
- **ComfyUI の見張り**（`server/comfyWatchdog.ts`）: Node が 30 秒ごとに :8001 を見て、3 回続けて応答がなければ `scripts/start-comfy8001.ps1` を起動（5 分に 1 回まで）。`start-comfy8001.ps1` は Win32_Process.Create で起動するので ComfyUI は Node の子にならない（`stop-server.ps1` の taskkill /T で巻き添えにならない）。18:32 に実際に ComfyUI を止めて、約 2 分で自動復帰することを確認（その間の撮影 2 回は失敗）。`restart-comfyui.ps1`（詰まったときの再起動）は :8000 の Comfy Desktop を起動していたので :8001 に直した。
- 11-12 05:29〜05:32 に Windows Update で再起動し、15:19 にログオンするまで全部止まっていた（タスクはログオン時のみ）。ログオンなしで動かすにはパスワードを保存したタスクか自動ログオンが要る（未対応、ユーザー判断）。

#### 2026-11-06（21:00〜21:50、未コミット）シナリオの `wait` 行と Stream Deck
- CSV `N,wait,,"ラベル"` / `"ラベル|秒"`: その秒でシナリオの時計が止まり（状態 waiting）、NEXT かタイムアウトで次の区間へ。NEXT は生成中は拒否（タイムアウトは生成中でも進む）。Preview でも止まる。待機中は scenario の timer/chain 自動撮影なし。チェッカー `scenario_csv.py` / `scenario_engine.py`（`test_wait.py`）、時計 `operatorScenario.ts`（`next()`、segment n/m）、`nativeOperator.ts`（`scenarioNext` / `streamDeckStatus`、MAIN の action `scenario.next`）。ガイド v1.3（例 (e)）。
- Stream Deck（ノートに有線、Elgato アプリ＋ Marketplace の HTTP プラグイン）: `GET /api/streamdeck/status`（`ready` = 待機中かつ生成なし、`text` = WAIT n/m / GEN / RUN Ns / PAUSE / IDLE）と `POST /api/streamdeck/next`（`server/streamDeck.ts`）。ヘッダー `X-Streamdeck-Token` = `.env.local` の `STREAMDECK_TOKEN`（21:45 に乱数で追加。Claude とは無関係の合言葉）。URL のクエリは受けない。送信元はループバック / Tailscale のみ。公開ゲートは通さない。同じ NEXT の 800ms 以内の連打は拒否。ノート側の設定手順 `docs/STREAMDECK.md`（ノートでは未設定）。
- MAIN: シナリオ欄に `WAITING · ラベル · n/m` と **Next ▶**（待機中だけ押せる。待機中は Pause を無効）。
- 21:46 に safe-restart（PID 33168）。本物で確認: `emergent-2:3000` 経由で 合言葉なし/違い→401、待機前の NEXT→409、5秒で WAIT 1/3（ready）→ NEXT 200 → 即連打 409 → 12秒で WAIT 2/3 → 10秒のタイムアウトで進行 → 20秒で終了（生成は止まったまま）。MAIN の Next ▶ でも進むことを画面で確認。テスト用の `SCN-WAITTEST`（生成なし、20秒）をシナリオ一覧に残した（ノートの設定確認に使える）。
- 既知: 待機中に MAIN で生成を Pause すると、NEXT 後もその停止が残る。node-proxy.test.mjs のガイド版数は `docs/versions.json` から読むよう変更。

#### 2026-11-06（19:00〜20:00、未コミット）参照画像の切り抜き（REFERENCE CUTOUT）
- ユーザーの依頼: 2台目のカメラ（ノートの**内蔵カメラ**。USB カメラと同時に使える）から場面を取り、ペンで丸く囲んだ対象を切り抜いて参照させたい。シナリオ CSV で指定の秒に入れたい。
- MAIN 上のバー **Cutout** → ダイアログ（`server/tdControl/cutout.mjs`、計算は `cutout-geometry.mjs`）。取り込み元: Laptop camera 0〜3 / Phone（選んでいなくても最新の1枚）/ Current input。Grab → ペンで囲む → 名前を付けて Save。囲んだ内側だけ残し外は灰色の PNG を、「+ Person image」と同じ置き場（データフォルダの `browser-output-assets/`）に保存。保存時に A/B/C の Continuous / One shot に直接足すこともできる。サーバー側は `POST /api/td-control/reference-frame`（`nativeOperator.ts` `referenceFrame`）。
- CSV: `ref_image,<A|B|C>,<名前|名前…>`（空で解除）と `ref_image_once`。名前は**その行が実行されたときに**引く（同じ名前は新しいほうが勝つ。`server/referenceNames.ts`）ので、Load の後に切り抜いてもよい。未保存の名前は Load で警告、実行時はその行だけ失敗。中身は既存の person_refs と同じ経路。ガイド3章に追記。
- 使える名前の一覧: Cutout の窓の下の **SAVED REFERENCES**（`GET /api/td-control/reference-names`、`referenceNames.ts` `referenceNameList`）。名前探しと同じ規則で、新しい順、同じ名前は1行（「N saved, newest used」）。取り込んだ画像（+ Person image、Mapping の Import）も名前として使えるので一緒に出る。60文字を超える名前は CSV で書けないので出さない。各行に Copy name / Add（選んだ場面に足す）。20:09 に safe-restart（PID 15452）して画面で確認。Mapping の Images を「Imported」に絞っても見えるが、そちらは並び順が登録順ではない。
- **ファイル指定**（20:15〜、ユーザー「CSV にファイルパスを指定できればよくない」）: `ref_image` の各項目が `.png/.jpg/.jpeg` で終われば **CSV と同じフォルダの画像ファイル**、拡張子なしなら保存名。絶対パス・`..` は不可（外部提出の CSV がメイン PC の任意のファイルを読めてしまうため。`image` 行と同じ規則）。ファイルは Load のときに置き場へ登録（`nativeOperator.ts` loadFile → `registerReferenceImage`）。同じ中身・同じファイル名なら前の登録を使う（`browserOutputAssets.ts` `importImage({reuse})`、登録に sha256 を保存。11-06 以前の行には無い）。登録に失敗したら その行の FORMAT ERROR。Import と /submit/ は JPEG も受け付ける（JPEG は ref_image 用。image 行は PNG のまま）。保存名は拡張子を持たない（`.jpg` の取り込みも名前では拡張子を外す）。画像ファイル名は日本語も可（Import・/submit/ とも。NFC にそろえる。CSV のファイル名は従来どおり英数字）。20:23 に safe-restart（PID 13244）後、本物で確認: `テスト椅子.png` つき CSV（REFTEST-FILE）を Import → Load で登録（テスト椅子 3→4件）→ もう一度 Load で同じ登録を再利用（4件のまま）→ SCN-001 を読み込み直して元に戻した。確認用の REFTEST-FILE がシナリオ一覧に、テスト椅子4件が画像の置き場に残っている。
- **シナリオガイド v1.2**（20:30、`docs/versions.json` も 1.2）: ref_image の説明（3・4・5章）、例 (d)、エラー文、納品（JPEG・日本語ファイル名）、システムプロンプトに人物ルール。4つの例はすべてチェッカー合格。ガイド画面の表で `\|` が列の区切りに化けていた不具合（v1.1 の layout 行から）を `guide-render.mjs` で直し、`guide-render.test.mjs` を追加。20:31 に safe-restart（PID 15928）、画面で確認。
- **ノートの内蔵カメラはノート側の作業待ち**: ブリッジ `native_input.py` に `GET /api/input/aux-frame?cameraIndex=N` が必要（仕様 `docs/LAPTOP-AUX-CAMERA.md`）。いまは MAIN で「The laptop bridge does not provide a second camera yet」と出る（19:53 に確認）。
- 物（人以外）の参照は未対応。参照画像の経路は人専用で、人が写っていない切り抜きは生成前に落ちる。
- 19:52 に safe-restart（PID 45424）。Current input からの取り込み・囲み・保存・名前での参照を画面と実データで確認。確認用に保存した「テスト椅子」が画像の置き場に残っている（消すならユーザーに確認）。

#### 2026-11-06（17:15〜17:45、未コミット）
- **字幕と画像が食い違う**（17:17:54 C「後ろを振り返る」なのに振り返っていない）: (1) 動作が描けたかの検査を、奥の背中向きの人ではなく**動作する人の向き**で判断（`fidelity.ts` `actionBackView`）、「turns back / around」を体の動作として検査対象に（`toneEnforce.ts`）。(2) 作り直しても描けなかったときは、公開画像から動作する人の様子を1文で書かせて字幕にする（`observedAction.ts`、MAIN ノート「字幕を画像の様子に合わせた」）。
- **参照画像の人を足す B の構図がおかしい**（机の位置・手前に巨大に立つ）: 原因は3つ。(a) 英訳の「light blue」を照明語として `withoutLightingChanges`（`fidelity.ts`）が文ごと消し、動作が「Keep the scene exactly」になっていた → 服の色の light を除外。(b) 受け身「Xに〜される」の英訳で役割が逆 → 翻訳の指示に PASSIVE の規則（`vlmClient.ts` translateActionPhrase）。(c) **参照画像は別の部屋で撮った顔のアップだったのに、縦横比 16:9 だけで「同じカメラ」と判定**（`referencePlacement`）され、「写真で立っている場所に実寸で置け」と指示していた → 同じカメラ扱いの参照は**人物の周りだけ切り出し**（`sceneReferenceIntegration.ts` `referencePeopleCrop`、describe の head box が体の枠のこともあるので大きい枠は体として扱う）、見た目だけの参照として渡し、置き場所は動作（behind / from behind / beside …）で決める（`sceneReferenceCast.ts` `ACTION_PLACE_WORDS`、`ADDED_PERSON_FLOOR` = 床の上の空き場所、机や物と重ねない）。17:42:30 B で改善を確認（横・後ろから自然な大きさでのぞき込む）。`referencePlacement` の誤判定そのもの（縦横比だけ）は未修正。
- **再起動スクリプト**: chain の撮影の合間は約1秒で、外から確かめてから起動すると間に合わない → `safe-restart.ps1 -WaitForGapSec 150`（スクリプト内で0.2秒ごとに合間を待つ）。
- サブエージェント3つで調査中（17:44〜）: 人検出の「2人のはずが3人」の誤検出、生成の拡大（ズームイン）の原因、失敗しているテスト。

#### 2026-11-06（16:30〜16:55、未コミット）
- **構図補正の「謎の枠」**（画面に横線・縦線、人の頭が線で食い違う）: `frame-align.py --realign` が、ズームされた出力を戻したときの隙間を NOW で埋めていたのが原因。**NOW で埋めるのをやめた**（`fit_cover`: 出力だけで画面を覆える範囲で元の構図に近づける。残りのずれが許容範囲を超えたら補正せず、従来どおり framing_drift → 再生成 → NOW のコピー / skip）。`framingRealign.ts` にも `MAX_FILLED_FROM_SOURCE` の守り。今日の生の出力 44件で試算: 13件は継ぎ目なしで補正可、31件は補正なし（色合わせ＋広いぼかしで埋める案も試したが、端の人が半透明になるので不採用）。
- **検査不合格の連続**: 16:10〜16:30 に入れた「抜けた人を元の場所で照合する」方式（regionPresence、テンプレートマッチ）は、VLM の番号が左右順と合わず主役を照合していたので**撤去**。代わりに `missedBackgroundPeople.ts`: 奥の小さな人（位置が background 等で、枠の高さが最大の人の 6 割以下、または画面の 1 割以下）は**いなくなっても却下しない**（通りがかりは 30 秒で立ち去ってよい。人を足す・二重に描くのは従来どおり却下）。主な人の数は VLM のリストと CPU の人検出の両方で確かめる。16:45 の版は基準（2 割以下）が厳しすぎて 16:45〜16:50 の全場面が不合格になった → 16:50 に直して反映、以後は通っている（16:51・16:52 の A「片手を振る」、C「寝てる」を目で確認）。
- **「片手を振る」**: 辞書（`sceneExtras.ts` の `WAVE_EN`）。「片手／右手／左手を（左右に）振る」→ 手を開いて手のひらを前、肩の横で手首を軸に左右に振る。以前は辞書に当たらず AI 訳が `wavers one hand` になっていた。
- **指示なしの場面は History から次の行動を予測**（ユーザーの依頼、17:0x に反映）。`server/generation/historyIntent.ts`: 指示のない未来の場面（A/B）で人が映り History があるとき、ローカル Ollama に1回（約8秒、課金なし）、History＋NOW の人物＋物＋場面ごとの時間と Tone を渡し、目的（英語と日本語）と場面ごとの詳しい動作（どの手で何を、両手の最終位置、姿勢、頭と視線）と短い字幕文を返させる。新しい人・芝居がかった動き・NOW に写っていない物（`inventsObject`）・後ろ向きの人の顔の語は弾く。`vlmClient.ts` の `applyHistoryIntents` が計画の文を置き換え（オペレーターの指示が優先）、動作の系統の使い回し・Tone の書き直し・ほぼ同じ計画の書き直しから除外（`server.ts` の `intentAt`）。後ろ姿の安全な置き換え（`backViewForbiddenHit`）は残る。MAIN のノート「History から予測した目的: …」、ログ `[intent]`、アーカイブ `guard.historyIntent`。過去の場面（C）は従来どおり。
- **位置ずれだけなら却下しない**（17:0x、ユーザーが 16:51〜16:58 の却下画像を全部見て「拡大されているやつ以外は変に見えなかった」）: `FRAMING_LIMITS.shift` 0.04 → **0.20**。拡大縮小 0.06・回転 2° はそのまま（拡大は却下）。person_resized（顔の拡大）も却下のまま。
- **OUTPUT の字幕に「参照画像の人」を出さない**（ユーザー: 「絶対載せないで。黒い服を着た女性とか参照画像の内容を文章にして」）: `server/generation/referencePersonText.ts`。参照画像の人物を読み取った直後に、場面の指示文の「参照画像の人／人物／女性…」を、その場面の参照画像の人物の説明（服と髪の辞書、なければローカル AI で短く訳す、だめなら「もう一人の人物」）に置き換える。字幕・英訳・計画すべてが置き換え後の文を使う。性別は読み取り結果に無いので書かない。
- 進め方: ユーザーは却下された画像を自分で確認したい。**却下画像は NOW と一緒にチャットへ送る**（SendUserFile。データフォルダの `generations/rejected/<撮影ID>/`）。

#### 2026-11-06（16:10〜16:30、未コミット）
- **ユーザーの指摘「パワーナップの追加指示が無視された」**を調べて直した。
  - 経緯: C のワンショット指示「アイマスクをして、椅子に体を預けてパワーナップ中」は、16:12:18 の撮影が始まった後に保存されたので、その回には入らず、次の 16:13:41 の回に入った（`[extras]` に `gen_c` が出る）。16:13:41 の C は2枚ともアイマスクと仮眠が正しく描けていた（目で確認）が、**検査の VLM が小さな奥の2人をリストに入れず**、「3人のはずが1人」として2回とも却下 → C は skip（前の画像のまま）。しかもワンショットは使い切られて消えた。
  - 直したこと: `server/generation/regionPresence.ts`（新）、`scripts/region-match.py`（新）、`combinedInspection.ts` の `confirmMissedPeople`。**VLM の人物リストが元の人数より少なく、ほかに問題がない（二重・-1・範囲外がない）ときだけ**、抜けた人を元画像の `headBox` の場所で OpenCV のテンプレートマッチで探す。全員が 0.85 以上で同じ場所にいれば合格にする。理由文は `Every original person appears once (the inspection did not list source 1, 2; still at the same place (region match 0.99, 1.00, min 0.85))`。後ろ姿の場面（元画像と構図の基準が別）、1人の場面、照合が使えないときは、これまでどおり却下する。
  - 較正（同じカメラ、実画像）: 奥の人がいる 0.98〜0.997（描き直された頭は 0.72 → 安全側で却下のまま）、その場所に人がいないフレーム 0.37〜0.72。1回の照合は約0.2秒。テスト `server/generation/regionPresence.test.ts`（5件合格）。
  - 反映: 16:21:59 に safe-restart（PID 26260、停止6秒）。再起動後の 16:25:44・16:27:01 の C は、ユーザーが常時指示に変えた「目をつぶって寝てる」どおりに保存された（目で確認）。ただしこの2回は部屋に2人で、検査が人を数え落とさなかったため、新しい判定はまだ本番で作動していない。作動すると `prompts.json` の peopleIntegrity の理由に `did not list source` が出る。
- `person_resized` の上限は、16:06 に 60秒以内 **0.9〜1.1** に厳しくなっている（下の行の 0.85〜1.15 は古い値）。

#### 2026-11-06（14:45〜16:10、未コミット。コミットはユーザーの許可を得てから）
- **旧課題9を直した**: NOW と同じバイト列、または `noEdit` の画像は検査を全部省略（`peopleIntegrity.ts` `sameImageBytes`、`orchestrator.ts` `ImageTrace.noEdit`、`combinedInspection.ts` の `expected===0` ガード）。ノート `無人の部屋: 編集なし（検査を省略）`。
- **構図ずれ（`framing_drift`）**: 分析 `experiments/framing-drift-2026-11-06/report.md`（見た10枚で誤判定 0/10）。きれいな相似変換のずれは先に補正する（`scripts/frame-align.py --realign`、`server/frameAlign.ts`、`server/generation/framingRealign.ts`、ノート `構図のずれを元の写真に合わせて補正`）。補正したので閾値は厳しい値（0.06 / 0.04 / 2度）に戻した。Tone < 0.15 の場面は最初のずれで NOW を出す。
- **`person_resized`（新）**: `personFrame.ts`。顔の高さ（YuNet）、なければ枠で比べる。60秒以内 0.85〜1.15 / ずれ15%、60秒〜5分 0.75〜1.33 / 20%、それより古い 0.55〜1.6。再試行の文 `Keep the person exactly the same size and position…`。頭の枠が35%を超える近接撮影では、プロンプトに「構図を変えない」文を足す（`editPrompt.ts`）。
- **`held_object_mismatch`**（`generation/heldObject.ts`）: 既定は再試行なし。場面にオペレーターの指示があるときだけ1回。それ以外は字幕を観察に合わせて出し、警告ノート `動作と絵が一致しないため字幕を観察に合わせた`。
- **計画と字幕**（`vlmClient.ts`、`toneEnforce.ts`、`emptyRoomDecision.ts`）: 無人の部屋は A/B/C が別々（小さな変化のプール、NOW のコピーは最大1場面）。動作は21の系統、場面ごとに直近8回の撮影は同じ系統を禁止、「繰り返さない」リストは15件。変化なしの計画、NOW で既に起きている動作は却下。向きは場面の証拠で補正。物を持って両手の動作 → 「X を置いてから…」。Tone の代替は文全体を系統の動作に置き換え、ノートに系統名。字幕の整形（常体、時間表現は1つ、男性/女性、人物、頭をかく、`的同时`→`と同時に`、`て。`終わり禁止、悪い日本語は1回だけ再翻訳）。「椅子を転がす」「あごに手」は提案しない。
- **History 欄**: すべてのライブ入力で、サーバーが自分の記録から日本語で作る（`nativeOperator.ts` の runtime）。
- **MAIN**: ライブプレビューの監視（黒・固まり → 静止画 → 再接続、429 はノート）、指示欄は常にフォーカスを外したとき自動保存（「saved」表示）、参照画像の注記 `no reference image`（`instructionCaptions.ts`）。
- **ブリッジ**: `operatorInput.ts` の GET は15秒 + 1回再試行、古いフレームのエラーに名前、録画失敗のログは60秒に1回（`nativeOperator.ts`）、capture の NOW 取得に再試行を追加。
- 別セッションの未コミット変更（ノイズ、LAN ピア、服の位置合わせ、字幕の場所の語、シナリオの指示行 → MAIN 欄）も作業ツリーにあり、確認済み（問題なし）。

#### 2026-11-06 午前〜14:45（前の記録）
- ユーザーの質問に答えた（シナリオの参照画像、バックエンドの確認方法 → 5章）。旧課題9を確認し、Gemini のまま Generate を1回押した（F011、約9円）。

### 設定とサーバー（これを最初に確認する）
- ブランチ: `feat/coherent-prompts-2026-10-21`。最新コミット `1d4de7a`。**未コミット: 変更48ファイル + 未追跡12**（`git status --short` で60行。`docs/HANDOVER-DETAIL.md`、`scale`（0バイトの空ファイル。15:43 に誤って作られたらしい。コミットしない）、`framingRealign.ts`、`heldObject.ts`、`lanPeer.mjs`、`noise.mjs` など）。**コミットも push もユーザーが決める。**
- サーバー: Node :3000 と公開ゲート :3443 は同じ PID **51796**、開始 2026-11-06 17:40:41（確認時刻 17:40）。再起動は `powershell -File scriptssafe-restart.ps1 -WaitForGapSec 150`。今日の再起動は 05:19、15:04、15:26、15:28、15:37、15:53、15:58、16:02、16:08、16:21、16:45、16:50、17:07、17:13。17:13 までに直したコードはすべて入っている。
- **17:07〜17:12 にサーバーが2つ動いた**: 17:07 の再起動で新しいサーバーの応答が約100秒遅れ、`safe-restart.ps1` が「30秒で応答なし → もう1つ起動」した。:3000 と :3443 が別のプロセスになり、撮影が2本同時に走った（`camera-1793952535770` と `…535790`、20ms 差）。重複側（PID 32836）を taskkill で止め、`safe-restart.ps1` を直した（起動したプロセスが生きている間は最大150秒待つ。死んだときだけ1回起動し直す）。17:13 の再起動は6秒で戻り、2つのポートとも PID 24872。**再起動後は必ず「:3000 と :3443 が同じ PID か」と `server-bootstrap` の node が1つだけかを見る。**
- ガイドライン: `rulebook/USER_GUIDELINES.md` に今日のユーザー判断を G-28〜G-31 として追記（参照画像の人の書き方、片手を振る、指示なしは History から予測、位置ずれだけなら却下しない）。chain では撮影の合間が数秒なので、`/api/capture/status` が空いた瞬間に safe-restart を呼ぶループで再起動している。ComfyUI :8001 は PID 15156、開始 2026-10-20 15:25。
- **バックエンドは Recognition・Generation とも Local**（`settings.vlmBackend / imageBackend = local`）。今日は 14:57 まで Gemini (paid)、その後 Local。課金は今日 97.08円（45回）、通算 344.47円。
- 自動生成は動いている（mode chain、interval 70、`submissionHold` なし）。確認時は生成中。Local なので課金は走らない。Gemini に変えるときは先に自動を止める（1章）。
- 入力: **ノートのカメラ**（`input-selection.json` は camera、cameraIndex 0、14:57 保存。state の `cameraIndex` も 0。カメラ番号は MAIN で変わる）。TSC-003 の再生ではない。
- シナリオ: **SCN-001**（11行、Loaded、再生していない、`ownsLayout:false`）。
- 作業中の別セッション: 他のセッションが同じ作業ツリーを編集することがある。1つのファイルを2つのセッションで触らない（1章21）。

### 次にやること
- History 予測の見張り: 予測した動作が画像で描けているか、同じ目的ばかりにならないか。
- 生成が拡大（ズームイン）して構図ずれで落ちる回が多い（16:5x〜17:0x の却下の大半）。生成側でズームを抑える手立て（プロンプト、入力の余白）を調べる。
- テスト: services/sceneParams.test.ts の2件だけ失敗（前から）。16:10 に書いた「今日の変更で4件（rulebook / clockGate / backends / objectGuard）が落ちた」は vitest の見かけの失敗による誤りで、tsx では合格（17:45 にサブエージェントと私で確認）。personFrame.test.ts は 0.9 の下限に合わせて期待値を更新済み。
- **ワンショット指示が、場面が skip されても消える**。今回のパワーナップのように、検査で落ちた回に使い切られて、二度と出ない。skip した場面のワンショットを1回だけ持ち越すかを、ユーザーと決める。
- QA 第5ラウンドの結果を読む（8章の課題1、2）。
- 字幕のテンプレート、`person_resized` の抜け、ノートのテストセットの作り直し（8章の課題2、3、5）。
- tailnet の遅さを調べ直す（課題6）。
- ログの読み方: `logs/server.log` は 42MB 以上あり、行頭に時刻がない行が多い。`grep -a` を使う。撮影IDの数字はエポックミリ秒。`[mapping] 2026-…Z` は UTC。`generate: backends:`、`[usage]`、`[capture] started/completed` で流れが追える。エラーは `logs/server.err.log` の `[integrity] rejected` 行。

---

## 付録: 過去の経緯（いまも意味のある事実だけ）

### 構成の変遷
- 最初は TouchDesigner（TD）がカメラ・表示・タイマーを担い、Gemini が状況認識、ComfyUI（Qwen-Image-Edit-2511 の GGUF + Lightning）が画像生成だった。UDP 9989 で TD に通知していた。
- 2026-10-13 ごろ、状況認識をノートの Ollama（qwen3-vl）に移した。2026-10-18 に turbo（qwen_image_2.1_turbo_int8）に切り替え（`docs/TURBO-CUTOVER-2026-10-18.md`）。その後、TD の表示をブラウザの `screen-N` に置き換え、TD は使わなくなった。`touchdesigner/` と `server/tdControl/` の名前に TD の名残がある（`tdControl` は実質 Control 画面の実装）。
- 構成図: `docs/system-architecture.md`、`docs/generation-flow.md`、`docs/MULTI-PC-ARCHITECTURE.md`、`docs/LAPTOP-HANDOFF.md`、`docs/LAPTOP-OLLAMA.md`。

### そう決めた理由（結論だけ）
- 旧構成では GGUF + smart memory ON が最速だった。`--disable-smart-memory` は付けない（3枚が65秒に悪化した）。`--fast`、バッチ化、ステップ削減は効かなかった。
- **ネガティブプロンプトは効かない**（Lightning/turbo は cfg 1）。NAG は Qwen-Image 非対応。だから「出さない」ことはプロンプトと検査で担保する。
- 同じプロンプトで課金を回し続けて無駄にした件（2026-10-03〜06、Gemini 約1,140回）が、「課金を無目的に回さない」「止めたものを勝手に再開しない」の元になっている。Gemini の実測は1キャプチャ約4〜6円だった。いまはローカルのみ。
- ComfyUI は共有物。テストで `/interrupt` を全体に送らない、キューを消さない（個別は `POST /api/jobs/{id}/cancel`）。
- Python の文字化けは `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8` で防ぐ（PowerShell 5.1 / cp932）。
- Ollama のモデルは ComfyUI が VRAM を使っている最中に読み込むと CPU にはみ出して遅い。

### ルールの出どころ
- `rulebook/USER_GUIDELINES.md`: ユーザーの指摘を固定制約（G-01 など）にしたもの。**自動改善で変えない・消さない**。変えるときはユーザーに確認し、出典の発言と日付を書く。`rulebook/active.json` が有効版、`docs/RULEBOOK.md` に説明。
- 例: G-01/G-02 = 直近にいた人だけ、後ろ姿で。G-14 = 背面の人物は椅子・持ち物の「横」に置く。G-24/G-25 = 無人場面の人物確率と skip。

### データ・git の扱い
- 9月の作品版（別PC版）は `speculative-memory_demo-sep`（worktree、ブランチ `demo-2026-09`）にあった（現状は未確認）。本番録画とキャプチャ（約13GB）は旧 stash に入り、データフォルダへ取り出し済みだった。**ユーザーが外部にバックアップするまで stash を消さない**（現状の stash は未確認）。
- タグ `pre-tuning-2026-10-03` = 2026-10-03 のチューニング前の状態。
- ディスク C: の空きは約50GB（2026-10-06 時点）。整理候補は `.git` の緩いオブジェクト、未使用のローカル LLM。
- 開発用ローカル LLM（Ollama の gpt-oss:20b など）は ComfyUI と VRAM を同時に使えない。
