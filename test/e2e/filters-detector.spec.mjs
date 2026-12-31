// A GPU that calculates wrongly without an error (seen on a tablet: filters ran, but never found a face).
import { test, expect } from '@playwright/test';
import { startHarness } from './harness.mjs';

let h;
test.beforeAll(async () => { h = await startHarness(); });
test.afterAll(() => h.close());

// `sees` says who finds a face in which picture; the drawn test face is 256 x 256.
const detector = `
const face = { faceLandmarks: [[{ x: .5, y: .5, z: 0 }]], faceBlendshapes: [], facialTransformationMatrixes: [] };
const none = { faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] };
export const ImageSegmenter = {};
export const FaceLandmarker = { async createFromOptions(files, { baseOptions: { delegate } }) {
  return { detectForVideo: (image) => (window.sees(delegate, image.width === 256) ? face : none), close() { window.gone.push(delegate); } };
} };`;

async function run(browser, sees, pictures) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.route('**/vision_bundle.mjs', (r) => r.fulfill({ contentType: 'text/javascript', body: detector }));
  await page.goto(new URL('/filters/registry.js', (await h.newCall()).caller).href);
  const out = await page.evaluate(async ([source, n]) => {
    window.gone = [];
    window.sees = eval(source);
    const { VisionCore } = await import('/filters/vision-core.js');
    const core = new VisionCore();
    core.software = false; // the test browser itself has no graphics card
    await core.load({ face: true });
    const picture = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
    const notes = [];
    let found = 0, delegate = null;
    for (let i = 0; i < n; i++) {
      const r = await core.run(picture, { face: true });
      notes.push(...(r.notes ?? [])); found += r.faces.length; delegate = r.delegate.face;
    }
    return { notes, found, delegate, closed: window.gone };
  }, [sees, pictures]);
  await ctx.close();
  return out;
}

test('a GPU that does not find the test face is replaced by the CPU at once', async ({ browser }) => {
  const r = await run(browser, "(d) => d === 'CPU'", 3);
  expect(r).toMatchObject({ delegate: 'CPU', found: 3, closed: ['GPU'] });
  expect(r.notes.join()).toContain('NOT found');
});

test('a GPU that finds the test face, but nobody in the camera picture, is replaced as well', async ({ browser }) => {
  const r = await run(browser, "(d, test) => test || d === 'CPU'", 40);
  expect(r).toMatchObject({ delegate: 'CPU', closed: ['GPU'] });
  expect(r.found).toBeGreaterThan(10);
});

test('nobody in front of the camera: the GPU stays, and the second detector goes', async ({ browser }) => {
  const r = await run(browser, '(d, test) => test', 80);
  expect(r).toMatchObject({ delegate: 'GPU', found: 0, closed: ['CPU'] });
});
