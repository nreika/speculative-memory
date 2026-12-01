# プロンプト生成のユーザーガイドライン（固定制約）

ユーザーの指摘・判断を、プロンプト生成（VLM の計画指示と画像生成エンジン用プロンプト）の固定制約として集約したもの。
**自動改善（ルールブックの自動更新）はこの節の項目を変更・削除してはならない。** 変えるときはユーザーに確認する。
新しいユーザー判断が来たら、その都度ここに追記する（出典の発言と日付、反映先のエンジン用の文を必ず書く）。

項目の形式: ID / 日付 / ユーザーの発言（原文） / 意味 / 反映先（VLM 指示・画像プロンプト・負のプロンプト・ガード）/ エンジン用の文。

---

## G-01 人物を勝手に出さない（直近にいた人だけ許容）
- 日付: 2026-10-15
- 原文: 「人物だすときは、近いタイミングで人がうつってたら、その人をだすのであればまあいい。ずっとだれもいないのに、全然知らん人をぽっとださないでね」
- 意味: 無人の部屋に見知らぬ人物を生成しない。直近（既定 10 分、`RECENT_PERSON_WINDOW_MIN`）に写っていた人物に限り登場させてよい。
- 反映先: ガード（人物捏造の検知・再試行・差し替え）、VLM 指示（無人なら人物に一切言及しない）、画像プロンプト（無人テンプレートは人物語ゼロ）、負のプロンプト（person, people, human figure, silhouette, shadow person, dark figure, mannequin）。
- エンジン用の文（無人時）: 人物語を一切使わない（否定文も含む）。`This is an unoccupied room. Change only: <prediction>. Keep every object, the furniture, the camera and the framing identical to the input. Preserve the empty floor and the empty chairs exactly as they are.`
- 補足（派生ルール、2026-10-15）: 否定文の人物語（"do not add any person"）も画像モデルには「人を描け」と効くため、無人時は否定文も禁止。

## G-02 直近の人物を出すときは後ろ姿で、同じ服装・髪型
- 日付: 2026-10-16
- 原文: 「顔が映ってないんだったら、基本的に、後ろ姿とかにすればいい」（G-01 の「その人をだすのであれば」への補足。画像モデルが顔の同一性を保てないため）
- 意味: 直近 10 分ルールで人物を登場させるときは、顔を見せず後ろ姿にし、服の色と形・髪型・体格を直前フレームの人物に合わせる。直前フレームの人物の切り出しを参照画像（image2）として渡す。
- 反映先: VLM 指示、画像プロンプト、負のプロンプト、参照画像。
- エンジン用の文: `The person is seen from behind with their back turned to the camera; the face is not visible. Same clothes: <clothes>, same hair: <hair>, same build as the person in the reference image.`
- 負のプロンプト: `face visible, looking at camera, frontal face`
- QA 分類: 直前の人物と服装が違う場合は `mismatch` として数える。

## G-03 無人なら人物の動作の追加指示（extras）は無効
- 日付: 2026-10-16
- 原文: 「人がいない場合は、『帰ろうとしている』は無効でいいからね」
- 意味: シーン別の追加指示（sceneExtras）が人の動作・感情を指すとき、無人判定なら無視する（ログ `[extras]` に理由）。
- 反映先: ガード（extras の適用条件）。
- 補足（2026-10-16 決定）: 直近 10 分ルールで人物を出す場合（検出器は無人）も extras は適用しない。人物は後ろ姿で控えめな動作（静かに立つ/座る/ゆっくり歩く/振り向く）に限る。ログ `[extras] ignored: frame empty (recent person drawn from behind)`。

## G-04 動作は「写っている本人」がする。体の一部を物から生やさない
- 日付: 2026-10-15
- 原文: 「両手をあげて万歳、不自然。オリジナルでうつってる人がやらないと。椅子から手をはやさないで」
- 意味: 追加指示の動作は元フレームに写っている人物（同一人物・同じ服・同じ位置）が行う。腕や手だけを家具から生やさない。
- 反映先: VLM 指示（extras は「写っている本人」の具体的な動作 1 文に書き換え）、画像プロンプト、負のプロンプト。
- エンジン用の文: `THE PERSON ALREADY VISIBLE IN THIS FRAME (same person, clothes, position) <action>. Do not add disembodied body parts; arms and hands must belong to a visible person; never attach limbs to furniture or objects.`
- 負のプロンプト: `disembodied hands, floating arms, limbs growing from furniture`

## G-05 追加指示はそのシーンの「主な出来事」として必ず反映
- 日付: 2026-10-16
- 原文: 「帰ろうとしてる、の指示が聞いてない」「A、追加指示がきいてない」
- 意味: 追加指示のあるシーンでは、小さな動作や Tone の指示より追加指示を優先し、必ず反映する。4B モデルの yes/no 判定は信用せず、サーバーが具体化した英文（例: 立ち上がって荷物を持ち出口へ向かう）を prediction_prompt に採用する。
- 反映先: VLM 指示（`Scenario N (gen_x): the MAIN EVENT of this scenario is "<extra>"`）、サーバー合成（`rewriteExtraEnglish`）、表示文はその英文の日本語訳。

## G-06 カメラ手前の物は実寸・輪郭を保つ（巨大化させない）
- 日付: 2026-10-16
- 原文: 「黒いメッシュの椅子、むちゃくちゃおおきいものとして処理されてない？」「椅子の指示文の修正も頼んで」
- 意味: 画面の大部分を占める手前の物（事務椅子の背もたれなど）を、帆や壁のような巨大な構造物にしない。
- 反映先: VLM 指示（`foreground_object` を実寸と距離つきで返す）、画像プロンプト、負のプロンプト。
- エンジン用の文: `Near-camera foreground object (<foreground_object>) keeps its real-world scale, outline, position and texture exactly as in the input; do not enlarge, bend, inflate or turn it into a wall, sail or sculpture.`
- 負のプロンプト: `giant mesh, oversized foreground object, warped mesh, inflated chair, moire`
- 補足: 根本対策はカメラ位置（背もたれから離す・高さを上げる）。

