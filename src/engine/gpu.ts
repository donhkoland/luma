/** WebGL2 engine. Half-float intermediates, results cached per pass so sliders only redo what changed. */
import { LAB_TO_LMS, LMS_TO_LAB, LMS_TO_WORK, LUMA, SPACES, WORK_TO_LMS, workingTo, type Mat3, type SourceSpace, type SpaceId } from './color.ts';
import { TAB, type Compiled } from './compile.ts';
import { gaussian } from './cpu.ts';
import { cropSize, cropToSource, invert, project, type Affine } from './geom.ts';
import { BLUR, DECODE, DEVELOP, FINISH, PACK, SHARPEN, VERT } from './glsl.ts';
import type { Maps } from './maps.ts';
import { MAX_MASKS, PAINT } from './mask.ts';
import type { Crop } from './params.ts';

export interface SourceImage {
  key: string;
  data: Uint8Array | Uint16Array;
  w: number; h: number;
  /** Dimensions of the original after EXIF orientation. */
  fullW: number; fullH: number;
  space: SourceSpace;
}
export interface View {
  outW: number; outH: number;
  /** Canvas pixels -> crop uv. */
  toUv: Affine;
  clipLow?: boolean; clipHigh?: boolean;
  /** Before/after divider in crop uv, or undefined. */
  split?: number;
  /** Show the image outside of the crop, dimmed (crop tool). */
  outside?: boolean;
  background?: [number, number, number];
  out?: SpaceId;
  nearest?: boolean;
  /** Tint the selection of this mask, by its place in Compiled.masks. */
  mask?: number;
}
export interface Rendered { image: ImageBitmap | null }

interface Target { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number; mips: boolean; bytes: number }
interface Entry {
  img: SourceImage; src: WebGLTexture; bytes: number; used: number;
  p0?: Target; p0key?: string; p1?: Target; p1key?: string; blur?: Target; p2?: Target; p2key?: string; final?: Target;
  maps?: { base: WebGLTexture; haze: WebGLTexture; of: Maps };
}
type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };

const col = (m: Mat3) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

export class GpuEngine {
  readonly canvas: OffscreenCanvas | HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  readonly maxSize: number;
  readonly renderer: string;
  readonly display: SpaceId;
  private progs = new Map<string, Prog>();
  private entries = new Map<string, Entry>();
  private tabs = new Map<string, WebGLTexture>();
  private luts = new Map<object, { tex: WebGLTexture; used: number }>();
  private tick = 0;
  private floatLinear: boolean;
  private budget: number;

