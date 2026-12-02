# Typescape

I wanted to drag my cursor through the water on my desktop and leave a wake. That’s how I ended up teaching dots to swim.

Typescape is a wallpaper studio for the Mac. Start with a photo or a scene, try it in ASCII, Braille, dither, or paint, then let it run behind your desktop icons.

[![A cursor cuts a wake through a field of dots in Ripple](docs/ripple.gif)](https://typescape-wallpapers.adc-acampos.chatgpt.site/edits/ripple/)

[Try Ripple in your browser](https://typescape-wallpapers.adc-acampos.chatgpt.site/#ripple-copper) · [Watch a train go from Studio to desktop](https://typescape-wallpapers.adc-acampos.chatgpt.site/mac/last-service/)

```text
photo or scene → treatment → motion → Mac wallpaper
                                    ↳ PNG / GIF / video / live HTML
```

## Quickstart

From the repo root, serve the Studio with Python 3. The browser version works without installing anything else.

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Open [localhost:8080](http://127.0.0.1:8080). Choose **Library → Ripple**, set **React → Pointer**, and sweep the cursor across the water. Lift your hand and watch the rings travel.

## On your Mac

You’ll need Node.js 22 or newer, npm, stable Rust, and the Xcode command line tools. The deployment target is macOS 13. From the repo root, run:

```sh
npm ci
bash scripts/package-macos.sh build
open src-tauri/target/release/bundle/macos/Typescape.app
```

Choose **Set wallpaper** and close the Studio window. The scene keeps running behind your icons. Stop it or reopen Studio from the Typescape menu bar icon. [Memory and frame timings for six wallpapers](docs/PLAYBACK-PERFORMANCE.md)

## A few scenes

| Last Service | Herbarium | Cypress Court |
| --- | --- | --- |
| ![A train on an elevated line at night](dist/art/last-service-thumb.webp) | ![Pale branching seaweed on cyanotype blue](dist/art/herbarium-thumb.webp) | ![White steps and cypress trees in a blue courtyard](dist/art/cypress-court-thumb.webp) |
| A late train crosses the viaduct. | The branches of an Anna Atkins cyanotype sway in a current. | Wait on the steps. A cat lives here. |

To use your own picture, choose **New → Photo**. Local editing and exports work offline. For local scene recipes, open **AI → Ollama**, choose an installed model, and click **Connect**. A vision model like `qwen2.5vl:7b` can suggest three treatments for your photo. OpenAI and OpenRouter can generate new artwork with your own key. Cloud generation sends your prompt and any attached reference to the provider you choose. [See one reference and three local Ollama treatments](docs/ollama-moth.jpg)

## Where to poke

| If you want to change… | Start here |
| --- | --- |
| What a dot does when the cursor passes | [Renderer](dist/renderer.js) |
| What goes into a saved wallpaper | [Scene format](dist/scene.js) |
| How the wallpaper sits behind Finder | [Mac window](src-tauri/native/wallpaper_window.m) |
| How the pixel football feels off-center | [Playroom engine](dist/playroom-engine.js) · [Playtest notes](docs/PLAYTEST.md) |

Run the Studio tests with `npm run check`. On macOS, run the native tests with `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`.

## Credits and license

The app code is MIT. The bundled artwork has separate terms. The rendering credits cover asciify, glif, and gifenc. [Code license](LICENSE) · [Artwork and photo credits](ARTWORK.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
