#!/usr/bin/env python3
"""Export Claude Code session transcripts (Speculative Memory) to an Obsidian vault + zip.
Run: PYTHONUTF8=1 python scripts/export-chatlogs-obsidian.py
Streams JSONL line by line. Redacts secrets/emails. Does not touch server/git/settings.
"""
import json, re, os, sys, glob, shutil, zipfile, collections
from datetime import datetime, timezone, timedelta

PROJ = r"C:\Users\nmrei\.claude\projects"
SRC_MAIN = os.path.join(PROJ, "C--Users-nmrei-GitHub-speculative-memory-0905")
SRC_OTHER = os.path.join(PROJ, "C--Users-nmrei-claude-code")
OUT_BASE = r"C:\Users\nmrei\GitHub\speculative-memory_data\experiments\obsidian-export"
OUT = os.path.join(OUT_BASE, "SpeculativeMemory")
ZIP = os.path.join(OUT_BASE, "SpeculativeMemory-chatlogs-2026-11-20.zip")
JST = timezone(timedelta(hours=9))
PART_LIMIT = 250_000

REL_KW = ["Speculative Memory", "speculative-memory", "ComfyUI", "Ollama", "TSC-", "シナリオ", "生成", "NOW", "Tone", "Presence"]

TOPICS = collections.OrderedDict([
    ("生成パイプライン", ["プロンプト", "prompt", "tone", "presence", "検査", "inspection", "orchestrator", "comfyui", "ollama", "vlm", "生成", "generate", "scenarioguard", "editprompt", "fidelity", "peopleintegrity"]),
    ("画面UI", ["main", "mapping", "history", "出力画面", "ui", "画面", "フォント", "レイアウト", "screen-", "ボタン", "表示", "description", "ロゴ", "css", "html"]),
    ("シナリオCSV", ["シナリオ", "scenario", "csv", "operator-scenario", "scenario_engine", "directions"]),
    ("入力", ["カメラ", "camera", "スマホ", "phone", "テスト再生", "mjpeg", "入力", "録画", "動画", "capture", "webcam", "rtsp", "frame"]),
    ("運用・再起動・ログ", ["再起動", "restart", "ログ", "log", "autostart", "launch", "起動", "safe-restart", "監視", "落ち", "crash", "ポート", "port"]),
    ("公開・外部投稿・ゲート", ["公開", "外部投稿", "ゲート", "gate", "publish", "外部", "remote", "td", "touchdesigner", "notify", "ロック", "lock", "submission"]),
    ("引き継ぎ・マニュアル", ["引き継ぎ", "handover", "マニュアル", "manual", "docs", "ドキュメント", "guideline", "ガイド", "readme", "rulebook"]),
    ("課金・Gemini", ["課金", "gemini", "cost", "コスト", "料金", "billing", "api key", "apiキー", "円", "$", "paid", "有料"]),
    ("画像の品質問題", ["崩れ", "向き", "構図", "品質", "back-view", "後ろ向き", "顔", "手", "指", "破綻", "artifact", "不自然", "ぼけ", "解像度", "人数", "count"]),
    ("データ・git・コミット", ["git", "コミット", "commit", "push", "branch", "ブランチ", "data", "データ", "captures", "gitignore", "merge", "pr "]),
])
TOPIC_TAG = lambda t: t.replace("・", "-").replace(" ", "-")

# ---------- redaction ----------
EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
REDACT = [
    re.compile(r"(?i)\b(?:[\w\-]*token|[\w\-]*secret|[\w\-]*api[_-]?key|password|passwd|pwd|cookie|authorization)\b\s*[=:]\s*[\"']?[^\s\"'&,;]{3,}"),
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._\-~+/=]{8,}"),
    re.compile(r"\bsk-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"\bAIza[0-9A-Za-z_\-]{20,}"),
    re.compile(r"\b[0-9a-fA-F]{32,}\b"),
    re.compile(r"\bPUBLIC_[A-Z0-9_]+\s*[=:]\s*[^\s\"']+"),
    re.compile(r"(?i)(?:set-)?cookie:\s*[^\n]+"),
    re.compile(r"\b(?:ghp|gho|ghs|xox[abp])[-_][A-Za-z0-9\-_]{10,}"),
    re.compile(r"(?i)\b(?:token|key|secret)=[^\s&\"']+"),
]


