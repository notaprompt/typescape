# Playtesting a Playroom study

For a quick test, open **Typescape Playroom.html** in a browser. For the creator kit, unzip the whole folder and open **index.html**. Use **Open file…** to try **Carbon paper.study.json**, then draw a slow curve and a quick flick. Playback, editing, and export work offline.

1. **Choose a moment to test.** Write one sentence about what someone should see or feel. For example, “A short stroke on my trackpad should leave a legible ink trail, even when I lift my finger.”
2. **Make the draft.** Open Playroom, choose a study, and follow its playfield instructions. Give it a name, adjust Ink and Pace, and play it. Use **Reset field** to try the same gesture again. Choose **Export study** and send the JSON and your one-sentence brief to a reviewer.
3. **Put it in someone else’s hands.** The reviewer chooses **Open file…** in Playroom and opens the study JSON on their laptop. Ask them to try it once without coaching, repeat the gesture on their trackpad, and describe what changed on screen. For a missed input, record the starting position, the gesture, the expected result and what happened instead.
4. **Check access.** Try using the controls with the keyboard. Check focus visibility, the playfield instructions, Pause and Reset. Repeat with the system’s reduced-motion preference enabled. At a narrow window width or with browser zoom increased, check whether the playfield and the feedback controls remain usable. Record the device, browser and settings with any problem.
5. **Return a decision.** Under **Human review**, choose **Bug**, **Wish**, **Design note**, or **Ready to feature**, then describe what you observed. Choose **Export review** and send that JSON back to the creator. It carries the exact settings at export, the engine revision, and the UTC review time. If you want to suggest a faster or slower pace, review the original first and export the adjustment as a separate study.
6. **Replay and revise.** The maintainer opens the review JSON, reproduces the reported gesture, and decides whether to revise the study, feature it, or keep it as a draft. After a change, export the revised study and ask the reviewer to repeat the same check. In the Mac app, use **Library → Presets → Pixel football → Open file…** to open the review, then **Set live wallpaper** to play those settings behind your desktop. **Library → Saved → Save live wallpaper** exports the playing study. Keep the review JSON for its comments and date. Featuring a study takes a separate editorial decision.

## Remix the behavior

For football, run the pointer tip a few pixels beside the center ball, then sweep directly through it. The first pass should leave the ball where it is. A straight strike sends it forward and an off-center strike deflects it to the side. Park the cursor in the path of a rolling ball to check that it continues rolling. Try both the browser field and the Mac desktop study.

Open **source/playroom.html** from the extracted kit. It reads the editable JavaScript and CSS beside it. Edit a file, save, and reload the page. In a code editor or coding assistant, start with a specific interaction, such as “Make a slow stroke leave a broad carbon rub and a fast stroke leave a broken line. Keep the keyboard drawing path usable.”

| For this change | Start here in `source/playroom-engine.js` |
| --- | --- |
| Brush marks | `PlayroomEngine.mark(from, to, pressure)` draws on the persistent paper layer. `drawPaper` creates the background. |
| Ball and pitch | `sweep(a, b, t)` detects contact, `kick` sets velocity, and `roll(dt)` moves the ball and resolves goals. `drawPitch` draws the field. |
| Paddle, returns, and rival | `rally(dt)` advances the ball, checks paddle hits and updates the score. `drawCourt` creates the court. |
| Input, timing, and appearance | `pointer(e)` and `key(e, down)` handle input. `tick(t)` advances the simulation and `paint()` draws it. |

Keep the controller contract intact. `new PlayroomEngine(canvas, onStatus)` accepts a canvas and a score/status callback. The controller calls `configure({mode, ink, pace})`, `reset()`, `setPaused(boolean)`, and `dispose()`. Desktop playback can feed `setPointer(x, y)` with coordinates from 0 to 1 measured from the top left, then call `clearPointer()` when the pointer leaves. Keep rendering local and preserve pause, keyboard input, and cleanup. Edit control labels and play instructions in `playroom.js` and `playroom.html`, and workbench styling in `playroom.css`.

When you change how a study plays or renders, give your build a distinct `engineRevision` in **source/playroom-review.js**, such as `carbon-brush-1`. Study JSON carries the title, mode, ink, pace, and revision. The playable code travels with your build. The official `playroom-2` engine opens `playroom-1` settings with the updated football contact model. Reopening and exporting an unchanged review preserves its original date and revision. Editing the feedback creates a review for the current engine. For a custom revision, send the matching playable build with the JSON.

Run `python3 package-playroom.py` in the extracted kit with Node on your path to rebuild the single-file **index.html** and **Playroom Creator Kit.zip**. Send that index and the exported study together. Have a human play the exact revision and return a review JSON. The maintainer replays it and makes a separate decision to feature or publish the work.

## Reviewing a Studio wallpaper

For artwork made in the regular Studio, use **Export → Scene pack** to share a `.typescape-pack`. The reviewer opens it through **Library → Import**, selects the wallpaper from **Saved**, and tries the framing, treatments and motion on their display. For an interactive wallpaper, include which Pointer or Music setting you used. Send the scene name, reproduction steps and recommendation back to the creator with the pack. The pack includes the artwork, so choose material you intend to share.
