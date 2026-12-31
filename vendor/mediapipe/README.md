Vendored (not built) third-party files for the video filters (`filters/`). Unmodified, byte for byte. Loaded lazily from
this app's own origin when a filter that needs them is chosen; the CSP allows no other host.

| File | Source | SHA-256 |
| --- | --- | --- |
| `vision_bundle.mjs` | npm `@mediapipe/tasks-vision` 0.10.35 | `55d7ab624fbb70dcc5adc4ae6d7ea9cfcb569139d3dbfbf2b1deafcb966bc0fe` |
| `vision_wasm_internal.js` | same package, `wasm/` | `e7fd9858e8e8f221d9b96eddc11f8e077f263e0b7bbd79d3cbe882b134274f8c` |
| `vision_wasm_internal.wasm` | same package, `wasm/` | `6a5c64584c2ab61c763b6e204afbdbc7ce1caf7f5216187322bca8df94f646bc` |
| `face_landmarker.task` | https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| `selfie_segmenter.tflite` | https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite | `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b` |

- Package: https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.35.tgz, SHA-256
  `84597a25e13d123b5f4cbe768bb72e97a2c28c7a465f0ace287d8cbe5246bff0`, npm integrity
  `sha512-HOvadwVRE6JC+45nyYhmnywnr5h/J8KZvOeUNVOG9q/0875pZgItznFB9bRTvLc264YSJqiZ1NsIpCStJw/egg==`.
- License: Apache-2.0 (declared in the package's `package.json`; the text in `LICENSE` is taken from the 1.5.0 package,
  because 0.10.35 ships none). The models are published by Google for MediaPipe.

**Do not update to 1.x without reading this.** From 1.0.0 on, MediaPipe Tasks sends usage metrics to Google
(`odml.pa.googleapis.com/v1/log`; "Privacy Notice" in its README). This app promises that nothing leaves the device, so
0.10.35, the last release without that uploader, is pinned on purpose. The CSP would block the request anyway, but the
code should not try. `test/filters/run.mjs real` fails if any request leaves the origin.

Only the SIMD build is vendored: every browser that has the WebGL2 and OffscreenCanvas this feature needs also has
WebAssembly SIMD (Chrome 91, Firefox 89, Safari 16.4). Elsewhere loading fails and the call continues without filters.