def redact(s):
    for p in REDACT:
        s = p.sub("[秘匿]", s)
    return EMAIL.sub("[秘匿]", s)


# ---------- text cleaning ----------
RE_SYS = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)
RE_LOCAL = re.compile(r"<(local-command-stdout|local-command-stderr|local-command-caveat|command-message|command-args)>.*?</\1>", re.S)
RE_PASTE = re.compile(r"</?pasted_content[^>]*>")
RE_CMDNAME = re.compile(r"<command-name>(.*?)</command-name>", re.S)
RE_AGENT = re.compile(r"(Another Claude session sent a message|<task-notification>)", re.S)


def clean_text(t):
    t = RE_SYS.sub("", t)
    t = RE_LOCAL.sub("", t)
    t = RE_CMDNAME.sub(lambda m: "/" + m.group(1).strip().lstrip("/"), t)
    t = RE_PASTE.sub("", t)
    t = t.strip()
    return t


def collapse_agent(t):
    m = RE_AGENT.search(t)
    if not m:
        return t
    body = t[m.start():]
    body = re.sub(r"<[^>]+>", " ", body)
    body = re.sub(r"\s+", " ", body).strip()
    if len(body) > 400:
        body = body[:400]
    return body + "…（要約: エージェント報告）"


def extract(d):
    """Return (role, text) or None."""
    t = d.get("type")
    if t not in ("user", "assistant") or d.get("isSidechain") or d.get("isMeta"):
        return None
    msg = d.get("message") or {}
    c = msg.get("content")
    parts = []
    if isinstance(c, str):
        parts.append(c)
    elif isinstance(c, list):
        for b in c:
            if not isinstance(b, dict):
                continue
            bt = b.get("type")
            if bt == "text":
                parts.append(b.get("text", ""))
            elif bt == "image":
                parts.append("[画像]")
            # tool_use / tool_result / thinking skipped
    else:
        return None
    text = "\n\n".join(p for p in parts if p)
    text = clean_text(text)
    if not text:
        return None
    if t == "user":
        if RE_AGENT.search(text):
            text = collapse_agent(text)
            agent = True
        else:
            agent = False
    else:
        agent = False
    if text.strip() in ("[画像]",) and t == "assistant":
        return None
    return t, redact(text), agent


def fmt_ts(ts):
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(JST)
        return dt
    except Exception:
        return None


def parse_session(path):
    msgs = []
    sid = os.path.basename(path)[:-6]
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if '"type":"user"' not in line and '"type":"assistant"' not in line:
                continue
            try:
                d = json.loads(line)
            except Exception:
                continue
            r = extract(d)
            if not r:
                continue
            dt = fmt_ts(d.get("timestamp", ""))
            if dt is None:
                continue
            role, text, agent = r
            # merge consecutive same-role assistant records
            if msgs and role == "assistant" and msgs[-1]["role"] == "assistant" and not agent:
                if text != msgs[-1]["text"]:
                    msgs[-1]["text"] += "\n\n" + text
                continue
            msgs.append({"role": role, "dt": dt, "text": text, "agent": agent})
    return sid, msgs


def relevant(msgs):
    blob = "\n".join(m["text"] for m in msgs)
    low = blob
    hits = sum(low.count(k) for k in REL_KW)
    return hits >= 8 and any(k in blob for k in ("Speculative Memory", "speculative-memory", "ComfyUI", "TSC-"))


def safe_name(s):
    s = re.sub(r'[\\/:*?"<>|#^\[\]\r\n\t]', " ", s)
    s = re.sub(r"\s+", " ", s).strip(" .")
    return s


