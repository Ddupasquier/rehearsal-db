# Reproduce the overview and original music

This directory contains the approved overview renderer, original logo, retained scene inputs, and the source for **Quiet Rehearsal**, the 60-second lo-fi instrumental. The complete synthetic SQLite application example and command output are in the [source archive](../rehearsal-sqlite-demo-source.zip).

The overview is an edited presentation of retained execution evidence. Rendering these files does not rerun Rehearsal or retest current releases. The [accuracy review](../review/accuracy-review.md) identifies each execution and its limitations.

## Requirements

Use Python with the packages in `renderer-requirements.txt`, plus ffmpeg and Cairo. The renderer expects the Open Sans and DejaVu Sans Mono font files at the Linux paths declared in `render_demo.py`; install those fonts or update those paths for your system.

From this directory:

```bash
python -m pip install -r renderer-requirements.txt
python audio/compose_rehearsal_lofi.py
python audio/master_rehearsal_lofi.py
python render_demo.py
```

The composition step synthesizes every instrument and texture mathematically. The mastering step produces `audio/Rehearsal_Lofi_Background.wav`, a 48 kHz stereo PCM24 master, plus a short audition. The 17 MB master is regenerated from the source rather than stored in Git. The renderer requires that music file and writes both 60-second H.264/AAC videos, captions, contact sheets and a render manifest into `media/`.

The approved music master measured −23.00 LUFS and −9.57 dBTP. Its SHA-256 was `8e6f70ec8356918c9d8820aa74b4a1405f92b06e7bc05daafdac49be82946c63`. The two posted MP4s use the exact approved master, encoded as 192 kbps AAC. The composition uses no third-party recordings, samples, soundfonts or vocals.

The scene-input files preserve their historical capture-time version observations. Current availability is described separately in the demo README; do not relabel the historical executions as newer runs.