## G-07 物は物理的に妥当な場所に。勝手に物を足さない
- 日付: 2026-10-16
- 原文: 「椅子の背もたれにラップトップって不自然」「B、映像変だよ」（元写真に無い椅子・ジャケット・トートバッグが足され、ノート PC が宙に浮いた）
- 意味: 写真に無い物を足さない。物は重力と支持が成り立つ位置に置く（ノート PC やカップは机の上、バッグは床か座面。背もたれに掛からない・浮かない）。
- 反映先: ガード（シナリオの物が scene_description に無ければ捏造として再試行・差し替え。検出器が無人なら scene_description の人物も幻覚扱い）、画像プロンプト（有人・無人とも）、負のプロンプト。
- エンジン用の文: `Do not add any object that is not in the photo; every object stays exactly where it is. Objects rest on surfaces in physically plausible positions (laptops and cups on desks, bags on the floor or a chair seat); nothing hangs on a chair back or floats in the air; gravity and support stay realistic.`
- 負のプロンプト: `floating object, object hanging on chair back, levitating laptop, extra chair, additional bag, added furniture`

- 補足（2026-10-17）: カメラが手前の物（椅子の背もたれ等）で遮られていると判定された（describe の obstructed=true）撮影では、遮蔽物を含む元の構図を維持し、遮蔽物を取り除いた裏の部屋や明るい別の部屋を新しく描かない。根拠: Gen_b_2026-10-17_05-29-43（元は暗い会場で背もたれが画面の 7 割を塞ぐのに、B は椅子を消して明るい部屋を新規に描いた）。反映先: 画像プロンプト（`obstructedRule`、obstructed のときだけ）、QA 分類 `obstruction_removed`。エンジン用の文: `A large object right in front of the camera (such as a chair backrest) blocks much of the view in the input: keep that object and the whole composition exactly as in the input; do not remove it and do not draw the room behind it or a new, brighter room.`

- 補足 2（2026-10-17、遮蔽時の前後関係）: 遮蔽物の奥にある物は、遮蔽物より手前に出したり、輪郭をくっきりさせたりしない。入力で透けて見える程度（ぼやけ・暗さ・メッシュ越しの質感）をそのまま保つ。根拠: Gen_b_2026-10-17_12-49-13（td-…-541 の B。元は椅子の背もたれのメッシュの奥にモニターが黒い四角としてぼんやり透けているだけなのに、生成ではモニター 2 台がメッシュの手前にくっきり貼り付いた）。反映先: 画像プロンプト（`obstructedRule` の後半、obstructed のときだけ）、負のプロンプト（`negative.obstructed` = sharp monitor in front of the mesh, objects in front of the chair back, objects pasted on top of the obstruction。obstructed のときだけ）、QA 分類 `depth_order_broken`。エンジン用の文: `Things behind the obstruction stay behind it: do not bring them in front of the obstruction or make their outlines sharper; keep them exactly as hazy, dark or mesh-filtered as they appear in the input.`

- 補足 3（2026-10-17、遮蔽物を最前面と明示。実験で確認）: 遮蔽と判定された撮影では、画像プロンプトの**先頭**に「遮蔽物が画像全体の最前面で、それ越しに見える物はぼやけて暗いまま」の文を置く（遮蔽物の名前は describe の obstructedBy、不明なら near-camera obstruction）。根拠: scripts/obstruct-ab.ts（元 record_2026-10-17_12-54-52、B 条件、seed 固定）。現行 v10 はモニター 2 台がメッシュの手前に出る、この文を先頭に置くと奥に収まる（所要 28.7 秒、速度コストなし）、denoise 0.6 も収まるが不採用。Lightning（cfg 1.0）では負のプロンプトが無効なので、画像プロンプト側で対処する。反映先: 画像プロンプト（`obstructedLeadRule`、有人・無人の両テンプレートの先頭、obstructed のときだけ）。エンジン用の文（メッシュ以外は through it / its pattern）: `The mesh chair backrest is the frontmost layer of the whole image; everything seen through the mesh stays dim, blurred and partially hidden by the mesh pattern, exactly as in the input.`

## G-08 無人時の変化は環境的なものに限る
- 日付: 2026-10-16（G-07 の派生。「ジャケットが引き出される」など人手前提の物の動きが無人で描かれた件）
- 意味: 無人のシナリオは光・影、カーテンの揺れ、画面表示、点灯/消灯、窓外の明るさなどに限り、人の手が要る移動・出し入れ・開閉・回転は書かない（椅子の回転も禁止）。
- 反映先: VLM 指示の無人節、サーバーの無人テンプレート（差し替え用）。

## G-09 表示文はシンプルに、エンジン用プロンプトは詳細に
- 日付: 2026-10-16
- 原文: 「TDに出てるプロンプトはシンプルだけど、生成エンジンに渡すプロンプトは、もっと複雑なはず（自然な映像にするためには）」
- 意味: TD に出す表示文（scenario_description の日本語）は短く、画像生成に渡すプロンプトは自然な映像になるよう固定制約・品質文を含めて詳しく書く。両方の全文をアーカイブ（prompts.json）と /logs で見られるようにする。
- 反映先: 分離の維持（表示文 ≠ 画像プロンプト）。

## G-10 自然さの基本制約（10-15 以前からの既存ルール、出典: docs/HANDOVER.md 10-06〜10-07 の記録）
- 意味: 腕は 2 本・手は 2 つ、人物の重複なし、移動した人物の元の位置は消す、モニター・画面・家具の数と画面内容は変えない、「写っている物だけ」を使う（hardRule）、長期間（≥120 秒）でも背景はピクセル単位で同一、時計は桁だけ変える。
- エンジン用の文: `Sharp, crisp, high-detail photo, in focus edge to edge, fully solid opaque people, no transparency, no ghosting. Keep the exact same number of monitors, screens and furniture as the input. Each person has exactly two arms and two hands. When a person moves, redraw them in the new pose and at the new spot only; their previous position must disappear completely. No duplicated limbs, hands or people.`（有人テンプレート。無人テンプレートでは人物語を除いた版）