def title_of(msgs):
    for m in msgs:
        if m["role"] == "user" and not m["agent"] and not m["text"].startswith("/"):
            t = m["text"]
            t = re.sub(r"\[画像\]", "", t)
            t = safe_name(t.split("\n")[0] if t.strip().split("\n")[0].strip() else t)
            if t:
                return t[:40].strip()
    for m in msgs:
        if m["role"] == "user":
            t = safe_name(m["text"])[:40]
            if t:
                return t
    return "無題"


def first_user_line(msgs, n=80):
    for m in msgs:
        if m["role"] == "user" and not m["agent"]:
            t = re.sub(r"\s+", " ", m["text"]).strip()
            return t[:n]
    return ""


def classify(msgs):
    scores = {}
    texts = [m["text"].lower() for m in msgs]
    user_blob = "\n".join(t for m, t in zip(msgs, texts) if m["role"] == "user")
    all_blob = "\n".join(texts)
    for tp, kws in TOPICS.items():
        s = 0
        for k in kws:
            k = k.lower()
            s += 3 * user_blob.count(k) + all_blob.count(k)
        scores[tp] = s
    top = max(scores.values()) if scores else 0
    if top == 0:
        return ["運用・再起動・ログ"], scores
    thr = max(12, 0.3 * top)
    tags = [tp for tp, s in scores.items() if s >= thr]
    if not tags:
        tags = [max(scores, key=scores.get)]
    return tags, scores


def msg_block(m):
    who = "**ユーザー**" if m["role"] == "user" else "**Claude**"
    return f"{who} ({m['dt'].strftime('%H:%M')})\n\n{m['text']}\n\n---\n\n"


def split_parts(msgs):
    total = sum(len(m["text"]) * 1 for m in msgs)  # chars approx; use bytes below
    sizes = [len(m["text"].encode("utf-8")) + 40 for m in msgs]
    if sum(sizes) <= PART_LIMIT:
        return [msgs]
    parts, cur, cs = [], [], 0
    prev_day = None
    for m, sz in zip(msgs, sizes):
        day = m["dt"].date()
        if cur and cs + sz > PART_LIMIT and (day != prev_day or cs > PART_LIMIT * 1.6 or cs + sz > PART_LIMIT * 2):
            parts.append(cur); cur, cs = [], 0
        cur.append(m); cs += sz; prev_day = day
    if cur:
        parts.append(cur)
    return parts


