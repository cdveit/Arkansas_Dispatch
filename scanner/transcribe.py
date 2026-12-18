#!/usr/bin/env python3
"""Transcribe recorded radio calls and add them to a daily archive.

Each call is one audio file, the way trunk-recorder saves them: one file per transmission,
usually with a JSON file of the same name holding the talkgroup, start time and frequency.

    python scanner/transcribe.py --input ~/trunk-recorder/audio --system awinbcsim

New calls are appended to data/scanner/<system>/<YYYY>/<YYYY-MM-DD>.jsonl (one call per line).
Calls already in the archive are skipped, so the same folder can be run again safely.
A readable log, data/scanner/<system>/logs/<YYYY-MM-DD>.md, and data/scanner/index.json are
rebuilt for every day that changed.

Days and times use Arkansas time (America/Chicago).
"""

import argparse
import csv
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

TZ = ZoneInfo("America/Chicago")
HERE = Path(__file__).resolve().parent
REPO = HERE.parent
AUDIO_EXT = {".wav", ".m4a", ".mp3", ".aac", ".ogg", ".opus", ".flac"}
# trunk-recorder names files <talkgroup>-<unix start>_<frequency>[.<call number>].<ext>
NAME_RE = re.compile(r"^(?P<tg>\d+)-(?P<start>\d{9,11})_(?P<freq>\d+(?:\.\d+)?)")
# Whisper tends to "hear" these in static or a squelch tail.
NOISE_PHRASES = {"", "you", "thank you", "thank you.", "thanks for watching", "thanks for watching!", "bye", "."}


def load_talkgroups(path):
    tgs = {}
    if path and Path(path).exists():
        with open(path, newline="") as f:
            for row in csv.DictReader(f):
                try:
                    tgs[int(row["decimal"])] = row
                except (KeyError, ValueError):
                    continue
    return tgs


def load_hints(path):
    if not path or not Path(path).exists():
        return None
    words = [ln.strip() for ln in Path(path).read_text().splitlines()]
    words = [w for w in words if w and not w.startswith("#")]
    # Written as a run of radio traffic so the model treats it as context, not as something said.
    return "Police and fire dispatch, Northwest Arkansas. " + ", ".join(words) + "."


def read_meta(audio):
    """Talkgroup, start time and other details for one call file."""
    meta = {}
    side = audio.with_suffix(".json")
    if side.exists():
        try:
            meta = json.loads(side.read_text())
        except (OSError, ValueError):
            meta = {}
    m = NAME_RE.match(audio.stem)
    tg = meta.get("talkgroup") or (int(m["tg"]) if m else None)
    start = meta.get("start_time") or (int(m["start"]) if m else None)
    freq = meta.get("freq") or (float(m["freq"]) if m else None)
    if start is None:
        start = int(audio.stat().st_mtime)
    units = sorted({s.get("src") for s in meta.get("srcList", []) if isinstance(s, dict) and s.get("src") not in (None, -1, 0)})
    return {
        "tg": int(tg) if tg is not None else None,
        "start": int(start),
        "freq_hz": float(freq) if freq else None,
        "length": meta.get("call_length"),
        "encrypted": bool(meta.get("encrypted")),
        "emergency": bool(meta.get("emergency")),
        "tg_tag": meta.get("talkgroup_tag"),
        "tg_desc": meta.get("talkgroup_description"),
        "units": units,
    }


def decode(path):
    """Audio as 16 kHz mono floats, decoded with ffmpeg (handles wav, m4a, mp3...)."""
    import numpy as np
    raw = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0


def day_path(out, system, day):
    return out / system / day[:4] / f"{day}.jsonl"


def load_day(out, system, day):
    p = day_path(out, system, day)
    calls = []
    if p.exists():
        for ln in p.read_text().splitlines():
            if ln.strip():
                calls.append(json.loads(ln))
    return calls


def write_day(out, system, day, calls):
    calls.sort(key=lambda c: (c["start"], c["tg"] or 0))
    p = day_path(out, system, day)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text("".join(json.dumps(c, ensure_ascii=False) + "\n" for c in calls))
    tmp.replace(p)
    write_log(out, system, day, calls)


def write_log(out, system, day, calls):
    lines = [f"# {system} radio log, {day}", "",
             "Machine transcripts of police, fire and EMS radio. Expect wrong words, especially names,",
             "numbers and addresses. Lines marked (?) were low confidence.", "",
             "| Time | Channel | Sec | Transcript |", "| --- | --- | --- | --- |"]
    for c in calls:
        text = c.get("text") or ""
        if c.get("encrypted"):
            text = "(encrypted)"
        elif not text:
            text = "(no speech)"
        if c.get("low_conf") and c.get("text"):
            text += " (?)"
        text = text.replace("|", "/")
        chan = (c.get("channel") or str(c.get("tg") or "?")).replace("|", "/")
        lines.append(f"| {c['time'][11:19]} | {chan} | {c.get('duration') or ''} | {text} |")
    p = out / system / "logs" / f"{day}.md"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("\n".join(lines) + "\n")


