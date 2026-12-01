# 引き継ぎ資料・詳細版（Speculative Memory）

作成: 2026-11-06。`docs/HANDOVER.md`（短い入口）の詳細版。
別アカウントの Claude Code が、この会話なしで全体を理解して動かせるように書いた。
先に `docs/HANDOVER.md` の1章（守るルール）と10章（直近の状態）を読むこと。この文書はそれを繰り返さない。

## 0. この文書の読み方

- 内容はコードとデータから確かめた。確かめられなかった所は「未確認」と書いた。
- 行番号は 2026-11-06 午後の作業ツリーのもの。**未コミットの変更が多い**ので、数行ずれることがある。関数名で grep し直すこと。
- HEAD は `1d4de7a`。作業ツリーには 11-06 の未コミットの変更が多い（無人の NOW コピーは検査しない、構図の自動補正、`person_resized`、`held_object_mismatch`、計画と字幕の改善、`lanPeer.mjs`、`noise.mjs` など。11章の「2026-11-06 の変更」）。「(作業ツリー)」と書いた所は HEAD にはない。
- 2026-11-06 16:03 の確認: サーバーは PID 12384、開始 16:02:39。この時刻より後の編集が入っているかは PID と開始時刻で確かめる（8章）。
- 秘密の値（キー、トークン、パスワード、個人の IP）はここに書かない。`.env.local` はキー名だけ。
- パスの略記:
  - `REPO` = `C:\Users\nmrei\GitHub\speculative-memory_0905`
  - `DATA` = `C:\Users\nmrei\GitHub\speculative-memory_data`
  - `OC` = `DATA\operator-control`

### 目次
1. 全体像とデータの流れ（1回の撮影を追う）
2. サーバーの構成要素
3. API 一覧
4. 設定と永続ファイル（バックエンドの切り替えを含む）
5. 画面（MAIN / Mapping / History / 出力 / submit / guide）
6. 入力
7. シナリオ
8. 運用
9. ログと記録の読み方
10. テスト
11. 決定とその理由（2026-10-21 と 11-06）
12. 既知の問題と次の一手
13. 用語集

---

## 1. 全体像とデータの流れ（1回の撮影を追う）

### 1.0 一枚の図

```
入力フレーム（ノートのカメラ / 再生 TSC-00x / スマホ）
  │  nativeOperator の 100ms スケジューラ、または MAIN の Generate
  ▼
handleGenerate（server.ts L1565）  ← POST /api/generate も同じ関数
  ├ 1 describePeople（Ollama, 人・向き・持ち物を JSON に）
  ├ 2 無人判定・直近人物（emptyRoomDecision / sceneHistory）
  ├ 3 planScenarios（計画: 英語の動作文 → 日本語の字幕）
  ├ 4 toneEnforce（Tone に合わない動作を書き直す）
  ├ 5 composeCoherentEdit（画像編集プロンプト 約1k 文字）
  ├ 6 generateImage（turbo ComfyUI :8001、または Gemini）
  ├ 7 検査（VLM 1回 + CPU 検出器）→ 再試行 → 安全な動作 → NOW のコピー → skip
  ├ 8 保存（generations/<日付>/<ID>/）
  └ 9 配信（captures/ と表示用 JPEG → browser outputs → screen-N）
                                     └ 公開ゲート :3443（パスワード、顔ぼかし）
```

所要時間の実測は 1.15 にまとめた。

### 1.1 撮影の始まり

- 入口は1つ: `handleGenerate(req,res,lane,onAccepted,beforeBegin)`（`server.ts` L1565）。呼ぶ所は3つ。
  1. HTTP: `app.post("/api/generate", …handleGenerate(req,res,"venue"))`（L2634）。認証なし（3章）。
  2. ネイティブ操作（普段の運用）: `createNativeOperator`（L2635〜2663）の `invokeGenerate` が、HTTP を通さずに同じ関数を呼ぶ。`OPERATOR_RUNTIME=native` のときだけ存在する。
  3. スマホ用の `/m`（`MobileQueue`、L2665〜）。`imageCount 3`、`recordHistory:false`、`notify:false` に固定。いまの運用では使っていない。
- 必須は `image`（base64 の data URL）。無いと 400 `A base64 image data URL is required`。
- `test` の扱い（L1615〜1665）:
  - `isTest = !mobileLane && (body.test===true || captureId に "test" を含む)`。
  - テストは会場の履歴（`logs/scene-history.jsonl`）を読まない・書かない。ログ `[history] capture X is a test capture: history is not read or written`。
  - テストは実行中の撮影を押しのけない。409 `{busy:true}`。
  - 本番の撮影は「新しい方が勝つ」。実行中のものは取り消され、409 `{cancelled:true}` を返す。
  - 受け付ける前に `await comfyWatchdog.whenReady()`（ComfyUI の自動再起動中は待つ）、次に `cm.begin(captureId,…)`。
- 再生セット（TSC-001/002/003）のフレームは、ブリッジが `test:true, recordHistory:false` を付けて渡す。だから再生の撮影はすべてテスト扱い。

#### ネイティブのスケジューラ（`server/nativeOperator.ts`）
- 100ms ごと（L352）に次を順に行う: 待ち行列の入力切替を適用 → 待ち行列の Play を開始 → `scenario.tick()` → 実行中・停止中なら何もしない → 設定の変化を見る → スマホの stale 判定 → `autoCaptureDue` → `submit()`。
- `autoCaptureDue`（L63〜68）:
  - `timer`: 前回の開始から `intervalSec` 経った。
  - `chain`: 前の撮影から1秒経った。ただし前回が全場面 skip（0枚）なら `intervalSec` 待つ（ログ `[chain] all scenes skipped; waiting Ns`）。
  - `manual`: 自動では撮らない。
- MAIN で設定を変えると、timer/chain のとき約3秒後に次の撮影が始まる（`watchSettingsChange`、ログ `[settings] changed on MAIN; starting the next capture now`）。シナリオによる変更では起きない。
- 送る body は `server/operatorGeneration.ts` の `buildOperatorGenerationBody`（L111〜121）が作る。`vlmBackend/imageBackend` は設定から入る（L118）。
- 手動の Generate は action `generation.generate`。自動が止まっていても1回だけ走る。
- 別に 250ms のタイマー（L378）が、ライブカメラのフレームを記録だけする（生成しない、最大1秒1枚）。

### 1.2 バックエンドの選択（Local / Gemini）

- `server/generation/backends.ts`:
  - `defaultBackends(GENERATION_BACKEND)`（L18）: `gemini` → 認識も画像も Gemini、`hybrid` → 認識だけ Gemini、それ以外 → 両方 local。
  - `resolveBackends(body)`（L47）: リクエストの `vlmBackend/imageBackend` が優先。Gemini を指定しても API キーが無ければ、黙って local に戻る（`fellBack`）。
  - モデル名: 認識 `gemini-3-flash-preview`、画像 `gemini-2.5-flash-image`（L10〜11）。
- 切り替わる場所: `server.ts` L1579 `const backends = resolveBackends(req.body)`。L1599 でログ `generate: backends: vlm=… image=…` を出す。キーが無いときは ` (no Gemini API key: … fell back to local)` が付く。
- 普段は MAIN の Recognition / Generation のプルダウン → `settings.vlmBackend / imageBackend` → body。**起動ログの `Generation backend: local` は既定値で、画面の選択とは関係ない。**
- **11-06 は 14:57 まで両方 Gemini (paid)、その後 Local**（16:03 の state は `vlmBackend/imageBackend = local`、自動生成は chain で動作中。HANDOVER 10章）。Gemini に変えるときは先に自動を止める。ユーザーが言うまで勝手に Gemini にしない。
- Gemini を選んでも**ローカルのまま動くもの**（コードで確認）:
  - `describePeople`（L1824、常に Ollama）。
  - 検査 `combinedInspection.ts`（L210 / L250、常に Ollama の `VLM_MODEL`）。
  - CPU の人物検出・手の検出・構図検査。
  - つまり Gemini を選んでも Ollama が止まっていれば動かない。
- Gemini のときに変わるもの:
  - 計画と日本語訳が Gemini になる（`orchestrator.ts` L202 / L216 `geminiPlannerLlm`）。同じガード・履歴の流れを通る。
  - Tone の書き直しと重複計画の書き直しは**飛ばす**（`backends.vlm !== 'gemini'` の条件）。字幕に場所の雰囲気を足す処理も飛ばす(作業ツリー)。
  - 画像生成は `composeGeminiInstruction` → `generateImageFromInstruction`（`orchestrator.ts` 約 L577）。ネガティブは肯定文1つに畳む。参照フレームは使わない（直近人物の写真1枚だけ）。seed と denoise は null。
  - `scenarioControl`（シナリオの image 行）は画像が local でないと 400（L1584）。
- 費用の記録: `server/usage/costTracker.ts`。
  - 全 Gemini 呼び出しの実トークンを `logs/usage.jsonl` に追記。
  - 価格（USD / 100万トークン）: 3-flash 入力 0.5 / 出力 3.0、2.5-flash-image 入力 0.3 / 出力 30（1枚約 $0.039）。為替 `USD_JPY` 既定 157.73。
  - ログ例: `[usage] image gemini-2.5-flash-image <撮影ID>: in 739 out 1290 think 0 = $0.03892 (JPY 6.14); today JPY 67.5 (39 calls)`。
  - 日付の区切りはローカルの暦日。state の `cost.todayJpy / todayCalls`、`GET /api/usage`。MAIN の Outputs 欄に「Gemini ¥x (N calls) / Total ¥y」。
- 11-06 の実測（HANDOVER 5章）: 人がいるフレーム1回 約17円、無人の NOW コピー回 約9円。

### 1.3 describePeople（`server/generation/peopleDescribe.ts`）

- 関数は L199。`server.ts` L1823〜1824（ステージ `detect`）で毎回呼ぶ。
- Ollama `POST ${OLLAMA_URL}/api/generate` を1回。
  - model = `VLM_MODEL`（コードの既定は `gemma3:latest`。実運用は `qwen3-vl:4b-instruct`）。
  - `think:false`（付けないと思考で上限に達して空になる）、`stream:false`、`format: DESCRIBE_SCHEMA`（JSON スキーマ）、temperature 0、`num_predict 768`。
  - タイムアウト 25 秒。**再試行なし**。
  - 失敗（HTTP エラー、JSON でない、`done_reason:"length"`）は `{people:[],ok:false}`。サーバーは「誰もいない」ではなく「読めなかった」として扱う。
- 出力（`DESCRIBE_SCHEMA` L70〜100）:
  - `people[]`（最大4人）: `position`, `pose`, `clothes`, `hair`, `holding[]`, `worn[]`, `facing`（`toward|side|away|unknown`）, `head_box`（0〜1000 の `[x0,y0,x1,y1]` または null）。
  - `holding` の証拠が `hand_supported`、`worn` が `body_attached` のものだけが「持っている・着ている」になる。それ以外は事実として残すだけで、指示には使わない。
  - 全体: `obstructed`, `obstructedBy`, `belongings[]`（最大6、`name/on/position`）。
- ログ: `[guard] detector+describe person=true people=1 12716ms done_reason=stop`。
- `groundTruthNote`（L272）: 計画プロンプトの先頭に「GROUND TRUTH (from a person detector): 1 person(s) are visible: …」を入れる。

### 1.4 無人判定と直近人物

- `decideEmptyRoomScenes`（`server.ts` L1797、`emptyRoomDecision.ts`）は計画の前に毎回呼ぶ。効くのはフレームが無人のときだけ。
- 定数（L13〜15）: 人の確率の既定 0.3（設定 `emptyRoomPersonChance` が優先）、最近の活動 3分（`EMPTY_ROOM_ACTIVITY_MIN`）、物の変化の確率 0.3（`EMPTY_ROOM_OBJECT_CHANCE`）。
- 抽選は再現できる: `sha256("<captureId>:<sceneKey>")` の先頭32bit / 2^32（L44）。物は `…:object` を付けたキー。
- 人を描く条件: 直近人物がいる **かつ**（指示文が人に触れている **または** 抽選 < 場面の Presence）。場面ごとの Presence があればそれを、無ければ `emptyRoomPersonChance` を使う（L91〜92）。**直近人物がいなければ絶対に描かない**（G-01）。
- 2026-10-21 からの方針: **無人の部屋は skip しない**（`resolveEmptyScene` L135〜153）。物の変化がなければ文は `EMPTY_ROOM_STAYS`:
  `The room stays empty and nothing in it has been moved; only the light changes slightly.`（L54）
- 「変化なし」の計画は**モデルを呼ばずに NOW をそのまま返す**: `editPrompt.ts` の `isEmptyRoomNoChange`（L392）+ `orchestrator.ts` L520〜526。trace に `noEdit:true`（作業ツリー）。
- 直近人物:
  - 本番: `sceneHistory.ts` `latestPerson`（L116）。窓は `RECENT_PERSON_WINDOW_MIN`（既定 10 分）。
  - テスト: `history/testRecentPerson.ts` `latestTestPerson`（L13）。同じ再生ループ内で、元の検出器が人を見たフレーム。保存先 `DATA\state\test-recent-person\…`。
  - アーカイブから戻せたとき `[history] recent person recovered from archive (N min ago)`。
  - 非常用スイッチ: `EMPTY_ROOM_RECENT_PERSON=0` で無効。
- 無人で直近人物を描くとき（`drawFromBehind`、L2093）: その人を**後ろ姿**で、Presence に応じた位置に置く（`editPrompt.ts` L321）。
  - Presence ≤ 0.35: 奥に小さく、一部隠れて。手前の椅子は空のまま。
  - ≤ 0.7: 中ほど、奥の机のそば。
  - それ以上: 手前の机のそば。
  - 立つ動作なら `behindViewFreeSpotSentence`（`behindViewPlacement.ts` L116）で空いている側に立たせる。

### 1.5 planScenarios（計画）

- 呼び出し: `server.ts` L1891 `predictScenarios` → `orchestrator.ts` L216 → `services/promptBuilder.ts` `buildScenarioPredictionPrompt`（L395）→ `vlmClient.ts` `planScenariosLocal`（L154）。
- リクエスト: 画像は NOW 1枚、`think:false`、`format:"json"`、temperature 0.9、`num_predict 2048`、タイムアウト 120 秒（`VLM_TIMEOUT_MS`）。
- **計画は英語で書かせる**。日本語は別の段で作る。
- プロンプトの順（`promptBuilder.ts` L410〜428）:
  1. GROUND TRUTH（人がいるとき）
  2. `Analyze this camera frame.`
  3. 対象の文脈、予測の依頼（`Predict {{SCENARIO_COUNT}} DISTINCT, realistic, logically sound possible worlds…`）
  4. 時刻表（`Scenario 1: exactly about 30 seconds AFTER this frame` … `Scenario 3: exactly about 30 seconds BEFORE this frame`）
  5. 固定ルール、場面ごとの距離・Presence・Tone の文
  6. バリエーションの指示、言語ルール、出力形式
  7. 文脈メモ（履歴、指示文、状態の台帳、最近の動作の禁止リスト）
  8. `JSON_INSTRUCTION`（`vlmClient.ts` L60〜89）: 「`prediction_prompt` は2文以内の編集指示で、変わる所だけ」「髪型・髪の長さ・色を変えない」「大きな腕の動き（頭上に上げる、伸び、手を振る、万歳）は指示がない限り書かない」「すべて英語で」。
- 文言の元は `services/promptBuilder.ts` と `gemini-prompts.json`（名前に Gemini とあるが、ローカルでも使う）。
- 過去の場面（C）: 「このフレームが終わりの状態。30秒前にあり得た部屋」（PAST-SCENE CONTRACT、`promptBuilder.ts` 約 L293）。
- **時間距離に比例した変化**（`spanChangeRequirement`、L213）:
  - |距離| ≤ 90秒: 同じ動作の続き（小さな続き）。
  - ≤ 360秒: 今の動作がひと区切りした（持ち物を置く、姿勢が変わる）。
  - それより長い: はっきり違う状態（別の動作・姿勢・位置。持ち物が無くなってもよい）。
  - 画像プロンプト側は `editPrompt.ts` `temporalSentence`（1.7）。
- **最近の動作の記憶**: `toneEnforce.ts` の `rememberToneAction / recentActionList`。
  - サーバーのメモリ内だけ（再起動で消える）。服の記述を除き160文字で切る。上限 15（作業ツリー。HEAD は 10）。
  - `server.ts` L1868 で計画に渡す: `Do not repeat any of these recent actions; choose different movements and different objects: "…" | "…"`。
- 再試行・ガード: 試行回数は人がいれば 2、いなければ 1（`VLM_MAX_PLAN_ATTEMPTS`）。時間予算 25 秒（rulebook `guard.timeBudgetMs`）。無人に人を作った、検出器と食い違う、物をでっち上げた、場面が重複、腕を上げすぎ、で再試行。それでもだめならサーバーのテンプレートで置き換える（`[guard] … synthesized by the server`）。
- Ollama のエラー: `vlmClient: Ollama 500 …` を throw → 撮影全体が失敗（HTTP 502、MAIN に `Generation failed: …`）。
- **日本語訳**: `translateDisplayTextToJapanese`（L995）。テキストだけの Ollama 呼び出し（temperature 0.2）。Gemini 選択時は Gemini。
  - 先頭の時間を日本語にする（`30 seconds later,` → `30秒後、`）。
  - 過去の場面は過去形（`今では/今は/現在` を使わない、`PAST_TRANSLATION_RULE` L859）。
  - 用語集 `CAPTION_GLOSSARY`（L865）の例: `with their back to the camera` → 背を向けて（「カメラの背中」と訳さない）、`leans forward` → 前かがみになる、`stretches` → 伸びをする、`blinks` → まばたきをする、`rolls the shoulders` → 肩を回す、`reaches to the side` → 横へ手を伸ばす。「短い自然な1文。英字を残さない」。
  - 日本語にならなければ1回だけ再試行。2回失敗した場面は `skipped:'translation_failed'` で出さない（起動時に `setRequireJapaneseCaptions(true)`、`server.ts` L155）。
  - Tone の書き直し後は、新しい英文から字幕を作り直す（1.6）。字幕と動作は常に一致する。

### 1.6 toneEnforce（`server/generation/toneEnforce.ts`）

- 適用は `server.ts` `enforceTone`（L1902〜1940、L1961 で再度）。条件: 人がいる（または直近人物の場面）**かつ** 認識が Gemini でない。
- Tone の帯（`rulebook.ts` L332 `toneBandIndex`）: < 0.15 = 0（CALM）、< 0.45 = 1（QUIET）、< 0.75 = 2（LIVELY）、それ以上 = 3（BIG EVERYDAY MOVEMENT）。
  - 注意: 画像プロンプトの Tone 文（`editPrompt.ts` L168）の区切りは < 0.25 / < 0.5 / < 0.75 で、少し違う。
- `toneMismatch`（L100）の判定順:
  1. |距離| ≥ 300秒 で変化の語（finishes, puts down, moved to …）が無い → `too_weak`
  2. 不自然な語 `IMPLAUSIBLE`（L33: overhead, above their head, locks elbows, fully extended, thrusts, triumph, heroic, dramatic, theatrical, shouts, screams）→ `implausible`
  3. 帯 ≥ 1 で体の動作 `BODY_ACTION` が無く、静止の語（remains, stays, unchanged / 変化せず, そのまま）→ `too_weak`
  4. 帯 ≥ 2 で弱い語（slight, a little, subtle, gently / わずか, 少し, 軽く, ゆっくり）→ `too_weak`
  5. 帯 ≥ 2 で `BODY_ACTION` が無い → `too_weak`
  6. 帯 0 で強い語（stands up, walks, leaves, jumps, raises both arms, turns around, stretches …）→ `too_strong`
- `BODY_ACTION`（L91）: lift, pick, open, close, pull, push, reach, grab, raise, carry, put, place, slide, lean, bend, twist, hug, clap, stretch, type, write など。
- 帯ごとの目標文（L111）: CALM「ほとんど何も変わらない」、QUIET「小さいが見える姿勢か視線の変化」、LIVELY「近くの物を使うはっきりした日常の動作」、BIG「大きいが普通の動き。物を頭上に上げない、肘を固めない、芝居をしない、同じ場所にいる」。
- **2段の書き直し** `rewriteForTone`（L298）:
  - 1段目（英語）: Ollama、temperature 0.2、`num_predict 200`、20秒。見えている物の一覧、後ろ姿の注意、最近の動作の禁止を渡す。
    - 結果の検査: 12〜600文字、まだ不一致でない、後ろ姿の禁止語が無い、無い物を作っていない、立つ・下がる・歩く・振り向く等が無い、英文に漢字かなが無い、最近の動作と同じでない。
  - 2段目（日本語）: 新しい英文を1文に訳す。先頭は `30秒後、` など。英字3文字以上、4文字未満、300文字超、弱い語は不可。
  - 成功したら `rememberToneAction`。