## G-11 大きな腕の動作は extras が明示したときだけ
- 日付: 2026-10-16
- 原文（ノート経由のユーザー指摘）: 「万歳」と同系統で不自然（両手を上げる・伸びをする・手を振るなどの大きな腕の動作）。出典の原文は G-04「両手をあげて万歳、不自然。オリジナルでうつってる人がやらないと」。
- 意味: 計画（VLM）は大きな腕の動作を選ばない。許すのは姿勢の小さな変化、座る/立つ、歩く、振り向く程度。サーバーは prediction_prompt に該当語（raise both hands/arms overhead, stretch, wave 等）があれば 1 回再試行し、残れば控えめな動作に差し替える。extras がそう指示したシーンは除く。
- 反映先: VLM 指示、ガード（hasBigArmMotion）、負のプロンプト（arms raised overhead, stretching arms up, waving）。

## G-12 直近人物は元の位置・同じ縮尺で（手前に大きく出さない）
- 日付: 2026-10-16
- 原文（ノート経由のユーザー指摘）: 手前に大きすぎる（直近の人物が画面いっぱいに描かれた）。G-06（カメラ手前の物は実寸）の人物版。
- 意味: 直近 10 分ルールで出す人物は、元の位置（people 記述の position）に、参照画像と同じ縮尺で、部屋の中〜奥の全身として描く。カメラに近づけない・画面を埋めない。後ろ姿（G-02）と併用。
- 反映先: 画像プロンプトの behindViewSentence（1 か所）、負のプロンプト（giant person, person too close to camera, oversized figure, cropped body filling frame）、prompts.json の behindView / scaleRule。

## G-13 髪型・髪の長さ・髪の色は変えない
- 日付: 2026-10-16
- 原文（ノート経由のユーザー指示）: 「ガイドラインに、髪型、髪の色を変えないように指示して。」
- 実例（2026-10-16, td-1792127507452-67 の B）: 短い黒髪の人物が、肩より長い髪に変わって描かれた。
- 意味: 写っている人物（直近 10 分の人物を後ろ姿で描く場合も含む）の髪型・髪の長さ・髪の色は元画像（と参照画像）と同一に保つ。extras に明示がない限り変更しない。固定ルール（自動改善の対象外）。
- 反映先: 画像プロンプトの固定制約（有人テンプレートと behindView 文、定数 HAIR_RULE）、負のプロンプト（hair color change, different hairstyle, changed hair length）、VLM 指示（髪型・髪色は変えない）。
- 予約 QA 分類名: `hair_mismatch`（継続 QA 側で「髪型・髪色が元と一致」を判定する。ここでは名前の予約のみ）。

## G-14 持ち物を維持する（元画像で人物が持っている物を消さない）
- 日付: 2026-10-16（候補 C-01 をユーザーが採用）
- 原文: 「候補 C-01 持ち物を維持する」を採用（ユーザー承認、親セッション経由）。根拠の撮影: 2026-10-16_14-24-41 の B（td-…-73、持っていたマイクが消えた。継続 QA の既知の不良例で、missing_object として検出済み）。
- 意味: 元画像で人物が持っている・身につけている物（マイク、スマホ、カップ、バッグなど）が、生成で消えたり別の物に変わったりしない。
- 反映先: 画像プロンプト（`holdingsRule`）、負のプロンプト（item removed from hands, missing held item）、VLM 指示（人物が持つ物を消さない）、QA 分類 `lost_belongings`。
- エンジン用の文: `Items a person holds or carries in the input (for example a microphone, phone, cup or bag) stay in their hands or on them in the same form; none of them disappears, is replaced or is put down unless the instruction says so.`

## G-15 元画像で見えていない顔を新しく描き起こさない（振り向かせない）
- 日付: 2026-10-16（候補 C-02 をユーザーが採用）
- 原文: 「候補 C-02 元画像で見えていない顔を新しく描き起こさない（振り向かせない）」を採用（ユーザー承認、親セッション経由）。根拠の撮影: 2026-10-16_14-29-22 の C（td-…-75、右寄りの元位置から中央へ移動し正面の顔を新規に描画）。
- 意味: 後ろ姿や横顔の人物を、顔が見える向きに振り向かせて顔を新規生成しない。G-02（直近の人物は後ろ姿）と同系統。
- 反映先: 画像プロンプト（`noNewFaceRule`）、負のプロンプト（newly drawn face, face turned to the camera）、VLM 指示、QA 分類 `new_face`。
- エンジン用の文: `Do not draw a face that is not visible in the input: a person seen from behind or in profile stays turned away and does not turn to show the face; never create a new frontal face.`

## G-16 画面・表示物に新しい文字・数字・時計・UI を描かない
- 日付: 2026-10-17
- 原文（ユーザー、親セッション経由）: 「B Futureが明らかに違うし、文字化けした時計をたくさん出すのやめて」
- 根拠の撮影: Gen_b_2026-10-17_05-29-43（元 record_2026-10-17_05-28-24）。ノート PC 4 台の画面に「12:35」風の文字化けした時計が描かれた。
- 意味: 元に無い文字・数字・時計・UI を足さない。元の画面の内容は維持するか、暗いままにする。数字をずらしてよいのは、元画像に実際に写っている時計・数字札だけ（既存の時計ずらし clockEdit と同じ条件）。
- 反映先: 画像プロンプト（`noNewTextRule`、有人・無人の両テンプレート）、負のプロンプト（`negative.noNewText` = clock, digits, text on screen, garbled text, numbers。時計ずらしがあるときは入れない）、QA 分類 `new_text_or_clock`。
- エンジン用の文: `Do not add any new text, numbers, clock or user interface to any screen, sign or surface that is not in the input; every screen keeps exactly the content it has in the input, or stays dark if it is dark. The only digits that may change are on a clock or number sign that is already visible in the input.`

