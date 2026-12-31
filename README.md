# Blood Racer

My first experiment with [Blood](https://github.com/anomalyco/blood), a new systems programming language: a 3D arcade racing game that runs in the browser.

**Play:** download `play.html` and double-click it. It works offline.

## Features

- 3 tracks, 5 AI rivals, 3 difficulty levels, 1/3/5 laps
- Drifting that fills a boost bar, boost pads, grass and walls
- Minimap and saved best times

| Key | Action |
|---|---|
| Arrows / WASD | Drive |
| Space | Drift |
| Shift | Boost |
| C / G / Esc / R / M | Camera / graphics quality / pause / restart / mute |

## How it's built

The simulation (physics, tracks, AI, race rules) is written in Blood and compiled to WebAssembly. Rendering, input, menus and sound are plain JavaScript on a canvas.

## Build

Needs Blood 0.0.28, Clang 16+, `wasm-ld` and Python 3.

```sh
blood test
sh build.sh
python3 make_html.py
```


Power-ups: E uses an item, Q hops, G changes graphics quality, C switches the view.

F1 mode: tyres and pit stops (T), engine modes (1/2/3), DRS (F), wing setup and a Grand Prix circuit.
