# Writing a video filter

A filter is one object in the `filters` array of a group file (`group-tiere.js`, `group-mimik.js`,
`group-hintergrund.js`, `group-kunst.js`). It contains only its own art and logic; detection, smoothing, frame pacing,
quality steps, camera switches and the life cycle belong to the engine. `reference.js` has one complete, tested example
per kind, `test/filters/demos.js` uses every other helper.

```js
export const filters = [{
  id: 'fox',                                  // a-z 0-9 dashes, unique; bunny, sparkle, princess, ice-princess, snowman,
                                              // mouse-ears, pup, braid, ladybug replace the old drawing in classic.js
  name: { de: 'Fuchs', en: 'Fox' }, icon: '🦊',
  category: 'tiere',                          // tiere | mimik | hintergrund | kunst
  needs: { face: true, mask: false, gl: true },
  create(ctx) {                               // once per activation: build textures, geometry, sprites, state here
    return { draw(f) { /* every frame */ }, dispose() { /* only what ctx did not create */ } };
  },
}];
```

`needs` decides what is loaded and run, so ask only for what you use: `face` (landmarks, 2 faces), `mask` (person mask),
`gl` (any of the GPU calls below). Without `gl: true` the filter must work with `f.ctx` alone and then also runs on
devices without WebGL2. A filter with `gl: true` is reported as unsupported there.

## Rules

- Allocate in `create`, not in `draw`. No timers, no `Math.random`, no `Date`, no DOM, no network, no sound.
  Time is `f.t`, randomness is `ctx.rand`.
- Order inside `draw`: **GPU calls first, then `f.ctx`**. The first use of `f.ctx`, `f.person` drawing or
  `f.behindPerson` closes the GPU part of the frame; a GPU call after it throws.
- `draw` must cope with no face, one or two faces, faces that appear and vanish, a missing mask (`f.hasMask` false for
  the first moments), any size and orientation. Never assume 640x480. Sizes come from `face.size` or `f.unit`.
- Fade with `face.presence`. `f.solid` and `f.faceMesh` do it themselves, 2D drawing needs `c.globalAlpha = face.presence`.
- Per-face state goes into arrays indexed by `face.slot` (0 or 1).
- An exception in `draw` shows the plain camera picture for that frame; after 5 in a row the filter is switched off.
- Everything made through `ctx` is freed by the engine. After a lost WebGL context `create` runs again.
- The picture is NOT mirrored (it is what the other side sees, and today the local preview shows the same). L and R mean
  left and right **in the image**, never the person's own left.
- Original art only, no likeness of brands, characters or people. Kid-friendly. No "beautifying", no skin-tone change
  that imitates ethnicity.

## ctx, given to create()

| | |
|---|---|
| `ctx.canvas(w, h, draw?)` | cached drawing (sprite): `draw(c, w, h)` paints once |
| `ctx.faceCanvas(size, draw)` | canvas in the layout of the face texture: `draw(c, uv, size)`, `uv(i)` = `{x, y}` of landmark i, `uv.path(ids)` starts a path. Use 512, at most 1024. `run.mjs uv` prints the numbered map |
| `ctx.gfx.texture(canvas, {mipmap, repeat, nearest})` | GPU texture, `.update(canvas)`, `.w`, `.h`. Colours are premultiplied. Use `mipmap: true` for face textures. `ctx.gfx` is null without WebGL |
| `ctx.gfx.geometry(shape)` | uploads a shape from `ctx.geo` |
| `ctx.geo` | `sphere(r)`, `cone(r, h)`, `cylinder(rTop, rBottom, h)`, `disc(r)`, `torus(R, r)` (ring in the x-y plane), `lathe([[radius, y], ...])`, `tube([[x,y,z], ...], radius or fn(0..1))`, `extrude([[x,y], ...], depth)`, `transform(shape, {at, rot, scale})`, `merge(...shapes)`. cone, cylinder and lathe stand on y = 0 and rise to negative y. At most 65535 vertices |
| `ctx.particles({max, gravity, drag, wind})` | pool, see below |
| `ctx.spring(value, {stiffness, damping})` | `.step(target, f.dt)` returns the value; for wobbling ears, hats, pop-ups |
| `ctx.rand()` | seeded: `rand()` 0..1, `rand(a)`, `rand(a, b)`, `rand.pick(list)`, `rand.int(a, b)` |
| `ctx.clamp, lerp, smoothstep, easeOutBack, loops` | small maths; `loops`: landmark loops `oval, eyeL, eyeR, lipsOuter, lipsInner, browL, browR` |
| `ctx.onDispose(fn)` | for anything else that must be undone |

