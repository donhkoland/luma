/** QR code, version 3-L, bytes: enough for the address and code of a pairing (53 characters). */
const N = 29, DATA = 55, EC = 15;
const mul = (a: number, b: number): number => { let r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 128 ? 0x11d : 0); } return r; };
export const qr = (text: string): boolean[][] => {
  const b = new TextEncoder().encode(text); if (b.length > 53) throw new Error('Too long for this code');
  const bits: number[] = [], add = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  add(4, 4); add(b.length, 8); b.forEach((v) => add(v, 8)); add(0, Math.min(4, DATA * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const d: number[] = []; for (let i = 0; i < bits.length; i += 8) d.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (let p = 0xec; d.length < DATA; p ^= 0xec ^ 0x11) d.push(p);
  let g = [1]; for (let i = 0, x = 1; i < EC; i++, x = mul(x, 2)) g = [...g, 0].map((v, k) => v ^ (k ? mul(g[k - 1], x) : 0));
  const r = [...d, ...Array(EC).fill(0)] as number[]; for (let i = 0; i < DATA; i++) { const f = r[i]; for (let k = 0; k <= EC; k++) r[i + k] ^= mul(g[k], f); }
  const all = [...d, ...r.slice(DATA)], m: (boolean | null)[][] = Array.from({ length: N }, () => Array(N).fill(null)), put = (x: number, y: number, v: boolean) => { if (x >= 0 && y >= 0 && x < N && y < N) m[y][x] = v; };
  for (const [X, Y] of [[0, 0], [N - 7, 0], [0, N - 7]]) for (let y = -1; y < 8; y++) for (let x = -1; x < 8; x++) { const c = Math.max(Math.abs(x - 3), Math.abs(y - 3)); put(X + x, Y + y, c !== 2 && c < 4); }
  for (let y = -2; y < 3; y++) for (let x = -2; x < 3; x++) put(22 + x, 22 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  for (let i = 8; i < N - 8; i++) { put(i, 6, i % 2 === 0); put(6, i, i % 2 === 0); }
  let f = 0b01000; for (let i = 0; i < 10; i++) f = (f << 1) ^ ((f >> 9) * 0x537); f = ((0b01000 << 10) | f) ^ 0x5412; // level L, mask 0
  const F = (i: number) => ((f >> i) & 1) === 1; for (let i = 0; i < 6; i++) put(8, i, F(i)); put(8, 7, F(6)); put(8, 8, F(7)); put(7, 8, F(8)); for (let i = 9; i < 15; i++) put(14 - i, 8, F(i));
  for (let i = 0; i < 8; i++) put(N - 1 - i, 8, F(i)); for (let i = 8; i < 15; i++) put(8, N - 15 + i, F(i)); put(8, N - 8, true);
  let i = 0; for (let x = N - 1; x > 0; x -= 2) { if (x === 6) x = 5; for (let v = 0; v < N; v++) for (let j = 0; j < 2; j++) { const X = x - j, Y = ((x + 1) & 2) === 0 ? N - 1 - v : v; if (m[Y][X] !== null) continue; const on = i < all.length * 8 && ((all[i >> 3] >> (7 - (i & 7))) & 1) === 1; i++; m[Y][X] = on !== ((X + Y) % 2 === 0); } }
  return m as boolean[][];
};
/** One path, drawn on white with the quiet zone readers need. */
export const qrPath = (m: boolean[][]): string => m.flatMap((r, y) => r.flatMap((v, x) => (v ? [`M${x + 4} ${y + 4}h1v1h-1z`] : []))).join('');
