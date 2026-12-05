#!/usr/bin/env python3
"""Reproducible two-pass background-music master and short preview."""

from pathlib import Path
import hashlib
import json
import re
import subprocess


HERE = Path(__file__).resolve().parent
SOURCE = HERE / "rehearsal_lofi_60s_unmastered.wav"
DEST = HERE / "Rehearsal_Lofi_Background.wav"
AUDITION = HERE / "rehearsal_lofi_audition_12s.mp3"


def run(args):
    result = subprocess.run(args, capture_output=True, text=True, check=True)
    return result.stderr


def loudness(stderr):
    matches = re.findall(r'\{\s*"input_i".*?\}', stderr, re.DOTALL)
    if not matches:
        raise RuntimeError("ffmpeg did not return loudness measurements")
    return json.loads(matches[-1])


first = loudness(run([
    "ffmpeg", "-hide_banner", "-nostdin", "-i", str(SOURCE),
    "-af", "loudnorm=I=-23:TP=-3:LRA=7:print_format=json", "-f", "null", "-",
]))
normalization = (
    "loudnorm=I=-23:TP=-3:LRA=7"
    + ":measured_I=" + first["input_i"]
    + ":measured_TP=" + first["input_tp"]
    + ":measured_LRA=" + first["input_lra"]
    + ":measured_thresh=" + first["input_thresh"]
    + ":offset=" + first["target_offset"]
    + ":linear=true:print_format=json"
)
second = loudness(run([
    "ffmpeg", "-hide_banner", "-nostdin", "-y", "-i", str(SOURCE),
    "-af", normalization, "-ar", "48000", "-ac", "2", "-t", "60",
    "-c:a", "pcm_s24le", str(DEST),
]))
verification = loudness(run([
    "ffmpeg", "-hide_banner", "-nostdin", "-i", str(DEST),
    "-af", "loudnorm=I=-23:TP=-3:LRA=7:print_format=json", "-f", "null", "-",
]))
run([
    "ffmpeg", "-hide_banner", "-nostdin", "-y", "-ss", "15", "-i", str(DEST),
    "-t", "12", "-af", "afade=t=in:d=0.08,afade=t=out:st=11.7:d=0.3",
    "-c:a", "libmp3lame", "-b:a", "192k", str(AUDITION),
])
probe = subprocess.run([
    "ffprobe", "-v", "error", "-show_entries",
    "format=duration:stream=codec_name,sample_rate,channels,bits_per_sample,duration_ts,time_base",
    "-of", "json", str(DEST),
], check=True, capture_output=True, text=True)
report = {
    "master": str(DEST),
    "audition": str(AUDITION),
    "first_pass": first,
    "second_pass": second,
    "verified_master": {
        "integrated_lufs": verification["input_i"],
        "true_peak_dbtp": verification["input_tp"],
        "loudness_range_lu": verification["input_lra"],
    },
    "probe": json.loads(probe.stdout),
    "files": {f.name: {"bytes": f.stat().st_size, "sha256": hashlib.sha256(f.read_bytes()).hexdigest()}
              for f in [DEST, AUDITION]},
}
(HERE / "music-mastering-report.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report, indent=2))
