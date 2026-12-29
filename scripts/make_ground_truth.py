"""Render multitrack songs with exactly known notes, for scoring the transcription pipeline.

Needs: fluidsynth + FluidR3_GM.sf2 (MIT), mido, numpy, soundfile.
Usage: python3 scripts/make_ground_truth.py OUT_DIR
Writes OUT_DIR/<song>/{mix,drums,bass,piano,guitar,other}.wav and truth.json.
"""
import json, random, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import mido, numpy as np, soundfile as sf

SF2 = "/usr/share/sounds/sf2/FluidR3_GM.sf2"
SR = 44100
PC = {n: i for i, n in enumerate("C C# D D# E F F# G G# A A# B".split())}
Q = {"": [0, 4, 7], "m": [0, 3, 7], "7": [0, 4, 7, 10], "maj7": [0, 4, 7, 11], "m7": [0, 3, 7, 10],
     "dim": [0, 3, 6], "sus4": [0, 5, 7]}

def parse(c):
    r = c[:2] if len(c) > 1 and c[1] == "#" else c[:1]
    return PC[r], Q[c[len(r):]]

def scale(tonic, minor):
    s = [0, 2, 3, 5, 7, 8, 10] if minor else [0, 2, 4, 5, 7, 9, 11]
    return [(tonic + x) % 12 for x in s]

def song(name, bpm, beats, sections, programs, seed):
    rnd = random.Random(seed); spb = 60 / bpm; t0 = 0.5
    tr = {k: [] for k in ("drums", "bass", "piano", "guitar", "other")}
    chords, secs, keys, down = [], [], [], []
    def add(k, m, s, d, v): 
        s += rnd.gauss(0, .005); tr[k].append([m, max(0, s), max(0, s) + d, max(30, min(120, int(rnd.gauss(v, 6))))])
    bar = 0
    for label, key, minor, prog, layers in sections:
        sc = scale(PC[key], minor); start = t0 + bar * beats * spb
        secs.append([label, start]); keys.append([key + ("m" if minor else ""), start]); mel = 67
        for bi, c in enumerate(prog):
            b0 = t0 + bar * beats * spb; root, q = parse(c); down.append(b0)
            chords.append([c, b0, b0 + beats * spb]); fill = bi == len(prog) - 1
            if "drums" in layers:
                for h in range(beats * 2):
                    add("drums", 42, b0 + h * spb / 2, .1, 82 if h % 2 == 0 else 62)
                for k in ([0, 2.5] if beats == 4 else [0]): add("drums", 36, b0 + k * spb, .1, 104)
                for k in ([1, 3] if beats == 4 else [1, 2]): add("drums", 38, b0 + k * spb, .1, 98)
                if fill:
                    for i, m in enumerate([50, 47, 43]): add("drums", m, b0 + (beats - .75 + i * .25) * spb, .1, 100)
                if bi == 0: add("drums", 49, b0, .5, 100)
            if "bass" in layers:
                br = 28 + (root - 4) % 12
                pat = [(0, br, 1.4), (1.5, br, .45), (2, br + 7, .9), (3, br + 12, .45), (3.5, br + 7, .45)] if beats == 4 else [(0, br, 1.8), (2, br + 7, .9)]
                for p, m, d in pat: add("bass", m, b0 + p * spb, d * spb, 98)
            if "piano" in layers:
                v = [60 + (root + x) % 12 for x in q]
                hits = [(0, 1.9), (2, 1.4), (3.5, .45)] if beats == 4 else [(0, .95), (1, .95), (2, .95)]
                for p, d in hits:
                    for m in v: add("piano", m, b0 + p * spb, d * spb, 78)
                add("piano", 48 + root % 12, b0, (beats - .1) * spb, 74)
            if "guitar" in layers:
                p = 0
                while p < beats - .01:
                    d = rnd.choice([.5, .5, 1, 1.5]); d = min(d, beats - p)
                    if rnd.random() < .85:
                        cand = [m for m in range(max(62, mel - 5), min(84, mel + 6)) if m % 12 in (([(root + x) % 12 for x in q]) if p % 1 == 0 else sc)]
                        mel = rnd.choice(cand); add("guitar", mel, b0 + p * spb, d * spb * .92, 92)
                    p += d
            if "other" in layers:
                for x in q[:3]: add("other", 60 + (root + x) % 12, b0, beats * spb * .97, 66)
            bar += 1
    end = t0 + bar * beats * spb
    return dict(name=name, bpm=bpm, beats=beats, tracks=tr, chords=chords, sections=secs, keys=keys, downbeats=down, end=end, programs=programs)