- 2回とも失敗したとき: 後ろ姿の人なら `backViewFallback`（安全な動作）。それ以外は `forceToneWording`（L333: slightly → clearly、わずかに → 大きく）。シーンノート「rewrite failed twice; weak words replaced」。
- **後ろ姿の語の禁止**（向きが `away` の人、または直近人物の場面）:
  - `BACK_VIEW_FORBIDDEN`（L39）: eyes, gaze, look, glance, stare, face, smile, laugh, blink, wink, expression, mouth, lips, turns … head/face, turns to/toward, turns around/back。
  - `BACK_VIEW_HANDS_HIDDEN`（L41）: against their chest/torso, in front of their body, hug, clutch（背中からは手が見えないため）。
  - 見つかったら Tone を 0.5 以上にして `cautious, backView` で書き直す。だめなら `BACK_VIEW_SAFE`（10個の腕・上半身の安全な動作、日本語の字幕つき、例「両腕を前に伸ばして肩を回す。」）。上限 `BACK_VIEW_TONE_CAP = 0.44`。
- ほかの検査: 同じ撮影の場面同士の類似度（単語の Jaccard）≥ 0.7 なら後の場面を1回書き直す。全組 ≥ 0.8 なら計画をやり直し、それでも同じなら最初の場面だけ作る。
- （11-06 に接続した）`ACTION_FAMILIES`（21系統）は `vlmClient.ts` の計画で使う。場面ごとに未使用の系統を提示し、同じ場面の文字が直近8回（`FAMILY_BAN_CAPTURES`）に使った系統は却下。「繰り返さない」リストは15件（`RECENT_ACTION_LIMIT`）。詳細は11章の「2026-11-06 の変更」。
- ログ例: `[tone] camera-1792579299694-7877ceed A: too_weak at tone 1.00 -> rewritten: The person pulls the white plastic bottle from the desk and holds it against their chest with both hands.`

### 1.7 composeCoherentEdit（`server/generation/editPrompt.ts`）

- 呼び出し: `generateImage`（`orchestrator.ts` L457）→ `composeEditInstruction`（L324）→ `composeCoherentEdit`（`editPrompt.ts` L274）。
- ファイル冒頭（L1〜7）の原則: **それぞれの事実を1回だけ、決まった順で書く。**
- 別のテンプレート: 無人の部屋（Presence ≤ 0）、後ろ姿の直近人物（`composeBehindViewEdit` L341）、参照キャスト（`sceneReferenceCast.ts` L90）、asset-only。
- 文の順（`parts` L290〜302、空の部分は落とす）:
  1. 構図の固定（rulebook の framingAnchorRule、`ruleTexts.ts` L39）+ `ROOM_ANCHOR`（L15）
  2. 時間の文 `temporalSentence`（L126）。未来は ≤45秒「同じ動作の次の瞬間」、≤90、≤180、≤300、≤900、それ以上で段階的に大きくなる。過去は「This is 30 seconds before image1: …」（元に戻す、とは書かない）。
  3. 人の文 `personClause`（L107）。「There is one person: <服の人>, <位置>, <向き>, …」。向き: away =「seen from behind, back of head to camera, face never visible」、side =「seen in profile」、toward =「facing the camera」。
     - 60秒以内なら位置の固定「The person keeps the same place in the frame; only the described body parts move.」。端で切れている人は「同じ位置・大きさ、端で切れたまま」。
  4. 参照画像の文 `referenceSentence`（L251）「image2 shows the face and hair of …」
  5. **動作（1回だけ）** `coherentAction`（L239）。座っている人の「立つ」→「椅子で前かがみ」、後ろ姿なら `backViewAction`（L41）で顔・視線の語を消す。
  6. 物の移動の文 `movedObjectSentence`（L219）「手の X は机にあったのと同じ物。元の場所は空」
  7. （顔・頭だけの動作のとき）「手と腕はそのまま」
  8. Tone の文 `toneSentence`（L168）
  9. Presence の文 `presenceSentence`（L175）: < 0.25 目立たない、< 0.5 控えめ、< 0.75 はっきりいる、それ以上 中心。
  10. 制約 `constraintSentences`（L266）「Exactly one person …, with two arms and two hands.」+ `WORLD_RULE`（L263、物のルール）+ 後ろ姿の人がいれば「背中の人は背中のまま、頭の後ろに顔を描かない」
  11. （再試行のとき）「Fix from the previous attempt: …」
- **参照画像のルール**（`referenceOwners` L364、`keepReferenceIndexes` L376）:
  - 参照は任意。**後ろ向きの人、端で切れた人には顔参照を付けない**（端の判定: 位置の語に edge / cut off / cropped / partial、または head_box が枠から頭1つ分以内）。
  - 全員が対象外なら参照なし。
  - 履歴の参照フレーム（`REF_FRAMES_*`、`history/refFrames.ts`）は最大2枚、10分以内、768px。条件: 人がいる、後ろ向きの人がいない、テストでない、画像が Gemini でない、Presence > 0（`server.ts` L2136〜2152、ログ `[ref] N frames: …`）。
- ネガティブプロンプト: `TURBO_NEGATIVE`（L386）= `blurry, extra people, extra limbs, face on the back of a head`。**cfg 1 なので効かない**。記録のためだけに残している。

#### 実例（2026-10-21 の本物のアーカイブ）

フォルダ: `DATA\generations\2026-10-21\2026-10-21_19-41-39\`（1人、カメラ向き、A の Tone 1.0）。
- 計画の元の動作（A）: `The person slightly leans forward, adjusting their posture while keeping both hands resting on the desk.`
- Tone 1.0 に対して `too_weak` → 書き直し後の動作: `The person pulls the white plastic bottle from the desk and holds it against their chest with both hands.`
- 字幕（画面に出る）: `30秒後、人物は机から白いプラスチックのボトルを引き出し、両手で胸に押しつけた。`

A の画像プロンプト全文（`_A_prompt.txt`）を1文ずつ:

| # | 文 | どこから |
|---|---|---|
| S1 | Same field of view, zoom, tilt and camera position as the input; the content touching all four image edges stays identical; do not re-compose, crop or zoom. | `ruleTexts.ts` L39 framingAnchorRule（`parts[0]`） |
| S2 | Keep the room architecture, lighting and screen contents; edit only what is described below. | `ROOM_ANCHOR` L15 |
| S3 | This is 30 seconds later: the next moment of the same activity. | `temporalSentence` L126（≤45秒の枝） |
| S4 | There is one person: the person in the white t-shirt with graphic, seated at the center front, facing the camera. | `personClause` L107 |
| S5 | The person keeps the same place in the frame; only the described body parts move. | 位置の固定 L282（60秒以内） |
| S6 | image2 shows the face and hair of the person in the white t-shirt with graphic. | `referenceSentence` L251（顔の切り抜き。向きが toward なので残した） |
| S7 | The person pulls the white plastic bottle from the desk and holds it against their chest with both hands. | `coherentAction` L239（動作は1回だけ） |
| S8 | The white plastic bottle in the hand is the same one that was on the desk; its old spot is now empty. | `movedObjectSentence` L219 |
| S9 | Amount of movement: a big but ordinary everyday movement, as a real person would do in this room; the whole posture clearly changes in place, for example leaning far back in the chair, half standing up, turning the chair to another direction or stretching both arms forward. | `toneSentence` L168（Tone ≥ 0.75、座っている人の例） |
| S10 | Presence: the person is clearly present. | `presenceSentence` L175（0.734） |
| S11 | Exactly one person is in the image, with two arms and two hands. | `constraintSentences` L266 |
| S12 | Objects seen earlier in this room may appear and held movable objects may be put down or moved, but nothing that was never in this room, and no duplicate copy of any person or object: a held or moved object is the existing one (desk to hand, hand to desk) and is gone from its old place. | `WORLD_RULE` L263 |

- 後ろ姿の文は無い（後ろ向きの人がいないため）。
- そのほかの記録: seed 1966064796、参照 `attached`、turbo 8 steps / cfg 1、入力 1280x720 → 生成 1408x768（余白をつけて生成し、元の大きさに戻す）、生成 8.3秒、場面全体 15.5秒、検査は1回で合格。
- timings: 計画 17.5秒、A 15.5秒、B 14.3秒、C 15.4秒、合計 71.2秒。
- 気づいた点: S9 の例に「half standing up」がある。座っている人の Tone 1 では「立ち上がり」寄りの絵になりうる（12章）。

### 1.8 generateImage（`server/generation/orchestrator.ts` L457〜615）

順に:
1. 後ろ姿の場面で顔参照（直近人物の写真）が無い → 無人の部屋に落とす（約 L513）。
2. 無人で Presence ≤ 0 → 人の画像をすべて外す。
3. 無人で変化なし → **NOW をそのまま返す（モデルを呼ばない）**（L520〜526）。
4. 参照の選択 → 5. 編集指示を組む → 6. seed（指定がなければ乱数31bit）。
7. Gemini の枝 → 8. asset-only の CPU 近道 → 9. turbo（`generateTurboProduction`、L602）または旧エンジン（`generateQwenEdit`、L607）。

#### turbo ComfyUI の呼び出し（`server/generation/turboCandidate.ts` `buildTurboWorkflow` L107〜122）
- エンジン選択: `LOCAL_IMAGE_ENGINE=qwen21-turbo`（`imageEngine.ts`）。URL は `TURBO_CANDIDATE_URL`（既定 `http://127.0.0.1:8001`）。127.0.0.1:8001 以外は設定エラー（L29）。
- モデル:
  - UNET `qwen_image_2.1_turbo_int8_convrot.safetensors`
  - CLIP `qwen3vl_8b_w4a8.safetensors`（type qwen_image）
  - VAE `qwen_image_2.1_vae_bf16.safetensors`
- ノード: `TextEncodeQwenImage21`（prompt、negative、source を image_1）、`QwenImage21Cache`、`ManualSigmas`、`KSamplerSelect euler`、`SamplerCustom`（add_noise true、**cfg 1**、noise_seed = seed）、`VAEDecode`、`SaveImage`（`turbo-production/<key>`）。
- sigmas（8 steps）: `1,0.978453,0.95418,0.926626,0.89508,0.845148,0.704534,0.414568,0`
- 入力の前処理は Python の CPU ワーカー（`TURBO_CPU_WORKER`、リポジトリ外。中身は未確認）。
- タイムアウト: 全体 300 秒（`Turbo generation timeout`）、各 HTTP 15 秒、CPU ワーカー 30 秒。
- 参照は最大15枚まで受け付ける（旧エンジンは2枚）。
- **comfyWatchdog は turbo を見ていない**（`turboCandidate.ts` は watchdog を呼ばない。`comfyClient.ts` だけが呼ぶ）。turbo のタイムアウトは生成エラーとして出るだけ（8章）。
- 旧エンジン qwen2511（`comfyClient.ts`、:8000、GGUF + Lightning 4 steps）は現在使っていない。

### 1.9 検査（生成のあと）

場面ごとの検査は `server.ts` L2265 `generateUniquePeople` の `inspect` コールバック（L2303〜2346）。順に:
1. `inspectionBelongings`（持ち物の一覧）
2. `detectPeople`（CPU の人物検出、`scripts/light-detector.py`）
3. `inspectCountedImage`（`countInspection.ts`）: 検出器の人数が多すぎて重なりの曖昧さもなければ、VLM を呼ばずに却下。そうでなければ `inspectAndCaption`（`combinedInspection.ts` L198、VLM 1回）。
4. 同一性の判定の格下げ（L2315〜2322）
5. `person_moved`（L2324〜2333）
6. `person_too_large`（L2335〜2344）
7. `withBackViewFace`（L2345、後ろ向きの人がいて参照キャストが無いとき）

`inspectAndCaption` の中身:
- Ollama 1回。`VLM_MODEL`、temperature 0、`num_predict 1024`、45秒、JSON スキーマ。
- 並行して CPU の手の数（`countHands`）と構図（`alignFrames`）。
- 判定の合成（L221）: parsePeopleIntegrity → 手の数（VLM）→ 手の数（CPU）→ 構図 → 持ち物（何もしない）→ 体の整合 → 物の重複（VLM の旗）→ 物の重複（数え上げ）→ 計画の動作 → 直近人物の見た目。

#### 却下・警告の理由の一覧

| 理由の文字列（先頭） | 場所 | 扱い | 閾値・条件 |
|---|---|---|---|
| `Person count, identity or uniqueness mismatch` | `peopleIntegrity.ts` L23 | 却下（格下げあり） | 人数と対応が一致しない |
| （格下げ）`identity not judged for a back view` | `server.ts` L2315〜2322 | 合格 + 警告ノート | 他の欠陥が無く、無人、または人数と対応が一意 |
| `CPU detector: expected E people, found N` | `lightPeopleDetector.ts` 約 L58 | 却下 | 検出数 > 期待数（重なりが曖昧なら VLM に任せる） |
| `Single-person inventory could not be confirmed` | 同上の例外の枝 | 却下 | 1人の場面で VLM が確認できない |
| `Missing, duplicate, unrequested or uncertain cast identity` | `sceneReferenceCast.ts` L87 | 却下 | 参照キャストのときだけ |
| `extra_hand: finished person K shows N hands` | `combinedInspection.ts` L134 | 却下 | 1人の手が 3 以上（VLM） |
| `extra_hand: CPU hand detector found N hands …` | 同 L149〜151 | 却下 | MediaPipe の手 > 2×人数 |
| `framing_drift: output frame differs from the source (…)` | 同 L181 | 却下 | 下の「構図の検査」 |
| `incoherent_body: head, torso and arms do not form one body …` | 同 L94〜96 | 却下 | VLM が `bodyCoherent:false` |
| `duplicate_object: … (the moved object also remains …)` | 同 L65 | 却下 | VLM の旗（実際には一度も立っていない） |
| `duplicate_object: … (cls: orig -> out, …)` | 同 L80 | 却下 | 機械的な数え上げ。計画の動作に出た物の種類だけ（bottle, mug, cup, laptop, bag など13種）。出力 > 元 かつ 出力 ≥ 2 |
| `wrong_person: the drawn person does not look like the recent person` | 同 L88、`personLook.ts` | 却下 | 無人の部屋に直近人物を描いたときだけ。髪の長さの語が違う、または色が一つも合わない |
| `person_moved: …` | `server.ts` L2330、`personFrame.ts` | 却下 | 1人の場面。高さ ×1.6 超、×0.55 未満、横に幅の 25% 超 |
| `person_too_large: the person fills T% …` | `server.ts` L2342 | 却下 | 無人に直近人物を描いたとき。Presence < 0.35 なら高さ 35%、< 0.7 なら 50% まで |
| `person_resized: the person's … is Nx of the input …`（作業ツリー） | `personFrame.ts` `personResize` | 却下（再試行1回、文 `PERSON_RESIZED_FIX`） | 顔の高さ（YuNet）、取れなければ枠で比べる。NOW からの経過 ≤60秒 0.85〜1.15 / ずれ 15%、≤5分 0.75〜1.33 / 20%、それ以上は旧 `person_moved` の 0.55〜1.6 |
| `held_object_mismatch`（作業ツリー） | `heldObject.ts` | 既定は再試行なしで公開（字幕を観察に書き換え + 警告ノート）。場面に指示があるときだけ1回再試行 | 置く・取る動作の物が、出力の観察（手の接触）と食い違う。不明な観察では出さない |
| `face_on_back_view: the original shows no face …` | `backViewFace.ts` L35 | 却下 | 後ろ向きの人がいて、元に顔0、出力に顔あり（YuNet） |
| 判定不能（`inspection_unavailable`） | `peopleIntegrity.ts` L15〜18 ほか | skip | VLM の答えが壊れた、HTTP エラー、`fetch failed` |
| `action_not_shown` | `combinedInspection.ts` L102〜105 | **警告だけ** | 計画の動作が見えない。誤判定が多いので却下しない |
| `missing_belongings` | 同 L129〜131（何もしない） | **警告だけ** | 持ち物（鞄、上着など18語）が消えた |
| 構図のやや小さいずれ | `server.ts` L2410 | 警告ノート | |scale-1| > 0.03 または ずれ > 2% |

構図の検査（`scripts/frame-align.py`、`server/frameAlign.ts`）:
- 640px、CLAHE、ORB 4000点、比率 0.8、RANSAC の相似変換。Canny のエッジ IoU も出す。8秒。
- 閾値 `FRAMING_LIMITS`（`combinedInspection.ts` 約 L159）:
  - 作業ツリー（11-06 16時の時点）: scale 0.06 / ずれ 0.04 / 回転 2度 / インライア 60 / エッジ IoU 0.35。午後いちど 0.08 / 0.06 / 3度に緩めたが、自動補正を入れたので HEAD の値に戻した。
  - 補正（`framingRealign.ts`）: `realignable` = インライア ≥60、回転 ≤2度、scale 0.6〜1.4、ずれ ≤25%。補正後に再計測して `FRAMING_LIMITS` 内なら公開。外れたら通常の却下。
- インライア ≥ 60 なら scale・ずれ・回転で判定。少なければエッジ IoU < 0.35 のときだけ却下。
- 検査器が使えないときは却下しない（1回だけ警告）。
- 分析: `DATA\experiments\framing-drift-2026-11-06\report.md`（B の誤判定は Tone 0 の場面に集中、閾値ごとの件数）。

手の数: MediaPipe HandLandmarker（`scripts/hand-count.py`、`DATA\models\hand_landmarker.task`、8秒）。顔: YuNet（`scripts/browser-face-boxes.py`、8秒）。どちらも使えなければ通す。

### 1.10 再試行・安全な動作・NOW へのフォールバック

`peopleIntegrity.ts` L117〜170 と `server.ts` 約 L2365〜2415。

- 試行回数（`server.ts` L2367）:
  - テストで `automaticImageRetries:false` → 1
  - 無人・後ろ姿で描く場面 → 2
  - turbo → 1。ただし欠陥が `incoherent_body, action_not_shown, face_on_back_view, duplicate_object, person_too_large, person_moved, wrong_person` なら 2 に増やす（L156）。
  - `extra_hand`、`framing_drift`、人数・同一性は増やさない。
- 2回目は前回の欠陥に合わせた直し文 `targetedCorrection`（L71〜95）をプロンプトに足す。
- 却下された画像は毎回 `rejected` コールバックで: MAIN ノート `N回目の画像を検査で不合格: …`、`generations/rejected/<撮影ID>/` に PNG と `integrity.jsonl`、`logs/qa-local.jsonl` に1行、エラーログ `[integrity] rejected <ID> <gen_x> attempt=N: <理由>`。
- (作業ツリー) **編集していない NOW のコピーは検査しない**: `unedited`（`server.ts` L2384）= `imageTrace.noEdit===true` または NOW と同じバイト列（`sameImageBytes`）。`combinedInspection.ts` L211 は `expected===0` で同じバイト列なら `UNEDITED_SOURCE_REASON` を返す。理由 `unedited source frame (NOW): nothing was generated, inspection skipped`。ノート `無人の部屋: 編集なし（検査を省略）`。旧課題9への対処（11-06 に直した）。
- (作業ツリー) `held_object_mismatch` の再試行は `retryHeldObject`（`server.ts` L2382）= 場面の追記指示が空でないときだけ。
- (作業ツリー) `noRetry`（`server.ts` L2386）: Tone < 0.15 の場面が `framing_drift` で落ちたら、再試行せず NOW を出す。
- **NOW への置き換え**（L2377〜2383）: skip になった **かつ**（`framing_drift` で Tone < 0.15、または無人）なら、NOW をそのまま出す。再検査はしない。ノート例 `変化なしの場面: 構図ずれのため NOW を表示`、`無人の部屋の場面が検査で不合格（…）のまま続いたため、…元の画像(NOW=無人の部屋)を出した`。
- **安全な動作**（約 L2388〜2397）: まだ skip で、判定不能でなく、人がいるとき:
  - MAIN やシナリオの指示がある → 同じ計画で seed を変えてもう一度（ノート `検査で不合格（…）だったため、指示の動作のままもう一度作る`）。
  - 指示が無い → `backViewFallback`（安全な腕・上半身の動作）に差し替えてもう一度（ノート `…安全な腕・上半身の動作に差し替えてもう一度作る`）。
- 最後まで skip（L2400〜2411）: 理由 `rejected:<欠陥>`。その場面は出さない（画面は前の画像のまま）。判定不能なら Errors 欄に `A: 人物チェックが判定できなかったため、この場面は出さず前の画像を残しました`。
- 撮影の終わり（L2551〜2560）: skip した場面ごとに MAIN 警告 `出さなかった（前の画像のまま）: <理由>`。
- skip 理由のコード:
  - 計画の段: `translation_failed`（いま実際に出るのはほぼこれだけ）。`no_recent_activity / no_movable_object / chance / duplicate_plan` は型と日本語の表に残っているが、10-21 の方針変更後は出ない。
  - 検査の段: `rejected:identity`（欠陥が空 = 人数・同一性）、`rejected:framing_drift` など。