def write_index(out):
    systems = {}
    for sysdir in sorted(d for d in out.iterdir() if d.is_dir()):
        days = {}
        for f in sorted(sysdir.glob("[0-9][0-9][0-9][0-9]/*.jsonl")):
            n = sum(1 for ln in f.read_text().splitlines() if ln.strip())
            days[f.stem] = n
        if days:
            systems[sysdir.name] = {"days": days, "total": sum(days.values()),
                                    "first": min(days), "last": max(days)}
    idx = {"updated": datetime.now(TZ).isoformat(timespec="seconds"), "systems": systems}
    (out / "index.json").write_text(json.dumps(idx, indent=1) + "\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", required=True, help="folder of call audio (searched recursively)")
    ap.add_argument("--system", required=True, help="short name for the radio system, e.g. awinbcsim")
    ap.add_argument("--out", default=str(REPO / "data" / "scanner"), help="archive folder (default data/scanner)")
    ap.add_argument("--talkgroups", default=str(HERE / "talkgroups.csv"))
    ap.add_argument("--hints", default=str(HERE / "hints.txt"), help="local names to help spelling; '' for none")
    ap.add_argument("--model", default="small.en", help="Whisper model size: tiny.en, base.en, small.en, medium.en, large-v3")
    ap.add_argument("--device", default="auto", help="cpu, cuda or auto")
    ap.add_argument("--only-tg", default="", help="comma-separated talkgroups to keep (default: all)")
    ap.add_argument("--min-seconds", type=float, default=0.8, help="skip calls shorter than this")
    ap.add_argument("--keep-audio", default="", help="copy each call's audio here, by system and day (kept out of git)")
    ap.add_argument("--limit", type=int, default=0, help="stop after this many new calls (0 = no limit)")
    args = ap.parse_args()

    src = Path(args.input).expanduser()
    out = Path(args.out).expanduser()
    if not src.is_dir():
        sys.exit(f"No such folder: {src}")
    tgs = load_talkgroups(args.talkgroups)
    hints = load_hints(args.hints) if args.hints else None
    only = {int(x) for x in args.only_tg.split(",") if x.strip()}

    files = sorted(p for p in src.rglob("*") if p.suffix.lower() in AUDIO_EXT and p.is_file())
    todo = []
    days, seen = {}, {}
    for f in files:
        meta = read_meta(f)
        if only and meta["tg"] not in only:
            continue
        when = datetime.fromtimestamp(meta["start"], TZ)
        day = when.strftime("%Y-%m-%d")
        if day not in days:
            days[day] = load_day(out, args.system, day)
            seen[day] = {c["id"] for c in days[day]}
        cid = f"{args.system}-{meta['tg']}-{meta['start']}"
        if cid in seen[day]:
            continue
        seen[day].add(cid)
        todo.append((f, meta, when, day, cid))
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(files)} audio files, {len(todo)} new calls to transcribe", flush=True)
    if not todo:
        if out.exists():
            write_index(out)
        return

    from faster_whisper import WhisperModel  # imported late so --help works without it

    model = WhisperModel(args.model, device=args.device, compute_type="auto")
    changed = set()
    t0 = time.time()
    for i, (f, meta, when, day, cid) in enumerate(todo, 1):
        tg = meta["tg"]
        info = tgs.get(tg, {})
        rec = {
            "id": cid,
            "system": args.system,
            "tg": tg,
            "channel": info.get("alpha_tag") or meta["tg_tag"] or (str(tg) if tg is not None else None),
            "channel_desc": info.get("description") or meta["tg_desc"],
            "service": info.get("tag"),
            "start": meta["start"],
            "time": when.isoformat(timespec="seconds"),
            "freq_mhz": round(meta["freq_hz"] / 1e6, 5) if meta["freq_hz"] and meta["freq_hz"] > 1e5 else meta["freq_hz"],
            "units": meta["units"],
            "emergency": meta["emergency"],
            "encrypted": meta["encrypted"],
            "file": f.name,
        }
        if meta["encrypted"]:
            rec.update(text="", duration=meta["length"], low_conf=True, model=None)
        else:
            segs, tinfo = model.transcribe(
                decode(f), language="en", beam_size=5, vad_filter=True,
                condition_on_previous_text=False, initial_prompt=hints,
            )
            segs = list(segs)
            dur = round(tinfo.duration, 1)
            text = " ".join(s.text.strip() for s in segs).strip()
            logp = (sum(s.avg_logprob * (s.end - s.start) for s in segs) / max(sum(s.end - s.start for s in segs), 1e-6)) if segs else None
            if dur < args.min_seconds:
                text = ""
            noise = text.lower().strip() in NOISE_PHRASES
            rec.update(
                text="" if noise else text,
                duration=dur,
                logprob=round(logp, 3) if logp is not None else None,
                low_conf=bool(noise or logp is None or logp < -0.9),
                model=args.model,
            )
        if args.keep_audio:
            dest = Path(args.keep_audio).expanduser() / args.system / day / f.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            if not dest.exists():
                shutil.copy2(f, dest)
        days[day].append(rec)
        changed.add(day)
        if i % 25 == 0 or i == len(todo):
            print(f"  {i}/{len(todo)} done ({time.time() - t0:.0f}s)", flush=True)
            for d in changed:
                write_day(out, args.system, d, days[d])
            changed.clear()
    write_index(out)
    print(f"Archive: {out / args.system}")


if __name__ == "__main__":
    main()
