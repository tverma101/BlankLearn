"""The film's music and sounds, made from nothing but arithmetic, so there is
nothing to license. Needs numpy and scipy:

    node scripts/film/render.mjs --cues cues.json
    python3 scripts/film/score.py cues.json score.wav
"""
import json
import sys

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

SR = 48000
LENGTH = 27.0
BEAT = 0.5
N = int(SR * LENGTH)
rng = np.random.default_rng(7)
buses = {name: np.zeros((N + SR * 4, 2)) for name in ("drums", "bass", "music", "fx", "wet")}


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def span(seconds):
    return np.arange(int(SR * seconds)) / SR


def put(bus, start, sound, gain=1.0, pan=0.0, wet=0.0):
    if sound.ndim == 1:
        angle = (pan + 1) * np.pi / 4
        sound = np.stack([sound * np.cos(angle), sound * np.sin(angle)], 1) * 1.414
    i = max(0, int(start * SR))
    buses[bus][i : i + len(sound)] += sound * gain
    if wet:
        buses["wet"][i : i + len(sound)] += sound * gain * wet


def band(sound, low, high, order=2):
    kind = "bandpass" if low and high else ("highpass" if low else "lowpass")
    edges = [low, high] if low and high else (low or high)
    return sosfilt(butter(order, edges, kind, fs=SR, output="sos"), sound, axis=0)


def noise(seconds):
    return rng.standard_normal(int(SR * seconds))


def sweep(seconds, start, end, width=0.5):
    """Noise whose pitch travels: neighbouring bands, faded one into the next."""
    raw = noise(seconds)
    x = np.linspace(0, 1, len(raw))
    centres = np.geomspace(start, end, 14)
    total = np.zeros(len(raw))
    for i, centre in enumerate(centres):
        weight = np.clip(1 - abs(x * 13 - i), 0, 1)
        total += band(raw, centre * (1 - width / 2), min(centre * (1 + width), SR * 0.45)) * np.sqrt(weight) * (1000 / centre) ** 0.25
    return total


def pluck(note, seconds=0.5, bright=3.0, decay=9.0):
    t = span(seconds)
    f = hz(note)
    body = sum(np.sin(2 * np.pi * f * k * t + k) / k ** 1.2 * np.exp(-t * decay * (0.6 + k / bright)) for k in range(1, 9))
    return body * np.minimum(t / 0.002, 1)


def mallet(note, seconds=0.7):
    t = span(seconds)
    f = hz(note)
    return (np.sin(2 * np.pi * f * t) * np.exp(-7 * t) + 0.35 * np.sin(2 * np.pi * f * 3.93 * t) * np.exp(-26 * t) + 0.12 * np.sin(2 * np.pi * f * 9.2 * t) * np.exp(-60 * t)) * np.minimum(t / 0.001, 1)


def saws(notes, seconds, cut=lambda t: 0.4, voices=3, spread=0.09):
    """Stereo saws built harmonic by harmonic, so `cut` can close them smoothly."""
    t = span(seconds)
    damp = cut(t)
    sound = np.zeros((len(t), 2))
    for note in notes:
        for v in range(voices):
            f = hz(note + (v - (voices - 1) / 2) * spread)
            phase = rng.random() * 6.28
            wave = np.zeros(len(t))
            for k in range(1, min(26, int(9000 / f)) + 1):
                wave += np.sin(2 * np.pi * f * k * t + phase * k) / k * np.exp(-damp * (k - 1))
            pan = (v - (voices - 1) / 2) * 0.8
            sound[:, 0] += wave * (1 - pan * 0.7)
            sound[:, 1] += wave * (1 + pan * 0.7)
    return sound / (len(notes) * voices)


# ---- drums
def kick(big=False):
    t = span(0.9 if big else 0.34)
    pitch = 46 + 120 * np.exp(-t * 34) + (50 * np.exp(-t * 7) if big else 0)
    return np.tanh(np.sin(2 * np.pi * np.cumsum(pitch) / SR) * np.exp(-t * (4 if big else 10)) * 1.9) + band(noise(len(t) / SR), 2500, None) * np.exp(-t * 260) * 0.25


def clap():
    t = span(0.24)
    hits = sum(np.exp(-np.maximum(t - d, 0) * k) * (t >= d) for d, k in ((0, 200), (0.011, 200), (0.022, 24)))
    return band(noise(0.24), 900, 5200) * hits * 0.8