- 10-21 の実績（prompts.json の skipReason、方針変更前の朝を含む）: no_recent_activity 125、rejected:identity 70、rejected:missing_belongings 44、rejected:framing_drift 39、chance 31、rejected:extra_hand 5、no_movable_object 3、duplicate_plan 2。
- 10-21 の却下記録（integrity.jsonl）: 3005件。incoherent_body 2418（多くは無人の NOW コピーの誤判定）、action_not_shown 266、framing_drift 166、CPU detector 77、missing_belongings 38、person_too_large 19、extra_hand 7、face_on_back_view 5、person_moved 3（1件に複数の欠陥が入るので重なる）。

### 1.11 保存（アーカイブ）

`server/archive/generationArchive.ts`。保存の失敗で生成は止まらない（すべて `safe()` で包む）。

- 場所: `GENERATION_ARCHIVE_DIR`、既定 `DATA\generations`。フォルダ `<日付>\<生成ID>\`。生成ID = 元フレームの時刻（例 `2026-10-21_14-32-13`）。
- ファイル（`<生成ID>_<種類>`）:

| ファイル | 中身 |
|---|---|
| `_NOW.jpg` | 元フレーム |
| `_A.png` / `_B` / `_C` | 生成画像。NOW のコピーは `.jpg` |
| `_A_prompt.txt` ほか | 日本語の見出しつき: シナリオ、予測プロンプト、画像プロンプト全文、ネガティブ、seed、時間 |
| `_vlm.txt` | 計画プロンプト全文と生の応答 |
| `_prompts.json` | すべての記録（実行中にも何度も書く） |
| `_README.txt` | 終了時に書く要約 |
| `_INPUT_A.*`, `_CORE_A.png` | シナリオの image 行の入力（あるときだけ） |

- PNG には tEXt/iTXt で同じ情報を埋め込む（`pngMetadata.ts`）: GenerationId, CaptureId, Scene, DistanceSec, PredictionPrompt, ImagePrompt, VlmBackend, ImageModel など。
- `prompts.json` の上の階層のキー: `generationId, captureId, source, capturedAt, backend, vlmBackend, vlmModel, imageBackend, imageModel, params{sceneDistancesSec, presence, tone, scenePresence, sceneTone, imageCount}, rulebookVersion, refFramesEnabled, vlm{promptFull, rawResponse, parsedScenarios, guard, history}, nowText, scenes[], timings{vlmMs, sceneAMs, sceneBMs, sceneCMs, totalMs}, errors[], status, sourceFile, historyContext, emptyRoom, historySummary`。
- 場面ごとの主なキー: `letter, sceneKey, distanceSec, predictionPrompt, scenarioDescription（字幕）, imagePromptFull, negativePrompt, seed, peopleIntegrity{ok, reason, attempts, observationFacts}, behindView, referenceImage, turboCandidate, elapsedMs, temporalLabelJa`。skip した場面は `{skipped:true, skipReason, file:null}`。
- `peopleIntegrity.caption` は検査が付けた字幕で、画面に出る字幕（`scenarioDescription`）とは別。
- `status`: completed / aborted / failed。起動時に `finalizeOrphans.ts` が、README が無く120秒以上前の `running` を `aborted` にする（直近2日分だけ。何も消さない）。
- README の例:

```
生成ID: 2026-10-21_19-41-39
撮影ID: camera-1792579299694-7877ceed / 入力元: td-native / 状態: completed
バックエンド: local / 認識(VLM): local qwen3-vl:4b-instruct / 画像生成: local qwen_image_2.1_turbo_int8_convrot.safetensors (8steps/cfg1/production)
距離: +30秒, +30秒, -30秒 / presence 0.734177 / tone 0.65 (シーン別 presence A/B/C 0.734177/0.28/0.39 / tone A/B/C 1/0/0.65)
2026-10-21_19-41-39_NOW.jpg = 元画像(NOW)
■ A (gen_a)  +30秒  30秒先の未来 / 30 seconds into the future  2026-10-21_19-41-39_A.png
  シナリオ: 30秒後、人物は机から白いプラスチックのボトルを引き出し、両手で胸に押しつけた。
  予測プロンプト: The person pulls the white plastic bottle ...
  画像プロンプト冒頭: Same field of view, ...
（B, C も同じ形。skip は「■ B (gen_b) +30秒 skip（生成しない: <理由>）」）
全文は ..._prompts.json を参照。PNG には tEXt/iTXt でも同じ情報が入っている。
```

- 却下画像: `generations\rejected\<撮影ID>\<sceneKey>-attempt<N>-<ミリ秒>.png` と `integrity.jsonl`（1行 = `{time, sceneKey, attempt, verdict{ok, reason, defect, …}, seed, prompt}`）。

### 1.12 画面への配信

- 合格した場面: `saveImageAsset` が `REPO\captures\Gen_<x>_<時刻>.png` を書く → `archive.addScene` → `publishCapture`（旧 TD 向けの UDP。いまは実質使わない）→ 撮影イベントに `browserBatch`（`{id, captureId, sceneKey, scope, provenance, distanceSecSigned, imageUrl, caption, tone, presence}`）を足す（L2538〜2546）。
- **表示用の派生ファイル**（`server/displayDerivatives.ts`）: 保存時に1回だけ作る。画面のリクエストでは作らない。
  - `captures\display\<名前>.jpg`（同じ大きさ、JPEG q85、約200KB）
  - `captures\display\<名前>.faces.json`（YuNet の顔の枠、画像の sha256 つき）
  - `displayImageUrl()` は、派生があれば PNG の URL を JPEG に差し替える。PNG はアーカイブの原本のまま。
  - 過去分の作り直し: `npx tsx scripts/backfill-display.ts [件数]`。
- 一覧（カタログ）: `browserOutputSources.ts`。撮影イベント・現在の now/a/b/c・取り込み画像・録画をまとめる。録画は新しい 5000 件だけ。
  - `browserOutputs.ts` はカタログを TTL 1秒でキャッシュし、`staleWhileRevalidate`（画面のリクエストは作り直しを待たない）。
- **どの画像を出すか**（`browserOutputCurrent.ts`）:
  - 本番の行だけが候補（source が td-native か browser、test でない、ID に test を含まない、scope が test: で始まらない）。テストの行は `tdBrowserFollow.ts` 側。
  - `displayTiming`: `each` = 場面ごとに届いた時点で出す。`all` = 撮影の全場面がそろってから。
  - skip した場面は**前の撮影の画像と字幕のまま**。
  - **代役（stand-in）のルール**（L77〜81、2026-10-21）: A/B/C の画像が無い、または NOW と違う入力系統（family）のものなら、NOW を代わりに出す（`standInFor`）。ラベルは `A · NOW (waiting for A)`。入力を切り替えたあとに、前の入力の画像が混ざらないため。
  - 場面ごとの通知（英語）: 生成中 `Generating…`、後の場面 `Next`、準備中 `Preparing…`、失敗 `Generation failed. Showing the previous image.`。

### 1.13 出力画面（screen-N）

- ページ: `server/tdControl/output.html` + `output.mjs`（248行）+ `timeline.mjs` + `face-blur.mjs` + `noise.mjs`(作業ツリー) + `player.css`。URL `/control/screen/screen-N`。
- `tools/browser-display/` は旧 `/display/<id>` 用。いまの画面はこちらではない。
- 1.5 秒ごとに `/api/browser-outputs/screen-N` を取る（タイムアウト 8秒、重ならない）。ラベルは 250ms ごとに更新。
- **フェード**（`output.mjs` L38〜69、既定 `original`）:
  1. 最初の画像: 黒からフェードイン（800ms）。
  2. 新しい撮影（fadeBatch の captureId）が来たら: 古い画像をフェードアウト → 黒の間に差し替え → 黒のまま 120ms → フェードイン 800ms。
  3. 1つの撮影につき1回だけ（`fadedBatches`）。固定画像・連番は画像が変わるたび。
  - `crossfade` = 重ねて切り替え。`none` = 即座に切り替え。表示オフ（Show を外す）は即座に消える。
  - MAIN の `fade` 設定が false なら全画面 none。
- **ノイズ**(作業ツリー、`noise.mjs`): `noise_window.py` のブラウザ版。横方向の乱れ（calm / burst / freeze）。出力ごとに `noise{enabled, strength 1〜100}`（50 が元の見え方）。
- **ラベル**（`timeline.mjs` `temporalLabel`）:
  - 生成: `A · FUTURE +30s · T1.0 P0.7 · 1 min ago`（場面、元フレームからの距離、その場面の Tone と Presence、生成からの経過）。距離は壁の時計でなく元フレームからの差（+30秒の画像は生成に約60秒かかるので、壁時計だと常に過去になるため）。
  - 実写: `NOW · RECORDED NOW`、`NOW · RECORDED PAST · 2 min 5 sec ago`。
  - 代役: `A · NOW (waiting for A)`。
  - その他: `GENERATED · target time unknown`、`RECORDED · clock mismatch`、`Showing the previous scope image`、`Waiting for an image`。
- 字幕: 45文字未満は1行、それ以上は約60%の位置（空白、、。）で2行に分ける。最大180文字。
- 状態の欄（#connection）の優先順: エラー > 顔ぼかしの通知 > `Loading image…`（1秒以上かかったときだけ）> 場面の通知。
  - 通信エラー: `No response, retrying…` / `Connection lost, reconnecting…` / `Server error, retrying…`。20秒以上つながらない: `Connection lost. Keeping the last image.`。画像の読み込み失敗: `Image unavailable. Keeping the previous image.`。
- **ダブルクリック**（ボタン以外）で情報（ラベル、字幕、通知、ボタン、Waiting の文）をまとめて隠す・出す。この端末だけ（localStorage `sm-info-hidden`）。`f` キーで全画面。2.5秒操作がないとカーソルを隠す。
- 表示側の問題は3秒ごとにまとめて `POST /api/display-errors`（種類: timeout, connection, http, slow-response（1秒超）, slow-image（1秒以上）, image-error, face-blur-unavailable, js-error）。
- `?debug=1` で `window.__screenEvents` を記録（`scripts/screen-fade-check.mjs` が使う）。

### 1.14 公開ゲート（:3443）

`server/publicGate/index.ts`（242行）。Node と同じプロセスの第2の Express。**127.0.0.1 だけで待ち受け**、Tailscale Funnel をここに向ける。:3000 は Funnel に出さない。

- 起動しない条件: `PUBLIC_GATE_ENABLED=false`、`PUBLIC_OUTPUT_PASSWORD` か `PUBLIC_COOKIE_SECRET` が無い、ポートが不正。
- 通したものは 127.0.0.1:3000 へ中継（Host を `localhost:3000` に書き換え、15秒、リダイレクトは 404 にする）。
- URL の検査: 1024文字以下、`%`・`\`・制御文字・`..`・`//` を含まない。
- 許可リスト（ほかはすべて 404/405。詳しくは 3.4）:
  - `/healthz`、`/`（→ /login）、`/login`、`/logout`
  - ページ: `/control/screen/screen-N`、`/display/<id>`
  - JS/CSS: `/control/{player.css, output.mjs, timeline.mjs, face-blur.mjs, noise.mjs}` ほか
  - API（GET）: `/api/browser-outputs/screen-N`、`/api/displays/<id>`
  - 画像（GET）: `/captures/(display/)<名前>.png|jpg|webp`、取り込み画像、連番。**直近30分にこのゲートが返したスナップショットに出た URL だけ**。
  - `POST /api/display-errors`（1.5秒に1回、8KB まで）
  - `/capture/*`（スマホ、`PUBLIC_CAPTURE_TOKEN` があるときだけ）、`/submit/*` と `POST /api/scenario-submit`
- パスワード: scrypt で照合。cookie `sm_pub`（HMAC、**12時間**、HttpOnly、Secure、SameSite=Strict）。失敗は IP ごと10分で5回、全体で50回まで。ログ `[public-gate] login failed ip=… at=…`（パスワードは記録しない。server.log にはまだ1行も無い）。
- **顔ぼかし**（`serveBlurred` L111〜127）:
  - ぼかしがオンの出力に出た画像は、30分の間ぼかし続ける。
  - 顔なし（`no-faces`）→ 原画像をそのまま。
  - 検出が `detected` でない、または枠が無い → **503 `Face blur unavailable`（原画像は出さない）**。
  - それ以外 → `scripts/face-blur-render.py` でサーバー側でぼかす（楕円、15秒、同時2、結果を48件キャッシュ）。描画の失敗も 503。
  - ブラウザ側のぼかし（`face-blur.mjs`）は見た目だけで、匿名化ではない。
- 共通のヘッダー: `Cache-Control: no-store`、`nosniff`、`no-referrer`、`X-Frame-Options: DENY`。
- `server/network/lanPeer.mjs`(作業ツリー、未追跡): `TD_CONTROL_ALLOW_LAN=1` のときだけ、Tailscale なしで LAN（10/8, 172.16/12, 192.168/16）から MAIN と出力を開ける。公開ゲートとは別物（ゲートは使わない）。HEAD の `node-proxy.mjs` はこのファイルを import しないが、作業ツリーの `node-proxy.mjs` は import する。**コミットするなら一緒に入れること。**

### 1.15 所要時間（実測）

計り方 A: `logs/server.log` の `[capture] completed <ID> in <S>s`（撮影IDの13桁はエポックミリ秒）。

| 日 | 入力 | 件数 | 中央値 | p90 |
|---|---|---|---|---|
| 2026-10-21 | camera | 430 | 45.2秒 | 84.5秒 |
| 2026-10-21 | remote | 55 | 46.3秒 | 77.6秒 |
| 2026-10-22 | camera | 1184 | 45.1秒 | 77.7秒 |
| 2026-11-02 | camera | 210 | 83.7秒 | 133.2秒 |
| 2026-11-05 | camera | 47 | 82.5秒 | 131.9秒 |

計り方 B: アーカイブの `timings` と `elapsedMs`（10-21、837 セット）:
- 1セット: 中央値 44.8秒（p10 22.6、p90 90.6）。
- 計画（認識 + 計画）: 中央値 14.5秒。
- 1枚（検査・再試行込み）: 中央値 12.2秒。編集して1回で合格 14.4秒、2回 23.1秒、NOW のコピー 3.9〜7.4秒。
- turbo の生成そのもの: 約8秒（実例 8.3秒）。ComfyUI だけの時間はログに無い。
- 11-06（14セット）: 1セット中央値 79.3秒、計画 20.7秒。

計り方 C: `logs/slow-requests.jsonl`（1秒以上かかったリクエストだけ。普段の値はここから出せない）:
- `/api/browser-outputs/screen-N` は 10-21 に 316件（中央値 1076ms、最大 2462ms）。10-21 夜の修正（カタログのキャッシュ、顔検出の常駐ワーカー、録画 5000件の上限）のあと、1秒超は大きく減った。11-06 は0件。
- 11-06 に遅いのは `/api/td-control/input-preview`（中央値 3.3秒）、`/api/td-control/state`（3.1秒）。

目安: 1セット ≈ 計画 15〜20秒 + 3枚 ×（12〜15秒、再試行なら約23秒、NOW のコピーなら4〜7秒）。HANDOVER の「1回約50〜80秒」と合う。シナリオの手動 `generate` 行は90秒以上あける。

---

## 2. サーバーの構成要素

### 2.1 起動のしくみ
- `scripts/server-bootstrap.mjs`: REPO に chdir → 標準出力を `logs/server.log`、標準エラーを `logs/server.err.log` に追記でつなぐ → `import('../server.ts')`。起動は `node --import tsx scripts\server-bootstrap.mjs`（非表示）。
- 環境変数は `server/loadEnv.ts` が `.env`, `.env.local`, `.env.<NODE_ENV>`, `.env.<NODE_ENV>.local` の順に読む。**すでに process.env にある値が勝つ。**
- 待ち受け: `0.0.0.0:3000`（全体の認証ミドルウェアは無い）と、同じプロセスの `127.0.0.1:3443`（公開ゲート）。

### 2.2 server.ts の区画（2831行、`startServer()` が L302〜2830）

| 行 | 中身 |
|---|---|
| 1〜155 | import。L34 `import './server/loadEnv'`。L155 `setRequireJapaneseCaptions(true)` |
| 157〜300 | 型（CaptureEvent など、TD 時代の型を含む） |
| 302〜326 | テスト履歴の器、express、遅いリクエストの記録（1秒以上 → `logs/slow-requests.jsonl`）、PORT、captures |
| 330〜410 | latest.json、UDP（旧 TD 向け 9989 / 9990）、`sendToTouchDesigner` |
| 408〜458 | costTracker、履歴要約の API |
| 459〜515 | QA、`captureManager`（本番レーン）、`mobileCaptureManager` |
| 515〜840 | 撮影の補助関数（ID、ファイル名、保存） |
| 843〜862 | `publishCapture` |
| 863〜888 | 操作系の配線。`OPERATOR_RUNTIME==='native'` で `nativeOperatorMode`。L881〜886 `installTdBrowserControl`（`TD_CONTROL_BRIDGE_URL` と `TD_CONTROL_BRIDGE_TOKEN_FILE` の両方があるとき）。L888 シナリオ提出のルーター |
| 889〜890 | `cors()` と `express.json({limit:'50mb'})` |
| 891〜1040 | display-errors、presence、comfyWatchdog（L905）、health、撮影イベント、シナリオ実行の記録、browser outputs（L1014）、QA、`/captures` の静的配信（L1043） |
| 1054〜1235 | 旧 TD の WebRTC・制御キュー |
| 1236〜1360 | latest-capture、save-image など旧 API |
| 1361〜1560 | 状態の API、旧ブラウザ用の predict / generate-image |
| 1565〜2633 | **`handleGenerate`（撮影と生成の本体）** |
| 2634 | `POST /api/generate` |
| 2635〜2663 | `createNativeOperator`（`invokeGenerate`、`readCost` など） |
| 2665〜2732 | スマホ用レーン `/m` |
| 2734〜2755 | Vite（開発）または dist の配信 |
| 2757〜2792 | 旧 TD の UDP 受信 |
| 2793〜2800 | `startPublicGate()`、CPU プロファイル（`SM_CPU_PROFILE_SEC` か `logs/cpu-profile-request.txt`） |
| 2803〜2830 | `app.listen`、人物検出器の暖機（`[integrity] CPU detector warm`） |

`handleGenerate` の中のステージ: 受付 → `detect`（describePeople）→ `plan`（計画、Tone、重複、字幕）→ 履歴の記録 → `sceneA` / `sceneB` / `sceneC`（生成と検査）→ 配信 → 応答。ステージ名は MAIN の進み具合と cone の点滅に使う。

### 2.3 モジュールの一覧

#### 操作系（MAIN の裏側）

