# Scanner transcription

Turns recorded police, fire and EMS radio calls into a searchable daily text archive.

`transcribe.py` reads a folder of call audio, one file per radio transmission, the way
[trunk-recorder](https://github.com/robotastic/trunk-recorder) saves it. It transcribes each new call
with Whisper (run locally through faster-whisper, no API key) and appends it to the archive:

| File | What it holds |
| --- | --- |
| `data/scanner/<system>/<YYYY>/<YYYY-MM-DD>.jsonl` | One call per line: time, talkgroup, channel name, unit IDs, transcript, confidence |
| `data/scanner/<system>/logs/<YYYY-MM-DD>.md` | The same day as a readable table |
| `data/scanner/index.json` | Days and call counts per system |

Calls already in the archive are skipped, so the same folder can be processed again safely. Encrypted
calls are logged but not transcribed. Days and times are Arkansas time (America/Chicago).

## Running it

```sh
python3 -m venv .venv && .venv/bin/pip install -r scanner/requirements.txt   # needs ffmpeg installed
.venv/bin/python scanner/transcribe.py --input ~/trunk-recorder/audio --system awinbcsim
```

Useful options: `--model` (`tiny.en` fastest, `small.en` default, `large-v3` most accurate),
`--only-tg 3071,3041` to keep only some channels, `--keep-audio DIR` to copy each call's audio
(kept out of git), `--limit N` for a quick test.

## Files

- `talkgroups.csv` names the AWIN talkgroups for Benton and Washington counties, from the
  RadioReference database (system 3918), with each one's encryption status.
- `hints.txt` lists local place and road names passed to the speech model so it spells them right.
  Edit it freely; the model only reads about 200 words.

## Accuracy

Off-the-shelf speech models get many words wrong on police radio: a study of Baltimore police radio
measured about 48% to 60% word errors per clip (arXiv 2610.26614). Treat transcripts as leads, not
records. Names, unit numbers and addresses are the least reliable; lines with `low_conf: true` even more so.

## Where the audio comes from

Not from OpenMHz or Broadcastify downloads: OpenMHz's terms (section 5) limit its API to its own
website and app, and Broadcastify's terms (section 9) require a commercial license for any automated
download or transcription. Allowed sources are our own receiver running trunk-recorder, or
Broadcastify's licensed Calls API.