def render(notes, prog, ch, dur, path):
    mid = mido.MidiFile(ticks_per_beat=480); t = mido.MidiTrack(); mid.tracks.append(t)
    t.append(mido.MetaMessage("set_tempo", tempo=500000)); t.append(mido.Message("program_change", program=prog, channel=ch))
    ev = [(s, 1, m, v) for m, s, e, v in notes] + [(e, 0, m, 0) for m, s, e, v in notes]; last = 0
    for tm, on, m, v in sorted(ev):
        k = round(tm * 960); t.append(mido.Message("note_on" if on else "note_off", note=m, velocity=v, channel=ch, time=max(0, k - last))); last = max(k, last)
    mp = path.with_suffix(".mid"); mid.save(mp)
    subprocess.run(["fluidsynth", "-ni", "-q", "-g", "0.6", "-r", str(SR), "-F", str(path), SF2, str(mp)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    x, _ = sf.read(path, always_2d=True); n = int(dur * SR); return np.pad(x[:n], ((0, max(0, n - len(x))), (0, 0)))

ALL = "drums bass piano guitar other".split()
SONGS = [
    song("pop_G", 112, 4, [("intro", "G", 0, ["G", "D", "Em", "C"], ["piano", "bass"]), ("verse", "G", 0, ["G", "D", "Em", "C"], ["drums", "bass", "piano", "guitar"]),
        ("chorus", "G", 0, ["C", "D", "G", "Em", "C", "D", "G", "G"], ALL)], dict(bass=33, piano=0, guitar=27, other=48), 1),
    song("minor_Am", 92, 4, [("verse", "A", 1, ["Am7", "Dm7", "G7", "Cmaj7"], ["drums", "bass", "piano"]), ("chorus", "A", 1, ["F", "G", "Am", "Am", "F", "G", "Am", "Am"], ALL)], dict(bass=38, piano=4, guitar=25, other=50), 2),
    song("waltz_mod", 138, 3, [("a", "D", 0, ["D", "Bm", "G", "A7", "D", "Bm", "G", "A7"], ["drums", "bass", "piano", "guitar"]), ("b", "F", 0, ["F", "Dm", "A#", "C7", "F", "Dm", "A#", "C7"], ALL)], dict(bass=32, piano=0, guitar=30, other=52), 3),
]
GAIN = dict(drums=1.0, bass=1.2, piano=.8, guitar=.9, other=.6)

def main(out):
    jobs = []
    for s in SONGS:
        d = Path(out) / s["name"]; d.mkdir(parents=True, exist_ok=True); s["dir"] = d
        for i, (k, n) in enumerate(s["tracks"].items()):
            jobs.append((s, k, n, s["programs"].get(k, 0), 9 if k == "drums" else i, s["end"] + 1.5, d / f"{k}.wav"))
    with ThreadPoolExecutor(4) as ex: audio = list(ex.map(lambda j: render(*j[2:]), jobs))
    for s in SONGS:
        mine = {j[1]: a * GAIN[j[1]] for j, a in zip(jobs, audio) if j[0] is s}
        mix = sum(mine.values()); g = .89 / np.abs(mix).max()
        for k, a in mine.items(): sf.write(s["dir"] / f"{k}.wav", a * g, SR, subtype="PCM_16")
        sf.write(s["dir"] / "mix.wav", mix * g, SR, subtype="PCM_16")
        (s["dir"] / "truth.json").write_text(json.dumps({k: v for k, v in s.items() if k not in ("dir",)}))
        print(s["name"], round(s["end"], 1), {k: len(v) for k, v in s["tracks"].items()})
main(sys.argv[1])