| ファイル | 役目 | 主な export | 保存するファイル |
|---|---|---|---|
| `server/operatorState.ts`（94行） | 設定・レイアウト・停止状態と、**受付票（receipt）** | `createOperatorState`, `OperatorStateError`, `directionsOnly` | `OC\state.json`（schema 1、一時ファイル → `renameRetry`） |
| `server/nativeOperator.ts`（391行） | TD ブリッジの代わりの操作 API。スケジューラ、入力、シナリオ | `createNativeOperator`, `autoCaptureDue`, `watchSettingsChange` | `bootstrap-state.json`（読むだけ）、`input-selection.json`、`scenario-events.jsonl`、`scenarios/` |
| `server/operatorGeneration.ts`（170行） | 撮影の body を作って投げる。同時に1つ | `createOperatorGeneration`, `buildOperatorGenerationBody` | なし |
| `server/operatorScenario.ts`（208行） | シナリオの読み込み（Python で検査）と再生の時計 | `createOperatorScenario`, `loadOperatorPlan`, `checkOperatorPlan`, `ScenarioFormatError` | なし |
| `server/operatorScenarioOutputs.ts`（58行） | シナリオの `output_*` を Mapping に当てる。手で触られたら切り離す | `createOperatorScenarioOutputs`, `DETACHED_WARNING` | `browser-output-config.json` 経由 |
| `server/operatorScenarioSettings.ts`（105行） | シナリオの設定行・pause/resume を当てて、終わりに戻す | `createOperatorScenarioSettings`, `validateScenarioSettingsChange` | なし |
| `server/operatorLibrary.ts`（54行） | シナリオ CSV の一覧（5秒キャッシュ）と取り込み | `createOperatorLibrary` | `OC\scenarios\browser-imports\<uuid>\` |
| `server/operatorInput.ts`（135行） | ノートの入力ブリッジのクライアントと MJPEG の中継 | `createOperatorInputClient`, `servePreviewStream` | なし |
| `server/operatorWarnings.ts`（16行） | MAIN の Errors 欄（最大20、メモリだけ） | `push/list/clear` | なし |
| `server/operatorPersonReferences.ts` | 人物参照 ID（UUID、場面ごと最大15）の検査 | | なし |
| `server/remoteCamera.ts`（108行） | スマホの入力（最新1枚だけ、メモリ） | `RemoteCameraStore`, `remoteStaleSec`, `remoteStaleMessage` | なし |
| `server/scenarioSubmit.ts`（235行） | 外部からの CSV 提出 | `createScenarioSubmissions`, `createScenarioSubmitRouter` | `.submission.json` |
| `server/scenarioControl.ts` | シナリオの image 行の検査（`scenarioControl` v1） | `parseScenarioControl` | なし |
| `server/scenarioGeneration.ts`, `scenarioComposition.ts`, `scenarioFrame.ts`, `assetOnlyFastPath.ts` | image 行の合成と asset-only | | なし |
| `server/scenarioRunArchive.ts`（91行） | シナリオ実行ごとの CSV の写し（G-27） | `createScenarioRunArchive` | `logs/scenario-runs/<開始>_<ID>_<runId>.csv/.json`、`logs/scenario-runs.jsonl` |

**受付票（receipt）とは**（`operatorState.ts`）:
- MAIN の操作には必ず `requestId` が付く。実行の**前に** `{id, signature(=sha256[action,data,baseRevision]), status:'pending'}` を `state.json` に書く。
- 同じ ID・同じ内容で完了済み → 前の結果を返す（二重実行しない）。
- 同じ ID で pending → 409 `Command outcome is unconfirmed; refresh state before continuing`。
- 同じ ID で内容が違う → 409 `requestId was already used for another command`。
- 予想外の失敗 → `failed` + 504（確定できない）。同じ ID の再送でも再実行しない。
- 上限 128。古い完了済みから捨てる（2026-10-21 修正: pending で満杯になり MAIN が死んだ件）。
- MAIN は 504 を受けると「The last command was not confirmed. [Refresh state before continuing]」を出し、更新するまで操作を止める。

**nativeOperator が扱う action（全17）**:

| action | 処理する所 | 内容 |
|---|---|---|
| `settings.apply` | operatorState | 設定の変更（`baseRevision` 必須。古いと 409） |
| `display.layout` / `display.shuffle` / `display.reset` / `display.show` / `display.hide` | operatorState | 旧4出力のレイアウト（シナリオ中は 409） |
| `project.save` | operatorState | 応答だけ（設定は Apply ごとに保存済み） |
| `generation.generate` | nativeOperator | 1回撮る（20秒以内に受付されなければ 504「再送しない」） |
| `generation.cancel` | nativeOperator | 実行中の撮影を取り消す |
| `generation.pause` | nativeOperator | 自動を止める（`submissionHold=true`）。シナリオ再生中ならシナリオも一時停止 |
| `generation.resume` | nativeOperator | 自動を再開。シナリオが持っている間は 409 |
| `input.select` | nativeOperator | 入力の切替。撮影中なら待ち行列 |
| `input.release` | nativeOperator | スマホの枠を空ける |
| `scenario.load` | nativeOperator | CSV を読む（全行検査。エラーなら何も読まない） |
| `scenario.play` | nativeOperator | 再生。生成中なら待ち行列。再生中なら最初から |
| `scenario.pause` | nativeOperator | 一時停止 / 再開 |
| `scenario.stop` | nativeOperator | 止めて、設定・出力・レイアウトを戻す |

ほかの action は 400 `Unsupported operator action`。`node-proxy.mjs` の `ACTIONS` が同じ17個を許可する。

#### 生成系（`server/generation/`）

| ファイル | 役目 |
|---|---|
| `orchestrator.ts` | 計画の呼び出し（`predictScenarios`）と `generateImage` |
| `vlmClient.ts` | Ollama の計画、日本語訳、字幕の雰囲気(作業ツリー) |
| `peopleDescribe.ts` | describePeople、`groundTruthNote`、サーバー側の代わりの計画 |
| `toneEnforce.ts` | Tone の判定と書き直し、後ろ姿の語、最近の動作 |
| `editPrompt.ts` | 画像プロンプトの組み立て |
| `emptyRoomDecision.ts`, `behindViewPlacement.ts` | 無人の部屋、後ろ姿の配置 |
| `combinedInspection.ts`, `peopleIntegrity.ts`, `countInspection.ts`, `lightPeopleDetector.ts`, `personFrame.ts`, `personLook.ts`, `backViewFace.ts` | 検査 |
| `turboCandidate.ts`, `imageEngine.ts`, `comfyClient.ts`, `comfyWatchdog.ts` | 画像生成 |
| `backends.ts` | Local / Gemini の選択 |
| `rulebook.ts`, `ruleTexts.ts` | rulebook（`rulebook/active.json`）の文言 |
| `sceneReferenceCast.ts`, `sceneReferenceIntegration.ts` | 明示した人物参照（普段は使わない） |
| `objectGuard.ts`, `handConflict.ts`, `spanFix.ts`, `pastScene.ts` | 計画の段の補正（物のでっち上げ、両手が塞がった動作、時間の語、過去の場面） |

#### 配信系

| ファイル | 役目 | 保存 |
|---|---|---|
| `browserOutputs.ts`（434行） | screen-N の設定、スナップショット、ルート、アクセス検査 | `DATA\browser-output-config.json` |
| `browserOutputSources.ts` | カタログを作る | なし |
| `browserOutputCurrent.ts` | now/a/b/c の現在の画像、代役のルール | なし |
| `browserOutputAssets.ts` | 取り込み画像 | `DATA\browser-output-assets\`（`registry.json`） |
| `browserOutputSequences.ts` | Fixed sequence（連番） | `DATA\sequences\<名前>\` |
| `browserOutputRecordings.ts` | 録画（`logs/recordings.jsonl`） | なし |
| `browserOutputThumbnails.ts` | サムネイル | `DATA\browser-output-thumbnails\` |
| `browserFade.ts` | フェードの単位（skip を除いた場面） | なし |
| `browserFaceBoxes.ts` | 顔の枠（常駐ワーカー `browser-face-boxes-serve.py`、8秒、同時2、256件キャッシュ） | なし |
| `browserFacePresentation.ts` | ぼかしオンの出力にだけ顔の枠を付ける | なし |
| `displayDerivatives.ts` | 表示用 JPEG と faces.json | `captures\display\` |
| `displayErrors.ts` | 画面の問題の記録 | `logs/display-errors.jsonl` |
| `browserDisplay.ts`, `currentBrowserDisplay.ts`, `tdBrowserFollow.ts`, `tdDisplayTiming.ts` | 旧 `/display/*` とテスト撮影の追従 | なし |
| `renameRetry.ts` | Windows の EPERM/EBUSY/EACCES で rename を最大12回やり直す | なし |

#### 記録系

| ファイル | 役目 | 保存 |
|---|---|---|
| `archive/generationArchive.ts` | 生成のアーカイブ（1.11） | `DATA\generations\` |
| `archive/finalizeOrphans.ts` | 起動時に途中で切れた記録を aborted にする | 同上 |
| `archive/pngMetadata.ts` | PNG の tEXt/iTXt | なし |
| `events/captureEvents.ts` | 撮影イベント（started と最終行を畳む。15分 running のままなら中断扱い） | `logs/capture-events.jsonl`（67MB。全部読まない） |
| `events/routes.ts` + `viewer.html` | `/logs` の画面とイベント API | なし |
| `history/sceneHistory.ts` | 会場の観察履歴 | `logs/scene-history.jsonl` |
| `history/historySummary.ts` | 約200字の日本語の要約 | `logs/history-summary.json` |
| `history/historyDisplay.ts` | 履歴の scope（live / test:…） | なし |
| `history/historyJa.ts` | MAIN の History 欄の日本語 | なし |
| `history/refFrames.ts` | 参照フレーム | `DATA\ref-frames\` |
| `history/testRecentPerson*.ts` | テストの直近人物 | `DATA\state\test-recent-person\` |
| `history/changePoints.ts`, `sourceObservationIndex.ts`, `testHistoryApi.ts` | 変化点、元の観察のキャッシュ、テスト履歴 API | なし |
| `sceneNotes.ts`（20行） | MAIN の場面ごとのノート（メモリ、直近6撮影、場面ごと12件、400字） | なし |
| `usage/costTracker.ts` | Gemini の費用 | `logs/usage.jsonl` |
| `qa/*` | ローカル QA（`logs/qa-local.jsonl`）、rulebook の自動改善（`rulebook/`、`USER_GUIDELINES.md` は触らない）、Gemini の QA（`QA_ENABLED`、課金） | |

#### その他
- `captureManager.ts`: 撮影は同時に1つ。新しい方が勝つ。5秒ごとの見張り（受け取られない撮影 30秒、無反応 360秒で失敗）。
- `health/routes.ts`: `GET /api/health`（常に 200、5秒キャッシュ。ComfyUI、Ollama、watchdog、スマホの状態）。
- `presence/*`: `POST /api/detect-person`（`logs/presence.jsonl`）。
- `mobile/*`: `/m` とその API（CIDR で制限）。
- `publicGate/*`: 1.14 と 3.4。
- `network/notifyTarget.ts`、`network/lanPeer.mjs`(作業ツリー)。
- `server/tdControl/`: ブラウザの画面（MAIN、Mapping、History、出力、submit、guide）と `node-proxy.mjs`。名前に TD が残るが、TouchDesigner はもう使っていない。

---

## 3. API 一覧

### 3.1 守り（ガード）の種類

| 記号 | 意味 |
|---|---|
| なし | 検査なし。:3000 は 0.0.0.0 で待ち受け、`cors()` は全オリジン許可。**Tailscale 内の誰でも叩ける**。公開ゲートは中継しない |
| XCR | ヘッダー `X-Control-Request: 1` が必須（CSRF 対策） |
| ORIGIN | `Origin` が `http(s)://<Host>` と一致。control と browser-outputs の POST では必須 |
| HOST | `Host` が `TD_CONTROL_ALLOWED_HOSTS`（既定 `localhost:3000,127.0.0.1:3000`）に入っている |
| PEER | 接続元が loopback、Tailscale（100.64/10、fd7a:115c:a1e0::）、または `TD_CONTROL_ALLOW_LAN=1` のときの LAN。`X-Forwarded-For` は見ない |
| CIDR | `/m` 用。既定 100.64/10、127.0.0.1、192.168/16（`MOBILE_ALLOWED_CIDRS`） |
| GATE | 公開ゲートのパスワード cookie `sm_pub` |
| CAPTOKEN | `PUBLIC_CAPTURE_TOKEN` 付きのリンクで得る cookie（`sm_cap` / `sm_sub`） |
| BRIDGE | ノートのブリッジへ**こちらから**送る Bearer トークン（受ける側の検査ではない） |

公開ゲートからの中継は 127.0.0.1 発、Host `localhost:3000` になるので、HOST と PEER は通る。:3443 の本当の柵はゲートの許可リスト。

### 3.2 server.ts の主なルート（守りは「なし」。ゲートからは届かない）

| メソッド | パス | 行 | 中身 |
|---|---|---|---|
| POST | `/api/generate` | 2634 | 生成の本体（1.1）。テストは `test:true` |
| GET | `/api/capture/status` | 1373 | 撮影の状態（safe-restart が使う） |
| POST | `/api/capture/cancel` | 1404 | 取り消し |
| POST | `/api/capture/record` | 1401 | フレームを記録だけ（`captures/record_*.jpg`、`logs/recordings.jsonl`） |
| POST | `/api/capture/:id/complete`, `/fail` | 1411, 1417 | 旧 TD 用 |
| GET | `/api/usage` | 412 | 費用 |
| GET | `/api/history-summary`, `/api/action-history` | 421, 424 | 履歴 |
| POST | `/api/reset-history` | 435 | 履歴と参照フレームを退避して消す（**守りなし。叩かない**） |
| GET | `/api/latest-prediction`, `/api/latest-capture(s)` | 446, 1236 | 旧 API |
| POST | `/api/save-image`, `/api/save-prediction-data` | 1295, 1259 | 旧 API |
| GET | `/api/generation-status` | 1364 | ComfyUI/Ollama/Gemini の状態 |
| POST | `/api/predict-scenarios`, `/api/generate-image` | 1423, 1487 | 旧ブラウザの流れ |
| POST | `/api/display-errors` | 893 | **XCR**。画面の問題。ゲート経由なら device `public` |
| POST | `/api/test/history` | 899 | テスト履歴 |
| GET | `/captures/*` | 1043 | 静的ファイル（ゲートは画像だけ・直近に出たものだけ） |
| * | `/api/touchdesigner-stream/*`, `/api/touchdesigner-control/*` | 1054〜1235 | 旧 TD |

### 3.3 部品が登録するルート

| メソッド | パス | 場所 | 守り | 中身 |
|---|---|---|---|---|
| GET | `/api/health` | `health/routes.ts` L108 | なし | 常に 200 |
| POST | `/api/detect-person` | `presence/routes.ts` L24 | なし | 人がいるか |
| GET | `/api/scenario-runs`, `/:runId`, `/:runId/csv` | `scenarioRunArchive.ts` L84〜90 | なし | シナリオ実行の記録と CSV の写し |
| GET | `/logs` | `events/routes.ts` L60 | なし | ログの画面 |
| GET | `/api/events`, `/api/events/summary`, `/api/events/timeline`, `/api/events/:id`, `/api/events/:id/image/:which` | 同 L67〜99 | なし | 撮影イベント。History 画面と cone が使う |
| POST | `/api/display-log` | 同 L117 | なし | 旧 TD |
| GET | `/api/qa`, `/api/qa/summary`, `/api/guidelines`, `/api/qa/proposals`, `/api/rulebook` | `qa/qaService.ts` | なし | QA |
| GET | `/display/:id`, `/display-assets/*`, `/api/displays/:id`, `/api/displays/:id/events`（SSE） | server.ts L936〜939、`browserDisplay.ts` | なし | 旧表示。`BROWSER_DISPLAY_*_FILE` があるときだけ |
| GET | `/api/scene-person-references?ids=` | `scenePersonReferenceAssets.ts` L60 | HOST+PEER | 人物参照 |
| GET | `/api/browser-outputs` | `browserOutputs.ts` 約 L389 | HOST+PEER | 出力の設定 |
| GET | `/api/browser-outputs/catalog?cursor&limit&kind` | 約 L390 | HOST+PEER | 画像の一覧 |
| GET | `/api/browser-outputs/screen-N` | 約 L408 | HOST+PEER | 画面のスナップショット |
| GET | `/api/browser-outputs/sequences` | 約 L399 | HOST+PEER | 連番フォルダの一覧 |
| POST | `/api/browser-outputs` | 約 L409 | HOST+PEER+XCR+ORIGIN+JSON | 設定の保存 `{baseRevision, requestId, outputs[], channel…}` |
| POST | `/api/browser-outputs/assets` | 同 | 同 | 画像の取り込み（12MB） |
| POST | `/api/browser-outputs/sequences` | 同 | 同 | 連番の1枚を追加 |
| GET | `/captures/browser-output-assets/*`, `/captures/sequences/<名前>/<NNNN>.<ext>`, `/captures/browser-output-thumbnails/*` | 同 | HOST+PEER | 画像 |
| GET/POST | `/m`, `/api/mobile/*`, `/api/archive-image/*` | `mobile/routes.ts` | CIDR | スマホ用レーン |

#### control（`server/tdControl/node-proxy.mjs`）
すべてに HOST → PEER の順で検査。クエリ文字列は 400。

| メソッド | パス | 追加の守り | 中身 |
|---|---|---|---|
| GET | `/control/`, `/control/mapping/`, `/control/history/`, `/control/guide/` | なし | 画面（CSP 付き） |
| GET | `/control/screen/screen-N`, `/control/output/1..4` | なし | 出力画面 |
| GET | `/control/*.mjs|css`, `/control/versions.json`, `/control/guide/guide.md` | なし | 部品 |
| GET | `/api/td-control/state` | なし | 状態の全体（`settings`, `scenario`, `replay`, `capture`, `cost`, `remoteCamera`, `pendingInput`, `warnings` …） |
| GET | `/api/td-control/input-preview` | なし | 入力のプレビュー1枚 |
| GET | `/api/td-control/input-preview/stream` | なし | MJPEG（最大3本。ライブカメラ以外は 409 `not-live`） |
| GET | `/api/td-control/outputs`, `/outputs/1..4` | なし | 旧4出力 |
| POST | `/api/td-control/action` | XCR、JSON、ORIGIN 必須、36MB、`action` が17個のどれか | `{action, data, requestId}` → `{ok, state, message}`。失敗 `{ok:false, error, indeterminate?, formatErrors?}` |
| POST | `/api/td-control/scenario-upload` | 同上 | CSV と PNG の取り込み |
| POST | `/api/td-control/scenario-submission` | 同上 | `{action:'approve'|'delete', id}` |

手で叩くときの例（**読むだけ**。action は状態を変えるので、ユーザーの許可なしに送らない）:
```
curl -s -H "X-Control-Request: 1" http://127.0.0.1:3000/api/td-control/state
```

#### シナリオ提出（`scenarioSubmit.ts`、cors より前に登録）
| メソッド | パス | 守り | 中身 |
|---|---|---|---|
| GET | `/submit/`, `/submit/submit.mjs|css` | PEER | 提出の画面 |
| POST | `/api/scenario-submit` | PEER、`X-Submit-Request: 1`、Origin（あれば）、サイズ上限 | multipart（`name`, `note`, `mode`, `csv`, `images`）。`mode=check` は検査だけ |

### 3.4 公開ゲート（:3443）で届くもの

| メソッド | ゲートのパス | ゲートでの守り | 行き先 |
|---|---|---|---|
| GET | `/healthz` | なし | ゲートが `ok` と返す |
| GET | `/`、`/login`、POST `/login`、POST `/logout` | 回数制限 | ゲート自身 |
| GET | `/control/screen/screen-N`、`/display/<id>` | GATE（無ければ /login へ） | :3000 |
| GET | 出力の JS/CSS（`player.css`, `output.mjs`, `timeline.mjs`, `face-blur.mjs`, `noise.mjs` ほか） | GATE | :3000 |
| GET | `/api/browser-outputs/screen-N`、`/api/displays/<id>`（クエリ不可） | GATE | :3000。応答の画像 URL とぼかし設定をゲートが覚える |
| GET | `/captures/…` の画像 | GATE + 直近30分にスナップショットに出た URL | :3000（ぼかしがオンならサーバー側でぼかす） |
| POST | `/api/display-errors` | GATE + XCR + JSON + 1.5秒に1回 + 8KB | :3000 |
| GET | `/capture/?token=…` → `/capture/`、`/capture/capture.mjs`、`/capture/status` | CAPTOKEN（`sm_cap`） | ゲート自身 |
| POST | `/capture/frame` | `sm_cap` + `X-Capture-Request: 1` + 3秒に1枚 + 2MB | ゲート自身（メモリに置くだけ。:3000 には中継しない） |
| GET | `/submit/?token=…`、`/submit/`、`/submit/guide/` | CAPTOKEN（`sm_sub`） | :3000（guide は `/control/guide/` へ） |
| POST | `/api/scenario-submit` | `sm_sub` + `X-Submit-Request: 1` + サイズ上限 | :3000（`X-Submit-Key` を足す。回数制限の鍵） |

**届かないもの**: 上の表以外すべて。`/api/generate`、`/api/td-control/*`、MAIN・Mapping・History、`/logs`、`/api/events*`、`/api/health`、`/api/usage`、`/api/browser-outputs`（設定・カタログ）、SSE、サムネイルなど。

---

## 4. 設定と永続ファイル

### 4.1 `.env.local` のキー（値は見ない・書かない）

読み込みは `server/loadEnv.ts`。変えたら Node の再起動が必要。

| キー | 意味・既定 |
|---|---|
| `GENERATION_BACKEND` | 既定のバックエンド（local / hybrid / gemini、既定 local）。画面の選択が優先 |
| `GEMINI_API_KEY` | Gemini のキー（`API_KEY` も可）。無ければ Gemini 指定は local に戻る。**使わない** |
| `LOCAL_IMAGE_ENGINE` | `qwen2511`（既定）/ `qwen21-turbo`（本番） |
| `TURBO_CANDIDATE_URL` | turbo ComfyUI（既定 `http://127.0.0.1:8001`） |
| `TURBO_CANDIDATE_ENABLED`, `TURBO_CPU_PYTHON`, `TURBO_CPU_WORKER`, `TURBO_CANDIDATE_ARTIFACT_DIR` | turbo の CPU ワーカー（絶対パス必須） |
| `COMFYUI_URL`, `COMFYUI_*` | 旧エンジン（:8000）。いまは使わない |
| `OLLAMA_URL` | Ollama（本番はノート） |
| `VLM_MODEL` | Ollama のモデル（`qwen3-vl:4b-instruct`） |
| `OLLAMA_KEEP_ALIVE` | モデルを残す時間 |
| `VLM_SKIP_OVERRIDDEN_TRANSLATIONS` | `true` で指示文の字幕の翻訳を飛ばす |
| `QA_ENABLED` | Gemini の QA（課金）。false にしておく |
| `PUBLIC_BASE_URL` | 公開 URL |
| `GENERATION_ARCHIVE_DIR` | アーカイブ（既定 `DATA\generations`）。**この親が DATA のルートになる** |
| `REF_FRAMES_ENABLED`, `REF_FRAMES_MAX`, `REF_FRAMES_WINDOW_MIN`, `REF_FRAMES_MAX_PX`, `REF_FRAMES_DIR` | 参照フレーム（既定 off / 2 / 10分 / 768px） |
| `BROWSER_DISPLAY_SETTINGS_FILE`, `BROWSER_DISPLAY_CONTENTS_FILE` | 旧 `/display/*`（詳細は未確認） |
| `OPERATOR_RUNTIME` | `native` でネイティブ操作（本番） |
| `OPERATOR_CONTROL_DIRECTORY` | 操作の保存先（既定 `DATA\operator-control`） |
| `TD_CONTROL_BRIDGE_URL` | ノートのブリッジ（Tailscale の IPv4、ポート 8767 のみ） |
| `TD_CONTROL_BRIDGE_TOKEN_FILE` | ブリッジのトークンのファイル（`DATA\private-config\` にある。読まない） |
| `TD_CONTROL_ALLOWED_HOSTS` | control を開ける Host（既定 localhost:3000, 127.0.0.1:3000） |
| `TD_CONTROL_ALLOW_LAN` | `1` で LAN を許可(作業ツリー) |
| `PUBLIC_OUTPUT_PASSWORD`, `PUBLIC_COOKIE_SECRET`, `PUBLIC_CAPTURE_TOKEN` | 公開ゲートの秘密。`scripts/ensure-public-secrets.ts` が無いときだけ作る。表示は `show-public-password.ps1` / `show-capture-url.ps1`（画面に出す・報告に書くのは禁止） |
| `TOUCHDESIGNER_UDP_*` | 旧 TD（使わない） |

ファイルに無いが読まれるもの（既定値で動いている）: `PORT`(3000), `PUBLIC_GATE_PORT`(3443), `REMOTE_STALE_SEC`(30), `CAPTURE_INTERVAL_SEC`(10), `RECENT_PERSON_WINDOW_MIN`(10), `SCENE_HISTORY_*`(上限8, 窓30分), `EMPTY_ROOM_ACTIVITY_MIN`(3), `EMPTY_ROOM_OBJECT_CHANCE`(0.3), `EMPTY_ROOM_RECENT_PERSON`, `VLM_TIMEOUT_MS`(120000), `VLM_NUM_PREDICT`(2048), `VLM_PHASE_KEEP_ALIVE`(2m), `COMFYUI_FAIL_RESTART_AFTER`(2), `COMFYUI_AUTO_RESTART`, `USD_JPY`(157.73), `FACE_DETECTOR_PYTHON`, `HAND_DETECTOR_PYTHON`, `PEOPLE_DETECTOR_PYTHON`, `FACE_YUNET_MODEL`, `HAND_LANDMARKER_MODEL`, `CAPTURE_PICKUP_TIMEOUT_MS`(30000), `CAPTURE_IDLE_TIMEOUT_MS`(360000)。

### 4.2 操作の設定（`OC\state.json` の `settings`）

型 `OperatorSettings`（`operatorState.ts` L7）。知らないキーは `Unsupported setting` で拒否。

| キー | 値 | MAIN の表示 |
|---|---|---|
| `mode` | `manual` / `timer` / `chain` | Manual / Auto · Interval / Auto · Continuous |
| `intervalSec` | 5〜3600 | Interval |
| `imageCount` | 1〜3（1 = A、2 = A,B、3 = A,B,C） | Images |
| `presence` | 0〜1（全体） | PRESENCE |
| `tone` | 0〜1（全体） | TONE |
| `emptyRoomPersonChance` | 0〜1（既定 0.3） | EMPTY-ROOM PERSON |
| `vlmBackend` | `local` / `gemini` | Recognition |
| `imageBackend` | `local` / `gemini` | Generation |
| `displayTiming` | `each` / `all` | Display timing |
| `scenarioPreview` | bool | Preview only · no generation |
| `labels`, `subtitles`, `fade` | bool | 全体のスイッチ |
| `scenes.a/b/c.distanceSec` | -86400〜86400（±24時間、負は過去） | T DISTANCE A/B/C |
| `scenes.a/b/c.continuous` | 4000字まで | Instructions · Continuous（毎回） |
| `scenes.a/b/c.oneShot` | 4000字まで | Instructions · One shot（次の1回） |
| `scenes.a/b/c.continuousPersonReferenceIds`, `oneShotPersonReferenceIds` | UUID 最大15 | + Person image |
| `scenes.a/b/c.presence`, `tone` | 0〜1。無ければ全体に従う。`null` で消す | Per scene |

- 指示文（continuous + oneShot + シナリオの prompt）は合わせて200字まで（空白をまとめた後）。超えると `SCENE_INSTRUCTIONS_TOO_LONG`。
- One shot は撮影が実際に受け付けられたときだけ消える（`consumeOneShot`、トークンで照合）。
- 顔ぼかしは操作の設定ではなく、出力ごとの設定（4.4）。
- `state.json` のほかのキー: `schema`, `settingsRevision`（Apply ごとに変わる uuid）, `display{layout[4], visible}`, `submissionHold`（true = Auto paused）, `oneShotTokens`, `receipts[]`。
- 初回（ファイルが無い）は `bootstrap-state.json` の設定を写し、mode を manual、`submissionHold=true`（止めた状態）で始める。

### 4.3 `OC`（`DATA\operator-control\`）の中身

| ファイル | 中身 |
|---|---|
| `state.json` | 上の設定と受付票 |
| `bootstrap-state.json` | TD 時代の初期値（読むだけ）。既定のシナリオ `SCN-001.csv` もここから |
| `input-selection.json` | 最後の入力選択 `{"schema":1,"setId":"TSC-001","cameraIndex":0,"savedAt":"<UTC>"}`。無ければ起動時に何も選ばない |
| `scenario-events.jsonl` | シナリオのイベント（1行 `{utc, event, runId, scenarioId, elapsedSec, previewOnly, …}`。run.started, cue.applied, settings.applied, restore.*, run.stopped など） |
| `scenarios\` | ライブラリ（`SCN-001.csv`, `SCN-IMAGE-001.csv`, `sample-prop.png`, `browser-imports\<uuid>\`）。`README.txt` は古い TD の説明なので信じない |

- 取り込みは `browser-imports\.<uuid>\`（隠し）で検査してから `<uuid>\` に名前を変える。失敗したら隠しフォルダに `.failed` が残る。
- `.submission.json`（外部提出だけ）: `{submittedAt, name, note, origin:'external', approved:false, file, scenarioId, formatWarnings}`。承認で `approved:true, approvedAt`。11-06 時点でディスク上に実物は無い（形式はコードから）。

### 4.4 出力の設定 `DATA\browser-output-config.json`

（HANDOVER で「browser-outputs.json」と呼ぶこともあるが、実際のファイル名はこれ。）

```json
{"schema":1,
 "outputs":[{"id":"screen-1","label":"Output 1","source":"a","delaySec":0,"scene":"any",
   "visible":true,"labels":true,"subtitles":true,"fade":true,"fadeMode":"original",
   "fadeDurationMs":800,"blackHoldMs":120,"faceBlur":{"enabled":false,"strengthPx":12},
   "noise":{"enabled":true,"strength":50}}, ...],
 "channelFadeModes":{}, "channelFadeTimings":{}, "channelFaceBlurs":{}, "channelCaptions":{}}
```

- `id`: `screen-1`〜（最大64）。いまは screen-1〜10。
- `source`: `now`, `a`, `b`, `c`, `actual-past`（録画を delaySec 秒前）, `generated-history`（生成を時刻で）, `fixed`（`contentId`）, `fixed-sequence`（`sequenceFolder, frameSec, startFrame, endFrame, loop`）。
- `fadeMode`: `original`（黒を挟む）/ `crossfade` / `none`。時間は 0〜10000ms。
- `faceBlur.strengthPx` 0〜40、`noise.strength` 1〜100。
- 保存は `baseRevision` と `requestId` が必要（古いと 409 `Configuration changed; reload before saving`）。一時ファイル → fsync → `renameRetry`。

### 4.5 連番 `DATA\sequences\<名前>\`
- 名前は英数字・`_`・`-`（64字まで）。画像は PNG/JPEG、最大2000枚、ファイル名の自然順（2 が 10 より前）。
- `captions.json`（任意）: `{"<ファイル名>":"<字幕>"}`（8000字まで）。
- どのフレームを出すかはサーバーの時計で決まる: `start + floor((now - 開始)/(frameSec×1000)) mod 枚数`。
- 配信 URL は `/captures/sequences/<名前>/<NNNN>.<ext>`（元のファイル名は出さない）。
- いまあるのは `demo`（01〜05.png、captions.json なし）。

### 4.6 そのほか
- `docs/versions.json`: `{"manual":{"version":"1.1","date":"2026-10-21","url":"https://claude.ai/artifact/41AkBzwauWM6fzfchKqodU"},"guide":{"version":"1.1","date":"2026-10-21"}}`。`/control/versions.json` で配り、MAIN の上部のリンク「Manual v1.1 ↗」「Scenario Guide v1.1 ↗」になる。マニュアルや guide を更新したらここも上げる。
- モデル:
  - `DATA\models\yunet\face_detection_yunet_2023mar.onnx`（顔検出。ぼかしと face-on-back）
  - `DATA\models\hand_landmarker.task`（手の数）
  - `DATA\models\person-detector\…ssdlite320_mobilenet_v3_large_coco…pth`（人物検出）
  - `REPO\models\yolo\yolov8n-pose.pt`（姿勢推定の実験。**使っていない**）
- `DATA` のほかのフォルダ: `browser-output-assets\`, `browser-output-thumbnails\`, `ref-frames\`, `state\`, `captures_sorted\`, `recordings\`, `test_set\`, `mobile_shots\`, `config-backups\`（古い env の控え。秘密が入っているかもしれないので開かない）, `private-config\`（トークン。開かない）。

### 4.7 バックエンドの切り替え方（手順）

1. いまの状態を見る: MAIN 左下の Recognition / Generation。または `GET /api/td-control/state` の `settings.vlmBackend / imageBackend`。
2. 変えるのは**ユーザーが言ったときだけ**。MAIN でプルダウンを変えて Apply（action `settings.apply`、`{vlmBackend:'local', imageBackend:'local'}`）。
3. 変えた直後、timer/chain で自動が有効なら約3秒後に次の撮影が始まる（`watchSettingsChange`）。Gemini に変えるときは、先に自動が止まっていること（`submissionHold:true`）を確かめる。
4. 本当にどちらで動いたかは、次の撮影のログ `generate: backends: vlm=… image=…` と `[usage]` 行、アーカイブの README の `バックエンド:` 行で確かめる。
5. `.env.local` の `GENERATION_BACKEND` は既定値だけ。変えても画面の選択が優先する。

---

## 5. 画面

すべて `http://127.0.0.1:3000`。Host が許可リストにあり、接続元が loopback か Tailscale（または LAN 許可）であること。

### 5.1 MAIN（`/control/`、`server/tdControl/index.html` + `control.mjs` 736行）

読み込みの間隔: state と capture status 2秒、出力 3秒、cone の結果（`/api/events?limit=20`）3秒、入力プレビュー 1秒（MJPEG なら連続）、health 10秒。

#### 上の帯
- Mode（Manual / Auto · Interval / Auto · Continuous）。シナリオが持っている間は変えられない。
- **Generate**: 1回だけ撮る（自動が止まっていても）。未保存の編集を先に Apply する。生成中とシナリオが生成を持っている間は押せない。**Gemini 選択中は押すと課金。**
- Interval（5〜3600秒）。
- **Enable / Pause**: Enable = `generation.resume`（Auto enabled）、Pause = `generation.pause`（今の生成は最後まで、次から止まる。シナリオ再生中ならシナリオも止まる）。
- 状態の札: `Connecting` / `Generating` / `Scenario · <状態>` / `Manual · Ready` / `Auto paused` / `Auto enabled`。スマホが止まると赤で `Remote device: no frames for N min — generation paused`。
- 補足の行: `Generate runs once.`、`Auto paused · Generate runs once.`、`Next generation in m:ss`（timer）、`Generates again after each result.`（chain）。
- Cancel（生成中だけ）、リンク（Mapping ↗、History ↗、Manual v1.1 ↗、Scenario Guide v1.1 ↗）、接続の表示、全画面、Apply、Save（実質なにもしない）。
- 通知の帯（5.5秒で消える）と、未確定の帯「The last command was not confirmed. [Refresh state before continuing]」。

#### 左の列
- **INPUT**: 種類（TEST REPLAY / CAMERA / REMOTE / REMOTE · STALE）、プレビュー、選択肢（TSC-001、TSC-002、TSC-003、Cycle all three、Live camera、Remote device (phone)）、cam 0〜3（Live camera のときだけ）、**Switch**（撮影中なら「Queued…」）、**Release device**（スマホのときだけ）。詳細の行に `<frameId> · loop N` やスマホの最終フレームの秒数。
- **WORLD PARAMETER**: T DISTANCE A/B/C、PRESENCE、TONE、**Per scene**（場面ごとの PRESENCE / TONE。値の後ろの `·g` は全体に従っている印。チェックを外して Apply すると上書きを全部消す）、EMPTY-ROOM PERSON、**Recognition / Generation**（Local / Gemini (paid)）。
- **Errors · Skips**: Errors 欄（`operatorWarnings`、最大20、同じ文は ×N にまとめる）。種類: 生成の失敗 `Generation failed: …`、書式エラー `Scenario X: N format errors`、外部提出 `New external scenario: …`、シナリオ、mapping の切り離し、画面の問題（`screen-N: slow-response x3 (max 3.6s)`、直近10分）。コピーボタンあり。
- **Outputs**: Main PC / ComfyUI / Ollama のランプ（`/api/health`）、費用「Gemini ¥x (N calls) / Total ¥y」、Display timing。画面の割り当ては Mapping だけ（MAIN の旧ルーティングは隠してある）。
- Apply の帯: 「Settings are in sync」/「Unsaved changes · Apply to save」、Reload、Apply。

#### 中央（Stage）
- **FUTURE CONE VISUALIZATION**（SVG）。「Latest result」/「Settings」の切替、「Timeline ↗」（History へ）。
  - 横軸: 中央が NOW、左が過去、右が未来。対数目盛（範囲は最低 ±600秒、最大 ±86400秒）。行は A（橙）、B（桃）、C（青）。
  - Latest result: 出ている画像を、**記録された距離**に置く。Settings: 次の撮影の設定値を点線で。
  - 印: ` · waiting for an image`（画像なし）、` · previous`（生成中でまだ前の画像。点線・薄い）、` · skip <理由>` / ` · rejected <理由>`（前の画像のまま）。
  - **点滅**: いま描いている場面だけが点滅する（A → B → C と移る）。ほかの待ちは点線で点滅しない。
  - 古い撮影には戻らない。途中で切れた撮影や取り消しで、正しい cone を上書きしない。入力を切り替えたら中央の NOW はすぐ変わる。
- **場面のカード**: NOW（LAST SOURCE、最後の元フレーム、字幕、History の日本語）、そのあと C、A、B の順。各カード:
  - 見出し `A FUTURE +30 sec` / `C PAST -30 sec`。札 `GENERATED` / `PREVIOUS · generating` / `PREVIOUS · <skip 理由>`。
  - 「Generation instruction」（保存された字幕）。
  - 場面のノート（`sceneNotes`。`Generating HH:MM:SS` と `Last run HH:MM:SS` の塊。info / warn / error の色）。
  - 「Action:」の行と、たたんだ「Full image prompt」（実際の動作と画像プロンプト全文。MAIN だけ）。
  - 「Instructions · Continuous」と「Instructions · One shot」（4000字、+ Person image で人物の画像を最大15枚）。シナリオの prompt があれば「Scenario: …」の行。
  - **シナリオ中でも指示文は編集できる**: 指示文だけが変わったときは1秒後に自動で保存（`Direction saved · applies at the next generation.`）。次の生成から効く。
  - 生成中のカードは `GENERATING` と点滅する枠。

#### 下の帯
- Images（1 · A / 2 · A B / 3 · A B C）。
- **シナリオ欄**:
  - ファイルの選択（外部提出は `external · <名前> · MM/DD HH:MM`、未承認は `· not approved` で選べない）。
  - **Load CSV**（シナリオが持っている間は 409 `Stop the scenario before loading`）。
  - **Import…**（CSV 1つと、その PNG をまとめて選ぶ）。成功すると自動で読み込み、通知 `Format check: OK (N rows, M warnings)`。
  - Preview only · no generation（シナリオ中は変えられない）。
  - 時計 `m:ss / m:ss` と進み具合。
  - **Play / Restart**（Preview only のときは Preview / Restart）、**Pause / Resume**、**Stop**、Details（シナリオの説明とコピー）。
- **書式チェックの箱**（`renderScenarioFormat`、約 L248〜290）:
  - 見出し: `Format check: N error(s)`（赤）/ `Format check: OK (R rows, W warnings)`（警告なしは緑、ありは黄）。
  - エラーのとき: `<ファイル> · <時刻> · NOT loaded, not selectable for Play until fixed (still loaded: <ID>)`。前のシナリオがそのまま残る。
  - 一覧: `[warning · ]row N [列] · メッセージ · 問題の CSV の行`（最大200行）。
  - **Copy N issues**: 見出しと `error: …` / `warning: …` の行を平文でコピーする（AI に直させるため）。Dismiss で隠す。
  - サーバーのエラー文は `FORMAT ERROR: N problem(s) in scenario CSV (row R: …)`。
- **External**（外部提出の一覧、`External · N new`）: 最大30件。名前、時刻、シナリオ ID、approved の札、メモ、警告3件まで。**Approve**（未承認のときだけ）と **Delete**（確認あり。読み込み中のものは 409）。未承認は Load も Play もできない（403）。
- Connection（診断の JSON、コピーあり）。
- 選択中の文字は、ポーリングで書き換えない（最大15秒待つ）。コピーの邪魔をしないため。

#### シナリオが画面を持っている間に変えられないもの
- サーバーが拒否する: `mode`、`scenarioPreview`、`scenes.*` の指示文以外（distanceSec と場面ごとの presence/tone）、レイアウト（`Scenario currently owns these settings` / `… the layout`）。`generation.resume` も 409。
- MAIN のボタンが押せない: Generate、Enable、Per scene、Mode、Preview only、距離の欄。
- 変えられる: 指示文、全体の Presence / Tone、Interval、Images、Recognition / Generation、EMPTY-ROOM PERSON、Display timing。Pause、Stop、Cancel、入力の Switch。

#### Apply のきまり
- 変わった項目だけを送る（`baseRevision` 付き）。他の人が先に変えていたら 409。
- ポーリングは未保存の欄を上書きしない。
- timer/chain で自動が有効なら、Apply の約3秒後に次の撮影が始まる。

### 5.2 Mapping（`/control/mapping/`、`mapping.html` + `mapping.mjs` 347行）

- 上の帯: ← Control、Add output、Set up 10 outputs、Save preset（JSON を保存。画像はファイルでなく ID で参照）、Load preset、**Apply**（`Immediately` = 編集ごとに保存 / `With Apply mapping` = ボタンを押すまで下書き。localStorage に覚える）、Reload。画像の割り当ては常に即保存。
- 左: 画像の一覧（Import images、Import sequence、Sequences ↻、All / Recorded / Generated / Imported、Load more）。画像をクリック → 出力の画像ボタンをクリックで割り当て（Fixed image）。
- 右: 固定チャンネル（NOW/A/B/C の `/display/current-*`）と、出力のカード。カードの項目:
  - 名前、Source（Current source / Latest A / Latest B / Latest C / Recorded past / Generated history / Fixed image / Fixed sequence）
  - Delay · sec（Recorded past / Generated history のとき）、Scene（Any/A/B/C）
  - Show / Label / Text（表示、ラベル、字幕）
  - Fade（TD · black = original / Crossfade / None）、フェード秒、黒の秒
  - Face blur と Blur px（0〜40）、Noise と Level（1〜100）
  - プレビュー（5秒ごと）と割り当ての行（シナリオが上書き中なら `Scenario · <source>`）
- **Fixed sequence の欄**: Folder、Frame · sec（1〜86400）、Start、End (of N)、Loop。問題の文: `Choose a sequence folder.`、`Folder "x" is not in sequences/ (Refresh the list).`、`Start is after the last frame (N).`（保存できない）、`End is after the last frame (N); it will play to N.`（警告だけ）。
- 保存が衝突したら「mapping has not been confirmed. Reload before retrying.」。そのあと Reload するまで自動保存は止まる。
- **シナリオの再生中に Mapping を手で保存すると、シナリオは出力から切り離される**（一時停止ではない）。警告 `Mapping edited manually; scenario no longer controls outputs`。以後シナリオは出力を変えず、Stop でも戻さない。
- 生成の枚数は Mapping と関係ない（Mapping は何を出すかを選ぶだけ）。

### 5.3 History（`/control/history/`、`history.html` + `history.mjs` 280行 + `history-model.mjs`）
- 題 `TIME HISTORY`。Run の絞り込み、View（Shared timeline ↓（既定）/ → / By generation）、Section（2/5/10分）、Results（All / Completed / Failed / Running / Cancelled）、Window（200/500/1000件）、Load earlier、Latest ↓、Follow latest。
- データ: `GET /api/events/timeline` と `/api/events/<id>`。
- 縦の表示では、SOURCE からの横の距離が Tone（Tone 不明は中抜きのカードで 0.5 に置く）。線は元フレームと生成画像をつなぐ。
- Run = シナリオの実行。チップをクリックすると、保存した CSV の写し（`/api/scenario-runs/<runId>/csv`）が開く。
- 画像をクリックすると、保存した字幕と事実が出る。テキストはすべての入力で日本語。

### 5.4 出力画面（`/control/screen/screen-N`）
1.13 を参照。要点:
- ラベル `A · FUTURE +30s · T1.0 P0.7 · 1 min ago`。代役は `A · NOW (waiting for A)`。
- **ダブルクリックで情報のオン/オフ**（この端末だけ）。
- skip した場面は前の画像のまま（黒に落ちない）。
- `/control/output/1..4` は旧4出力（MAIN の `display.layout` に従う）。

### 5.5 外部提出（`/submit/`、`submit.html` + `submit.mjs`）
- 公開ゲートの `/submit/?token=…` から開く（tailnet や localhost からは直接）。
- 欄: 名前（必須、40字）、メモ（200字）、CSV（必須、2MB）、画像（PNG か JPEG。JPEG は ref_image 行だけで使える。image 行に JPEG を書くと CSV チェックのエラー。5枚、各5MB）。
- **Check**: 検査だけ（何も保存しない。1時間30回）。結果 `Format OK` / `Format OK with N warning(s)` / エラーの一覧 `row N [列]: メッセージ ⟶ CSV の行`。
- **Submit**: `browser-imports\<uuid>\` に保存（`approved:false`）。結果「Submitted … queued for the operator (reference <ID の先頭8字>). It plays only after the operator approves it.」。1時間10件、全体60件。
- Authoring Guide ↗ は `/submit/guide/`。
- 届くと MAIN の Errors 欄と External に出る。**承認するまで再生されない。**

### 5.6 Scenario Guide（`/control/guide/`）
- `scripts/operator-scenario/SCENARIO-AUTHORING-GUIDE.md`（v1.1）を、`guide-render.mjs`（依存なしの小さな変換）で毎回 HTML にする。生の md は `/control/guide/guide.md`。
- v1.0 も同じページから見られる（HANDOVER による。リンクの実装は未確認）。
- guide の9章に、AI に CSV を書かせるときのシステムプロンプトがある。**食い違ったら検査器（`parse_plan.py`）が正しい。**
- Manual v1.1 は Claude の Artifact（`docs/versions.json` の URL）。MAIN がリンクしている。中身をリポジトリに複製しない。

---

## 6. 入力

### 6.1 選べる入力
`nativeOperator.ts` L96 `SELECTIONS` = `TSC-001`, `TSC-002`, `TSC-003`, `cycle`, `camera`, `remote-device`。

| 入力 | 中身 | 扱い |
|---|---|---|
| TSC-001 / 002 / 003 | ノートのブリッジが再生する録画の連続フレーム | テスト（会場の履歴に書かない） |
| cycle | 3つのセットを順に回す | テスト |
| camera | ノートのカメラ（ライブ） | 本番（会場の履歴に書く） |
| remote-device | スマホ（公開ゲートの `/capture/`） | 本番（会場の履歴に書く） |

### 6.2 再生セット（TSC-00x）
- 再生するのはノートの `native_input.py`（コードはノートにだけある）。サーバーはクライアント。
- 撮影 ID: `test-<frameId>-L<ループ3桁>-<ミリ秒>`（例 `test-TSC-003-F011-L023-1793943423880`）。frameId は `<セット>-F<数字>`。
- state の `replay` = `{active, setId, testRunId, currentFrameId, offsetSec, loop, cycle, pendingSet}`。
- TSC-003 は F001〜F013 をループ。人が映るのは F001・F002・F003・F008 だけ（HANDOVER 6章。自分では数えていない）。無人の画面が出ても故障ではない。
- TSC-001 は後半に2人映る（HANDOVER。未確認）。
- **フレームが進む間隔とループの長さはノート側が決める。サーバーのコードからは分からない（未確認）。** 依頼文の「約100〜140秒」は確かめられなかった。state の `replay.currentFrameId` と `offsetSec` を時間をおいて2回読めば分かる。
- MAIN では `<frameId> · loop N` と出る。切り替えの待ちは `Switch to X after the current generation`。

### 6.3 ノートのブリッジ（`server/operatorInput.ts`）
- 行き先 `TD_CONTROL_BRIDGE_URL`（http、Tailscale の IPv4、ポート 8767、パスなし。違うと設定エラー）。
- 使うパス:
  - `GET /api/input/state`（schema 1、`inputKind` = `test-replay` / `live-camera`）
  - `GET /api/input/preview`（プレビュー1枚）
  - `GET /api/input/frame`（撮影用の1枚。1280x720、sha256、`suggestedCaptureId`）
  - `POST /api/input/select`（`{setId, requestId, cameraIndex?}`、`X-Control-Request: 1`。自動で再送しない）
  - `GET /api/input/preview/stream`（MJPEG）
- 認証: `Authorization: Bearer <トークン>`。トークンは `TD_CONTROL_BRIDGE_TOKEN_FILE` のファイルから毎回読む（32〜512字。ログに出さない）。
- タイムアウト 5秒（最大30秒）。select が送れたのに答えが無いときは `INDETERMINATE`（MAIN に未確定の帯）。
- ライブのフレームの条件: `sourceScope` が `camera:main`、`capturedAt` が今から±2秒、ID が `camera-<13桁>-<8桁16進>`。
- エラーの種類: CONFIGURATION, AUTH_UNAVAILABLE, HTTP_REJECTED, TIMEOUT, TRANSPORT, INVALID_RESPONSE, UNSUPPORTED_LIVE_FRAME, INDETERMINATE。読めないとき MAIN に `Input service is unavailable`。
- **カメラ番号**: MAIN の cam 0〜3（Live camera のときだけ出る）。選んだ番号は select で送り、`input-selection.json` の `cameraIndex` に残り、起動時の再送にも使う。番号とカメラの対応はノート側（10-21 夜は GOPPA = 1。11-06 時点の保存値は 0）。
- **MJPEG プレビュー**: ブラウザは `/api/td-control/input-preview/stream`。サーバーはブリッジの stream をそのまま流す（`servePreviewStream`、最大3本。ライブカメラでなければ 409 `not-live`）。失敗したら MAIN は1秒ごとの静止画に戻り、30秒後にまた試す。
- 60秒ごとに保存した選択とブリッジの状態を比べる。違えば `Input bridge mismatch after resync` と `[input] check: stored X but bridge reports Y`。

### 6.4 スマホ（`server/remoteCamera.ts` + 公開ゲート）
- 開き方: 公開ゲートの `/capture/?token=<PUBLIC_CAPTURE_TOKEN>`（cookie `sm_cap`、SameSite=Lax なのでチャットや QR から開ける）。URL は `scripts/show-capture-url.ps1` で出す（チャットや報告に貼らない）。
- スマホのページ（`publicGate/capture.mjs`）: 背面カメラ、1280x720 の JPEG、5/10/20秒ごと（既定10）に `POST /capture/frame`。`clientId` は24桁の16進（sessionStorage）。
- ゲートの制限: cookie、`X-Capture-Request: 1`、3秒に1枚、2MB、JPEG で正確に 1280x720。
- **同時に1台**: 最初に有効なフレームを送った端末が枠を持つ（`holderId`）。ほかは 409 `another device is active`。持ち主が30秒（`REMOTE_STALE_SEC`、5〜600）送らなければ自動で空く。
- 状態: `none` / `fresh`（30秒以内）/ `stale`。stale の間、timer/chain の撮影とライブの記録は止まる。手動の Generate は `remote camera stale (last frame N s ago)` で失敗。
- MAIN: `REMOTE · STALE`、赤い `Remote device: no frames for N min — generation paused`。スマホのページには `In use (Remote device selected)` / `Standby (not selected in Control)`。
- **Release device**（`input.release`）: 持ち主と最新の1枚を消す。選択は remote-device のまま。次に有効なフレームを送った端末が持つ。
- 画像はメモリに最新1枚だけ。ディスクには書かない（撮影したときにアーカイブされるだけ）。
- 再起動後: `input-selection.json` が remote-device なら、**起動してすぐ選び直す**（`[input] <ISO> resync: remote-device re-selected after restart (waiting for phone frames)`）。ノートのカメラには切り替えない。持ち主は戻らない（次のフレームの端末が持つ）。
  - 注意: `remoteCamera.ts` L75〜77 のコメント「選択は保存しない」は古い。HANDOVER の「フレームが届いたときだけ復元」は、正確には「すぐ選び直し、フレームが届くまで stale のまま」。
- スマホを選んだまま放置しない（会場の履歴と直近人物に入るため）。

### 6.5 入力選択のログ（`logs/server.log`）

```
[input] 2026-11-06T05:50:31.126Z select queued origin=ui TSC-002
[input] 2026-11-06T05:51:08.234Z select origin=queued TSC-001 -> TSC-001
[input] 2026-11-06T05:51:08.234Z queued select applied (requested 2026-11-06T05:51:06.861Z): TSC-001 → test-replay
[input] 2026-11-06T05:39:31.789Z select origin=ui TSC-003 -> TSC-003
[input] resync skipped: bridge already on TSC-003
[input] resync: camera → live-camera
[input] resync failed: …
[input] resync mismatch: stored X but bridge reports Y
```
- `origin` = `ui` / `scenario` / `queued` / `resync`。時刻は UTC。
- 撮影中の切替は待ち行列（`pendingInput`）。新しい要求が古い要求を置き換える。次の空き時間に適用。
- `input-selection.json` は、ブリッジが受け付けた最後の選択だけ。再生の位置は保存しない。
- 起動時は保存した選択を1回だけ再送する。ブリッジがすでに同じなら送らない（10-21 修正）。保存が無ければ何も選ばない。

### 6.6 scope と family（入力の系統のルール）
- **履歴の scope**（`history/historyDisplay.ts` L20〜26）:
  - 本番の撮影 → `live`（ノートのカメラもスマホも同じ会場の履歴）。
  - テスト → `test:<セット>:<runId>:L<ループ>`。テストの scope 同士は混ざらない。
  - それ以外 → 撮影ごとに独立。
- **録画の scope**: `camera:main`（ノート）、`camera:remote`（スマホ）。
- **family**（`browserOutputCurrent.ts` L77〜80）: `test:<セット>:…` → `test:<セット>`、`live…` → `live`。
- **ルール**: A/B/C の画像が NOW と違う family なら出さず、NOW を代役にする（1.12）。だから画面は入力を混ぜない。
  - 例: カメラ → TSC-002 に切り替えると、A/B/C はすぐ `A · NOW (waiting for A)` になり、TSC-002 の画像が届くと入れ替わる。
  - 同じセットの別ループは同じ family なので、前のループの画像が新しい画像まで残ることがある。
- Mapping の `actual-past` と `generated-history` も、いまの入力の scope の中から選ぶ。固定の割り当ては古い scope も使える。
- History の Run のまとまり: テストは `test:<runId>`、本番は `<scope>:<JST の日付>`。

---

## 7. シナリオ

### 7.1 何か
- シナリオ = CSV の時間割。設定、指示文、画面の割り当て、生成のタイミングを決める。
- **書式の正本は検査器** `scripts/operator-scenario/scenario_csv.py`（`parse_plan.py` 経由）。人向けは `SCENARIO-AUTHORING-GUIDE.md` v1.1（237行、`/control/guide/`）。ここには要約だけ書く。
- guide の章: 1 何をするか / 2 CSV の約束 / 3 コマンド表 / 4 時間と実行のきまり / 5 よい場面の作り方 / 6 例（SCN-DEFAULT、3分の誘導、生成なしの表示テスト）/ 7 チェックリストとよくある間違い / 8 渡し方 / 9 AI に渡すシステムプロンプト。
- ファイル: `scenario_csv.py`（294行）、`scenario_engine.py`（283行。中の `Timeline` クラスは本番では使わない）、`parse_plan.py`（27行）、テスト4つ、`examples\`（SCN-DEFAULT, SCN-MAPPING-001, SCN-SETTINGS-001, SCN-SIMPLE-001, SCN-TEST-NOGEN-001）。

### 7.2 CSV の要約
- 列: `seconds,action,target,value`（必須）+ `source_rect,target_rect,fit,opacity,feather_px,instruction`（image 行だけ）。
- UTF-8（BOM 可）、2MB、1000行、seconds 0〜86400。行番号は CSV の行（ヘッダー = 1）。
- メタ行（0秒、1回だけ）: `scenario`, `instructions`, `loop`。`end`（seconds が長さ）。`loop true` には `end` が必要。
- コマンド:
  - 場面: `prompt`（続く指示）, `one_shot`（次の1回）, `clear_prompt`, `scene_mode`（asset_only / people_and_assets / default）, `image`, `clear_image`, `person_refs`, `person_refs_once`, `distance`（-86400〜86400）, `tone`, `presence`（target 空 = 全体、A/B/C = 場面）
  - 全体: `mode`（manual / timer / chain）, `interval_sec`（5〜3600）, `empty_person`（0〜1）, `pause`, `resume`, `generate`, `layout`（旧4出力）, `note`
  - 出力（target = `screen-N`）: `output_source`, `output_image`, `output_sequence`, `output_scene`, `output_delay_sec`, `output_visible`, `output_labels`, `output_subtitles`, `output_fade`, `output_fade_sec`, `output_black_sec`, `output_face_blur`, `output_blur_px`
- 1行で変えるのは1つだけ。エラーがあれば何も読み込まない。警告なら読み込む。

### 7.3 Node と Python の関係（`server/operatorScenario.ts`）
- Python は**1回ごとの検査器**だけ。常駐しない。
- `execFile(python, [parse_plan.py, <csv>])`（10秒、4MB）。終了コード 0 = `{"ok":true,"plan":…,"formatWarnings":[…]}`、2 = `{"ok":false,"formatErrors":[…],…}`、1 = 想定外。
- Python は `PEOPLE_DETECTOR_PYTHON` か `%USERPROFILE%\Documents\ComfyUI\.venv\Scripts\python.exe`。
- そのあと Node でも検査する（出力の当て先、設定、PNG の場所と大きさ、image 行）。存在しない screen-N は警告 `target screen-N does not exist in the current browser outputs`。
- 再生の時計は Node（`performance.now()`）。各行は1回だけ試す。

### 7.4 持ち主と戻し方
- Play で `ownsLayout:true`。Stop / 終わりで外れる。持っている間の禁止は 5.1。
- **手で Mapping を保存すると切り離す**（`operatorScenarioOutputs.ts` L36〜52）。以後そのシナリオは出力を変えず、Stop でも出力を戻さない。警告 `[mapping] <ISO> Mapping edited manually; scenario no longer controls outputs`。
- **Stop / 終わりの戻し方**（`release`、L123〜133）: (1) レイアウト → (2) 出力（`scenario-stop-<runId>`）→ (3) 設定（そのシナリオが変えた項目で、まだシナリオの値のままのものだけ。誰かが後で変えた項目は戻さず `changed after the scenario set it; not restored`）→ (4) 記録を閉じる。
- 終わったあと: 自動生成は**有効**になる（ただし CSV の最後の pause/resume 行が `pause` なら止まったまま）。Stop は再生前の停止状態に戻す。前に読み込んでいたシナリオ（既定 SCN-001）を読み直す。
- **生成中の Play は待ち行列**（拒否しない）: `[scenario] <ISO> play queued (a generation is running)` → 空いたら `queued play started`。Errors 欄に `Scenario starts after the current generation`。
- 再生中の Play = 最初から（Restart）。`generation.pause` で止まったシナリオは Play で同じ実行を再開。
- **再生中も指示文を編集できる**: `directionsOnly`。シナリオの `prompt` / `one_shot` 行は設定の指示文の欄にも入るので、MAIN にシナリオの指示が見える。MAIN で書き換えると次の生成から効き、終わりの戻しで消されない。ノート `指示を反映: …`。
- **Preview only**: 出力の行は一時的な上書きとして見せる。設定の行と generate 行は飛ばす。生成しない。CSV の写しも取らない。
- generate 行: 同じ瞬間の最後の1つだけ、遅れが2秒以内のときだけ実行。生成の終わりは待たない。手動の generate 行は90秒以上あける。
- loop: 周回ごとに指示文・image・レイアウトを戻す（設定と画面は戻さない）。Stop まで続く。
- `mode` 行で timer/chain にすると、シナリオ中もスケジューラが自動で撮る。
- 実行の写し（G-27）: `logs/scenario-runs/<開始>_<ID>_<runId>.csv` と `.json`、`logs/scenario-runs.jsonl`。

### 7.5 外部提出と承認
- 流れ: 外部の人が `/submit/?token=…` → Check で検査 → Submit → `OC\scenarios\browser-imports\<uuid>\` に保存（`.submission.json` で `approved:false`）→ MAIN の External に出る → オペレーターが **Approve** → Load / Play できる。
- 未承認の Load / Play は 403 `External scenario is not approved yet; approve it in the scenario list first`。
- Delete は取り込みフォルダごと消す（読み込み中なら 409）。**消すのは削除なので、ユーザーに確認してから。**
- 実装: `server/scenarioSubmit.ts`、`server/publicGate/submitGate.ts`（cookie `sm_sub`、トークン違いは 401 `This submission link is not valid.` とログ `[public-gate] submit token rejected ip=…`）。

### 7.6 Fixed sequence
- CSV: `output_sequence,screen-N,"フォルダ|frame_sec|start|end"`（例 `0,output_sequence,screen-10,demo|5|2|4`）。frame_sec 1〜86400（既定30）、start/end 1〜2000、end 空 = 最後。必ず loop。
- フォルダは `DATA\sequences\`。Mapping の Import sequence で作れる。
- 公開ゲートでは、連番の画像も顔ぼかしを通る。

### 7.7 image 行と person_refs
- `image` 行: CSV と同じフォルダの PNG を A/B/C に重ねる（`source_rect`, `target_rect`, `fit`, `opacity`, `feather_px`, `instruction`）。画像が local のときだけ。`scene_mode asset_only` には image 行が必要。
- `person_refs` / `person_refs_once`: 直近に撮った人の UUID（最大15）。外部の画像は使えない。
- 「この画像の雰囲気で」というスタイル参照のコマンドは無い（HANDOVER 8章）。
- image 行が実際にどう見えるかは、動かして確かめていない。

### 7.8 SCN-DEFAULT（HANDOVER 7章）
- A/B = +30秒、C = -30秒。A は Tone 1、B は Tone 0。mode chain。4画面とも `output_fade original`、screen-4 は C。プロンプトは空。600秒で終わり、loop true。

---

## 8. 運用

### 8.1 起動と停止

| やること | 方法 |
|---|---|
| 全部起動 | デスクトップの「Speculative Memory」→ `scripts/launch-main.ps1`。動いていない ComfyUI :8001（`C:\Users\nmrei\claude-code\qwen21-turbo-lab\launch-comfy8001.ps1`）と Node :3000（`start-server-autostart.ps1`）だけ起動し、MAIN が答えるまで最大4分待って開く。2回押しても安全。ログ `logs/launcher.log` |
| ログオン時の自動起動 | タスク「SpeculativeMemory ComfyUI 8001」「SpeculativeMemory Node 3000」（`install-autostart.ps1`、`-DryRun` あり。外すのは `uninstall-autostart.ps1`）。ログオンするまでは動かない |
| Node だけ起動 | `start-server-autostart.ps1`（:3000 が使用中なら何もしない。:8001 の `/queue` を最大180秒待つ。ログ `logs/autostart.log`） |
| Node の再起動 | `powershell -NoProfile -File scripts\safe-restart.ps1`（下） |
| Node を止める | `scripts/stop-server.ps1`（:3000 の PID を `taskkill /T /F`） |
| ComfyUI :8001 | 起動は `launch-comfy8001.ps1`。止めるのは :8001 の PID |

#### safe-restart.ps1（41行）
- 断る条件:
  1. `GET /api/capture/status` で撮影中 → `NOT RESTARTING: capture in progress: <ID>`。答えが無ければ server.log の最後の行が `[capture] completed|failed|cancelled` でないと断る。
  2. サーバーの起動から60秒未満 → `NOT RESTARTING: server started N s ago`。
- 手順: **古い PID を止める → 新しいプロセスを非表示で起動**（コードの順。ファイル冒頭のコメント「起動してから止める」「/api/usage を見る」は古い）。`/api/capture/status` が 200 を返すまで30秒 × 最大2回。
- 出力: `stopped at HH:mm:ss; start rc=0` → `up at HH:mm:ss; downtime N s`。失敗は `not up after 30 s; err log tail:` と err ログの8行、最後は `STILL DOWN …`（exit 2）。
- **入力選択の「2分ルール」はこのスクリプトでは見ていない**。自分で `pendingInput` と `input-selection.json` の `savedAt` を見ること。
- 再起動のあと、**自分で必ず確かめる**:
```
Get-NetTCPConnection -State Listen -LocalPort 3000,3443 | % { Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" | select ProcessId,CreationDate }
```
  開始時刻が「いま」で、3000 と 3443 が同じ PID。

#### 状態を保ったままの再起動（restart_keep.py）
- 10-21 に使った補助スクリプト。**リポジトリには無い**。`%TEMP%\restart_keep.py` と `%TEMP%\pre.py`（`act()` と `st()` の定義）にある。消えているかもしれない。
- やること: state を読む（シナリオの持ち主・状態・ファイル、mode、停止、スマホ、再生セット）→ `pendingInput` があるか、入力の変更から120秒未満なら中止 → 自動が有効なら `generation.pause` → 撮影が idle になるまで待つ → `safe-restart.ps1`（断られたら3秒おきに最大30回）→ PID が変わったか確かめる → **前と同じ状態に戻す**（シナリオを load → play、一時停止なら pause。自動が有効だったなら resume）→ 前後を比べて `state restored` か `!!! STATE DIFFERS FROM BEFORE`。
- 原則: **前に動いていなかったシナリオや自動生成を、再起動で動かさない。** 11-06 は Gemini 選択中なので、自動を再開すると課金が走る。

#### ComfyUI が固まったとき（comfyWatchdog）
- `server/generation/comfyWatchdog.ts`: 旧エンジン（`comfyClient.ts`）のタイムアウトを数え、2回続けば `scripts/restart-comfyui.ps1` を走らせる（`COMFYUI_AUTO_RESTART=false` で止める）。通知 `ComfyUI not responding (N timeouts in a row)` → `… Restarting automatically` → 失敗 `ComfyUI automatic restart failed …`。
- **注意（未確認だが危ない）**: turbo（:8001）の経路は watchdog を呼ばない。しかも `restart-comfyui.ps1` は既定で :8000（ComfyUI Desktop）を起動する。turbo が固まったら自動では直らない。手で :8001 の PID を止め、`launch-comfy8001.ps1` で起動する。
- ComfyUI は共有物。全体に `/interrupt` を送らない、キューを消さない。

### 8.2 ノート側
- `docs/LAPTOP-LAUNCHER.md`: ノートに起動アイコンとログオンタスクを作る手順（Ollama :11434 と `native_input.py` :8767 を、動いていなければ起動）。**ノートでの対応状況は未確認**（ノートで見ること）。
- 調べる道具: `scripts/inspect-laptop.ps1`（ノートで走らせる。読むだけ）、`scripts/check-ollama.ps1 -Url http://<ノート>:11434 -Model qwen3-vl:4b-instruct`（メインから Ollama に1回問い合わせる。既定モデルは 8b なので指定する）。
- Ollama は ComfyUI が VRAM を使っている最中に読み込むと遅い（ノートの Ollama なら関係ない）。

### 8.3 毎日の確認
1. 4画面（screen-1〜4）を開いてスクリーンショットで見る。画像が古いまま止まっていないか。ラベルの「… ago」が数分以内か。
2. MAIN: 状態の札、INPUT の映像、Ollama / ComfyUI のランプ、**Recognition / Generation の選択（Gemini になっていないか）**、費用の行。
3. MAIN の場面のノート（warn / error の色）と Errors · Skips。
4. `logs/display-errors.jsonl` の末尾（`tail -5`）と `logs/slow-requests.jsonl` の末尾。
5. `logs/server.log` の末尾に `[capture] completed` が続いているか（`grep -a`）。
6. 最新のアーカイブ `generations/<今日>/` の README とプロンプトを1つ読む。

### 8.4 困ったとき

| 症状 | 見る所 | 対処 |
|---|---|---|
| 画面が古いまま | MAIN の札が `Auto paused` か、Errors 欄、`[capture]` の行 | 止まっているなら意図どおりか確かめる（11-06 は意図して停止）。skip が続くなら理由（rejected:…）を見る |
| 画面が `Waiting for an image` | その出力のソースに画像があるか（Mapping のプレビュー）、Show が off でないか | ソースを変える。入力を変えた直後は NOW の代役（`A · NOW (waiting for A)`）になるのが正しい |
| `Connection lost. Keeping the last image.` | Node が生きているか（PID）、tailnet | Node の再起動（safe-restart） |
| `Face blur unavailable`（503） | 顔検出の Python（`FACE_DETECTOR_PYTHON`）、YuNet のモデル | 原画像は出ない（正しい動き）。検出器を直す |
| `Remote device: no frames … generation paused` | スマホのページが開いているか、スリープ | スマホを起こすか、**Release device** して別の入力に切り替える |
| `409 another device is active`（スマホ） | 別の端末が持っている | 持ち主を止めて30秒待つか、Release device |
| `Generation failed: vlmClient: Ollama 500 …` | MAIN の Ollama ランプ、`check-ollama.ps1` | ノートの Ollama を再起動。モデル名、`think:false`、VRAM |
| ComfyUI が答えない | `/api/health` の comfyui、`Turbo generation timeout` | :8001 を手で再起動（8.1） |
| 字幕が英語 | ログ `vlmClient: Japanese translation failed twice …` | いまの作りでは英語の場面は出さない（skip `translation_failed`）。続くなら Ollama の状態 |
| 字幕が「生成指示を確認できません。」 | 10-21 の QA で一度出た | 字幕の照合の不具合。最新で出るかは未確認 |
| 人物の却下が続く（identity / incoherent_body） | `generations/rejected/<ID>/integrity.jsonl`、server.err.log の `[integrity] rejected` | 無人のコピーなら課題9（作業ツリーで対処済み、再起動で入る）。人がいるなら画像を見る |
| `framing_drift` が続く | 実際にカメラが動いていないか | 10-20 は本当にカメラが動いていた。画角を固定する |
| 知らない人が出た | 直近10分のキャプチャ（`captures/record_*`） | 本当にいた人かもしれない。いなければ不具合として直す |
| MAIN が操作を受け付けない | 未確定の帯 | 「Refresh state before continuing」を押す |
| `FORMAT ERROR` | 書式チェックの箱 | Copy N issues でコピーして直す |

---

## 9. ログと記録の読み方

### 9.1 `logs/` の主なファイル

| ファイル | 大きさの目安 | 中身 |
|---|---|---|
| `server.log` | 42MB | 標準出力。**`grep -a` と `tail` だけで読む**。行頭に時刻が無い行が多い |
| `server.err.log` | 9.5MB | 標準エラー（warn / error） |
| `capture-events.jsonl` | 67MB | 撮影イベント。**全部読まない** |
| `recordings.jsonl` | 77MB | 記録したフレームのメタ |
| `qa-local.jsonl` | 14MB | ローカル QA と却下の記録 |
| `slow-requests.jsonl` | 4.5MB | 1秒以上のリクエスト |
| `display-errors.jsonl` | 276KB | 画面の問題 |
| `scenario-runs.jsonl`, `scenario-runs/` | | シナリオの実行の写し |
| `scene-history.jsonl` | 2.6MB | 会場の観察履歴 |
| `usage.jsonl` | 36KB | Gemini の費用 |
| `launcher.log`, `autostart.log` | | 起動の記録 |
| `scenario-fuzz/`, `scenario-selftest/` | | シナリオの試験の結果 |

### 9.2 server.log の行の形
- 撮影 ID の13桁はエポックミリ秒（日時に直せる）。`[mapping]` や `[input]` の ISO 時刻は UTC。

```
[capture] started test-TSC-003-F011-L023-1793943423880 (td-native, 3 images)
generate: backends: vlm=gemini image=gemini
generate: capture <ID> controls distances=[+30s, +30s, -30s] (gen_a, gen_b, gen_c) presence=0.73 tone=0.65 presence[A,B,C]=… tone[A,B,C]=…
[guard] detector+describe person=true people=1 12716ms done_reason=stop
[guard] unoccupied=true occupancySource=none attempts=1 replaced=[]
[history] 0 obs -> 0 lines (limit 8, window 30 min); recent person: none
[history] capture <ID> is a test capture: history is not read or written
[history] recent person recovered from archive (N min ago) <dir> <frameId>
[tone] <ID> A: too_weak at tone 1.00 -> rewritten: <英文>
[tone] <ID> C: rewrite failed twice; weak words replaced
[ref] 2 frames: now=<向き> | <撮影ID> <向き> (<理由>)
[usage] other gemini-3-flash-preview <ID>: in 323 out 128 think 2283 = $0.00739 (JPY 1.17); today JPY 44.3 (31 calls)
[capture] completed <ID> in 122.9s
[capture] cancelled <ID> (requested) after 31.1s
[capture] failed <ID>: <メッセージ>
[input] 2026-11-06T05:39:31.789Z select origin=ui TSC-003 -> TSC-003
[mapping] 2026-11-05T19:10:03.483Z update origin=ui rev 6bfd9342 -> 6b884e24
[settings] changed on MAIN; starting the next capture now
[scenario] <ISO> play queued (a generation is running)
[chain] all scenes skipped; waiting Ns
[integrity] CPU detector warm
[qa] <ID> gen_b: unknown (uncertain preservation: …) score=- 7.7s
```
- server.err.log に出るもの: `[integrity] rejected <ID> gen_a attempt=1: <理由>`、`[integrity] scene <key> skipped after N rejection(s): …`、`[guard] replaced scenarios 2,3 with the safe empty-room fallback …`、`[extras] gen_a: "<指示>" -> <英文>` / `ignored: frame empty`、`[mapping] … Mapping edited manually …`、comfyWatchdog、翻訳の再試行、`[usage]` の警告。
- `[public-gate] login failed ip=… at=…` / `capture token rejected` / `submit token rejected` は、11-06 時点で1行も無い。
- 流れを追うコツ: `grep -a -n "<撮影ID>" logs/server.log` で1回分がまとまって出る。

### 9.3 display-errors.jsonl と slow-requests.jsonl
```
{"time":"2026-11-05T23:09:07.608Z","screen":"screen-1","device":"tailnet","kind":"slow-response","detail":"snapshot","ms":14296,"count":2}
{"time":"2026-11-06T05:48:00.651Z","method":"GET","path":"/api/td-control/input-preview","ms":2088,"status":200}
```
- display-errors: `device` は `public`（公開ゲート経由）か `tailnet`。種類の件数（11-06 時点）: slow-response 1528、timeout 203、connection 106、slow-image 80、http 34。1分120件、20MB まで。
- slow-requests: 1秒以上だけ記録する。普段の速さはここからは分からない。

### 9.4 場面のノート（`server/sceneNotes.ts`）
- メモリだけ（ファイルに残らない）。直近6撮影、場面ごと（a, b, c, all）12件、400字。種類 info / warn / error。MAIN の場面カードに出る。
- 例（すべて日本語）:
  - info `指示を反映: …`、`無人の部屋として生成（最近の人の動きなし・スキップはしない）`、`無人の部屋: 編集なし（検査を省略）`、`公開した（N回目で合格）`、`生成しなかった: MAIN の Images が N のため`
  - warn `Tone X.XX に合わない計画（弱すぎ）…`、`N回目の画像を検査で不合格: …`、`人物の位置・大きさがNOWと違う（…）→ 作り直し`、`出さなかった（前の画像のまま）: …`、`計画した動作が画像で確認できなかった（却下・作り直しはせず、字幕は計画のまま公開）`、`持ち物が見えなくなった（却下せず公開）: …`、`カメラ画像の人物を読み取れず、参照人物なしで生成`

### 9.5 アーカイブの読み方
- 1回分: `generations/<日付>/<生成ID>/` の `_README.txt` → `_prompts.json`（1.11 のキー）→ `_A_prompt.txt` → 画像。
- 何が却下されたか: `generations/rejected/<撮影ID>/integrity.jsonl`。
- バックエンド: README の `バックエンド:` 行、`prompts.json` の `vlmBackend / imageBackend`、PNG の tEXt。
- 日本語を PowerShell で表示すると文字化けすることがある（表示だけ。ファイルは UTF-8）。`PYTHONUTF8=1` を使う。

### 9.6 実験フォルダ（`DATA\experiments\`、人が写るのでコミットしない）

| フォルダ・ファイル | 中身 |
|---|---|
| `qa-watch-2026-10-21.md` | 10-21 の QA の記録（約3分ごと。良い・悪い画像、skip、古い画面、字幕、再起動の検出、action_not_shown の誤判定の標本） |
| `gen-diff-2026-10-21/` | NOW / A / B / C を並べた画像（`gen-diff-analysis.py --montage`）。数値は標準出力だけ |
| `pose-check/` | 姿勢推定の実験（`report.md`, `per-image.csv`, `annotated/`）。不採用（11章） |
| `framing-drift-2026-11-06/` | 構図ずれの分析（`report.md`、閾値ごとの件数、並べた画像） |
| `scenario-guide/` | guide の控え（同じ内容かは未確認） |
| `handover/` | この文書の控え |
| ほか | 10-18〜10-20 の比較実験（tone-ab, three-scenes-*, motion-ab など） |

### 9.7 分析の道具（`REPO\scripts\`、REPO から実行）

| スクリプト | 使い方 | 生きたサーバーを叩くか |
|---|---|---|
| `prompt-audit.py` | `python scripts/prompt-audit.py <generations か日付フォルダ> [--since HH-MM-SS] [--show N]`。長さ、動作の繰り返し、後ろ向きの人への顔の指示を数える | いいえ |
| `gen-diff-analysis.py` | `python scripts/gen-diff-analysis.py [--root …] [--days 2026-10-21] [--montage DIR] [--since …]`。NOW との差を Tone・Presence の帯ごとに集計 | いいえ（出力は DATA\experiments へ） |
| `pose-check.py` | `python scripts/pose-check.py`（YOLOv8n-pose、10-21 の画像集合に固定） | いいえ |
| `frame-align.py` | 標準入力 `{source, output}` → scale, dx, dy, rotation, edgeIou | いいえ |
| `hand-count.py`, `browser-face-boxes.py`, `browser-face-boxes-serve.py`, `face-blur-render.py`, `light-detector.py` | サーバーが呼ぶ CPU の部品 | いいえ |
| `backfill-display.ts` | `npx tsx scripts/backfill-display.ts [件数]`（表示用 JPEG と顔の枠を作り直す） | いいえ |
| `screen-fade-check.mjs` | `node scripts/screen-fade-check.mjs --minutes 4 --screens screen-1,…`（ヘッドレスの Chrome でフェードを検査） | 読むだけ |
| `scenario-selftest.py` | `python scripts/scenario-selftest.py <csv>`（取り込み → Play → 各行が出たか → 戻ったか） | **はい（シナリオを再生する）** |
| `scenario-fuzz.py` | `python scripts/scenario-fuzz.py --seed 1 --runs 30`（screen-9/10 だけ、生成しない） | **はい** |
| `scenario-fuzz-overnight.ps1` | `-Until 07:00`。終わると自動生成を再開する | **はい（Gemini 選択中は危ない）** |
| `scenario-gen-test.py` | `--kind timer|chain`。local であることを確かめてから生成する | **はい（生成する）** |

**生きたサーバーを叩く道具は、シナリオや出力を動かす。11-06 の状態（Gemini、停止中、ユーザーの決定待ち）では走らせない。** 走らせるならユーザーに確認し、終わったら元に戻す。

---

## 10. テスト

### 10.1 実行のしかた
- 型の検査: `npx tsc --noEmit -p .`（`npm run lint` と同じ）。いま通るかは未確認。
- **テストの道具は `node:test`（vitest ではない）**。HANDOVER 3章の「vitest」は古い。`package.json` に test のスクリプトは無い。
- 1ファイル:
```
npx tsx --test server/scenarioSubmit.test.ts
```
- まとめて（PowerShell は glob を展開しないので自分で集める）:
```
$t = @(Get-ChildItem -Path 'server' -Filter '*.test.ts' -File -Recurse | % { $_.FullName }); .\node_modules\.bin\tsx.cmd --test @t
```
- ブラウザ側の部品:
```
node --test server/tdControl/*.test.mjs
```
  （cone, cone-retention, contracts, face-blur, history-model, mapping-assignment, node-proxy, noise, output-fade, person-reference-ui, progress など）
- Python:
```
python -I tests/test_display_sync.py
python -I tests/test_presence_gate.py
cd scripts/operator-scenario; python -m unittest
```
  （tests/ は旧 TD の部品のテスト。operator-scenario のテストは `parse_plan.py` を子プロセスで呼ぶ）
- テスト用の `/api/generate` は必ず `test:true`。

### 10.2 失敗しやすい・遅い・環境に依るテスト
- HANDOVER の「既知の失敗2件」: 名前の記録は無い。1つは `server/browserDisplay.test.ts` L76 の SSE heartbeat（実時間で待つので、並列で走らせると落ちることがある）。もう1つは未確認。
- Python が要る: `operatorScenario.test.ts`（`OPERATOR_TEST_PYTHON`、既定は codex の Python）、`operatorLibrary.test.ts`（PATH の python）。
- 顔検出の Python が無いと飛ばす: `browserFaceBoxes.test.ts`（`face detector python not installed`）。
- アーカイブが無いと飛ばす: `frameAlign.test.ts`（2026-10-19 の画像、cv2）。
- 子プロセスで Python を起こすもの: operatorScenario, operatorLibrary, browserFaceBoxes, handCount, frameAlign, browserOutputAssets, nativeOperator, scenarioComposition, orchestratorImageEngine, turboCandidate。遅い。
- 作業ツリーで増えたテスト: `server/generation/clothesAlign.test.ts`, `uneditedSource.test.ts`, `server/network/lanPeer.test.mjs`, `server/tdControl/noise.test.mjs`（未追跡）。

### 10.3 本物の Ollama / ComfyUI / Gemini を叩くテスト
- **見つからなかった**。11434、8001、8000、OLLAMA_URL を含むテストは8ファイルあるが、どれも fetch の差し替えか定数の検査。20ファイルが fetch を差し替えている。
- ローカルに HTTP サーバーを立てるもの（loopback だけ）: `events/captureEvents.test.ts`, `publicGate/publicGate.test.ts`, `scenarioSubmit.test.ts`。
- `generation/backends.test.ts` は Gemini のキーを扱うが、差し替え（本物を呼ばないことは細かく読んでいない。未確認）。
- テストではない道具で生きたサービスを叩くもの: 9.7 の「はい」の行、`check-ollama.ps1`、`qa-*.ts`、`ab-test.ts` など（Gemini / ComfyUI。未確認）。

---

## 11. 決定とその理由

元は HANDOVER 1章・8章、git log（`3a9c337`〜`1d4de7a`）、`DATA\experiments\qa-watch-2026-10-21.md`。時刻は JST。

### 11.1 2026-10-21（時系列）

| 時刻ごろ | 決定 | 理由・根拠 |
|---|---|---|
| 00:12 | 顔検出を YuNet に統一（ぼかしも face-on-back も） | Haar は顔のある60枚のうち36枚しか見つけず、YuNet は51枚（`3a9c337`）。モデルは `DATA\models\yunet`（リポジトリに入れない） |
| 02:25 | 出力は Mapping の screen-N の1系統だけ。MAIN のルーティングと「follow output N」を消す | 出力の仕組みが2つあって混乱した（`396116c`） |
| 02:25 | 画面は入力を混ぜない（A/B/C が NOW と別の入力なら出さない） | 入力を変えたあと、別の入力の画像が残った（→ 代役のルール） |
| 02:25 | スマホの cookie を SameSite=Lax に | チャットや QR から開いたリンクで撮れなかった |
| 02:25 | 起動アイコン、ログオンの自動起動、ロゴ（`docs/brand/`） | 毎回手で起動していた |
| 午前〜13:46 | **画像プロンプトを作り直す**（約3,273字 → 約1.2k字、同じ指示の繰り返し 363 → 0、動作は1回だけ） | 長いプロンプトで指示がぶつかり、動作が何度も出てきた（`6e5eb5c`、`editPrompt.ts`） |
| 13:46 | 後ろ向きの人: 目・顔・視線の語を書かない、顔参照を付けない、YuNet で face-on-back を却下、安全な動作に名前のある人を入れる | 背中の人の頭の後ろに顔が描かれた |
| 13:46 | 同一性・持ち物の検査を警告に下げる | 誤判定で良い画像を落としていた |
| 13:46〜17:18 | **無人の NOW は skip しない**。無人の部屋を作る。変化なしならモデルを呼ばず NOW を返す | 「無人の部屋は自然な状態」（ユーザー）。skip が続くと画面が古いまま止まった（12:48 に3回連続で何も出なかった） |
| 13:46〜17:18 | 直近人物を出すかは **Presence** で決める | Presence = どれだけ存在するか（0 = 無人の部屋 … 1 = 中央） |
| 14:36〜17:18 | **`action_not_shown` は警告だけ** | 標本12件のうち誤判定7件、微妙3件、正しい2件 → 誤判定率 58〜83%。1回の作り直しに約30秒かかっていた |
| 17:18 | **物の重複は機械的に数える**（計画の動作に出た物の種類だけ。出力 > 元 かつ ≥ 2 なら却下） | VLM の重複の旗は一度も立たなかった。TSC-003 でノート PC が2台になった件 |
| 15:01〜17:18 | `person_moved` / `person_too_large` の検査を足す（1回再試行） | 遠くの小さな人が手前に大きく描かれた（14:52、14:55）。端の人が中央に寄せられた |
| 17:18 | 端で切れた人には顔参照を付けない | 顔が端で切れると、別人の顔を想像で描いた |
| 17:18 | **Tone = 大きいが日常の動き**、時間距離に比例した変化、最近の動作の記憶、字幕の用語集 | Tone 1 でも変化が小さい。同じ動作（ボトルを胸に、前に傾く）の繰り返し。字幕の「カメラの背中」などの誤訳 |
| 17:18 | ライブのプレビューを MJPEG に（1秒ポーリングをやめる）。カメラ番号を選べる | プレビューが遅く、カメラを選べなかった |
| 17:18 | スマホは同時に1台、30秒で stale、Release ボタン、MAIN に赤い通知 | 忘れたスマホが会場の履歴を書き続ける恐れ |
| 17:18 | 外部の CSV 提出（承認してから再生） | 外部の人がシナリオを出せるように。勝手に再生させない |
| 夜（1d4de7a、22:05） | **手で Mapping を編集したら、シナリオを一時停止せず切り離す** | 一時停止すると、ユーザーの手の変更とシナリオがぶつかった |
| 夜 | **生成中の Play は待ち行列**（拒否しない） | 拒否されると、押しても何も起きないように見えた |
| 夜 | シナリオ中でも指示文を編集できる（自動保存、戻しで消さない） | 再生中に指示を直したかった |
| 夜 | 取り込み時に全行の書式チェック、Copy ボタン、Errors 欄に1行 | エラーを AI に直させるため。エラーのある CSV を読み込まない |
| 夜 | Fixed sequence（連番の画像を画面に流す）と `output_sequence` | ユーザーの依頼 |
| 夜 | 画面 API の遅さを直す（記録の検査を差分に、顔検出を常駐に、カタログを新しい5000件に） | 1秒超の応答が毎分35/19件 → 0、CPU -56%（`1d4de7a`） |
| 夜 | 直近人物の本人確認（`personLook` / `wrong_person`）、Presence に応じた大きさの検査 | 無人の部屋に描いた人が、直近の人と別人に見えた |
| 夜 | History のテキストはすべての入力で日本語 | 画面に出る文章は日本語（ルール15） |
| 夜 | **再起動は状態を保つ**（`restart_keep.py`: 前に動いていなかったものは動かさない、前に動いていたものは戻す） | 再起動のたびにシナリオや自動生成の状態が変わった。「再起動した」と言って起きていなかった件 |
| 夜 | **姿勢推定（YOLOv8n-pose）での腕の検査は不採用** | `pose-check/report.md`: 悪い画像を一番よく拾う規則（lowconf）は核心の悪い5枚中4枚を拾うが、良い23枚中16枚も誤って拾う。幾何の規則は悪い画像をほぼ拾わない（0〜1/5）。つまり分けられない |
| 夜 | 解説は MAIN の Manual v1.1（Artifact）と Scenario Guide v1.1。版は `docs/versions.json` | 内容をリポジトリに複製しない |

15:18 の確認: 「A の Presence 0.73 はユーザーの設定。無人の NOW に手前の大きな人が A に出るのは設計どおり。不具合は、NOW に遠くの人がいるのに大きく描くとき」（qa-watch の記録）。

### 11.2 2026-11-06（午前〜14:45）
- ユーザーの依頼で Gemini のまま Generate を1回（無人フレーム F011、約9円、122.9秒）。旧課題9（無人の NOW コピーが `incoherent_body` で却下される）を確認。
- 別セッションが作業ツリーで、Tone < 0.15 の `framing_drift` は再試行せず NOW、服を写真に合わせる（`alignClothes`）、字幕に場所の雰囲気、出力のノイズ、LAN からのアクセスを入れた（確認済み、問題なし）。

### 2026-11-06 の変更（14:45〜16:10、未コミット）
確認方法: コードを grep して場所を確かめ、16:03 に state と PID を見た。QA は `DATA\experiments\qa-watch-2026-11-06.md`（round 4 は 15:36〜15:55、round 5 は 16:00〜）。

| 時刻ごろ | 変更 | 場所・根拠 |
|---|---|---|
| 14:57 | バックエンドを Gemini から Local へ。この日の課金 97.08円（45回）、通算 344.47円 | state の `cost`、`settings` |
| 15:04〜16:02 | サーバーを 15:04、15:26、15:28、15:37、15:53（PID 42256）、15:58（PID 28244）、16:02:39（PID 12384）に再起動 | `Get-CimInstance`。QA ログの PID と一致 |
| 午後 | **旧課題9を直した**: 編集なしの NOW は検査を全部省略 | `peopleIntegrity.ts` `sameImageBytes`（L104）/ `UNEDITED_SOURCE_REASON`、`orchestrator.ts` `ImageTrace.noEdit`（L454、L525）、`combinedInspection.ts` L211、`server.ts` L2384。ノート `無人の部屋: 編集なし（検査を省略）` |
| 午後 | **構図ずれの自動補正**。分析は誤判定 0/10 | `experiments/framing-drift-2026-11-06/report.md`。`scripts/frame-align.py --realign`（L7、L66）、`frameAlign.ts`、`generation/framingRealign.ts`。ノート `構図のずれを元の写真に合わせて補正（縮小 21%・…）`。起点は撮影 `camera-1793946983129-992afc3a`（人がフレームの半分を占め、モデルが引きの構図に直した） |
| 午後 | `FRAMING_LIMITS` を 0.06 / 0.04 / 2度 に戻す。Tone < 0.15 は最初のずれで NOW | `combinedInspection.ts` L156〜162 |
| 15:37〜15:50 | **`person_resized`**: 背景の構図は同じなのに人だけ引きで小さくなる件（QA 15-37-50、15-40-21、15-41-45、15-42-51） | `personFrame.ts` L22〜54。再試行の文 `Keep the person exactly the same size and position in the frame as in the input; do not pull back.`（`peopleIntegrity.ts` L86）。`server.ts` L2331 で 5分以内の差を締める |
| 15:37〜15:50 | 頭の枠が35%を超える近接撮影では、プロンプトに `Extreme close-up: … do not pull back.` を足す | `editPrompt.ts` L38〜41、L301 |
| 15:15〜15:50 | **`held_object_mismatch`**: 計画は「カップを机に置く」なのに絵ではまだ口元に持っている（A、15:15）。既定は再試行なし、指示のある場面だけ1回、それ以外は字幕を観察に合わせて公開 | `generation/heldObject.ts`、`peopleIntegrity.ts` L166、L172。ノート `動作と絵が一致しないため字幕を観察に合わせた`（警告） |
| 15:28〜15:55 | **計画**: 無人の部屋は A/B/C が別々（小さな変化のプール、NOW のコピーは最大1場面）。動作21系統、場面ごと 8 撮影の繰り返し禁止、「繰り返さない」リスト 15件。変化なし・静止の計画と「NOW で既に起きている」計画を却下。向きは場面の証拠で補正（15:37:50: describe は「後ろ向き」だが planner は前向きと見た）。物を持っていて両手の動作なら「X を置いてから…」（15:48:18 A） | `vlmClient.ts` L193〜195、L282〜285、L580〜585、L651、L714、L733。`toneEnforce.ts` L154〜173、L256〜262、`emptyRoomDecision.ts` L182〜198 |
| 15:37〜16:00 | **Tone の代替**: 却下のときは文全体を系統の動作に置き換え、ノートに系統名。「椅子を転がす」「あごに手」は提案しない（分類だけして禁止リストに入れる） | `toneEnforce.ts` L160、L173、L204 |
| 15:53〜15:55 | **字幕の整形**: 常体、時間表現は1つ、男性/女性、人物、頭をかく、`的同时`→`と同時に`、`て。`終わりを直す、悪い日本語は1回だけ再翻訳 | `toneEnforce.ts` L245〜255（`badJapaneseCaption`、`plainCaption`）。QA 15:53:22 / 15:54:08 の中国語の混入が元 |
| 午後 | **History 欄**: すべてのライブ入力で、サーバーが自分の観察記録から日本語で作る | `nativeOperator.ts` L31、L213（runtime の `history`） |
| 午後 | **MAIN**: ライブプレビューの監視（黒・固まり → 静止画 → 10秒から60秒の再接続、429 はノート）、指示欄は常にフォーカスを外すと自動保存（「Direction saved」）、参照画像なしの注記 | `control.mjs` L589〜628、L257。`instructionCaptions.ts` L32（`no reference image`） |
| 15:55〜 | **ブリッジ**: GET のタイムアウト 15秒 + 1回再試行（タイムアウトと古いフレームのとき）、古いフレームのエラーに名前（`Input bridge frame is stale`）、録画失敗のログは60秒に1回、capture の NOW 取得に再試行 | `operatorInput.ts` L22、L85、L109〜110。`nativeOperator.ts` L138〜140。QA 15:55: `[recording] OperatorInputError 'Input bridge returned inconsistent data'` が3回 |
| 午後 | 別セッションの変更（ノイズ、LAN ピア、服の位置合わせ、字幕の場所の語、シナリオの指示行 → MAIN 欄）が作業ツリーにある。監査済み | `git status --short`: 変更48 + 未追跡12。空の `scale`（0バイト）は誤作成らしい |

運用（11-06 午後）:
- 入力はユーザーがノートのカメラに切り替えた（`input-selection.json`: camera、index 0、14:57）。シナリオ SCN-001 は Loaded、再生していない。mode は chain。
- テストセット: TSC-003 は人が映るのが F001〜F003 と F008 だけ。ユーザーは「無人が多いセットは使わない」と言い、ノート側に作り直しを依頼したが、ノートが落ちていて未着手。

## 12. 既知の問題と次の一手

| # | 問題 | 証拠 | 次の一手 |
|---|---|---|---|
| 1 | （11-06 に対処済み）無人の部屋で A・B・C の文が同じになる | qa-watch 15:53:22: A/B/C が別々（OK） | 引き続き QA で確認 |
| 2 | Tone 1 でも画像の変化が小さい | HANDOVER 8章、`gen-diff-analysis.py` の Tone 帯ごとの差 | 1.7 の S9 の例と turbo の効き方を試す。gen-diff で数える |
| 3 | 動作のバリエーション | qa-watch round 4: チン・ハンド系が5回連続、椅子の調整系が B で4回。対策後の round 5 は 15-59-30 B で再発 | 系統の禁止を入れた（11章）。round 5 の結果で調整 |
| 4 | （11-06 に直した）無人の NOW コピーが検査で却下される（旧課題9） | `uneditedSource.test.ts` | 16:03 のサーバー（PID 12384）に入っている。無人の回で `無人の部屋: 編集なし（検査を省略）` が出るか、次の QA で見る |
| 5 | `framing_drift`（B で多い） | `framing-drift-2026-11-06/report.md` | 自動補正を入れた。補正後も落ちる件数を数える |
| 6 | 物の重複検査が効いているか | qa-watch 14:24（ノート PC が2台）、`combinedInspection.ts` L72〜81 | 重複のあった画像で数え上げが拾うか確かめる |
| 7 | 絡まった腕は検査をすり抜ける | `pose-check/report.md` | 有効な検出の方法が無い。今は検査とプロンプトの両方で減らすしかない |
| 8 | 後ろ姿のフレームを参照に優先して使う仕組みが無い | HANDOVER 8章 | 設計から |
| 9 | 再生からカメラに切り替えたときの直近人物（未検証） | HANDOVER 8章 | 切り替えて確かめる |
| 10 | tailnet 経由の画面が遅い件（**直ったと確認できない**） | `logs/slow-requests.jsonl`: 11-06 は 130件。16:03 JST（再起動の後）にも `GET /api/browser-outputs/screen-5/6` が約5秒、5分おき。`display-errors.jsonl` に tailnet の `slow-response` | 5分おきの周期の原因を調べる（5000ms 前後は待ち時間の上限に見える）。サーバー側の修正が効いているかは未確認 |
| 11 | turbo（:8001）が固まっても自動で直らない | `turboCandidate.ts` は watchdog を呼ばない。`restart-comfyui.ps1` は既定 :8000 | turbo の経路に watchdog をつなぎ、:8001 用の再起動スクリプトを使う |
| 12 | Gemini で人がいるフレームのときの却下の出方を見ていない | HANDOVER 課題8 | 今は Local。確認するなら Gemini に切り替え（先に自動を止める）。TSC-003 の F001〜F003 / F008。**押す前にユーザーに確認** |
| 13 | 人を指す追記プロンプトは無人フレームで無視される（仕様） | server.err.log `[extras] … ignored: frame empty` | 追記を試すなら人が映るフレームで |
| 14 | 作業ツリーに未コミットの変更が多い。`node-proxy.mjs` は未追跡の `lanPeer.mjs` を import する | `git status --short` | コミットするなら一緒に。**コミットはユーザーの許可を得てから** |
| 15 | ドキュメントの古い所 | HANDOVER 3章の「vitest」、`safe-restart.ps1` 冒頭のコメント、`remoteCamera.ts` L75〜77 のコメント、`OC\scenarios\README.txt` | 直すときは小さく |
| 16 | `/api/reset-history` など守りのない API が :3000 にある | 3.2 | tailnet 内からは誰でも叩ける。公開ゲートからは届かない。必要なら XCR を足す |
| 17 | S9 の例「half standing up」が、座った人に立ち上がり寄りの絵を出しうる | 1.7 の実例 | Tone 1 の例文を見直す候補 |
| 18 | QA 第5ラウンドの結果待ち | qa-watch round 5（16:00〜）: 15-59-30 A/C と 16-00-33 A/B/C で人が NOW より約0.85〜0.9 に小さい（目視） | 結果を読む。`person_resized` の閾値を見直す材料にする |
| 19 | `person_resized` の抜け | 背中向きで下端に切れた人は顔の高さも枠も取りにくい。約10%小さい例は 0.85 の境界の外に出ない | 下端で切れた枠の扱い、境界の見直し |
| 20 | 日本語の字幕の最後の手段（テンプレート）が未作成 | `toneEnforce.ts` `badJapaneseCaption` は検出して再翻訳1回まで | 再翻訳でもだめなときのテンプレートを作る |
| 21 | `action_not_shown` は警告だけ（仕様） | 11.1 の 10-21 14:36 | 変えない。誤判定が多い |
| 22 | ノートのテストセットの作り直し | ユーザーの依頼、ノート側に伝達済み、ノートが落ちていて未着手 | ノートが戻ったら人が映るフレーム中心に |
| 23 | `[recording] OperatorInputError 'Input bridge returned inconsistent data'` | qa-watch 15:55、`server.err.log` | 再試行と15秒のタイムアウトを入れたので、再発するか見る |

QA の続け方: 生成が動いている間は約3分ごとに、最新のアーカイブの README・プロンプト・画像を見て、良い・悪いと理由を `DATA\experiments\qa-watch-<日付>.md` に短く書く。悪い画像は日時と場面で記録してユーザーに伝える。

---

## 13. 用語集

| 用語 | 意味 |
|---|---|
| NOW | 撮影した元のフレーム（実写） |
| A / B / C | 生成する3つの場面（`gen_a/gen_b/gen_c`）。既定 A=+30秒、B=+30秒（未来）、C=-30秒（過去）。Images 1〜3 で何枚作るかを決める |
| 時間距離（T DISTANCE, distanceSec） | NOW から何秒先・前か。負は過去。大きいほど変化も大きくする |
| Tone | 動きの大きさ。0 = ほぼ変わらない、1 = 大きいが日常の動き（芝居がかった動きは不可）。場面ごとに設定できる |
| Presence | 人がどれだけ存在するか。0 = 無人の部屋、1 = 中央で目立つ。無人の NOW に直近人物を出すかの確率にも使う |
| EMPTY-ROOM PERSON | `emptyRoomPersonChance`。場面ごとの Presence が無いときの、無人の NOW に直近人物を描く確率 |
| 直近人物（recent person） | 直近10分に部屋にいた人。生成に出てよいのはこの人だけ（G-01）。無人の NOW に出すときは後ろ姿 |
| 後ろ姿（behind view / back view） | 背中を向けた人。顔・目・視線を描かない。顔参照も付けない |
| 無人の部屋（empty room） | 人がいない NOW。skip しない。変化なしなら NOW をそのまま返す |
| skip | その場面を出さないこと。画面は前の画像のまま |
| 却下（reject） | 検査で落ちた画像。`generations/rejected/` に残る |
| 安全な動作（safe action） | 却下が続いたときに差し替える腕・上半身の動作（`BACK_VIEW_SAFE`） |
| NOW のコピー | 生成せずに NOW を出すこと（無人で変化なし、Tone 0 の構図ずれ、最後の手段） |
| scope | 履歴の範囲。`live`（本番）か `test:<セット>:<run>:L<ループ>` |
| family | 入力の系統。`live` か `test:<セット>`。画面は family を混ぜない |
| 代役（stand-in） | A/B/C の画像が無い・別の family のとき、代わりに NOW を出すこと。ラベル `A · NOW (waiting for A)` |
| chain / timer / manual | 自動生成のモード。chain = 結果が出たらすぐ次（Auto · Continuous）、timer = 一定間隔（Auto · Interval）、manual = Generate のときだけ |
| hold（submissionHold） | 自動生成を止めた状態。MAIN の `Auto paused`。Generate は1回だけ走る |
| receipt（受付票） | MAIN の操作ごとの `requestId` の記録。二重実行を防ぐ（2.3） |
| ownsLayout | シナリオが画面と一部の設定を持っている状態 |
| detach（切り離し） | 再生中に手で Mapping を保存したとき、シナリオが出力を手放すこと |
| ref-cast（参照キャスト） | `scenePersonReferences` で人物の参照画像を明示する仕組み。普段は使わない |
| 参照フレーム（ref frames） | 同じ人の別の向きの最近のフレーム（image2/image3） |
| 表示用 JPEG（display JPEG） | 生成 PNG から作る表示用の JPEG と `faces.json`。画面はこちらを読む |
| 公開ゲート（gate） | :3443 の許可リスト方式の中継。Funnel はここだけ。パスワード、顔ぼかし |
| ブリッジ（bridge） | ノートの `native_input.py`（:8767）。カメラと再生セットを出す |
| Funnel | Tailscale の公開機能。:3443 だけを出す |
| screen-N | 作品として見せる出力の画面（`/control/screen/screen-N`）。Mapping で中身を決める |
| MAIN | 操作の画面（`/control/`）。コードでは Control、`tdControl` |
| TSC-001/002/003 | ノートが再生するテストセット（録画した部屋の連続フレーム） |
| cone | MAIN の FUTURE CONE。A/B/C を時間距離の位置に描く図 |
| 場面のノート（scene notes） | MAIN の場面カードに出る、その回に起きたことの短い記録 |
| Errors · Skips | MAIN の Errors 欄（`operatorWarnings`） |
| Fixed sequence | フォルダの連番画像を一定間隔で画面に流すソース |
| 外部提出（submission） | `/submit/` から外部の人が出す CSV。承認するまで再生しない |
| G-xx | `rulebook/USER_GUIDELINES.md` の固定ルール。自動改善で変えない |
| 作業ツリー | git にコミットしていない今のファイル。この文書で「(作業ツリー)」と書いた所 |
