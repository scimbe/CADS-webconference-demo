// Classic worker on purpose: the MediaPipe loader uses importScripts, which module workers do not have.
let core = null;
let loading = Promise.resolve();

self.onmessage = ({ data }) => {
  // Only loads wait for each other. A detection must not queue behind the preparation of another model: the filter that
  // is still running needs it.
  const job = data.op === 'load' ? (loading = loading.then(() => load(data), () => load(data))) : run(data);
  job.catch((e) => {
    data.bitmap?.close();
    self.postMessage({ id: data.id, error: String(e?.message || e) });
  });
};

async function load({ id, needs, delegate, models }) {
  core ??= new (await import('./vision-core.js')).VisionCore({ onBuild: (on) => self.postMessage({ building: on }) });
  await core.load(needs, delegate, models);
  self.postMessage({ id, result: { delegate: { ...core.delegate } } });
}

async function run({ id, needs, bitmap }) {
  const result = await core.run(bitmap, needs);
  bitmap.close();
  const transfer = [];
  for (const f of result.faces ?? []) transfer.push(f.points.buffer, f.blend.buffer);
  if (result.mask) transfer.push(result.mask.data.buffer);
  self.postMessage({ id, result }, transfer);
}