## G-17 光のアーティファクト（レンズフレア・光条・虹色の線）を描かない。無人時の光の変化は明るさと色温度だけ
- 日付: 2026-10-17
- 原文（ユーザー、親セッション経由）: 「虹色の光条（赤・青・緑の細い斜線、レンズフレア風）が出ている。直して」
- 根拠の撮影: Gen_a_2026-10-17_13-26-19（-556 A、obstructed、無人、tone 0.70。アーカイブ 2026-10-17_13-25-20 の A）。カーテンと背もたれ上部に虹色の斜線が多数。
- 見立て: 無人時の「光がわずかに変化する」系の計画文と tone LIVELY の「The light visibly changes … with shadows that have moved」が合わさり、光の筋として描かれた。
- 意味: 光のアーティファクト（レンズフレア、光条、虹色の線、光彩、きらめき）を足さない。無人時は光の変化を明るさと色温度だけに限り、光の形状や影の移動は書かない。
- 反映先: 画像プロンプト（`noLightArtifactRule` を両テンプレート、`emptyRoomLightRule` を無人テンプレート。Lightning では負のプロンプトが無効なので本文に入れる）、`toneImage.emptyRoom`（tone 4 段階の無人向け文から影の移動等を除去）、無人の合成シナリオ（`synthesizeEmptyRoom`、`safeScenario` の文を明るさ・色温度に限定）、計画への 1 文（`vlm.extraInstructions`）、負のプロンプト（lens flare, light streaks, rainbow lines, glow, sparkles）、QA 分類 `light_artifact`。
- **修正（2026-10-17、実験で確認）**: 最初の規則文 `No lens flare, no light streaks, no rainbow lines, no added glow or sparkles.` は、名指しした虹色の光条をむしろ描かせた（人物語の否定文 G-01 と同じ逆効果。同 seed の比較: v12 再現=光条あり、肯定表現に置換=光条なし。scripts/obstruct-ab.ts）。**アーティファクトの語は画像プロンプト・計画文に書かない**。肯定表現にする。
- エンジン用の文（v13 以降）: `The lighting stays natural and soft, exactly like an ordinary unprocessed photograph.`（無人時はさらに）`In this empty room only the brightness and colour temperature of the light change; the light keeps its shape and the shadows stay where they are.`

---

## 運用上の判断（プロンプトの文言ではないが、ガイドラインとして蓄積）

- **R-01 テスト撮影の表示**（2026-10-16、原文「過去の、良さそうな画像で、いろいろテストするのはいいよ。その代わり、テスト画像使用中、という風に表示しておいて」）: テスト撮影は `test:true` で送り、TD には赤帯「テスト画像使用中」を出す。latest*.json・履歴・会場サマリーは更新しない。
- **R-02 ルールブックの自動改善**（2026-10-16、原文「自動で反映し続けて。こまったら聞いて。」）: 自動適用して版を上げる。不良率が前版より悪化（+5 ポイント）したら自動で前版に戻す。1 回の更新は少数項目で、変更は /logs に残す。表現に関わる変更（変化の大きさ、人物の有無、トーン）や何版も改善しない不良は自動適用せず、ユーザーに聞く。**本ガイドライン（G-xx）は自動改善の対象外。**
- **R-03 ガイドラインの蓄積**（2026-10-16、原文「そういうのも、プロンプト生成のためのガイドライン、にいれていって」）: ユーザーの新しい判断は、その都度この文書に追記する。/logs でガイドラインの一覧と追加履歴を見られるようにする。
- **R-04 テスト画像も改善に使う**（2026-10-17、原文「テスト画像、３シーンあるよね。適宜切り替えながら、改善作業行って。」）: テスト画像も自動検査・不良集計・ルール改善の対象にする。test:trueを検査ログに保持し、本番の最新画像・撮影履歴・会場サマリーには混ぜない。3シーンを適宜切り替えて、不良の修正と同素材での再確認を行う。
- **R-05 次回ライブから1秒保存**（2026-10-17、原文「そうして。じゃあ１秒ごとにしよう。次にライブカメラでの稼働させるときからそれにして。」）: 次のライブカメラ稼働から、生成とは独立して1秒間隔で静止画を保存する。生成間隔は変更しない。テスト再生・hold中には動かさず、送信は同時1件、遅れをため込まない。生成の元画像と記録専用画像は別名で保存し、撮影時刻と保存時刻を分けて残す。
- **R-06 速度改善は実測で報告**（2026-10-17、原文「生成スピードが優位に伸びる改良を加えた場合は、ちゃんと報告してね」）: 明確な速度改善を入れた場合は、変更内容と同条件の改善前後の所要時間を報告する。画像生成本体・認識・検査・再生成を区別し、未測定の高速化を断定しない。


## 追加履歴
- 2026-10-16: 初版（G-01〜G-10、R-01〜R-03）。
- 2026-10-16: G-11・G-12 を追加、G-03 に補足（直近人物を出す場合も extras は無効）。
- 2026-10-16: G-13（髪型・髪の長さ・髪の色は変えない）を追加。
- 2026-10-16: 候補 C-01・C-02 を採用し G-14（持ち物を維持）・G-15（見えていない顔を新しく描かない）に昇格。
- 2026-10-17: G-16（画面・表示物に新しい文字・数字・時計・UI を描かない）を追加、G-07 に補足（遮蔽時は遮蔽物と構図を維持）。
- 2026-10-17: G-07 補足 2（遮蔽物の奥の物を手前に出さない・輪郭をくっきりさせない）を追加。
- 2026-10-17: G-07 補足 3（遮蔽時は遮蔽物を最前面と明示する文を画像プロンプトの先頭に置く）を追加。
- 2026-10-17: G-17（光のアーティファクトを描かない、無人時の光の変化は明るさと色温度だけ）を追加。
- 2026-10-17: G-17 を修正（否定語がアーティファクトを描かせたため、肯定表現に置換）。

---

## 候補（未確定）
固定ルールではない。ユーザーの確認が取れたら G-xx に昇格する。

（現在なし。C-01 は G-14、C-02 は G-15 に昇格済み）