## f, given to draw()

`f.w f.h` size in pixels, `f.source` the untouched camera picture (draw it into a tiny `ctx.canvas` to measure the room
light, not every frame), `f.mask` the raw person mask `{w, h, data}` or null with `f.maskChanged` when it is new, `f.unit` the shorter side, `f.t` seconds since the filter started, `f.dt` seconds since the last
frame (0 to 0.1), `f.faces` (0 to 2, the person at the back first), `f.face` the front one or null, `f.hasMask`, `f.gl`, `f.detail` 2 = full, 1 = reduced,
0 = weak phone. `detail` can change at any time: use it for loop counts, octaves, number of extras.

Image coordinates everywhere: pixels, origin top left, y down, **z towards the camera**, in pixels too.

### Faces

- `face.id` (new for every newly found face), `face.slot`, `face.presence` 0..1, `face.age` seconds.
- `face.size`: temple-to-temple width in pixels, does not shrink when the head turns. The unit for all sizes.
- `face.roll` > 0 clockwise in the image, `face.yaw` > 0 looks to the image right, `face.pitch` > 0 looks down. Radians.
- `face.p(i)` landmark i (0 to 477) as `{x, y, z}`; `face.points` the raw Float32Array; `face.mean(ids)`;
  `face.path(c, ids)` starts a 2D path through landmarks.
- `face.anchor.<name>`: `eyeL eyeR irisL irisR browL browR forehead hairline noseBridge noseTip noseBase cheekL cheekR
  templeL templeR mouth mouthL mouthR mouthTop mouthBottom lipTop lipBottom chin jawL jawR center crown`.
- **Head space**: `face.at(x, y, z)` gives the image position of a point fixed to the head, `face.local(c, x, y, z,
  draw)` a flat 2D plane fixed there (1 unit = face width, so `lineWidth` is about 0.02). Origin between the temples,
  x right, y down, z forward:

  | point | x, y, z | point | x, y, z |
  |---|---|---|---|
  | temples | ±0.5, 0, 0 | nose tip | 0, 0.07, 0.65 |
  | hairline | 0, -0.50, 0.45 | mouth corners | ±0.16, 0.33, 0.44 |
  | eyes | ±0.21, -0.13, 0.41 | mouth middle | 0, 0.32, 0.52 |
  | brows | ±0.26, -0.29, 0.45 | chin | 0, 0.66, 0.44 |
  | cheeks | ±0.31, 0.09, 0.39 | top of the hair | 0, about -0.85, -0.1 |

  Glasses need z of at least 0.5, hats y of about -0.6, ears on the head about (±0.36, -0.72, 0).
- `face.matrix`: MediaPipe's own 4x4 head matrix (column major, centimetres) or null. Normally not needed.

### Expressions

