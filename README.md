# Typescape

i wanted my cursor to leave a wake behind my desktop icons. ended up teaching the dots to swim.

[![A cursor cuts through a dark field of glyphs. Bright rings spread out behind it.](docs/ripple.gif)](https://typescape-wallpapers.adc-acampos.chatgpt.site/#ripple-copper)

Mouse first. Then the beat comes in. Bass turns the rings copper, and the high notes catch the edges in cyan.

[Watch Ripple with sound](https://typescape-wallpapers.adc-acampos.chatgpt.site/edits/ripple/) · [Download the clip](docs/ripple-pointer-music.mp4) · [Try it with your cursor](https://typescape-wallpapers.adc-acampos.chatgpt.site/#ripple-copper)

Typescape is a wallpaper studio for Mac. Give it a photo, describe a scene, or pick one from the library. You can edit and export in a browser, too.

```text
photo / prompt / library
          │
          ▼
        scene ── pick a treatment, tune the motion
          ├── run behind your Mac icons
          ├── export a PNG, GIF, video or animated HTML
          └── save as scene JSON to edit again
```

## Requirements

- **Browser Studio** — Python 3 to serve the files locally.
- **Mac app** — macOS 13 or later, Node.js 22+, npm, Rust stable and the Xcode command line tools.

## Quickstart

```sh
git clone https://github.com/notaprompt/typescape.git
cd typescape
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

1. Open [Studio on localhost](http://127.0.0.1:8080). Choose **Library → Ripple**.
2. Select **Pointer** and drag through the water. For sound, switch to **Music** and choose **Open audio**, **Microphone**, or **System audio** on Mac. Kicks make wide rings, sustained mids draw a current, and bright attacks send small pairs across the water. If your speakers are quiet, try **Mic sensitivity → +6 dB**.
3. For your own picture, choose **New → Photo → Add photo → Use photo**. In **Adjust**, set **Render** to **Creature** and **Characters** to **Braille**. To keep a loop, choose **Export → GIF maker → Make GIF → Download GIF**.

To put a scene on your Mac desktop, build the app from a second terminal in the repo root.

```sh
npm ci
bash scripts/package-macos.sh build
open src-tauri/target/release/bundle/macos/Typescape.app
```

Choose **Set wallpaper**, then close the Studio window. The wallpaper keeps playing. Use the Typescape menu bar icon to stop it or get back to Studio.

For something you can play, open **Library → Presets**. Pixel football is in **Featured**. Catch the edge of the ball with your cursor for an angled shot. **Interactive** has Ink trail and Table tennis. Each of the three has a **Set wallpaper** button on Mac.

## The look

Same frame from *Hollow Current* in all three. Look at the lit windows and the reflection below them.

| ASCII | Braille | Dither |
| --- | --- | --- |
| ![The reservoir shaded in rows of characters](docs/hollow-current/hollow-ascii-thumb.webp) | ![The same station windows picked out in dots](docs/hollow-current/hollow-braille-thumb.webp) | ![The same water broken into bands of dither](docs/hollow-current/hollow-dither-thumb.webp) |

[See all six treatments full-size](https://typescape-wallpapers.adc-acampos.chatgpt.site/mac/#modes)

In the Mac app, **AI → Ollama** connects to a model on your machine. I gave `qwen2.5vl:7b` one moth photo and asked for three treatments. [See the photo and all three results](docs/ollama-moth.jpg)

Ollama picks settings for built-in scenes and photos. The train in *Last Service* comes from a painted carriage composited over a wet street. Its motion is part of the bundled film. [Watch the edit on Mac](https://typescape-wallpapers.adc-acampos.chatgpt.site/mac/last-service/)

Local editing and exports work offline. For a new still image, Studio can send your prompt and attached reference to OpenAI or OpenRouter using your own key.

## Inside the repo

| Start here | What it does |
| --- | --- |
| [Renderer](dist/renderer.js) | Draws the dots and the wake that follows your cursor. |
| [Scene format](dist/scene.js) | Holds the settings you can save, share and edit. |
| [Mac window](src-tauri/native/wallpaper_window.m) | Places the wallpaper behind Finder’s icons. |
| [Playroom engine](dist/playroom-engine.js) | Handles the collision when your cursor kicks the pixel football. |

Run `npm run check` for the Studio tests. On Mac, run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` for the native tests. [Memory and frame timings](docs/PLAYBACK-PERFORMANCE.md) · [Playroom notes](docs/PLAYTEST.md)

If you’re here for the dots, I love how 0xSero builds a figure out of just two tones. [ascii-art](https://github.com/0xSero/ascii-art)

## License

The app code is MIT. The bundled artwork has its own terms and artist credits. [Code license](LICENSE) · [Artwork](ARTWORK.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