def main():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(os.path.join(OUT, "logs"))
    os.makedirs(os.path.join(OUT, "topics"))

    files = [(p, "main") for p in sorted(glob.glob(os.path.join(SRC_MAIN, "*.jsonl")))]
    files += [(p, "other") for p in sorted(glob.glob(os.path.join(SRC_OTHER, "*.jsonl")))]
    notes = []  # dicts
    skipped = []
    used_names = set()
    for path, kind in files:
        sid, msgs = parse_session(path)
        if not msgs:
            skipped.append((sid[:8], "no conversation")); continue
        if kind == "other" and not relevant(msgs):
            skipped.append((sid[:8], "unrelated")); continue
        title = title_of(msgs)
        parts = split_parts(msgs)
        n = len(parts)
        for i, pm in enumerate(parts, 1):
            tags, _ = classify(pm)
            d0 = pm[0]["dt"].strftime("%Y-%m-%d")
            suffix = f" ({i}of{n})" if n > 1 else ""
            base = f"{d0} {title}{suffix}"
            if base in used_names:
                base = f"{d0} {title} [{sid[:8]}]{suffix}"
            used_names.add(base)
            fm = ["---", f"date: {d0}", f"session_id: {sid[:8]}", "machine: desktop",
                  f"messages: {len(pm)}"]
            if n > 1:
                fm.append(f"part: {i}/{n}")
            fm.append("topics:")
            fm += [f"  - {TOPIC_TAG(t)}" for t in tags]
            fm.append("tags:")
            fm += [f"  - {TOPIC_TAG(t)}" for t in tags]
            fm.append("---\n")
            body = f"# {title}{suffix}\n\n" + "".join(msg_block(m) for m in pm)
            with open(os.path.join(OUT, "logs", base + ".md"), "w", encoding="utf-8", newline="\n") as f:
                f.write("\n".join(fm) + "\n" + body)
            notes.append({"name": base, "date": d0, "start": pm[0]["dt"], "title": title + suffix,
                          "tags": tags, "count": len(pm), "summary": first_user_line(pm), "sid": sid[:8]})

    notes.sort(key=lambda x: x["start"])
    # topic notes
    per_topic = {}
    for tp in TOPICS:
        sel = [n for n in notes if tp in n["tags"]]
        per_topic[tp] = len(sel)
        lines = ["---", "tags:", f"  - {TOPIC_TAG(tp)}", "---", f"# {tp}\n", f"該当 {len(sel)} 件（自動分類・キーワード採点）。\n"]
        for n in sel:
            lines.append(f"- [[logs/{n['name']}|{n['date']} {n['title']}]] — {n['summary']}")
        with open(os.path.join(OUT, "topics", tp + ".md"), "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(lines) + "\n")
    # index
    rows = ["---", "tags:", "  - 索引", "---", "# 00 索引\n",
            f"全 {len(notes)} ノート。\n",
            "| 日付 | タイトル | トピック | 件数 | リンク |", "|---|---|---|---|---|"]
    for n in notes:
        tl = " ".join(f"[[topics/{t}|{t}]]" for t in n["tags"])
        ttl = n["title"].replace("|", " ")
        rows.append(f"| {n['date']} | {ttl} | {tl} | {n['count']} | [[logs/{n['name']}\\|開く]] |")
    with open(os.path.join(OUT, "00 索引.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(rows) + "\n")
    howto = """---
tags:
  - 使い方
---
# 00 使い方

Speculative Memory 制作中の Claude Code との会話ログ（デスクトップPC）を Obsidian 用に書き出したものです。

## 構成
- `00 索引.md` : 全セッションの一覧（日付順）
- `logs/` : 1セッション（長い場合は日別に分割「(1of3)」）= 1ノート。ファイル名は「日付 タイトル」
- `topics/` : トピック別の索引（生成パイプライン / 画面UI / シナリオCSV / 入力 / 運用・再起動・ログ / 公開・外部投稿・ゲート / 引き継ぎ・マニュアル / 課金・Gemini / 画像の品質問題 / データ・git・コミット）

## 注意
- 内容は自動抽出です。ツール実行・ツール結果・思考・システム通知は除外し、ユーザーとClaudeの発言のみを時刻（JST）付きで残しています。
- サブエージェントの報告は先頭400文字に要約しています。画像は「[画像]」と表記しています。
- トークン・キー・パスワード・Cookie・メールアドレス等は機械的に「[秘匿]」へ置換しています（取りこぼしの可能性はゼロではありません）。
- トピック分類はキーワード採点による自動判定で、1ノートが複数トピックに属します。
- フロントマターのタグはグラフビュー・タグ検索で使えます。
"""
    with open(os.path.join(OUT, "00 使い方.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(howto)

    # checks
    bad = collections.Counter(); total = 0; cnt = 0
    chk = [re.compile(r"(?i)token=\S"), re.compile(r"sk-[A-Za-z0-9]"), EMAIL, re.compile(r"AIza[0-9A-Za-z_\-]{10}")]
    for root, _, fs in os.walk(OUT):
        for fn in fs:
            p = os.path.join(root, fn); cnt += 1
            s = open(p, encoding="utf-8").read(); total += os.path.getsize(p)
            for i, c in enumerate(chk):
                if c.search(s):
                    bad[(i, fn)] += 1
    # zip
    if os.path.exists(ZIP):
        os.remove(ZIP)
    with zipfile.ZipFile(ZIP, "w", zipfile.ZIP_DEFLATED) as z:
        for root, _, fs in os.walk(OUT):
            for fn in fs:
                p = os.path.join(root, fn)
                z.write(p, os.path.join("SpeculativeMemory", os.path.relpath(p, OUT)))
    print("session notes:", len(notes), "files total:", cnt, "bytes:", total)
    print("per topic:", per_topic)
    print("zip:", ZIP, os.path.getsize(ZIP))
    print("skipped:", skipped)
    print("check failures:", dict(bad))


if __name__ == "__main__":
    main()