## G-18 TSC-001: 動きは維持し、顔・髪の参照を実生成へ渡す。照明・持ち物・人数を固定する
- 日付: 2026-10-17
- 原文: 「動きは維持し、顔・髪の参照画像を実際の生成に使う。照明の明るさ・色味・ホワイトバランスを変える指示は取り除く。持ち物と人物数を維持し、表示文を生成画像と一致させて、同じ素材で再テストして。」
- 反映先: 現在人物の参照は履歴に依存せず image2/image3 に添付。Tone は動きの強さだけに適用。G-08/G-17 の照明変更許容より本指示を優先し、無人時は光も変えない。持ち物と元の人数を維持。生成画像を認識して表示文を作り、計画文と分けて保存する。
- エンジン用の文: `Keep the exact input exposure, brightness, lighting colour, white balance, shadows and screen contents throughout the edit. Keep the same visible people, identity and held or worn items; change only their requested posture and movement.`

## G-19 同一人物を同じ生成画像の中で複製しない
- 日付: 2026-10-17
- 原文: 「同じ人が同じシーンに複数人いる、とかも絶対おきないようにしてね」
- 元の人数だけでなく個々の人物との対応を一対一で維持する。同一人物の分身・移動前の身体の残存・参照画像からの人物追加を禁止する。表示前に人物対応を検査し、複製・人数不一致・判定不能なら採用しない。1回だけ修正再生成し、再び不合格ならその撮影は失敗として表示しない。検査自体の見逃しはあり得るため、指示文だけで完全保証した扱いにはしない。

## R-07 過適合を避け、独立した素材と保留評価を確保する
- 日付: 2026-10-18
- 原文（ユーザー、親セッション経由）: 「オーバーフィッティングを避ける、3シーンで足りなければ使える素材を適宜増やす」
- 意味: 既存のTSC-001/002/003は開発用とし、条件が足りなければ保存済みの利用可能な元画像から別の場面を追加する。同じ写真、近接フレーム、同じ場面のコマ違いは同一グループとして扱い、独立した検証件数を水増ししない。既存38枚は3グループ内の補助回帰素材である。
- 運用: 生成結果を見る前に素材の選定基準と開発・保留の分割を固定する。保留評価で発見した欠陥を修正へ使った場合、そのグループ全体を開発側へ移し、最終評価には新しい未使用グループを補充する。未使用と確認できない素材は履歴不明と明記する。
- 評価: 元画像・参照画像、モデル、コード、ルールブック、seed、指示、生成設定、評価器の版をそろえて比較する。品質項目別に合格・不合格・不明・未検査と分母を示し、拒否や再生成を含めた所要時間を記録する。版番号の更新だけを改善の根拠とせず、30撮影に達するためだけの生成は行わない。
- 本項は検証運用の固定方針であり、既存Gルールや生成表現の制約を緩めない。素材不足・条件不足はそのまま記録する。

## R-08 指示文の安定条件と失敗例を蓄積する
- 日付: 2026-10-18
- 原文: 「エラーが起きにくい指示文群をつくっていくのはどう？ずっとやってると、知見たまってくるでしょ？この指示なら安定する、とか」
- 指示文だけでなく適用する動作・元画像の条件・モデルと生成設定・実測時間・失敗例を対応づけて保存する。単発の成功を安定と扱わず、別素材・別seedで確認する。人物数、持ち物、顔髪、動作、表示文を個別に評価し、判定不能を合格に含めない。既存の固定制約を緩めない。
- 人物画像や具体的な観察文を含む実験台帳は非公開のデータ領域に置き、公開リポジトリには個人情報を含めない方針と参照先のみを保存する。

## R-09 Turboへの切り替え判断と継続改善
- 日付: 2026-10-18
- 原文: 「TURBOの検証、どれくらいでおわる？現時点ですくなくとも２５１１よりよさそうなら、切り替えたいんだけど」
- 2511との速度・品質比較を根拠に切り替えを判断する。完全な不良解消まで判断を先送りせず、確認済みの利点と残る不良を分けて報告する。採用時は2511へ戻せる設定を残す。切り替え後も手の増殖・人物重複・動作未達の改善と比較を続ける。
- 本項は品質合格の宣言ではなく、G-18/G-19などの固定制約を緩めるものではない。カメラや停止中のタイマーを再開する指示も含まない。
- 追加原文: 「なんでTURBOは対応できないの？無駄に複数共存させないで。」人数制限などテスト用接続コードの制限をモデルの能力制限と混同しない。通常のローカル生成はTurboへ統一し、無人・多人数・入力経路などの条件で2511へ自動振り分けしない。2511の重みや過去成果の削除は指示されていないため、切り替えのために削除しない。

## G-20 椅子の移動を禁止しない
- 日付: 2026-10-18
- 原文: 「椅子は、動くことはあり得るよ」
- 椅子を一律に固定背景として扱わない。場面や時間距離に自然な移動・回転を許す。元の位置と異なることだけで不良と判定したり、元位置へ強制復元したりしない。移動と消失・別物への置換を区別し、画面外へ移動した可能性もシナリオと画像の根拠から評価する。動きを維持する既存方針を守る。

## R-10 TDからブラウザへの移植で既存操作と入力を維持する
- 日付: 2026-10-18（ノート側担当経由のユーザー指示）
- 原文: 「基本同じレイアウトにして？TDとブラウザ版」「それをベースに各種改修」「前できてたことできなくなるの絶対やめて」
- TDの配置と操作の対応を基準にする。既存の生成指示入力、Continuous/One shot、設定保存、手動Generate、タイマー、Scenario、出力割当を移植のために削除・無効化しない。画像から作った説明文と、ユーザーが編集する生成指示は別であることを明示する。入力値や既存データを壊さず、操作の変更は回帰確認する。
- GUIの修正でタイマーやライブカメラを無断開始しない。手動Generateの明示操作による1回の生成と、自動稼働の開始を区別する。

## G-21 画像下と出力字幕は生成指示を表示する
- 日付: 2026-10-18（ノート側担当経由のユーザー明示修正）
- 原文: 「出力画面の字幕に何で説明文？」「はやく指示にいれかえろ」
- A/B/C画像下と出力字幕は、その画像を生成した指示文の表示向け文を使う。生成後の画像認識から作った説明文へ差し替えない。NOWは元画像の認識文のままでよい。G-18の字幕に関する従来解釈より本指示を優先する。
- 生成指示の表示は、生成結果がその指示に成功したという品質判定とは別である。未実現の動作を成功扱いしない。
- 既存画像の字幕は、撮影ID・シーン・画像URLが一致する保存指示から表示時に復元する。現在の入力設定や別画像の指示から推測せず、過去アーカイブの原文も書き換えない。指示が確認できなければ不明と表示し、画像説明で代用しない。