`face.expr`, each 0..1 and already corrected for the person's neutral face: `mouthOpen smile browUp browDown pucker
cheekPuff blinkL blinkR blink` (`blink` = both eyes). Use these for continuous movement.

`face.trigger.<same names>` for events: `{active, justOn, justOff, heldFor}` with hysteresis (on above 0.5, off below
0.3). `justOn` is true for exactly one frame. A child's normal blink takes about 0.15 s: for a deliberate wink ask for
`heldFor > 0.25`. `face.blend('jawLeft')` reads any of the 52 raw blendshapes (names in `face.js`, sides from the
person's view).

### GPU calls (`needs.gl`)

- **`f.pass(glsl, uniforms)`** full-frame shader. Write `vec4 effect(vec2 uv)`; uv 0..1 from the top left. Passes chain:
  `u_frame` is the picture so far, `u_camera` the untouched one. Available without declaring: `u_res u_texel u_time
  u_detail u_hasMask`, `person(uv)` (1 = person, refined along the picture's edges, 1 everywhere without a mask),
  `aspect(uv)` (centred, square units), `luma hash hash2 noise fbm hsv2rgb rgb2hsv over PI`. Declare your own uniforms and pass
  numbers, booleans, arrays or textures (from `ctx.gfx.texture` or `f.blurred`). Arrays: `uniform vec4 u_a[8]` with a flat
  array of 32 numbers. The GLSL string must be constant: every new string is a new program. Budget: about 25 texture reads
  per pixel in total, fewer at detail 0. Alpha of the result is ignored.
- **`f.blurred({radius, exclude, from})`** blurred copy as a texture. `radius` relative to the short side (up to 0.06),
  `exclude: 'person'` keeps the person from bleeding into the background (`'background'` the reverse), `from: 'frame'`
  blurs the picture so far. The next call with the same options reuses the texture: two different radii in one frame need
  different `key` strings (`{ key: 'wide' }`).
- **`f.warp([{x, y, r, dx, dy, scale, twist}, ...])`** local distortion in pixels: `scale` > 1 enlarges, `dx, dy` moves,
  `twist` in radians, `rx, ry` instead of `r` for ellipses. 16 points cost one pass.
- **`f.faceMesh(face, options)`** a texture on the skin, moving with every muscle. `texture`, `alpha`, `blend: 'normal' |
  'multiply' | 'screen' | 'add'`, `shade` 0..1 (takes over light and wrinkles of the real face; 0.6 to 0.8 looks painted
  instead of pasted), `feather` (fades surfaces that turn away, default 0.35), `color: [r, g, b]` multiplied into the texture (room light), `holes: {eyes: true, mouth: true}`.
  Without `texture` the mesh shows the picture itself; with `displace: (i, p) => {}` you move its vertices (`p.x, p.y, p.z`
  in pixels; use `face.head` columns or `face.at` differences for directions, so that it stays right when the head turns)
  and keep the outer `loops.oval` still to avoid a seam.
- **`f.solid(space, geometry, options)`** lit 3D shape. `space` is a face (coordinates in head space) or
  `f.worldSpace(x, y, pixelsPerUnit, {rot, z, alpha, push})` for free-floating things (`z: f.w` puts them in front of heads; `push: face.push` for parts that belong to a head).
  `at [x,y,z]`, `rot [x,y,z]` in radians, `scale` number or [x,y,z], `color [r,g,b]` 0..1, `texture`, `alpha`, `gloss`
  0..1, `glow` 0..1 (unlit), `rim`, `toon`, `hidden: true` (invisible, but covers what is behind it). Heads hide what is behind them. Draw transparent parts last.
  All solids in a row share one anti-aliased layer, so do not alternate them with passes.

### 2D calls

- **`f.ctx`** CanvasRenderingContext2D in image pixels, on top of the GPU picture. State is reset every frame. Avoid
  `ctx.filter` and large `shadowBlur`: Safari lacks the first, both are slow on phones. Paint glows into a sprite.
- **`f.behindPerson((c) => { ... })`** paints between background and person (`needs.mask`; wings, rays, a sun). The
  person's camera pixels are drawn again on top, so do it before other 2D drawing, and not after GPU effects that changed
  the person. For that case use a `pass` with `person(uv)`.
- **`f.person`** the cut-out person as a canvas of frame size, or null. For clones, stickers, shadows.

### Particles

`emit({x, y, vx, vy, life, size, grow, rot, spin, alpha, kind})` in pixels and seconds (returns null when the pool is full),
`step(f.dt, f.detail)`, `draw(c, sprite)` with a canvas, an array of canvases chosen by `kind`, or `(c, p) => {}` drawing
around 0,0. Scale speeds with `face.size` or `f.unit`. Emit by time, not per frame, or the count depends on the frame rate.

## Worked examples, one per kind

Copy from `reference.js`; all four are drawn by `run.mjs sheet ref`.

1. **Mesh overlay** `ref-mesh`: tiger paint (`faceCanvas` + `faceMesh`) with solid ears on springs and a nose.
2. **Expression driven** `ref-expression`: hearts while the mouth is open, a crown that jumps with the brows. 2D only.
3. **Background** `ref-background`: animated night sky behind the person.
4. **Full-frame shader** `ref-shader`: comic with ink lines and halftone dots.

The smallest complete one, background blur:

```js
const BLUR = 'uniform sampler2D u_soft; vec4 effect(vec2 uv) { return vec4(mix(texture(u_soft, uv).rgb, texture(u_frame, uv).rgb, person(uv)), 1.0); }';
create: () => ({
  draw(f) { if (f.hasMask) f.pass(BLUR, { u_soft: f.blurred({ radius: 0.04, exclude: 'person' }) }); },
  dispose() {},
})
```

## Test bench

No server needed; the pages get the real CSP of `Caddyfile.selfservice`. Silent and headless.

```sh
export E2E_CHROMIUM="$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell"
node test/filters/run.mjs sheet fox group:tiere --out <folder>     # contact sheet PNG; look at it
node test/filters/run.mjs sheet fox --poses frontal,turned,tilted,mouth,smile,blink,two,none,close,far --size 480x640
node test/filters/run.mjs sheet fox --detail 0                     # the weakest quality step
node test/filters/run.mjs sheet fox --poses frontal --scale 1      # one large picture
node test/filters/run.mjs leak fox                                 # 100 switches, GPU objects must be equal
node test/filters/run.mjs loss fox                                 # WebGL context lost and restored
node test/filters/run.mjs real fox --poses mouth,two               # real models on a synthetic camera
node test/filters/run.mjs math | uv                                # tracking numbers | numbered face texture map
node test/filters/run.mjs overview                                 # one picture of every filter
npx playwright test filters                                        # the real page: picker, calls, practice mode, guards
node --test test/filters-*.test.mjs                                # registry, delivery, tracking, governor
```

A filter is done when `sheet` (default poses, `--detail 0`, `--size 480x640`), `leak` and `loss` end with OK, and you have
looked at the pictures. In the `mouth`, `smile` and `blink` poses the expression starts after 0.5 s; `--seconds` sets how
long the clip runs before the picture is taken. `run.mjs` exits with 1 on shader errors, exceptions, CSP violations and
requests to other hosts, and prints the browser console. The synthetic face has no real skin, hair or light: it proves
geometry and logic, not how a filter looks on a real person.

## How the engine works (for changes to it)

`video-filters.js` owns the tracks, `picker.js` shows the choice, `engine.js` the loop and the output canvas, `vision*.js` the models, `face.js`
tracking, `gfx.js` WebGL, `governor.js` quality, `registry.js` the list.

- **Output is a 2D canvas**, not the WebGL one. It survives a lost context without a new video track, 2D overlays need no
  upload, and filters without GPU work skip WebGL. Price: one GPU copy per frame.
- **Detection runs in a classic worker** (MediaPipe's loader needs `importScripts`), on the page only where workers are
  missing. One detection at a time; while it runs, frames are drawn with predicted positions. When a detection takes less
  than about 24 ms the engine draws exactly the measured frame instead ("sync"), so overlays cannot lag at all.
- **Two heads**: `order.js` decides who is in front (colours where they overlap, then chin height and size) and pushes the
  other head back in depth. Paint of the rear face stops at the front head.
- **Smoothing** is One-Euro per landmark in units of the face size, plus a short prediction for fast movement.
- **Models are warmed up while loading** with a drawn face: the first GPU detection otherwise stalled for seconds.
- GPU delegate first. If it needs more than 30 ms per detection the CPU is measured as well while loading, and the faster
  one stays. The CPU also takes over if the GPU task cannot be created, throws, or hangs for 6 s.
- **Loading** happens on the page side: model files are fetched once and handed over as bytes, so a new worker needs no
  second download. Only silence ends a download (40 s without a byte), not its total length. A filter that is running keeps
  its detector while the next one loads. If the worker dies, a new one starts on the CPU, then the page thread; if that
  fails too, the next choice tries again from the start.
- **A lost WebGL context** shows the plain camera. A choice made meanwhile is drawn when the context is back; after 8 s
  without it the filter is given up with a message.
- A frame is skipped while the GPU still works on the previous one (fence), so a slow GPU builds up no delay.
- **Governor** steps: 1280 / 960 / 640 / 480 px longest side with falling detection rate and detail. Down after 1.5 s below
  24 fps (or below 92 % of what the camera delivers), up after 6 s of slack, later each time it was a mistake.
- **Hidden page**: browsers stop frame callbacks. A 100 ms watchdog keeps drawing (browsers may slow it to 1 per second)
  and restarts the loop when the page returns.
- `filterStats()` in `video-filters.js` returns frame rate, level, detection time, delegate and live GPU objects.
