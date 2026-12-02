# What a wallpaper costs to draw

I measured six Library wallpapers on a MacBook Pro with an M5 Pro, a 20-core GPU and 48 GB of unified memory, running macOS 26.6.2. Each test used the Metal helper from the 0.1.17 arm64 release build, with the preset’s original settings at 3456 × 2234 pixels.

| Wallpaper | Frame time, p95 | Peak helper footprint |
| --- | ---: | ---: |
| Donut | 0.31–0.65 ms | 138.6–138.7 MiB |
| Ripple (ambient) | 0.59–0.68 ms | 139.1–139.3 MiB |
| Moonlit moth | 0.53–0.55 ms | 141.0–141.1 MiB |
| Delay Line | 0.60–0.66 ms | 147.6 MiB |
| First Snow at the Torii | 0.50–0.65 ms | 156.8–156.9 MiB |
| Cypress Court | 0.53–0.70 ms | 173.3 MiB |

Each row spans three fresh launches. The helper warms up with 10 frames, then draws 120 frames into a private Metal texture. Frame timing includes command encoding and waiting for the GPU to finish. The scene clock advances at 30 Hz while the benchmark renders as fast as possible. Peak footprint comes from macOS `/usr/bin/time -l` over the helper’s whole lifetime, including startup.

On the same Mac with the installed 0.1.18 Studio open in the background and the native wallpaper player stopped, Studio and its three WebKit processes had a combined median physical footprint of **175.6 MiB** (range 174.8–175.8 MiB). I sampled each process’s macOS physical-footprint counter once per second for 12 samples. This is an editor measurement. An active wallpaper and the system compositor have additional costs. Desktop frame pacing and battery life require a longer on-screen run.

## Try a scene on your Mac

Build the app, open a Library preset, and choose **Export → Scene JSON**. Run the following from the repository root, with your exported file in place of `donut.typescape.json`.

```sh
helper="src-tauri/target/release/bundle/macos/Typescape.app/Contents/Helpers/Typescape Metal Donut.app/Contents/MacOS/TypescapeMetalDonut"
node -e 'const fs = require("node:fs"); const { scene } = JSON.parse(fs.readFileSync(process.argv[1])); process.stdout.write(JSON.stringify(scene))' donut.typescape.json | /usr/bin/time -l "$helper" --studio --benchmark
```

For one of the native photo presets above, add `--photo` to the helper arguments. The result prints frame timing followed by macOS memory statistics. The benchmark runs without applying a wallpaper.
