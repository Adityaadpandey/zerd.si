# Assembles index.html from the scenes and the narration files. Scene lengths are set here, in seconds.
import json, subprocess, sys, wave
D = {"s1": 17.5, "s2": 12.8, "s3": float(sys.argv[1]) if len(sys.argv) > 1 else 40.0, "s4": float(sys.argv[2]) if len(sys.argv) > 2 else 20.0, "s5": 19.2, "s6": 13.3, "s7": 8.0}
# narration: scene -> [(file, start inside the scene)]
VO = json.load(open("vo.json"))
t, hosts, audio = 0.0, [], []
for i, (s, d) in enumerate(D.items()):
    hosts.append(f'<div id="{s}" data-composition-id="{s}" data-composition-src="compositions/{s}.html" data-start="{t:.2f}" data-duration="{d:.2f}" data-track-index="1" data-track-kind="graphics" data-width="1920" data-height="1080"></div>')
    for f, off in VO.get(s, []):
        w = wave.open(f"assets/vo2/{f}.wav"); dur = w.getnframes() / w.getframerate(); w.close()
        audio.append(f'<audio id="vo-{f}" src="assets/vo2/{f}.wav" data-start="{t + off:.2f}" data-duration="{dur:.3f}" data-volume="1" data-audio-group="voiceover" data-track-index="5"></audio>')
    t += d
# sound hits at the big cuts (absolute seconds; scene starts are summed above)
starts, acc = {}, 0.0
for k, v in D.items(): starts[k] = acc; acc += v
SFX = [("riser", starts["s2"] - 3.0, 3.0, 0.5), ("hit", starts["s2"] + 0.3, 1.2, 0.8), ("tick", starts["s3"] + 14.5, 0.48, 0.5), ("tick", starts["s3"] + 16.8, 0.48, 0.5),
       ("hit", starts["s5"] + 11.4, 1.2, 0.8), ("riser", starts["s7"] - 2.2, 2.2, 0.4), ("hit", starts["s7"] + 0.1, 1.2, 0.9)]
audio.append(f'<audio id="music-bed" src="assets/bgm/bed.wav" data-start="0" data-duration="{t:.2f}" data-volume="0.55" data-audio-group="music" data-track-index="4"></audio>')
for i, (n, at, d, v) in enumerate(SFX):
    audio.append(f'<audio id="sfx-{i}" src="assets/bgm/{n}.wav" data-start="{at:.2f}" data-duration="{d}" data-volume="{v}" data-track-index="6"></audio>')
VOBUS = '<hf-audio-group id="voiceover" data-label="Voiceover" data-fx-chain=\'{"version":1,"nodes":[{"type":"highpass","id":"v1","params":{"frequency":80}},{"type":"compressor","id":"v2","params":{"threshold":-20,"ratio":2.5}}]}\'></hf-audio-group>'
MASTER = '{"version":1,"nodes":[{"type":"gain","id":"m0","params":{"gain":3}},{"type":"truepeak","id":"m1","params":{"ceiling":-3}}]}'
html = f'''<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      * {{ margin: 0; padding: 0; box-sizing: border-box; }}
      html, body {{ margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: #0a0a0a; }}
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="{t:.2f}" data-width="1920" data-height="1080" data-fx-chain='{MASTER}'>
      {VOBUS}
      {chr(10).join("      " + h for h in hosts).strip()}
      {chr(10).join("      " + a for a in audio).strip()}
    </div>
    <script>
      window.__timelines = window.__timelines || {{}};
      const tl = gsap.timeline({{ paused: true }});
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
'''
open("index.html", "w").write(html)
print("total", round(t, 2), "s")