## R-11 生成枚数とブラウザ出力数を分け、手持ち画像を割り当てる
- 日付: 2026-10-18（ノート側担当経由のユーザー指示）
- 生成は3枚のまま、ブラウザの出力先を10個などへ増やせるようにする。出力先を増やすためだけの追加生成は行わず、サーバー負荷を実測する。従来のTD4出力と操作を維持する。
- 手持ちの記録画像・生成履歴・PCから読み込む画像を素材一覧から選び、各出力へ割り当てられるようにする。画像の固定割当と、自動で追従する出力条件を分ける。
- 実記録、生成画像、読み込み画像の出自を混同しない。時間が経過しても生成画像を実際の過去映像と呼ばず、元撮影時刻・生成対象時刻・生成時刻を保持する。不明な時刻や時間基準は推測しない。
- テスト後はシナリオを停止し、元の生成指示・表示タイミング・手動操作可能な状態へ戻す。ライブカメラやタイマーは無断で起動しない。

## R-12 TDとの同期を操作・シナリオの必須条件にしない
- 日付: 2026-10-18（ノート側担当経由のユーザー明示指示）
- 原文: 「脱TDしたほうがいいなら、やって。同期とるのがたいへんなら」
- 操作設定、シナリオ時計、生成の受理、出力割当をメインサーバーで管理し、ノートは入力画像の供給を担当する。既存の指示、One shot、時間距離、CONE、表示方式、CSVと画像素材、出力割当を維持する。
- 単体テストを実稼働確認の代わりにしない。TDを必要としない入力・実生成・出力切替・停止復帰を通して確認してから移行完了とする。

## G-22 生成後の背景貼り戻し合成を無効にする
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- 原文: 「けどさっきみたいなエラーが起きるなら、なしでいいとおもう」
- 人物マスクの外側へ元写真を貼り戻す処理が、生成原画で消えた袖などの断片を復活させたため、この背景合成を通常のTurbo生成では行わない。生成画像を元の画角へ復元した結果を、既存の人物検査・保存・表示へ渡す。
- 元の画角への復元、人物安全検査、ユーザーが指定した画像素材を使うシナリオ合成は維持する。椅子など可動物の位置が元と異なるだけで異常と扱わず、元の物の維持と明白な形状不良の修復を区別する。

## R-13 出力ごとにフェード方式を選び、元のTD方式を維持する
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- 原文: 「もとのフェードを実装しろよ」「フェードの種類は選択できるようにして」「出力画面ごとに選択できるようにして」
- 元のTD方式、クロスフェード、なしを出力ごとに選択・保存する。既存の無効設定は維持し、有効だった旧設定の既定は元のTD方式とする。
- 元のTD方式は画像間のクロスフェードではない。必要な生成画像が揃ったバッチごとに一度だけ黒を挟んで再表示し、初回はフェードイン、非表示操作は即時に黒とする。Each／Allの画像公開条件は変更しない。
- 固定シーンURLの方式は画面の並べ替えに追従させず独立に保存する。生成やカメラを開始する操作とは分ける。
- フェード時間を出力ごとに設定・保存できるようにする。既定は片道／クロスフェード800ms、黒の保持120ms。固定画像の割り当て変更でも元のTD方式の黒フェードを行い、同じ画像の定期取得だけでは繰り返さない。

## R-14 選択画像の割り当てを即時保存する
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- Mappingの「Assign selected image」は、選択した出力へ即時保存・反映する。他の出力や表示設定の未保存編集は巻き込まず、そのまま残してApplyで保存する。保存競合や応答不明時に成功と表示しない。
- 出力設定を再利用できるプリセットとして保存・読込できるようにする。読込後は内容を確認してApplyで反映する。画像本体をプリセットへ含めず、このサーバーの素材IDへの参照を保存する。

## R-15 顔ぼかしは出力ごとの表示設定にする
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- 顔の近景で生成の粗が目立つ場合に、出力ごとに顔ぼかしの有無と強さを選べるようにする。SOURCE・生成・固定割当の表示に共通して適用し、保存原画は変更しない。
- 追加AIを使わずCPUで検出した顔領域のみをぼかす。検出できない場合はその状態を明示し、画像全体を代わりにぼかさない。検出漏れがないことや匿名化を保証する機能とは扱わない。

## R-16 シナリオから名前付き出力の割り当てを操作する
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- シナリオの時刻イベントでscreen-Nの素材・表示・フェード・顔ぼかしを操作できるようにする。手書きしやすいCSV操作を用意し、既存の4画面routingと生成指示を維持する。
- Previewでも実表示を切り替えるが、新しい出力mappingの保存設定は変更しない。Stopで一時表示を解除する。LiveではStopで開始時のmappingへ戻し、実行中に手動変更された設定を古い設定で上書きしない。

## R-17 TIME HISTORYは上から下へ時間が進む表示を既定にする
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- 原文: 「上から下に進むほうがいい」
- 古い時刻を上、新しい時刻を下へ配置し、同じ時刻を同じ高さで比較できるようにする。元の横方向の共通時間軸と生成単位表示も選べるように残す。履歴の時刻基準、SOURCEと生成画像の対応線、ページ送りを維持する。

## G-23 追加人物の参照を元人物の本人確認用参照と分ける
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- シーンごとのContinuous／One shotに別人物の参照画像を指定し、SOURCEの人物を残して一緒に登場させられるようにする。画像を矩形で貼る素材合成とは分ける。
- 元人物の顔・髪の参照を捨てず、追加参照で別のシーンや元映像の観察履歴を汚さない。One shotの画像指定はテキスト同様に生成受理時だけ消費し、Continuousは残す。
- 人物IDや画像SHAが異なるだけで別人と認定しない。同一人物の重複や対応不明は不合格・不明として扱う。任意の人数制限や参照の切り捨てを加えず、実モデルの入力枠と観察の完全性を明示して検証する。

