import { run, testImage } from './helpers.ts';
const w = 3000, h = 2000, src = testImage(w, h);
const time = (n: string, p: object) => { const t = performance.now(); run(src, w, h, p); const d = performance.now() - t; console.log(n.padEnd(28), `${d.toFixed(0)} ms / 6 MP  ->  ${(d * 4 / 1000).toFixed(1)} s / 24 MP`); };
time('neutral', {}); time('light', { exposure: 0.3, contrast: 20 });
time('preset (color+curves)', { hslS: [-10, 0, 0, 0, 0, 0, 0, 5], curveRGB: [[0, 0.05], [1, 1]], calib: [10, 0, 0, 0, 0, 0, 0] });
time('everything', { exposure: 0.3, contrast: 20, shadows: 30, highlights: -30, clarity: 20, dehaze: 10, hslS: [-10, 0, 0, 0, 0, 0, 0, 5], curveRGB: [[0, 0.05], [1, 1]], grade: [220, 20, 0, 0, 0, 0, 40, 10, 0, 0, 0, 0, 50, 0], sharpen: [40, 1, 25, 0], grain: [20, 25, 50], vignette: [-20, 50, 0, 50] });
