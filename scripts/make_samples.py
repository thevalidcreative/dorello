"""Render the note-playback samples and the demo song from FluidR3_GM (MIT licence)."""
import subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import mido
SF2 = "/usr/share/sounds/sf2/FluidR3_GM.sf2"
OUT = Path("public/samples")
SETS = {"piano": (0, range(24, 106, 5), 3.2), "epiano": (4, range(28, 100, 6), 3.0), "bass": (33, range(24, 68, 4), 2.6), "guitar": (27, range(40, 92, 5), 2.8), "strings": (48, range(36, 97, 6), 3.5)}
DRUMS = {"kick": 36, "snare": 38, "hihat": 42, "openhat": 46, "tom": 47, "cymbal": 49, "other": 75}

def render(path, prog, note, dur, ch):
    with tempfile.TemporaryDirectory() as d:
        m = mido.MidiFile(ticks_per_beat=480); t = mido.MidiTrack(); m.tracks.append(t)
        t += [mido.Message("program_change", program=prog, channel=ch), mido.Message("note_on", note=note, velocity=100, channel=ch, time=0), mido.Message("note_off", note=note, channel=ch, time=int(dur * 960))]
        m.save(f"{d}/a.mid")
        subprocess.run(["fluidsynth", "-ni", "-q", "-R", "0", "-C", "0", "-g", "0.9", "-r", "44100", "-F", f"{d}/a.wav", SF2, f"{d}/a.mid"], check=True, capture_output=True)
        path.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", f"{d}/a.wav", "-ac", "1", "-t", str(dur + .2), "-af", f"afade=t=out:st={dur - .1}:d=0.3", "-c:a", "libmp3lame", "-q:a", "5", str(path)], check=True)

jobs = [(OUT / k / f"{n}.mp3", p, n, d, 0) for k, (p, r, d) in SETS.items() for n in r] + [(OUT / "drums" / f"{k}.mp3", 0, n, 1.6 if k == "cymbal" else .7, 9) for k, n in DRUMS.items()]
with ThreadPoolExecutor(4) as ex: list(ex.map(lambda j: render(*j), jobs))
print(len(jobs), "samples")