## G-24 無人の場面では、物も人も「毎回」は動かさない
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- 原文:「これでいいけど、別にいつも椅子などを変化させなくてもいい。人も、だせるときはかならず出す、じゃなくていい。出したいときは、追加指示するから。その映像の近い過去で、部屋に活動があるのであれば、たまに動かしてもいい。ずっとだれもいないのに、物が動いてたら変でしょ」
- 無人のフレームで可動物の小さな変化を書くのは、直近（既定 3 分以内）に有人の撮影があった場合だけ、確率（既定 0.3）で「たまに」。長く無人が続くときは物を動かさない。
- 直近 10 分以内の人物を後ろ姿で出すのも「出せるときは必ず」ではなく確率で（G-25）。追加指示（Continuous / One shot / シナリオの prompt）で人物の登場を明示したときは確率に関係なく出す。
- 変化も人物も書かない場面は「変わらない」文で生成せず、その場面を skip する（「奇形になるくらいなら反映しなくていい」）。

## G-25 「誰もいないシーンに人を出したい強さ」をパラメータにする
- 日付: 2026-10-19（ノート側担当経由のユーザー指示）
- 原文:「誰もいないシーンに人を出したい強さ、をパラメータ化して」
- 設定 emptyRoomPersonChance（0〜1、既定 0.3）。無人フレームで直近 10 分以内の人物がいるとき、この確率でその人物を後ろ姿で控えめに出す。乱数は captureId と場面（A/B/C）から決まる再現可能な値、判定は場面ごと。直近人物がいなければ出さない（G-01）。
- Control 画面の WORLD PARAMETER に Presence・Tone と同形のスライダー「Empty-room person」、シナリオ CSV に action empty_person（例: `0,empty_person,,0.5`。preview では skip、Stop/end で復帰は他の settings action と同じ）。
- skip した場面の表示（2026-10-19 ユーザー決定、原文「それでいい 進めて」= 推奨案「前回の画像を残す」を採用）: ブラウザ出力（/display/、/control/screen/、/control/output/）とパネルは前回の画像と字幕をそのまま表示し続け、黒フェードも起こさない。NOW の画面は通常どおり更新する。archive には skipped:true と理由（no_recent_activity / no_movable_object など）を記録する。
- 追加指示の優先（2026-10-19 ユーザー回答、原文「まあ追加指示にあるなら、それ優先でいいよ」）: Continuous を含む追加指示に人物の言及があれば、emptyRoomPersonChance の確率に関係なく直近人物を描く（operator_mention）。普段の有人用の指示が入ったままでも同じ扱いになるので、無人時に確率だけで判定したいときは追加指示から人物の言及を外す。


## G-26 過去のシーンは「本当に過去」に。整合性のある、あり得た過去・未来をベストエフォートで
- 日付: 2026-10-20（コーディネーター経由のユーザー指示、16:2x 以降）
- 原文:「過去のPROMPTが、全然過去ではない」
- 原文:「たとえば、何かを食べている場合、それが未開封になってるとか、紙袋にはいってるとか、ならわかる」
- 原文:「ただ、常に未開封だと、変。すでに10分以上食事しているときに、その３０秒前が常に未開封なシーン、だと不自然。」
- 原文:「整合性のある、あり得た過去・未来を生成するのは、だいぶハイコンテクスト。完全にはできないとおもうけど、ベストエフォートで実装したい」
- 内容: 過去のシーン（距離が負、通常 C）は撮影フレームを「結果（END）」とし、その少し前にあり得た状態を描く。表示文は過去形（「30秒前、…ていた」）で「今では／現在／今は」を使わない。新しい無関係な動作を足さない。
- 履歴との整合: サーバーが履歴から STATE LEDGER（状態ごとの初出・最終・継続時間）を作って計画に渡す。現在の状態・活動が |距離| より前から続いていれば、過去シーンは同じ活動の少し前の瞬間（一口前、カップが少し低い、手の位置が少し違う）。状態が新しい（約 |距離|×2 以内に始まった）ときだけ直前の変化を戻す（未開封、紙袋の中、カップは机の上、袋は閉じている）。履歴が無い・曖昧なときは最小の整合的な差（同じ状態の少し前）にし、大胆な巻き戻しはしない。未来のシーン（A/B）も続いている活動を続ける（やり直させない）。
- 無人の過去シーン: 物の変化は逆向き（物はまだ少し別の位置・角度にあり、その後写真の位置になった）。
- 反映先: services/promptBuilder.ts（buildPastSceneContract、PAST_SCENE_USER_WORDS）、server/generation/vlmClient.ts（PAST_SCENE_JSON_RULE、PAST_TRANSLATION_RULE、過去シーンの文の整形）、server/generation/pastScene.ts（整形・画像指示の過去の行・STATE LEDGER）、server/generation/orchestrator.ts（画像指示の先頭の行と「Main difference from the photo (this is the EARLIER moment)」）、server/generation/scenarioGuard.ts（無人の逆向きの変化）。
- エンジン用の文: "PAST-SCENE CONTRACT … this frame is the END state … show the room as it plausibly WAS {span} earlier …" / 画像: "This image is the moment {span} BEFORE this photo; the photo shows what happened next. Render that earlier moment: undo the most recent small action rather than adding a new one."