def hat(open_=False):
    t = span(0.2 if open_ else 0.05)
    return band(noise(len(t) / SR), 7500, None) * np.exp(-t * (20 if open_ else 85))


# D major with its ninths and sixths: bright, never quite settled until the end.
CHORDS = [[62, 66, 69, 73, 76], [59, 66, 69, 74, 78], [55, 66, 71, 74, 78], [57, 64, 69, 71, 76]]
ROOTS = [38, 35, 31, 33]
SCALE = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83, 86, 88, 90, 93]
kicks = []


def groove(start, bars, full=False):
    for bar in range(bars):
        at = start + bar * 4 * BEAT
        chord, root = CHORDS[bar % 4], ROOTS[bar % 4]
        for beat in range(4):
            put("drums", at + beat * BEAT, kick(), 0.86)
            kicks.append(at + beat * BEAT)
            if beat % 2:
                put("drums", at + beat * BEAT, clap(), 0.46, wet=0.16)
            put("drums", at + (beat + 0.5) * BEAT, hat(True), 0.2, 0.15)
            for step in (0.25, 0.75):
                put("drums", at + (beat + step + 0.02) * BEAT, hat(), 0.13 + 0.04 * rng.random(), -0.25)
        for when, length, octave in ((0, 0.3, 0), (0.75, 0.2, 0), (1.5, 0.28, 0), (2.25, 0.2, 12), (2.75, 0.2, 0), (3.5, 0.24, 7)):
            t = span(length)
            f = hz(root + octave)
            wave = sum(np.sin(2 * np.pi * f * k * t) / k * np.exp(-(k - 1) * (0.25 + t * 5)) for k in range(1, 12))
            put("bass", at + when * BEAT, np.tanh(wave * 1.5) * np.minimum(t / 0.004, 1) * np.minimum((length - t) / 0.03, 1), 0.34)
        for when in (0.5, 1.75, 2.5, 3.25) if not full else (0.5, 1.25, 1.75, 2.5, 3.25, 3.75):
            stab = saws(chord, 0.42, lambda t: 0.16 + t * 3.2)
            put("music", at + when * BEAT, stab * np.exp(-span(0.42) * 6)[:, None], 1.0, wet=0.3)
        if full:
            for i in range(16):
                put("music", at + i * BEAT / 4, pluck(chord[[0, 2, 4, 1, 3, 4, 2, 3][i % 8]] + 12, 0.3, 5), 0.12, 0.6 if i % 2 else -0.6, wet=0.5)


groove(4, 6)
groove(22, 2, full=True)

# Before the beat: a held breath, opening.
opening = saws([50, 57, 62, 66], 4.0, lambda t: 1.9 - t * 0.34, 5)
put("music", 0, opening * (np.minimum(span(4) / 1.4, 1) * np.minimum((4 - span(4)) / 0.2, 1))[:, None], 0.5, wet=0.5)

# Space: no drums, a wide chord, slow bells.
for start, notes in ((16, [43, 50, 57, 62, 66, 69]), (18, [45, 52, 57, 61, 64, 71])):
    t = span(2.4)
    put("music", start, saws(notes, 2.4, lambda t: 1.0 - 0.45 * np.sin(np.pi * np.minimum(t / 2.4, 1)), 5, 0.12) * (np.minimum(t / 0.25, 1) * np.minimum((2.4 - t) / 0.4, 1))[:, None], 0.72, wet=1.1)
    put("bass", start, np.sin(2 * np.pi * hz(notes[0] - 12) * t) * np.minimum(t / 0.05, 1) * np.minimum((2.4 - t) / 0.4, 1), 0.17)
for i, step in enumerate((9, 7, 5, 8, 10, 7, 6, 11, 9, 12, 8, 13, 10)):
    put("music", 16.5 + i * 0.25, mallet(SCALE[step], 1.2), 0.17, 0.7 * (-1) ** i, wet=1.1)

