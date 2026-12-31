// What the scenes need to know about the person beyond the engine's mask: where they are (parallax), a wide soft copy
// of the mask with the direction to the nearest edge (light), and whether the mask is still being updated.
const N = 64, STALE_S = 2.5;

export class PersonField {
  constructor(ctx) {
    this.image = { width: N, height: N, data: new Uint8Array(N * N * 4).fill(255) };
    for (let i = 0; i < N * N; i++) this.image.data[i * 4 + 1] = this.image.data[i * 4 + 2] = 128;
    this.tex = ctx.gfx.texture(this.image);
    this.soft = new Float32Array(N * N); this.a = new Float32Array(N * N); this.b = new Float32Array(N * N);
    this.x = ctx.spring(0.5, { stiffness: 14, damping: 7.5 });
    this.y = ctx.spring(0.5, { stiffness: 14, damping: 7.5 });
    this.want = [0.5, 0.5]; this.area = 0; this.age = 0; this.seen = false;
  }

  // True while masks keep coming. A frozen mask (detector gone) would cut the person off as soon as they move.
  get alive() { return this.seen && this.age < STALE_S; }

  step(f) {
    const m = f.mask;
    this.age += f.dt;
    if (!m) this.seen = false;
    else if (f.maskChanged || !this.seen) { this.#read(m); this.age = 0; this.seen = true; }
    this.px = this.x.step(this.want[0], f.dt); this.py = this.y.step(this.want[1], f.dt);
  }

  // Soft mask at a point, 0..1 across the picture.
  at(x, y) { const i = Math.floor(x * N), j = Math.floor(y * N); return i < 0 || j < 0 || i >= N || j >= N ? 0 : this.soft[j * N + i]; }

  #read({ w, h, data }) {
    const { soft, a, b, image } = this, sx = w / N, sy = h / N;
    let sum = 0, cx = 0, cy = 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { // 2 x 2 samples per cell
      const y0 = ((y + 0.25) * sy | 0) * w, y1 = ((y + 0.75) * sy | 0) * w, x0 = (x + 0.25) * sx | 0, x1 = (x + 0.75) * sx | 0;
      const v = (data[y0 + x0] + data[y0 + x1] + data[y1 + x0] + data[y1 + x1]) / 1020;
      a[y * N + x] = v; sum += v; cx += v * x; cy += v * y;
    }
    this.area = sum / (N * N);
    this.want = this.area > 0.012 ? [cx / sum / N, cy / sum / N] : [0.5, 0.5];
    const pass = (from, to, dx, dy) => {
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        let s = 0;
        for (let k = -3; k <= 3; k++) { const i = Math.min(N - 1, Math.max(0, x + k * dx)), j = Math.min(N - 1, Math.max(0, y + k * dy)); s += from[j * N + i] * (4 - Math.abs(k)); }
        to[y * N + x] = s / 16;
      }
    };
    pass(a, b, 1, 0); pass(b, a, 0, 1);
    const k = this.seen ? 0.55 : 1;
    for (let i = 0; i < N * N; i++) soft[i] += (a[i] - soft[i]) * k;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, gx = soft[y * N + Math.max(0, x - 1)] - soft[y * N + Math.min(N - 1, x + 1)], gy = soft[Math.max(0, y - 1) * N + x] - soft[Math.min(N - 1, y + 1) * N + x];
      image.data[i * 4] = soft[i] * 255; image.data[i * 4 + 1] = 128 + Math.max(-1, Math.min(1, gx * 3)) * 127; image.data[i * 4 + 2] = 128 + Math.max(-1, Math.min(1, gy * 3)) * 127;
    }
    this.tex.update(this.image);
  }
}