## G-27 CSVで動かしたら、そのCSVの複製を必ずログに残し、HISTORYでどの範囲がどのCSVかを示す
- 日付: 2026-10-20（コーディネーター経由のユーザー指示、SCN-SIMPLE-001 のライブ試験 16:36–16:40 のあと）
- 原文:「CSVで動かした場合、その複製をつねにとってログに保存して。CSV自体に修正が入ることがあるので。で、HISTORY画面に、どこからどこまでがどのCSVでうごかしたか、がわかるようにして」
- 関連原文:「CSVで全部制御」（CSVの mode=timer/chain と interval_sec が、再生中の自動キャプチャをそのまま動かす）
- ライブ再生（scenario.play）ごとに、読み込んだ時点の CSV 本文をそのまま logs/scenario-runs/<開始ISO>_<scenarioId>_<runId>.csv に複製し、同名 .json（runId, scenarioId, file, sha256, startedAt, endedAt, endReason=end|stop|error, cuesApplied, settingsCues, outputsChanged, captureIds, restored）と logs/scenario-runs.jsonl に開始行・終了行を残す。ライブラリの CSV が後で直されても複製は変えない。
- 再生中に始まった生成は capture-events の行に scenarioRun {runId, scenarioId, csvSha} を持つ。
- TIME HISTORY は時間軸に沿って「SCN-SIMPLE-001 16:36:26–16:40:26」の帯を出し、クリックで複製 CSV と .json の内容を表示する。同じ scenario id で sha256 が違う回は「(修正版)」。
- 終了（end 行）は Stop と同じ復元（出力割り当て・設定・生成の一時停止は開始前の値）をし、直前に読み込んでいたシナリオ（既定 SCN-001.csv）を読み直して待機状態に戻る。

## G-28 OUTPUT の文章に「参照画像の人」と書かない。参照画像の人物の見た目を文章にする
- 日付: 2026-11-06（17:0x）
- 原文:「OUTPUTのDescriptionに「参照画像の人」とは絶対載せないで。黒い服を着た女性とか参照画像の内容を文章にして」
- 原文:「参照画像のDescriptionの件はプロンプトガイドラインにはんえいさせておいて」
- 意味: 画面に出る文章（字幕・場面の説明）に「参照画像の人／人物／女性」「参照写真の…」などの語を出さない。オペレーターの指示やシナリオの prompt 行にその語があれば、その場面の参照画像に写っている人物の見た目（服・髪など）を日本語の文にして置き換える。例:「参照画像の人に後ろからのぞき込まれる」→「長い茶色の髪で黒いシャツを着た人に後ろからのぞき込まれる」。
- 置き換えは計画の前に行うので、字幕だけでなく画像用の英語の動作文と計画にも、同じ見た目の説明が入る（英語: "a person with long brown hair wearing a black shirt"）。
- 参照画像の人物の読み取りに性別の欄は無いので、性別は推測で書かない（服と髪で書く）。服・髪が辞書で訳せないときはローカル AI で短く訳す。どれも使えないときは「もう一人の人物」（「参照画像」の語は決して出さない）。
- 反映先: server/generation/referencePersonText.ts（REFERENCE_WORD、referencePersonJa、referencePersonLabel）、server.ts（参照画像の人物を読み取った直後に sceneExtras を置き換える）、server/generation/sceneExtras.ts（clothesJa: dark grey → 濃いグレーの）。
- エンジン用の文: 置き換え後の日本語の指示から作る英語の動作文（例: "The person in the dark grey t-shirt is observed from behind by a person with long brown hair wearing a black shirt."）。

## G-29 「片手を振る」は、手を開いて手首を軸に左右に振ること
- 日付: 2026-11-06（16:3x）
- 原文:「片手を振るというのは、手をパーにして手首を軸に左右に振ることを指します」
- 意味: 手を振る指示（片手／右手／左手を（左右に）振る）は、手を開いて手のひらを前に向け、肩の横で手首を軸に左右に振る動作として描く。
- 反映先: server/generation/sceneExtras.ts（ACTION_DICT と WAVE_EN）。
- エンジン用の文: "waves one hand: the hand is raised beside the shoulder, fingers open and the palm facing forward, swinging left and right from the wrist"（右手・左手はそれぞれ "the right hand" / "the left hand"）。

## G-30 指示が無い場面は、History から人物が次にしたいことを予測して詳しく描く
- 日付: 2026-11-06（16:4x）
- 原文:「指示が入力されていないときは、Historyから登場人物が次にしたい行動を予測して詳細にプロンプトを記述して生成を行ってね。」
- 意味: オペレーターの指示・シナリオの prompt 行が無い未来の場面（A/B）で人が写っているとき、History（直近の観察）と今の人物・物から、人物の目的（何をしようとしているか）を推定し、その目的に向かう次の一歩を詳しく書く（誰が、どの手で、どの見えている物を、両手の最後の位置、姿勢、頭と視線の向き）。時間距離が長いほど目的に近づける。Tone の大きさに合わせる。オペレーターの指示があればそちらが優先。
- 守ること: 新しい人を足さない・二重にしない（G-01）、芝居がかった動きにしない、今写っていない物を使わない（History にしか出ない物は無くなっているかもしれない）、後ろ向きの人の顔・目・視線を書かない（G-02）。過去の場面（C）は G-26 のまま。
- 反映先: server/generation/historyIntent.ts（予測の依頼と検査）、server/generation/vlmClient.ts（applyHistoryIntents、動作の系統の使い回しから除外）、server.ts（intentScenes / predictHistoryIntents、Tone の書き直しなどから除外する intentAt、MAIN のノート「History から予測した目的: …」）。ローカルの Ollama で1回（課金なし）。
- エンジン用の文: 予測した2〜3文の動作（例: "The person in the blue shirt keeps the left hand on the keyboard and lifts the right hand to the touchpad; seated, head slightly lowered toward the screen."）。字幕は短い1文から作る。

## G-31 構図の検査で落とすのは拡大・縮小だけ。位置がずれただけなら落とさない
- 日付: 2026-11-06（16:58、却下画像を全部見たあと）
- 原文:「拡大されているやつ以外は変に見えなかったよ」
- 意味: 生成画像が元の写真より上下左右にずれただけ（6〜19%）なら変に見えないので却下しない。拡大・縮小（6%超）と回転（2°超）、人物の拡大（person_resized）は従来どおり却下する。
- 反映先: server/generation/combinedInspection.ts（FRAMING_LIMITS.shift 0.04 → 0.20）。構図の補正（framingRealign / frame-align.py --realign）は元の写真で隙間を埋めない（埋めると境目の線が出た、2026-11-06 16:25 の「謎の枠」）。
- 関連: ユーザーは却下された画像を自分で確認する（「却下された画像は逐一このチャットに送信して」）。