# The way back out: everything climbs.
t = span(2)
put("fx", 20, sweep(2, 260, 7000, 0.7) * (t / 2) ** 2.2, 0.75, wet=0.25)
rise = np.sin(2 * np.pi * np.cumsum(hz(50) * 2 ** (t / 2 * 2)) / SR) + 0.5 * np.sin(2 * np.pi * np.cumsum(hz(57) * 2 ** (t / 2 * 2)) / SR)
put("fx", 20, rise * (t / 2) ** 1.6, 0.16, wet=0.4)
beat = 20.0
gap = 0.25
while beat < 21.86:
    put("drums", beat, clap(), 0.1 + 0.3 * (beat - 20) / 2, wet=0.1)
    beat += gap
    gap = max(0.0417, gap * 0.9)

# ---- everything that happens on screen
for time, name, value in json.load(open(sys.argv[1])):
    v = int(value)
    if name == "key":
        put("fx", time, band(noise(0.03), 1800, 7000) * np.exp(-span(0.03) * 190), 0.28 + 0.1 * rng.random(), rng.random() * 0.5 - 0.25, wet=0.05)
        put("fx", time, np.sin(2 * np.pi * (170 + 40 * rng.random()) * span(0.04)) * np.exp(-span(0.04) * 110), 0.22)
    elif name == "mark":
        put("fx", time, sweep(0.26, 1500, 6500, 0.4) * np.sin(np.pi * np.linspace(0, 1, int(SR * 0.26))), 0.5, wet=0.2)
    elif name == "fall":
        t = span(0.62)
        put("fx", time, np.sin(2 * np.pi * np.cumsum(820 * np.exp(-t * 3.6) + 60) / SR) * np.exp(-t * 2.4), 0.26, wet=0.3)
        for i in range(7):
            put("fx", time + 0.36 + i * 0.034, mallet(43 + int(rng.integers(0, 7)), 0.2), 0.32, rng.random() - 0.5)
    elif name == "type":
        put("fx", time, pluck(SCALE[v + 2], 0.45, 4), 0.27, -0.3 + v * 0.1, wet=0.35)
        put("fx", time, band(noise(0.02), 2500, 8000) * np.exp(-span(0.02) * 220), 0.22)
    elif name == "right":
        for i, note in enumerate((78, 81, 86)):
            put("fx", time + i * 0.035, mallet(note, 1.1), 0.34, 0.2 * i - 0.2, wet=0.6)
    elif name == "dive":
        n = int(SR * value)
        shape = np.sin(np.pi * np.linspace(0, 1, n) ** 1.7) ** 1.4
        put("fx", time, sweep(value, 300, 4200, 0.8)[:n] * shape[: len(sweep(value, 300, 4200)[:n])], 0.85, wet=0.25)
        put("bass", time, np.sin(2 * np.pi * np.cumsum(np.geomspace(150, 42, n)) / SR) * shape, 0.34)
    elif name == "title":
        put("fx", time, sweep(0.2, 500, 2400, 0.6) * np.sin(np.pi * np.linspace(0, 1, int(SR * 0.2))), 0.26, -0.4)
    elif name in ("flip", "deal"):
        put("fx", time, sweep(0.22, 2600, 900, 0.7) * np.sin(np.pi * np.linspace(0, 1, int(SR * 0.22))) ** 2, 0.72, 0.3 if name == "deal" else 0, wet=0.12)
        put("fx", time + 0.2, band(noise(0.03), 500, 3500) * np.exp(-span(0.03) * 150), 0.6)
        put("music", time + 0.2, mallet(74 + v * 4, 0.6), 0.22, wet=0.4)
    elif name == "pick":
        put("fx", time, pluck(SCALE[v + 3], 0.25, 5), 0.24, -0.4, wet=0.2)
    elif name == "pair":
        put("fx", time, mallet(SCALE[v + 5], 0.8), 0.36, 0.3, wet=0.4)
        put("fx", time, mallet(SCALE[v + 7], 0.8), 0.28, -0.3, wet=0.4)
        put("fx", time + 0.16, sweep(0.16, 900, 5000, 0.5) * np.linspace(1, 0, int(SR * 0.16)), 0.3)
    elif name == "stamp":
        put("fx", time, band(noise(0.12), 200, 1800) * np.exp(-span(0.12) * 48), 0.9)
        for i, note in enumerate((69, 74, 78, 81)):
            put("fx", time + i * 0.05, mallet(note, 1.0), 0.32, 0.25 * i - 0.4, wet=0.5)
    elif name == "tick":
        put("fx", time, pluck(SCALE[v % len(SCALE)], 0.2, 5, 14), 0.24, rng.random() - 0.5, wet=0.2)
        put("fx", time, band(noise(0.015), 3000, 9000) * np.exp(-span(0.015) * 300), 0.24)
    elif name == "solved":
        for i in range(3):
            put("fx", time + i * 0.03, mallet(SCALE[6 + v + i * 2], 0.6), 0.2, 0.4 * i - 0.4, wet=0.5)
    elif name == "snap":
        put("fx", time, np.sin(2 * np.pi * 190 * span(0.09)) * np.exp(-span(0.09) * 46), 0.7)
        put("fx", time, band(noise(0.04), 900, 5000) * np.exp(-span(0.04) * 110), 0.7)
        put("fx", time, mallet(SCALE[4 + v * 2], 0.7), 0.3, wet=0.4)
    elif name == "join":
        for i, note in enumerate((69, 73, 76, 81, 85)):
            put("fx", time + i * 0.02, mallet(note, 1.2), 0.24, 0.3 * i - 0.6, wet=0.7)
    elif name == "space":
        t = span(2.2)
        put("fx", time, sweep(2.2, 5200, 420, 0.9) * np.exp(-t * 1.7) * np.minimum(t / 0.02, 1), 0.7, wet=0.9)
        put("drums", 16, kick(True), 0.9, wet=0.4)
    elif name == "line":
        put("fx", time, sweep(0.5, 900, 6000, 0.5) * np.sin(np.pi * np.linspace(0, 1, SR // 2)) ** 2, 0.2, wet=0.8)
    elif name == "impact":
        t = span(2.6)
        put("drums", time, kick(True), 1.0, wet=0.35)
        put("fx", time, band(np.stack([noise(2.6), noise(2.6)], 1), 3500, None) * np.exp(-t * 2.6)[:, None], 0.3, wet=0.4)
    elif name == "riseTile":
        put("fx", time, mallet(SCALE[v + 4], 0.6), 0.2, v / 4 - 1, wet=0.4)
    elif name == "logo":
        for i, note in enumerate((74, 81, 86, 90)):
            put("fx", time + i * 0.04, mallet(note, 1.5), 0.26, 0.2, wet=0.7)

# The last chord rings out.
put("drums", 26, kick(True), 0.8, wet=0.4)
t = span(2)
put("music", 26, saws([38, 50, 57, 62, 66, 69, 76], 2, lambda t: 0.3 + t * 1.1, 5) * np.exp(-t * 2.2)[:, None], 2.0, wet=0.7)
for i, note in enumerate((74, 78, 81, 86)):
    put("music", 26 + i * 0.03, mallet(note, 1.6), 0.22, 0.4 * i - 0.6, wet=0.8)

# ---- the mix: the music ducks under each kick, one room, a soft ceiling
duck = np.ones(N + SR * 4)
for time in kicks:
    i = int(time * SR)
    n = int(SR * 0.3)
    duck[i : i + n] = np.minimum(duck[i : i + n], 0.28 + 0.72 * (np.arange(n) / n) ** 0.7)
buses["music"] *= duck[:, None]
buses["bass"] *= (0.35 + 0.65 * duck)[:, None]
t = span(1.9)
room = np.stack([band(noise(1.9), 260, 7500), band(noise(1.9), 260, 7500)], 1) * np.exp(-t * 3.4)[:, None]
room /= np.sqrt((room ** 2).sum(0))
wet = np.stack([fftconvolve(buses["wet"][:, c], room[:, c])[: N + SR * 4] for c in (0, 1)], 1)
mix = buses["drums"] + buses["bass"] + buses["music"] * 1.15 + buses["fx"] * 0.8 + wet * 0.42
mix = band(mix[:N], 28, None)
mix = np.tanh(mix * 0.72)
mix[-int(SR * 0.35) :] *= np.linspace(1, 0, int(SR * 0.35))[:, None] ** 1.5
mix *= 0.72 / np.abs(mix).max()
wavfile.write(sys.argv[2], SR, (mix * 32767).astype(np.int16))
for name, bus in buses.items():
    print(f"{name:6} rms {np.sqrt((bus ** 2).mean()):.3f}  peak {np.abs(bus).max():.2f}")