  constructor(opts: { budgetMB?: number; display?: SpaceId } = {}) {
    const o = { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' } as const;
    let canvas: OffscreenCanvas | HTMLCanvasElement | null = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(16, 16), gl = canvas?.getContext('webgl2', o) as WebGL2RenderingContext | null | undefined;
    // Safari before 17 has no WebGL away from the page: an element that is never shown does the same.
    if (!gl && typeof document !== 'undefined') { canvas = document.createElement('canvas'); canvas.width = canvas.height = 16; gl = (canvas as HTMLCanvasElement).getContext('webgl2', o) as WebGL2RenderingContext | null; }
    this.canvas = canvas!;
    if (!gl) throw new Error('WebGL2 unavailable');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('Float render targets unavailable');
    this.gl = gl;
    this.floatLinear = !!gl.getExtension('OES_texture_float_linear');
    this.budget = (opts.budgetMB ?? 1400) * 1048576;
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    this.renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    let display: SpaceId = 'srgb';
    if (opts.display === 'p3' && 'drawingBufferColorSpace' in gl) { gl.drawingBufferColorSpace = 'display-p3'; display = 'p3'; }
    this.display = display;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindVertexArray(gl.createVertexArray());
  }
  get lost(): boolean { return this.gl.isContextLost(); }

  private prog(name: string, frag: () => string): Prog {
    let r = this.progs.get(name);
    if (r) return r;
    const gl = this.gl, p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag().replace('__LUMA__', LUMA.map((v) => v.toFixed(10)).join(','))]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    const u: Prog['u'] = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) ?? 0;
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i)!, k = a.name.replace('[0]', ''); u[k] = gl.getUniformLocation(p, a.name); }
    r = { p, u };
    this.progs.set(name, r);
    return r;
  }
  private bind(pr: Prog, name: string, unit: number, tex: WebGLTexture, target?: number) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target ?? gl.TEXTURE_2D, tex); gl.uniform1i(pr.u[name] ?? null, unit);
  }
  private texture(min: number, mag: number, target?: number): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!, k = target ?? gl.TEXTURE_2D;
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(k, t);
    gl.texParameteri(k, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(k, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(k, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(k, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (target) gl.texParameteri(k, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return t;
  }
  private target(old: Target | undefined, w: number, h: number, mips = false, format?: number): Target {
    if (old && old.w === w && old.h === h && old.mips === mips) return old;
    this.free(old);
    const gl = this.gl, tex = format ? this.texture(gl.NEAREST, gl.NEAREST) : this.texture(mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR, gl.LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, format ?? gl.RGBA16F, w, h);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h, mips, bytes: w * h * 8 * (mips ? 4 / 3 : 1) };
  }
  private free(t?: Target) { if (t) { this.gl.deleteTexture(t.tex); this.gl.deleteFramebuffer(t.fbo); } }
  private draw(t: Target | null, w: number, h: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null); gl.viewport(0, 0, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  has(key: string): boolean { return this.entries.has(key); }
  source(key: string): SourceImage | undefined { return this.entries.get(key)?.img; }
  upload(img: SourceImage): void {
    if (this.entries.has(img.key)) return;
    const gl = this.gl, wide = img.data instanceof Uint16Array;
    if (Math.max(img.w, img.h) > this.maxSize) throw new Error('Image exceeds GPU texture limit');
    const src = this.texture(gl.NEAREST, gl.NEAREST);
    if (wide) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16UI, img.w, img.h, 0, gl.RGB_INTEGER, gl.UNSIGNED_SHORT, img.data);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, img.w, img.h, 0, gl.RGB, gl.UNSIGNED_BYTE, img.data);
    // pixel data now lives on the GPU; keep only the description
    this.entries.set(img.key, { img: { ...img, data: new Uint8Array(0) }, src, bytes: img.w * img.h * (wide ? 6 : 3), used: ++this.tick });
    this.evict(img.key);
  }
  private size(e: Entry) { return e.bytes + [e.p0, e.p1, e.blur, e.p2].reduce((s, t) => s + (t?.bytes ?? 0), 0); }
  private evict(keep: string) {
    let total = [...this.entries.values()].reduce((s, e) => s + this.size(e), 0);
    for (const [k, e] of [...this.entries].sort((a, b) => a[1].used - b[1].used)) {
      if (total <= this.budget) break;
      if (k === keep) continue;
      total -= this.size(e); this.drop(k);
    }
  }
  drop(key: string): void {
    const e = this.entries.get(key), gl = this.gl;
    if (!e) return;
    [e.p0, e.p1, e.blur, e.p2].forEach((t) => this.free(t));
    if (e.maps) { gl.deleteTexture(e.maps.base); gl.deleteTexture(e.maps.haze); }
    gl.deleteTexture(e.src);
    this.entries.delete(key);
  }

  private mapTextures(e: Entry, m: Maps) {
    if (e.maps?.of === m) return e.maps;
    const gl = this.gl;
    if (e.maps) { gl.deleteTexture(e.maps.base); gl.deleteTexture(e.maps.haze); }
    const up = (d: Float32Array) => {
      const t = this.texture(gl.LINEAR, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, this.floatLinear ? gl.RGBA32F : gl.RGBA16F, m.w, m.h, 0, gl.RGBA, gl.FLOAT, d);
      return t;
    };
    return (e.maps = { base: up(m.base), haze: up(m.haze), of: m });
  }
  private tabTexture(c: Compiled): WebGLTexture {
    let t = this.tabs.get(c.key);
    if (t) return t;
    const gl = this.gl;
    t = this.texture(gl.NEAREST, gl.NEAREST);
    const all = [c, ...c.masks.map((m) => m.c)], tab = all.length > 1 ? new Float32Array(c.tab.length * all.length) : c.tab; if (all.length > 1) all.forEach((x, i) => tab.set(x.tab, i * c.tab.length));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TAB, 3 * all.length, 0, gl.RGBA, gl.FLOAT, tab);
    this.tabs.set(c.key, t);
    if (this.tabs.size > 24) { const [k, v] = this.tabs.entries().next().value!; gl.deleteTexture(v); this.tabs.delete(k); }
    return t;
  }
  private paint: { tex: WebGLTexture; keys: string[] } | null = null;
  /** One layer for each mask. Only layers whose strokes changed are sent again. */
  private paintTexture(c: Compiled): WebGLTexture {
    const gl = this.gl;
    if (!this.paint) { const tex = this.texture(gl.NEAREST, gl.NEAREST, gl.TEXTURE_2D_ARRAY); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RG8, PAINT, PAINT, MAX_MASKS); this.paint = { tex, keys: [] }; }
    const { tex, keys } = this.paint;
    c.masks.forEach((m, i) => { if (!m.paint || keys[i] === m.paint.key) return; keys[i] = m.paint.key; gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, PAINT, PAINT, 1, gl.RG, gl.UNSIGNED_BYTE, m.paint.data); });
    return tex;
  }
  private lutTexture(c: Compiled): WebGLTexture {
    const gl = this.gl, key = c.lut ?? this;
    const hit = this.luts.get(key);
    if (hit) { hit.used = ++this.tick; return hit.tex; }
    const n = c.lut?.size ?? 2, src = c.lut?.data ?? new Float32Array(24), d = new Float32Array(n ** 3 * 4);
    for (let i = 0; i < n ** 3; i++) { d[i * 4] = src[i * 3]; d[i * 4 + 1] = src[i * 3 + 1]; d[i * 4 + 2] = src[i * 3 + 2]; }
    const tex = this.texture(gl.NEAREST, gl.NEAREST, gl.TEXTURE_3D);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, n, n, n, 0, gl.RGBA, gl.FLOAT, d);
    this.luts.set(key, { tex, used: ++this.tick });
    if (this.luts.size > 40) {
      const [k, v] = [...this.luts].sort((a, b) => a[1].used - b[1].used)[0];
      gl.deleteTexture(v.tex); this.luts.delete(k);
    }
    return tex;
  }

  private decodeUniforms(pr: Prog, c: Compiled, src: WebGLTexture, space: SourceSpace, nl: number, nc: number, y0: number) {
    const gl = this.gl, t = space.trc, sl = (0.015 + 0.1 * nl) * (1.2 - 0.8 * (c.noise[1] / 100));
    gl.useProgram(pr.p); this.bind(pr, 'uSrc', 0, src);
    gl.uniformMatrix3fv(pr.u.uToWork, false, col(space.toWorking)); gl.uniform1fv(pr.u.uTrc, [t.g, t.a, t.b, t.c, t.d, t.e, t.f]);
    gl.uniform4f(pr.u.uNoise, nl, nc, -0.5 / (sl * sl), -0.5 / 0.01); gl.uniform1i(pr.u.uY0, y0);
  }
  private developUniforms(pr: Prog, c: Compiled, img: WebGLTexture, m: { base: WebGLTexture; haze: WebGLTexture } | null, maps: Maps | null, area: number[], show = -1) {
    const gl = this.gl, u = pr.u, spatial = !!m, all = [c, ...c.masks.map((x) => x.c)];
    gl.useProgram(pr.p); gl.uniform4fv(u.uArea, area);
    this.bind(pr, 'uImg', 0, img); this.bind(pr, 'uTab', 1, this.tabTexture(c)); this.bind(pr, 'uLut', 4, this.lutTexture(c), gl.TEXTURE_3D);
    this.bind(pr, 'uBase', 2, m?.base ?? img); this.bind(pr, 'uHaze', 3, m?.haze ?? img); if (m) gl.uniform3fv(u.uAir, maps!.airlight);
    for (const [k, v] of [['uToLms', WORK_TO_LMS], ['uFromLms', LMS_TO_WORK], ['uToLab', LMS_TO_LAB], ['uFromLab', LAB_TO_LMS], ['uLutTo', c.lutTo], ['uLutFrom', c.lutFrom]] as const) gl.uniformMatrix3fv(u[k], false, col(v));
    const flat = (f: (x: Compiled) => number[]) => new Float32Array(all.flatMap(f));
    gl.uniformMatrix3fv(u.aM1, false, flat((x) => col(x.m1))); gl.uniform4fv(u.aLocal, flat((x) => [x.highlights, x.shadows, x.clarity, x.texture])); gl.uniform4fv(u.aMain, flat((x) => [spatial ? x.dehaze : 0, x.sat, x.vib, x.mono]));
    gl.uniform3fv(u.aMore, flat((x) => [x.lutAmount, x.pivot, x.width])); gl.uniform3fv(u.aBal, flat((x) => x.balance)); gl.uniform3fv(u.aGrade, flat((x) => x.grade));
    gl.uniform1iv(u.aUse, all.map((x, i) => [x.useLocal && spatial, x.useA, x.useColor, x.useHue, x.useBalance, x.useCurves, x.useGrade, x.useLut && !!x.lut, i > 0 && c.masks[i - 1].idle].reduce((s, v, b) => s | (v ? 1 << b : 0), 0)));
    if (c.masks.length) {
      const ref = new Float32Array(MAX_MASKS * 15); c.masks.forEach((x, i) => ref.set(x.refs, i * 15));
      this.bind(pr, 'uPaint', 5, this.paintTexture(c), gl.TEXTURE_2D_ARRAY); gl.uniform1i(u.uCount, c.masks.length); gl.uniform1i(u.uShow, show); gl.uniform3fv(u.aRef, ref);
      gl.uniform4iv(u.aPick, c.masks.flatMap((x) => [x.kind, x.invert, x.refs.length / 3, x.paint ? 1 : 0])); gl.uniform4fv(u.aSel, c.masks.flatMap((x) => [...x.sel, x.amount]));
    }
  }

  /** Run the passes up to (not including) geometry. */
  private process(e: Entry, c: Compiled, maps: Maps | null, show = -1): void {
    const gl = this.gl, { w, h, space, fullW } = e.img, scale = w / fullW;
    gl.disable(gl.SCISSOR_TEST);
    const fade = Math.min(1, Math.max(0, (scale - 0.25) / 0.5)), nl = (c.noise[0] / 100) * fade, nc = (c.noise[2] / 100) * fade;
    const p0key = `${nl}|${nc}|${nl ? c.noise[1] : 0}`;
    if (e.p0key !== p0key) {
      e.p0 = this.target(e.p0, w, h, true);
      const wide = e.bytes === w * h * 6, pr = this.prog(`decode${wide}`, () => DECODE(wide));
      this.decodeUniforms(pr, c, e.src, space, nl, nc, 0);
      this.draw(e.p0, w, h);
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, e.p0.tex); gl.generateMipmap(gl.TEXTURE_2D);
      e.p0key = p0key; e.p1key = undefined;
    }
    const spatial = !!maps && usesMaps(c), sigma = c.sharpen[1] * scale, sharp = c.sharpen[0] > 0 && sigma >= 0.3;
    const toneNeutral = c.key === NEUTRAL_KEY.v;
    const p1key = `${c.key}|${spatial}|${show}`;
    if (toneNeutral) { if (e.p1key !== p1key) { e.p1key = p1key; e.p2key = undefined; } }
    else if (e.p1key !== p1key) {
      e.p1 = this.target(e.p1, w, h, true);
      const pr = c.masks.length ? this.prog('develop-masks', () => DEVELOP(false, true)) : this.prog('develop', () => DEVELOP(false));
      this.developUniforms(pr, c, e.p0!.tex, spatial ? this.mapTextures(e, maps!) : null, maps, [0, 0, w, h], show);
      this.draw(e.p1, w, h);
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, e.p1.tex); gl.generateMipmap(gl.TEXTURE_2D);
      e.p1key = p1key; e.p2key = undefined;
    }
    const toned = toneNeutral ? e.p0! : e.p1!;
    e.final = toned;
    if (sharp) {
      const p2key = c.sharpen.join();
      if (e.p2key !== p2key) {
        e.blur = this.target(e.blur, w, h); e.p2 = this.target(e.p2, w, h, true);
        const k = gaussian(sigma), pad = [...k, ...new Array(9 - k.length).fill(0)];
        const a = this.prog('blur', () => BLUR); gl.useProgram(a.p);
        this.bind(a, 'uImg', 0, toned.tex); gl.uniform1fv(a.u.uK, pad); gl.uniform1i(a.u.uR, k.length - 1); this.draw(e.blur, w, h);
        const b = this.prog('sharpen', () => SHARPEN); gl.useProgram(b.p);
        this.bind(b, 'uImg', 0, toned.tex); this.bind(b, 'uH', 1, e.blur.tex); gl.uniform1fv(b.u.uK, pad); gl.uniform1i(b.u.uR, k.length - 1);
        gl.uniform3f(b.u.uS, (c.sharpen[0] / 100) * 1.5, 0.03 + 0.27 * (c.sharpen[2] / 100), c.sharpen[3] / 100); this.draw(e.p2, w, h);
        gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, e.p2.tex); gl.generateMipmap(gl.TEXTURE_2D);
        e.p2key = p2key;
      }
      e.final = e.p2;
    }
  }

  /** Render an uploaded source into the shared canvas. Call transfer() or read() right after. */
  render(key: string, c: Compiled, crop: Crop, maps: Maps | null, v: View): void {
    const e = this.entries.get(key), gl = this.gl;
    if (!e) throw new Error('Source not uploaded');
    e.used = ++this.tick;
    const show = v.mask !== undefined && c.masks[v.mask] ? v.mask : -1; this.process(e, c, maps, show);
    const { fullW, fullH } = e.img, edge = Math.max(fullW, fullH);
    if (this.canvas.width !== v.outW || this.canvas.height !== v.outH) { this.canvas.width = v.outW; this.canvas.height = v.outH; }
    const pr = this.prog('finish', () => FINISH), u = pr.u;
    gl.useProgram(pr.p);
    this.bind(pr, 'uImg', 0, e.final!.tex); this.bind(pr, 'uBefore', 1, e.p0!.tex);
    const mag = v.nearest ? gl.NEAREST : gl.LINEAR;
    for (const [unit, t] of [[0, e.final!], [1, e.p0!]] as const) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag); }
    const m = cropToSource(fullW, fullH, crop), [cw, ch] = cropSize(fullW, fullH, crop), sp = SPACES[v.out ?? this.display];
    gl.uniform3f(u.uViewX, v.toUv[0], v.toUv[1], v.toUv[2]); gl.uniform3f(u.uViewY, v.toUv[3], v.toUv[4], v.toUv[5]);
    gl.uniform3f(u.uCropX, m[0], m[1], m[2]); gl.uniform3f(u.uCropY, m[3], m[4], m[5]); gl.uniform3f(u.uCropW, m[6], m[7], m[8]); gl.uniform2f(u.uSize, fullW, fullH);
    gl.uniformMatrix3fv(u.uOut, false, col(workingTo(sp.id))); gl.uniform3f(u.uOutTrc, sp.trc.g, sp.trc.d > 0 ? 1 : 0, 0);
    gl.uniform4fv(u.uVig, c.vignette); gl.uniform1f(u.uAspect, cw / ch);
    const cell = 1 + (c.grain[1] / 100) * 3, a0 = project(m, 0.5, 0.5), a1 = project(m, 0.5 + v.toUv[0], 0.5), perPx = (crop.tf ? Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) : Math.hypot(v.toUv[0] * m[0], v.toUv[0] * m[3])) || 1; // original px per canvas px
    gl.uniform4f(u.uGrain, 4000 / edge / cell, (c.grain[0] / 100) * 0.18 * Math.min(1, (cell * edge) / 4000 / Math.max(perPx, 1)), c.grain[2] / 100, c.grain[0] > 0 ? 1 : 0);
    gl.uniform2f(u.uClip, v.clipLow ? 1 : 0, v.clipHigh ? 1 : 0); gl.uniform1f(u.uSplit, v.split ?? -1); gl.uniform1f(u.uH, v.outH);
    gl.uniform3fv(u.uBack, v.background ?? [0.0627, 0.0627, 0.0627]); gl.uniform1i(u.uShowOutside, v.outside ? 1 : 0); gl.uniform1f(u.uTint, show >= 0 ? 0.55 : 0);
    this.draw(null, v.outW, v.outH);
    this.evict(key);
  }
  /**
   * Same result as cpu.ts develop(): the whole photograph at full size, 16-bit RGB, before geometry.
   * Works in strips with 32-bit float intermediates, so memory stays small and precision matches the CPU.
   * `fill` uploads source rows; `emit` receives finished rows, top to bottom.
   */
  async developFull(img: Omit<SourceImage, 'key' | 'data' | 'fullW' | 'fullH'> & { wide: boolean }, c: Compiled, maps: Maps | null, o: { out: SpaceId; crop: Crop }, fill: (put: (y: number, rows: number, d: Uint8Array | Uint16Array) => void) => void | Promise<void>, emit: (y: number, rows: number, d: Uint16Array) => void | Promise<void>, stripRows = 512): Promise<void> {
    const gl = this.gl, { w, h, space, wide } = img;
    if (Math.max(w, h) > this.maxSize) throw new Error('Image exceeds GPU texture limit');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('32-bit render targets unavailable');
    while (gl.getError()) { /* start clean */ }
    const src = this.texture(gl.NEAREST, gl.NEAREST), T: Record<string, Target | undefined> = {}, e = {} as Entry;
    try {
      gl.texStorage2D(gl.TEXTURE_2D, 1, wide ? gl.RGB16UI : gl.RGB8, w, h);
      await fill((y, rows, d) => { gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, src); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, rows, wide ? gl.RGB_INTEGER : gl.RGB, wide ? gl.UNSIGNED_SHORT : gl.UNSIGNED_BYTE, d); });
      gl.disable(gl.SCISSOR_TEST);
      const nl = c.noise[0] / 100, nc = c.noise[2] / 100, sigma = c.sharpen[1], sharp = c.sharpen[0] > 0 && sigma >= 0.3, tone = c.key !== NEUTRAL_KEY.v;
      const k = sharp ? gaussian(sigma) : new Float64Array(1), kern = [...k, ...new Array(9 - k.length).fill(0)], pad = sharp ? Math.max(1, k.length - 1) : 0;
      const m = maps && usesMaps(c) ? this.mapTextures(e, maps) : null, sp = SPACES[o.out], inv = invert(cropToSource(w, h, o.crop)), [cw, ch] = cropSize(w, h, o.crop), edge = Math.max(w, h), cell = 1 + (c.grain[1] / 100) * 3;
      const F = gl.RGBA32F, pw = Math.ceil((w * 3) / 4), tight = pw * 4 === w * 3;
      for (let y0 = 0; y0 < h; y0 += stripRows) {
        const y1 = Math.min(h, y0 + stripRows), a = Math.max(0, y0 - pad), b = Math.min(h, y1 + pad), rows = b - a, n = y1 - y0;
        T.p0 = this.target(T.p0, w, rows, false, F); this.decodeUniforms(this.prog(`decode${wide}`, () => DECODE(wide)), c, src, space, nl, nc, a); this.draw(T.p0, w, rows);
        let last = T.p0;
        if (tone) { T.p1 = this.target(T.p1, w, rows, false, F); this.developUniforms(c.masks.length ? this.prog('develop-masks-exact', () => DEVELOP(true, true)) : this.prog('develop-exact', () => DEVELOP(true)), c, last.tex, m, maps, [0, a, w, h]); this.draw(T.p1, w, rows); last = T.p1; }
        if (sharp) {
          T.blur = this.target(T.blur, w, rows, false, F); T.p2 = this.target(T.p2, w, rows, false, F);
          const q = this.prog('blur', () => BLUR); gl.useProgram(q.p); this.bind(q, 'uImg', 0, last.tex); gl.uniform1fv(q.u.uK, kern); gl.uniform1i(q.u.uR, k.length - 1); this.draw(T.blur, w, rows);
          const r = this.prog('sharpen', () => SHARPEN); gl.useProgram(r.p); this.bind(r, 'uImg', 0, last.tex); this.bind(r, 'uH', 1, T.blur.tex); gl.uniform1fv(r.u.uK, kern); gl.uniform1i(r.u.uR, k.length - 1);
          gl.uniform3f(r.u.uS, (c.sharpen[0] / 100) * 1.5, 0.03 + 0.27 * (c.sharpen[2] / 100), c.sharpen[3] / 100); this.draw(T.p2, w, rows); last = T.p2;
        }
        T.out = this.target(T.out, pw, n, false, gl.RGBA16UI);
        const f = this.prog('pack', () => PACK), u = f.u; gl.useProgram(f.p); this.bind(f, 'uImg', 0, last.tex);
        gl.uniform4i(u.uStrip, w, y0, y0 - a, 0); gl.uniform3f(u.uInvX, inv[0], inv[1], inv[2]); gl.uniform3f(u.uInvY, inv[3], inv[4], inv[5]); gl.uniform3f(u.uInvW, inv[6], inv[7], inv[8]);
        gl.uniformMatrix3fv(u.uOut, false, col(workingTo(sp.id))); gl.uniform3f(u.uOutTrc, sp.trc.g, sp.trc.d > 0 ? 1 : 0, 0); gl.uniform4fv(u.uVig, c.vignette); gl.uniform1f(u.uAspect, cw / ch);
        gl.uniform4f(u.uGrain, 4000 / edge / cell, (c.grain[0] / 100) * 0.18 * Math.min(1, (cell * edge) / 4000), c.grain[2] / 100, c.grain[0] > 0 ? 1 : 0);
        this.draw(T.out, pw, n);
        let px: Uint16Array;
        if (gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.UNSIGNED_SHORT) { px = new Uint16Array(pw * 4 * n); gl.readPixels(0, 0, pw, n, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, px); }
        else { const wideRead = new Uint32Array(pw * 4 * n); gl.readPixels(0, 0, pw, n, gl.RGBA_INTEGER, gl.UNSIGNED_INT, wideRead); px = Uint16Array.from(wideRead); }
        const err = gl.getError(); if (err || gl.isContextLost()) throw new Error(`Graphics error ${err}`);
        if (!tight) { const t = new Uint16Array(w * 3 * n); for (let y = 0; y < n; y++) t.set(px.subarray(y * pw * 4, y * pw * 4 + w * 3), y * w * 3); px = t; }
        await emit(y0, n, px);
      }
    } finally { gl.deleteTexture(src); Object.values(T).forEach((t) => this.free(t)); if (e.maps) { gl.deleteTexture(e.maps.base); gl.deleteTexture(e.maps.haze); } }
  }
  transfer(): ImageBitmap { return (this.canvas as OffscreenCanvas).transferToImageBitmap(); }
  /** Put the picture just rendered on a canvas of the page, which keeps it. */
  present(to: HTMLCanvasElement, w: number, h: number, whole = false): void {
    const b = 'transferToImageBitmap' in this.canvas ? this.transfer() : null; to.width = w; to.height = h;
    if (b && whole) { to.getContext('bitmaprenderer')!.transferFromImageBitmap(b); return; }
    to.getContext('2d', this.display === 'p3' ? { colorSpace: 'display-p3' } : undefined)!.drawImage(b ?? (this.canvas as HTMLCanvasElement), 0, 0); b?.close();
  }
  /** RGBA rows, bottom-up. */
  read(): Uint8Array {
    const gl = this.gl, b = new Uint8Array(this.canvas.width * this.canvas.height * 4);
    gl.readPixels(0, 0, this.canvas.width, this.canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, b);
    return b;
  }
  dispose(): void { [...this.entries.keys()].forEach((k) => this.drop(k)); this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
import { compile } from './compile.ts';
import { defaults } from './params.ts';
const usesMaps = (c: Compiled): boolean => c.useLocal || c.dehaze !== 0 || c.masks.some((m) => m.c.useLocal || m.c.dehaze !== 0);
const NEUTRAL_KEY = { v: compile(defaults()).key };

export const fitView = (w: number, h: number): Affine => [1 / w, 0, 0, 0, 1 / h, 0];
