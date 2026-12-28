// Draws the application icon: an aperture-like tonal step wedge inside a dark plate.
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
const bars = [0.16, 0.34, 0.55, 0.78, 1].map((v, i) => { const g = Math.round(255 * v * 0.93), h = 80 + i * 52; return `<rect x="${96 + i * 66}" y="${400 - h}" width="56" height="${h}" fill="rgb(${g},${g},${g})"/>`; }).join('');
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="76" fill="#101010"/>${bars}</svg>`);
const png = (n) => sharp(svg, { density: 144 }).resize(n, n).png().toBuffer();
writeFileSync('src/app/static/icon.png', await png(512)); writeFileSync('src/app/static/icon-192.png', await png(192));
const sizes = [16, 24, 32, 48, 64, 128, 256], imgs = await Promise.all(sizes.map(png)), head = Buffer.alloc(6 + 16 * sizes.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4); let at = head.length;
sizes.forEach((s, i) => { const o = 6 + i * 16; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(imgs[i].length, o + 8); head.writeUInt32LE(at, o + 12); at += imgs[i].length; });
writeFileSync('build/icon.ico', Buffer.concat([head, ...imgs])); writeFileSync('build/icon.png', await png(1024));
