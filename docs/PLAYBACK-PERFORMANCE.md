# What a wallpaper costs to draw

## Ripple and the MacBook camera area, 0.1.25

In the Studio editor, Ripple draws 30 frames per second while quiet and targets 60 for 450 ms after pointer movement, a keyboard impulse, or audible input. The wave simulation and scene clock run at the same speed in both states. At a 1716 × 710 backing resolution on the M5 Pro, two quiet runs at a fixed 60 fps used 16–18% of one CPU core. The same scene at 30 fps used 11–12%. In separate runs of the adaptive editor, the canvas drew 30 frames per second at rest and 57–59 during continuous input with about 60 display callbacks per second. Input to completed paint took 19 ms at the 95th percentile in the focused sweep.

On the built-in display, WindowServer initially showed the previous Hollow Current film window 16 points in from the left and 10 from the top. With AppKit’s opening animation disabled, the new window covered all 1728 × 1117 points from its first observed appearance through three seconds of sampling. On both sides of the camera, the visible menu bar took on the blue of the matched desktop picture. A foreground window covered the area below the menu bar, so those lower rows were checked separately from the desktop compositor layers. This physical test covered one display, Space, and film.

## Browsing the Library, 0.1.24

On a MacBook Pro with an M5 Pro and 48 GB of memory, opening the Library took a median of 133 ms to show a moving Last Service preview. The test used an isolated WebKit 26.5 session with a 1200 × 820 viewport. The editor was paused and one Library card played at a time.

| State | Physical memory across four WebKit test processes |
| --- | ---: |
| Paused editor before browsing | 108 MiB |
| Library playing Last Service | 136 MiB |
| Editor 12 seconds after the 72nd open and close | 128.5 MiB |

The last row comes from a repeat run with a cold baseline of 108.4 MiB. Across 72 cycles, the Library disposed of all 360 thumbnail renderers. Weak references showed that every tracked renderer and detached video had been collected after the final close. There were no remaining large thumbnail canvas buffers. The processes retained about 20 MiB above their starting footprint and used 0.03% of one CPU core after settling. These measurements cannot identify what WebKit retained internally.

Separately, the installed Mac app with its Ripple editor visibly playing and desktop playback stopped measured 227.4 MiB of physical memory across Studio and its three WebKit processes. Over 14 seconds they averaged 21.6% of one CPU core.

## Studio with the screen locked, 0.1.22

On a MacBook Pro with an M5 Pro and 48 GB of unified memory, freshly reopened Studio and its three WebKit processes used about **76.1 MiB of physical memory** with the screen locked and the desktop wallpaper player stopped. Together they averaged **0.06% of one CPU core** over 14.1 seconds.

| Process | Median physical footprint | Mean CPU, % of one core |
| --- | ---: | ---: |
| Studio | 27.1 MiB | 0.06% |
| WebKit GPU | 12.4 MiB | 0.00% |
| WebKit Networking | 4.5 MiB | 0.00% |
| WebKit WebContent | 32.1 MiB | 0.00% |

The measurement used 15 readings at roughly one-second intervals from macOS `proc_pid_rusage`. The memory total sums the four per-process medians. CPU uses elapsed user and system CPU time, rounded to two decimals. A visible animated editor, a running wallpaper, system composition and battery use each need a separate measurement.

## Offscreen Metal rendering, 0.1.17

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

## Studio open in the background, 0.1.18

On the same Mac with Studio open in the background and the native wallpaper player stopped, Studio and its three WebKit processes had a combined median physical footprint of **175.6 MiB** (range 174.8–175.8 MiB). I sampled each process’s macOS physical-footprint counter once per second for 12 samples. The editor state differed from the locked-screen test above.

## Try a scene on your Mac

Build the app, open a Library preset, and choose **Export → Scene JSON**. Run the following from the repository root, with your exported file in place of `donut.typescape.json`.

```sh
helper="src-tauri/target/release/bundle/macos/Typescape.app/Contents/Helpers/Typescape Metal Donut.app/Contents/MacOS/TypescapeMetalDonut"
node -e 'const fs = require("node:fs"); const { scene } = JSON.parse(fs.readFileSync(process.argv[1])); process.stdout.write(JSON.stringify(scene))' donut.typescape.json | /usr/bin/time -l "$helper" --studio --benchmark
```

For one of the native photo presets above, add `--photo` to the helper arguments. The result prints frame timing followed by macOS memory statistics. The benchmark runs without applying a wallpaper.
