# Performance on a weak phone

`tools/perf.mjs` measures frame times on a weak-phone profile:
- headless Chrome with the CPU throttled (CDP `Emulation.setCPUThrottlingRate`, default 6x)
- a Galaxy S22 landscape viewport (915x412, DPR 2.625, touch)
- the real GPU (ANGLE d3d11 on Windows, metal on macOS), so the throttled CPU doesn't also rasterise WebGL
- quality pinned to LOW. AUTO would drop from HIGH to LOW part-way through, and a slow phone runs LOW anyway.

It drives four late-game scenes through the dev hooks (`__dbg`, so it needs a dev server):

| scene | what |
| --- | --- |
| `wave18` | a busy late normal wave |
| `final` | the STARBURST at 20 % HP (its densest phase) |
| `endless` | wave 39 after one endless step (`applyEndlessStep`, as Victory -> CONTINUE) |
| `spray` | 600 extra bullets on screen |

For each scene it reports:
- rAF frame-time percentiles and the share of frames over 20 and 33 ms
- the hottest functions by self time
- **game code responsible**: every sample credited to the nearest `src/` frame above it, so native calls such as `texImage2D` or `createGain` are blamed on the game function that triggered them

```sh
npx vite --port 5187 &
heavy node tools/perf.mjs --url http://127.0.0.1:5187 [--rate 6] [--secs 12] [--scenes wave18,final,endless,spray] [--quality low]
```

## Pass 6 (2026-12-08): the per-frame game-code costs

At 6x throttle the hottest game code (share of busy main-thread time, mean of the four scenes) was:

| culprit | before | after | fix |
| --- | --- | --- | --- |
| `Hud.updateScore` | 7.1 % | ~3.4 % | The score count-up re-rendered and re-uploaded its Text texture on every frame. Now it updates at most 20 times a second while counting, and the final value always lands. |
| `audioReact.update` | 5.0 % | ~2.7 % | A 2048-point float FFT of the music bus ran every frame just to drive glows. Now it reads ~30 times a second, with the smoothing scaled to the time between reads. Beats are still handed out every frame, from the sequencer, so they stay exact. |
| `Save` getters (`num`) | 1.4 % | 0.2 % | Every `save.soundVolume` / `musicVolume` / `quality` read went to `localStorage.getItem`. The per-frame settings are now cached. `set()` updates the cache, another tab's write clears it, and `save.reloadSettings()` clears it after a direct write. Progress keys are still read fresh. |
| `GamepadBridge.poll` | 1.2 % | 0 % | It called `navigator.getGamepads()` every frame with no pad. Now it polls every 30th frame until a pad connects (`gamepadconnected`), then every frame. |
| **sum** | **14.7 %** | **~6 %** | |

Frame times on AsusRog were too noisy to compare. Other agents' Godot and bot jobs shared the CPU, so the same build swung between 22 and 100 fps from run to run. The culprit shares come from the profiler and were stable across runs, which is why the table uses them.

Still on the list (not changed, each a design decision):

- **Synthesised audio** (`src/audio/dsp.js` voices plus `sfx`): building oscillator, gain and biquad nodes per music note and per sound effect costs about 5-8 % of main-thread time in a busy fight. Pre-rendering the music loops to buffers (`OfflineAudioContext`, as `tools/render-audio.mjs` already does) would remove most of it. That changes how the adaptive music works, so it needs a decision.
- **Phaser rendering** (`batchSprite`, `GraphicsWebGLRenderer`, `bufferSubData`): the remaining top costs. The HUD and touch-control `Graphics` objects redraw only when dirty, but there are many of them.
- Check on the S22 itself: Settings > SHOW FPS during a late wave.
