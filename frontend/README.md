# SM64 Replay Viewer

Plays Super Mario 64 input replays in the browser with the WASM build from
[sm64-binds](https://github.com/Gumbo64/sm64-binds). You supply your own US
ROM once (it's cached in IndexedDB).

## Using it

- **Load a replay**: drop a file, pick a bundled example, or paste a URL.
  Links like `/sm64-viewer/?m64=<url>&start=<frame>` open a replay directly at
  a frame.
- **Formats**: raw input files (4 bytes per frame: big-endian buttons, stick
  x, stick y, as written by sm64-AI-binds) and Mupen64 `.m64`
  files (0x400-byte `M64\x1A` header) are detected automatically.
- **Playback**: play/pause, single frames, 0.25×–16× or max speed, timeline
  scrubbing, jump to a frame. Sound plays at 1× only.
- **Going backwards** reloads the page and fast-forwards to the target frame:
  the emulator can't rewind, and a fresh page is the reliable way to free the
  old instance (640 MB of WASM memory).
- **Panels**: HUD (frame, time, stars, course/area, position, speeds), the
  current controller input, a timeline strip of stick and A/B/Z activity, and
  an event list (stars, course/area changes) with click-to-seek.

| Key | Action |
|---|---|
| Space / k | play / pause |
| → / . | next frame |
| ← / , | previous frame (reloads) |
| Shift + ←/→ | ±10 s |
| + / − (or ] / [) | speed |
| Home / End | start / end |
| f · h · p | fullscreen · HUD · side panel |

## Examples

`public/replays/index.json` is the start screen's timeline, shown oldest
first and grouped by day. Each entry has a `title` and a `date`, an ISO
timestamp in UTC (`"2026-10-18T10:04:00Z"`) that the page shows in the
viewer's own time zone, or a plain date (`"2026-01-29"`) for an entry with no
known time of day, plus any of:

- `file`, `start`: a replay in `public/replays/`, opened at frame `start`
- `description`: a line of text
- `table`: `{ "columns": [...], "rows": [[...]], "highlight": [rowIndex], "note": "..." }`
  (a row is an array of cells, or `{ "cells": [...], "file", "start" }` to make
  the row open that replay: it gets a ▶ Play button and the whole row is clickable)
- `links`: `[{ "label", "url" }]`; `video` adds a "Watch the video" link
- `image`, `alt`: a path under `public/` or a URL
- `important`: `true` marks the entry with ★ and keeps it under "Important only"
- `regions`: annotated frame ranges of the replay (on an entry or a table row
  with a `file`), e.g. where a search script hands over to the next phase:
  `[{ "from": 1690, "to": 2904, "label": "Route to BoB", "note": "...", "color": "#f59e0b" }]`.
  `to` defaults to the next region's `from` (or the end), `note` and `color`
  are optional. They show as a labelled track above the timeline (click one to
  jump to its start), a chip over the picture naming the current one (hidden
  with the HUD), and a list in the side panel. Links to the file
  (`?m64=...`) get them too.

Entries without `file` (results, notes) get a hollow dot on the timeline.

## Development

```
npm install
npm run dev      # http://localhost:5173/sm64-viewer/
npm run build    # dist/, deployed to GitHub Pages by .github/workflows
```

The game comes from `sm64-binds-frontend` (on this branch the local checkout
`../../sm64-binds-jp/javascript`, through package.json's `file:` dependency,
which needs `npm install` run in that checkout too). To use
another checkout (and so its game build), set `SM64_BINDS_FRONTEND` to its
path, e.g. `SM64_BINDS_FRONTEND=../../sm64-binds/javascript npm run dev`.

### ROMs and game versions

The viewer keeps each ROM it's given in its own IndexedDB database
(`sm64-viewer-roms`, keyed `us` / `jp`; `src/lib/roms.js`), after checking
it with the package's `detectRomVersion`. The package itself holds one
current ROM and the game build made from it, so before a replay starts
`activateVersion` makes the replay's version the current one (`storeROM`
when it changes, `updateWASMs` otherwise). A ROM stored by an older viewer
(the package's own entry) is adopted on first load. Which version a replay
opens on is decided in `src/lib/version.js` (`?version=`, else the `.m64`
header's country code at `0xE8` or ROM CRC at `0xE4`, else US for the site's
own runs, else the version used last). Switching version reloads the page
like a rewind, with the version in the pending store. When the link's
`?version=` or the `.m64` header names a version whose ROM isn't stored, the
replay plays on the stored one with a notice ("Made for JP, playing on US",
and a link to add that ROM), and the link keeps the version it named. The
tree and cell views' collision geometry reads the US ROM (its offsets are
the US ROM's).

Tabs share one current ROM: the package keeps a single one, and starting the
game reads its version and its build separately. So a tab that switches
version while another tab's game is starting can make that game come up on
the wrong version. The viewer checks the started game's `get_version()`
against the version it activated and, if they differ, activates its version
again and reloads at the same frame (once per tab session; after that it
shows an error asking for a reload). Games already running are unaffected.

`npm run test:lib` runs the version-choice unit tests, and
`npm run test:versions` checks the whole thing in Chromium (Playwright,
under `xvfb-run`): the gate rejects other files; with only the US ROM, a
JP movie plays on US with the notice, keeps `version=jp` in its link and
adds the JP ROM from the notice; a TAS opens on US; the switch reloads it on
JP at the same frame, where Mario's position differs; and `&version=` links
open on that version. It
needs both ROMs (`SM64_ROM`, default `sm64-binds/baserom.us.z64`;
`SM64_ROM_JP`, default `baserom.jp.z64` beside the checkouts) and
`sm64-binds/tas`; `SHOTS=<dir>` saves screenshots (fallback, US, JP).

### TAS tests

`npm run test:tas` plays the four TASVideos runs from `sm64-binds/tas` to the
end in the viewer (Chromium, driven by Playwright) and checks they end where
the headless build ends them: stars, course, area and Mario's position. It
uses the local `sm64-binds-jp/javascript` and a ROM at
`sm64-binds/baserom.us.z64` (`SM64_ROM`, `SM64_TAS_DIR` and
`SM64_BINDS_FRONTEND` override them; `TAS=2016M` picks runs). The game needs
WebGL, which headless Chromium lacks, so it runs under `xvfb-run`. It takes
about 20 minutes, mostly the two 120-star runs.

### MP4 export

`src/lib/exporter.js` (UI in `src/components/ExportDialog.jsx`, loaded on
first use) exports any regions and frame ranges of the open replay, joined in
frame order, into one MP4 with the overlays drawn in:

- **Frames**: it steps the viewer's own emulator one frame at a time at the
  chosen size and copies each picture right after the step, in the same task
  (the WebGL canvas is cleared once shown). The overlays are drawn on a 2D
  canvas over it, and the result is encoded with WebCodecs. Gaps between
  segments are fast-forwarded; a segment that starts before the current
  frame reloads the page first (as seeking back does), with the dialog's
  settings kept in the pending store.
- **Sound**: the browser build plays sound through SDL's Emscripten glue,
  whose ScriptProcessorNode pulls buffers from SDL's queue, and the game
  makes a little more or less sound each frame depending on how full the
  queue is. During an export the real AudioContext is suspended and the
  exporter calls that node's `onaudioprocess` itself with a stand-in buffer,
  1/30 s worth per frame. So the game makes the same sound it makes at 1×, in
  step with the frames. This relies on the glue in
  `sm64-binds-frontend`'s `sm64.us.js` (`Module.SDL2.audio.scriptProcessorNode`);
  if a new Emscripten changes it, export falls back to no sound.
- **Codecs and file**: H.264 + AAC when the browser can encode them, else VP9 +
  Opus (Chromium without proprietary codecs, as Playwright's is), muxed by
  `mp4-muxer`. With `showSaveFilePicker` (Chrome, Edge) the file streams to
  disk; elsewhere it's built in memory and downloaded.

Code: `src/lib/player.js` drives the emulator (timing, seeking, events),
`src/lib/m64.js` parses replays, `src/components/` is the UI.

## Search-tree snapshots

The tree view's static exports (`tools/export_tree.py` output) are not in the repo: they are served from
https://sm64-trees.pages.dev, deployed by the `Trees` workflow from the tag `trees-2026-11-26`. For local files
copy them to `public/trees/` (git-ignored) and run with `VITE_TREES_URL=/sm64-viewer/trees/`.
