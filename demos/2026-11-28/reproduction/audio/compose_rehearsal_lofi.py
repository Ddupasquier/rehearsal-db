#!/usr/bin/env python3
"""Original Rehearsal lo-fi cue: 20 bars at 80 BPM, exactly 60 seconds.

All instruments and texture are synthesized mathematically in this file.
No recordings, soundfonts, external samples, or third-party compositions are used.
Requires Python, NumPy and SciPy. Mastering uses ffmpeg separately.
"""

from pathlib import Path
import json

import numpy as np
from scipy import signal
from scipy.io import wavfile


HERE = Path(__file__).resolve().parent
SR = 48_000
SECONDS = 60
N = SR * SECONDS
BPM = 80
BEAT = 60 / BPM
BAR = BEAT * 4
RNG = np.random.default_rng(20261129)


def hz(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def lowpass(x, frequency, order=2):
    return signal.sosfilt(signal.butter(order, frequency, fs=SR, output="sos"), x)


def highpass(x, frequency, order=2):
    return signal.sosfilt(
        signal.butter(order, frequency, fs=SR, btype="highpass", output="sos"), x
    )


def envelope(t, gate, attack, decay, release):
    env = (1 - np.exp(-t / attack)) * np.exp(-t / decay)
    tail = np.maximum(t - gate, 0)
    return env * np.exp(-tail / release)


def electric_piano(midi, velocity=1, gate=1.6):
    """Soft FM tine/body, damped overtones, subtle independent oscillator drift."""
    length = gate + 1.2
    t = np.arange(round(length * SR)) / SR
    f = hz(midi)
    drift = 0.0015 * np.sin(2 * np.pi * 0.7 * t + midi)
    phase = 2 * np.pi * f * t + drift
    modulation = (0.28 + 0.26 * velocity) * np.exp(-t / 1.1)
    body = np.sin(phase + modulation * np.sin(2 * phase + 0.12))
    body += 0.13 * np.sin(2 * phase + 0.3) * np.exp(-t / 1.4)
    body += 0.026 * np.sin(3 * phase) * np.exp(-t / 0.55)
    tine = 0.105 * np.sin(7 * phase + 0.24 * np.sin(3 * phase)) * np.exp(-t / 0.19)
    env = envelope(t, gate, 0.010, 2.9, 0.33)
    soft = lowpass((body + tine) * env, 3800)
    return (soft * velocity).astype(np.float32)


def bass_note(midi, gate=0.6):
    t = np.arange(round((gate + 0.25) * SR)) / SR
    p = 2 * np.pi * hz(midi) * t
    body = np.sin(p) + 0.24 * np.sin(2 * p) + 0.05 * np.sin(3 * p)
    body = np.tanh(body * 1.1) / 1.1
    env = envelope(t, gate, 0.016, 2.2, 0.080)
    return lowpass(body * env, 700).astype(np.float32)


def mallet(midi, gate=0.35):
    t = np.arange(round((gate + 0.7) * SR)) / SR
    p = 2 * np.pi * hz(midi) * t
    body = np.sin(p + 0.22 * np.sin(2 * p) * np.exp(-t / 0.12))
    body += 0.07 * np.sin(3 * p) * np.exp(-t / 0.14)
    return (body * envelope(t, gate, 0.009, 0.72, 0.18)).astype(np.float32)


def kick():
    t = np.arange(round(0.42 * SR)) / SR
    freq = 49 + 62 * np.exp(-t / 0.023)
    p = np.cumsum(freq) * 2 * np.pi / SR
    body = np.sin(p) * np.exp(-t / 0.105) * (1 - np.exp(-t / 0.0015))
    touch = lowpass(RNG.standard_normal(len(t)), 1700)
    body += touch * np.exp(-t / 0.008) * 0.04
    return np.tanh(body * 1.4).astype(np.float32)


def snare():
    t = np.arange(round(0.29 * SR)) / SR
    noise = RNG.standard_normal(len(t))
    noise = signal.sosfilt(
        signal.butter(2, [650, 6500], fs=SR, btype="bandpass", output="sos"), noise
    )
    brush_env = np.exp(-t / 0.065) * (1 - np.exp(-t / 0.002))
    body = (np.sin(2 * np.pi * 177 * t) + 0.3 * np.sin(2 * np.pi * 291 * t))
    body *= np.exp(-t / 0.045) * (1 - np.exp(-t / 0.002))
    x = noise * brush_env * 0.38 + body * 0.22
    return lowpass(np.tanh(x * 1.2), 6200).astype(np.float32)


def hat(opened=False):
    length = 0.17 if opened else 0.065
    t = np.arange(round(length * SR)) / SR
    noise = RNG.standard_normal(len(t))
    noise = signal.sosfilt(
        signal.butter(2, [4200, 10000], fs=SR, btype="bandpass", output="sos"), noise
    )
    metallic = sum(np.sin(2 * np.pi * f * t) for f in [5371, 6433, 7927]) * 0.027
    env = np.exp(-t / (0.045 if opened else 0.016))
    env *= 1 - np.exp(-t / 0.0007)
    return ((noise * 0.26 + metallic) * env).astype(np.float32)


def rim():
    t = np.arange(round(0.10 * SR)) / SR
    x = np.sin(2 * np.pi * 880 * t) + 0.28 * np.sin(2 * np.pi * 1327 * t)
    x *= np.exp(-t / 0.011) * (1 - np.exp(-t / 0.0008))
    return (x * 0.2).astype(np.float32)


keys = np.zeros((N, 2), np.float32)
bass = np.zeros((N, 2), np.float32)
drums = np.zeros((N, 2), np.float32)
lead = np.zeros((N, 2), np.float32)
kick_times = []


def add(stem, note, at, level=1, pan=0):
    start = max(0, round(at * SR))
    stop = min(N, start + len(note))
    if stop <= start:
        return
    angles = (pan + 1) * np.pi / 4
    stereo = np.array([np.cos(angles), np.sin(angles)])
    stem[start:stop] += note[: stop - start, None] * stereo * level


# Root, soft close voicing, label. An original progression and arrangement.
chords = {
    "Fmaj9": (41, [53, 57, 60, 64, 67]),
    "Em7": (40, [55, 59, 62, 64]),
    "Dm9": (38, [53, 57, 60, 64]),
    "G13": (31, [53, 57, 59, 64]),
    "Cmaj9": (36, [52, 55, 59, 62, 64]),
    "Am9": (33, [55, 59, 60, 64]),
}
progression = [
    "Fmaj9", "Em7", "Dm9", "G13",
    "Cmaj9", "Am9", "Dm9", "G13",
    "Fmaj9", "Em7", "Dm9", "G13",
    "Cmaj9", "Am9", "Dm9", "G13",
    "Fmaj9", "Em7", "Dm9", "Cmaj9",
]

for bar, name in enumerate(progression):
    root, voicing = chords[name]
    start = bar * BAR
    # Quiet rolled attack and a softer syncopated answer.
    for j, midi in enumerate(voicing):
        vel = 0.84 + RNG.uniform(-0.06, 0.06)
        at = start + 0.035 + j * 0.007 + RNG.uniform(-0.003, 0.003)
        add(keys, electric_piano(midi, vel, gate=1.72 if bar < 19 else 2.5), at,
            level=0.073, pan=-0.26 + j * 0.10)
        if 2 <= bar < 18:
            add(keys, electric_piano(midi, vel * 0.77, gate=0.53),
                start + 2.62 * BEAT + j * 0.006,
                level=0.038, pan=-0.20 + j * 0.10)

    if bar >= 1:
        add(bass, bass_note(root, gate=1.03 if bar < 19 else 1.7),
            start + 0.018, level=0.16)
        if bar < 18:
            add(bass, bass_note(root + 12, gate=0.38), start + 1.77 * BEAT,
                level=0.075)
            add(bass, bass_note(root + 7 if bar % 2 == 0 else root, gate=0.55),
                start + 2.55 * BEAT, level=0.10)
        if bar in [3, 7, 11, 15]:
            add(bass, bass_note(35, gate=0.24), start + 3.56 * BEAT, level=0.075)

    if bar < 19:
        kick_beats = [0, 2.5] if bar % 2 == 0 else [0, 1.75, 2.75]
        if bar < 2:
            kick_beats = [0, 2.5]
        for beat in kick_beats:
            at = start + beat * BEAT + RNG.uniform(-0.004, 0.004)
            add(drums, kick(), at, level=0.245 if bar >= 2 else 0.175)
            kick_times.append(at)
        for beat in [1, 3]:
            if bar < 1:
                continue
            add(drums, snare(), start + beat * BEAT + 0.014 + RNG.uniform(-0.004, 0.004),
                level=0.23 if bar >= 3 else 0.16, pan=0.05)
        if bar in [3, 7, 11, 15]:
            add(drums, rim(), start + 2.60 * BEAT, level=0.12, pan=-0.18)

    if 2 <= bar < 18:
        for eighth in range(8):
            # Approximately 57:43 eighth-note swing, with mild seeded variation.
            beat = eighth // 2 + (0.57 if eighth % 2 else 0)
            opened = eighth == 7 and bar % 4 == 3
            at = start + beat * BEAT + RNG.uniform(-0.007, 0.007)
            add(drums, hat(opened), at,
                level=(0.115 if eighth % 2 == 0 else 0.075) * RNG.uniform(0.83, 1.08),
                pan=0.18 if eighth % 2 else -0.13)

# Sparse, original short melody; it leaves room for reading the technical captions.
melody = {
    4: [(0.70, 76, 0.5), (2.55, 74, 0.38)],
    5: [(0.60, 72, 0.68), (2.70, 71, 0.38)],
    6: [(1.55, 69, 0.5), (3.10, 72, 0.30)],
    7: [(0.60, 71, 0.55), (2.55, 69, 0.30)],
    10: [(0.65, 72, 0.55), (2.70, 76, 0.42)],
    11: [(0.70, 74, 0.48), (3.05, 71, 0.34)],
    12: [(0.65, 76, 0.5), (2.55, 74, 0.38)],
    13: [(0.60, 72, 0.68), (2.70, 71, 0.38)],
    14: [(1.55, 69, 0.5), (3.10, 72, 0.30)],
    15: [(0.60, 71, 0.55), (2.55, 74, 0.30)],
    17: [(1.55, 71, 0.65)],
    18: [(1.70, 69, 0.60)],
    19: [(0.70, 67, 1.0)],
}
for bar, notes in melody.items():
    for beat, midi, gate in notes:
        add(lead, mallet(midi, gate), bar * BAR + beat * BEAT + 0.008,
            level=0.027, pan=0.12)


def feedback_comb(x, delay, gain):
    y = x.copy()
    # Vectorized delay blocks preserve recursion without an expensive long FIR.
    for start in range(delay, len(x), delay):
        end = min(start + delay, len(x))
        y[start:end] += gain * y[start - delay:end - delay]
    return y


def room(x):
    wet = np.zeros_like(x)
    for side in range(2):
        for seconds, gain in [(0.0371, 0.56), (0.0437, 0.54), (0.0613, 0.50)]:
            delay = round((seconds + side * 0.0027) * SR)
            wet[:, side] += feedback_comb(x[:, side], delay, gain) / 3
        wet[:, side] = lowpass(highpass(wet[:, side], 260), 3600)
    # Remove the comb direct signal from the return, leaving reflections only.
    return wet - np.column_stack([lowpass(highpass(x[:, s], 260), 3600) for s in range(2)])


def stereo_delay(x):
    y = np.zeros_like(x)
    for side, beat_delay in [(0, 0.75), (1, 1.0)]:
        d = round(beat_delay * BEAT * SR)
        for tap, amount in [(1, 0.13), (2, 0.045)]:
            shift = d * tap
            y[shift:, side] += x[:-shift, 1 - side] * amount
    return y


# Rhodes tremolo, low-key delay, and small warm room.
t = np.arange(N) / SR
keys *= (0.955 + 0.045 * np.sin(2 * np.pi * 3.25 * t))[:, None]
musical = keys + lead + 0.18 * room(keys + lead) + stereo_delay(lead + keys * 0.12)

# Restrained kick ducking gives the rhythm air without obvious pumping.
duck = np.ones(N)
for at in kick_times:
    start = max(0, round(at * SR))
    length = min(round(0.20 * SR), N - start)
    if length > 0:
        duck[start:start + length] *= 1 - 0.09 * np.exp(-np.arange(length) / SR / 0.065)
musical *= duck[:, None]
mix = musical + bass + drums

# Very low synthesized tape bed: no sampled record/vinyl surface noise.
noise = RNG.standard_normal((N, 2)).astype(np.float32)
for side in range(2):
    noise[:, side] = lowpass(highpass(noise[:, side], 280), 4700)
mix += noise * 0.0017

# Gentle wow, a minute amount of flutter, and smooth saturation.
positions = np.arange(N, dtype=np.float64)
offset = SR * (0.00055 * np.sin(2 * np.pi * 0.31 * t) + 0.000045 * np.sin(2 * np.pi * 5.8 * t))
for side in range(2):
    mix[:, side] = np.interp(positions + offset, positions, mix[:, side], left=0, right=0)
    mix[:, side] = lowpass(highpass(mix[:, side], 32), 9400)
mix = np.tanh(mix * 1.32) / 1.32

# Smooth ends; last bar resolves to Cmaj9 while fading.
fade = np.ones(N)
fi, fo = round(1.45 * SR), round(3.60 * SR)
fade[:fi] = np.sin(np.linspace(0, np.pi / 2, fi)) ** 2
fade[-fo:] = np.cos(np.linspace(0, np.pi / 2, fo)) ** 2
mix *= fade[:, None]
mix -= mix.mean(axis=0)
peak = np.max(np.abs(mix))
mix *= 0.67 / max(peak, 1e-9)
mix[0] = mix[-1] = 0

HERE.mkdir(parents=True, exist_ok=True)
wavfile.write(HERE / "rehearsal_lofi_60s_unmastered.wav", SR, mix.astype(np.float32))
metadata = {
    "title": "Quiet Rehearsal",
    "purpose": "Original understated lo-fi instrumental for the Rehearsal developer demo",
    "duration_seconds": SECONDS,
    "sample_rate": SR,
    "channels": 2,
    "tempo_bpm": BPM,
    "bars": 20,
    "composition": "Original chord voicings, bass patterns, sparse melody and drum arrangement in this source",
    "instrument_sources": "All mathematical synthesis; no third-party audio, soundfonts, samples, vocals or artist imitation",
    "progression": progression,
    "synthesis": ["FM electric piano", "subtractive sine/harmonic bass", "FM mallet", "synthesized kick, brushed snare, hats and rim", "filtered procedural tape texture"],
    "raw_peak_dbfs": float(20 * np.log10(np.max(np.abs(mix)))),
    "raw_rms_dbfs": float(20 * np.log10(np.sqrt(np.mean(mix ** 2)))),
    "mastering": "Apply two-pass ffmpeg loudnorm to -23 LUFS, -3 dBTP ceiling; 48 kHz stereo PCM24 output",
    "random_seed": 20261129,
}
(HERE / "music-production.json").write_text(json.dumps(metadata, indent=2) + "\n")
print(json.dumps(metadata, indent=2))
