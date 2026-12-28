/** Shaders. Same operations, order and constants as cpu.ts. */
export const VERT = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID<<1)&2), float(gl_VertexID&2)); gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`;

const COMMON = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp usampler2D;
const vec3 LUMA = vec3(__LUMA__);
float enc1(float x){ return x <= 0.0 ? 0.0 : x <= 0.0031308 ? x*12.92 : 1.055*pow(x, 1.0/2.4) - 0.055; }
float dec1(float x){ return x <= 0.0 ? 0.0 : x <= 0.04045 ? x/12.92 : pow((x+0.055)/1.055, 2.4); }
vec3 enc3(vec3 c){ return vec3(enc1(c.r), enc1(c.g), enc1(c.b)); }
vec3 dec3(vec3 c){ return vec3(dec1(c.r), dec1(c.g), dec1(c.b)); }
float smooth1(float a, float b, float x){ float t = clamp((x-a)/(b-a), 0.0, 1.0); return t*t*(3.0-2.0*t); }
`;

/** Pass 0: decode the source into working-space linear light and remove noise. */
export const DECODE = (wide: boolean) => `${COMMON}
uniform ${wide ? 'usampler2D' : 'sampler2D'} uSrc; uniform mat3 uToWork; uniform float uTrc[7]; uniform vec4 uNoise; // luma, chroma, 1/2sl, 1/2sc
out vec4 o;
float trc(float x){ return x >= uTrc[4] ? pow(max(uTrc[1]*x+uTrc[2], 0.0), uTrc[0]) + uTrc[3] : uTrc[5]*x+uTrc[6]; }
vec3 px(ivec2 p){
  p = clamp(p, ivec2(0), textureSize(uSrc, 0)-1);
  vec3 v = vec3(texelFetch(uSrc, p, 0).rgb)${wide ? '/65535.0' : ''};
  return uToWork * vec3(trc(v.r), trc(v.g), trc(v.b));
}
uniform int uY0; // first source row of this strip
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy)+ivec2(0,uY0); vec3 c = px(p);
  if (uNoise.x > 0.0 || uNoise.y > 0.0) {
    vec3 e = enc3(c); float y = enc1(dot(c, LUMA)), ly = y; vec3 ch = e - y;
    if (uNoise.x > 0.0) { float s = 0.0, q = 0.0;
      for (int j=-2;j<=2;j++) for (int i=-2;i<=2;i++) { float v = enc1(dot(px(p+ivec2(i,j)), LUMA)), d = v-y, m = exp(float(i*i+j*j)*-0.2 + d*d*uNoise.z); s += v*m; q += m; }
      ly += (s/q - y)*min(1.0, uNoise.x*1.5); }
    if (uNoise.y > 0.0) { vec3 s = vec3(0.0); float q = 0.0;
      for (int j=-4;j<=4;j+=2) for (int i=-4;i<=4;i+=2) { vec3 n = px(p+ivec2(i,j)); float v = enc1(dot(n, LUMA)), d = v-y, m = exp(float(i*i+j*j)*-0.05 + d*d*uNoise.w); s += (enc3(n)-v)*m; q += m; }
      ch += (s/q - ch)*uNoise.y; }
    c = dec3(ly + ch);
  }
  o = vec4(c, 1.0);
}`;

/** Bilinear lookup in full float precision; texture units only use 8 bits for the position between texels. */
const EXACT = `vec4 mapAt(sampler2D s, vec2 uv){ ivec2 n = textureSize(s, 0); vec2 t = max(uv*vec2(n)-0.5, 0.0), f = floor(t), a = t-f; ivec2 i = min(ivec2(f), n-1), j = min(i+1, n-1);
  return mix(mix(texelFetch(s, i, 0), texelFetch(s, ivec2(j.x, i.y), 0), a.x), mix(texelFetch(s, ivec2(i.x, j.y), 0), texelFetch(s, j, 0), a.x), a.y); }`;

/** Weight of a mask. Mirrors select() in cpu.ts. */
const SELECT = `precision highp sampler2DArray;
uniform sampler2DArray uPaint; uniform int uCount, uShow; uniform ivec4 aPick[8]; // kind, invert, colours, painted
uniform vec4 aSel[8]; uniform vec3 aRef[40];
float chosen(vec3 c, vec2 uv, int i){
  ivec4 p = aPick[i]; vec4 s = aSel[i]; float v = 0.0;
  if (p.x == 1) { float e = enc1(dot(c, LUMA)); v = smooth1(s.x-s.z, s.x, e)*(1.0-smooth1(s.y, s.y+s.z, e)); }
  else if (p.x == 0 && p.z > 0) { vec3 lab = uToLab*cbrt3(uToLms*c); float q = 1e9; for (int k=0;k<p.z;k++) { vec3 d = (lab-aRef[i*5+k])*s.yxx; q = min(q, dot(d, d)); } v = 1.0-smooth1(1.0-s.z, 1.0+s.z, sqrt(q)); }
  if (p.y == 1) v = 1.0-v;
  if (p.w == 1) { ivec2 n = textureSize(uPaint, 0).xy; vec2 t = max(uv*vec2(n)-0.5, 0.0), f = floor(t), a = t-f; ivec2 g = min(ivec2(f), n-1), h = min(g+1, n-1);
    vec2 m = mix(mix(texelFetch(uPaint, ivec3(g, i), 0).rg, texelFetch(uPaint, ivec3(h.x, g.y, i), 0).rg, a.x), mix(texelFetch(uPaint, ivec3(g.x, h.y, i), 0).rg, texelFetch(uPaint, ivec3(h, i), 0).rg, a.x), a.y); v = min(1.0, v*m.x+m.y); }
  if (p.y == 2) v = 1.0-v;
  return v*s.w;
}
`;

/** Pass 1: every tone and color operation. */
export const DEVELOP = (exact: boolean, masks = false) => `${COMMON}
#define K ${masks ? 9 : 1}
uniform vec4 uArea; // offset, full size
${exact ? EXACT : '#define mapAt(s, p) textureLod(s, p, 0.0)'}
uniform sampler2D uImg, uTab, uBase, uHaze; uniform sampler3D uLut;
uniform mat3 uToLms, uFromLms, uToLab, uFromLab, uLutTo, uLutFrom; uniform vec3 uAir;
// one set for the general edit and one for each mask
uniform mat3 aM1[K]; uniform vec4 aLocal[K]; // highlights shadows clarity texture
uniform vec4 aMain[K]; // dehaze sat vib mono
uniform vec3 aMore[K]; // lut amount, grade pivot, grade width
uniform vec3 aBal[3*K], aGrade[4*K]; uniform int aUse[K];
#define use(n) ((aUse[k] & n) != 0)
out vec4 o;
const float N = 4095.0;
#define tab(x, row) tab_(x, (row)+3*k)
vec4 tab_(float x, int row){ float p = x*N; int i = min(4094, int(p)); return mix(texelFetch(uTab, ivec2(i,row),0), texelFetch(uTab, ivec2(i+1,row),0), p-float(i)); }
float tone(float e, float hi, float sh){
  float u = min(e, 1.0), v = 1.0-u;
  float y = e + (sh > 0.0 ? 1.8 : 0.9)*sh*u*v*v*v + (hi < 0.0 ? 1.5 : 0.9)*hi*v*u*u*u;
  if (hi < 0.0 && e > 1.0) y = 1.0 + (e-1.0)*(1.0+0.85*hi);
  return max(y, 0.0);
}
// curve applied to the extremes, middle channel re-interpolated: contrast without hue shifts
vec3 huePreserving(vec3 e, bool master, int k){
  float mx = max(e.r, max(e.g, e.b)), mn = min(e.r, min(e.g, e.b));
  float nx = master ? tab(min(mx*0.5,1.0),0).r : tab(mx,0).g, nn = master ? tab(min(mn*0.5,1.0),0).r : tab(mn,0).g;
  return mx-mn > 1e-6 ? nn + (nx-nn)*(e-mn)/(mx-mn) : vec3(nn);
}
vec3 cbrt3(vec3 v){ return sign(v)*pow(abs(v), vec3(1.0/3.0)); }
vec3 lutAt(ivec3 p){ return texelFetch(uLut, p, 0).rgb; }
vec3 lut3(vec3 c){
  int n = textureSize(uLut, 0).x; vec3 p = clamp(c, 0.0, 1.0)*float(n-1); ivec3 i = min(ivec3(p), n-2); vec3 f = p-vec3(i);
  ivec3 a, b; vec4 w;
  const ivec3 X = ivec3(1,0,0), Y = ivec3(0,1,0), Z = ivec3(0,0,1);
  if (f.x >= f.y) {
    if (f.y >= f.z) { a = X; b = X+Y; w = vec4(1.0-f.x, f.x-f.y, f.y-f.z, f.z); }
    else if (f.x >= f.z) { a = X; b = X+Z; w = vec4(1.0-f.x, f.x-f.z, f.z-f.y, f.y); }
    else { a = Z; b = X+Z; w = vec4(1.0-f.z, f.z-f.x, f.x-f.y, f.y); }
  } else if (f.z >= f.y) { a = Z; b = Y+Z; w = vec4(1.0-f.z, f.z-f.y, f.y-f.x, f.x); }
  else if (f.z >= f.x) { a = Y; b = Y+Z; w = vec4(1.0-f.y, f.y-f.z, f.z-f.x, f.x); }
  else { a = Y; b = X+Y; w = vec4(1.0-f.y, f.y-f.x, f.x-f.z, f.z); }
  return lutAt(i)*w.x + lutAt(i+a)*w.y + lutAt(i+b)*w.z + lutAt(i+1)*w.w;
}
vec3 look(vec3 c, vec2 uv, int k){
  vec4 uLocal = aLocal[k]; float uDehaze = aMain[k].x, uSat = aMain[k].y, uVib = aMain[k].z, uMono = aMain[k].w, uLutAmt = aMore[k].x; vec2 uPivot = aMore[k].yz;
  float ys = dot(c, LUMA), ls = enc1(ys); vec2 base = vec2(0.0);
  if (use(1)) { vec4 m = mapAt(uBase, uv); base = vec2(m.x*ls+m.y, m.z*ls+m.w); }
  if (uDehaze != 0.0) {
    vec2 h = mapAt(uHaze, uv).xy; float hv = clamp(h.x*ls+h.y, 0.0, 1.0);
    if (uDehaze > 0.0) { vec3 q = c/uAir; float t = 1.0-0.8*uDehaze*max(0.0, min(hv, min(q.x, min(q.y, q.z)))); c = (c-uAir*(1.0-t))/t; }
    else c = mix(c, uAir, -uDehaze*0.6*(0.35+0.65*hv));
  }
  c = max(aM1[k]*c, 0.0);
  if (use(1)) {
    float Y = dot(c, LUMA), g = Y/max(ys, 1e-5);
    float l1 = max(dec1(base.x)*g, 1e-5), l2 = max(dec1(base.y)*g, 1e-5), eb = enc1(l1);
    float gain = uLocal.x != 0.0 || uLocal.y != 0.0 ? dec1(tone(eb, uLocal.x, uLocal.y))/l1 : 1.0;
    if (uLocal.z != 0.0) { float e = min(1.0, enc1(Y)), d = clamp(log2((Y+1e-3)/(l1+1e-3)), -2.0, 2.0); gain *= exp2(d*uLocal.z*0.8*sqrt(max(4.0*e*(1.0-e), 0.0))); }
    if (uLocal.w != 0.0) gain *= exp2(clamp(log2((Y+1e-3)/(l2+1e-3)), -2.0, 2.0)*uLocal.w);
    c *= gain;
  }
  vec3 e = enc3(c);
  if (use(2)) e = huePreserving(e, true, k);
  if (use(4)) {
    vec3 lab = uToLab*cbrt3(uToLms*dec3(e)); float C = length(lab.yz), h = C > 1e-6 ? atan(lab.z, lab.y) : 0.0; if (h < 0.0) h += 6.283185307179586;
    float cw = smooth1(0.0, 0.06, C), bw = 0.0;
    if (use(8)) { vec4 q = tab(h/6.283185307179586, 2); bw = q.w*cw; h += q.x*cw; C *= max(0.0, 1.0+q.y); lab.x *= 1.0+q.z*cw; }
    if (uVib != 0.0) { float skin = 1.0-0.5*(1.0-smooth1(0.25, 0.6, abs(h-0.95)));
      C *= uVib > 0.0 ? 1.0+uVib*0.9*(1.0-smooth1(0.0,0.25,C))*skin : 1.0+uVib*0.8*(1.0-0.5*smooth1(0.0,0.25,C)); }
    C *= 1.0+uSat;
    if (uMono > 0.0) { lab.x *= 1.0+bw*uMono; C *= 1.0-uMono; }
    vec3 l = uFromLab*vec3(lab.x, C*cos(h), C*sin(h)); e = enc3(uFromLms*(l*l*l));
  }
  if (use(16)) { float l = min(1.0, dot(e, LUMA)), s = (1.0-l)*(1.0-l), hi = l*l, m = 4.0*l*(1.0-l);
    e = max(e + aBal[k*3]*s + aBal[k*3+1]*m + aBal[k*3+2]*hi, 0.0); }
  if (use(32)) { e = huePreserving(min(e, 1.0), false, k); e = vec3(tab(e.r,1).r, tab(e.g,1).g, tab(e.b,1).b); }
  if (use(64)) {
    vec3 lab = uToLab*cbrt3(uToLms*dec3(e));
    float wh = smooth1(uPivot.x-uPivot.y, uPivot.x+uPivot.y, lab.x), ws = 1.0-wh, wm = 4.0*wh*ws, fd = clamp(8.0*lab.x*(1.0-lab.x), 0.0, 1.0);
    vec3 g = aGrade[k*4]*ws + aGrade[k*4+1]*wm + aGrade[k*4+2]*wh + aGrade[k*4+3]; lab.yz += g.xy*fd; lab.x = max(0.0, lab.x + g.z);
    vec3 l = uFromLab*lab; e = enc3(uFromLms*(l*l*l));
  }
  c = dec3(e);
  if (use(128)) { vec3 x = uLutTo*c; vec3 n = uLutFrom*(dec3(lut3(enc3(x))) + x - clamp(x, 0.0, 1.0)); c = dec3(e + (enc3(n)-e)*uLutAmt); }
  return c;
}
${masks ? SELECT : ''}void main(){
  vec3 c = texelFetch(uImg, ivec2(gl_FragCoord.xy), 0).rgb; vec2 uv = (gl_FragCoord.xy+uArea.xy)/uArea.zw;
  vec3 r = look(c, uv, 0); float shown = 1.0;
${masks ? `  vec3 e = enc3(r), sum = vec3(0.0); shown = uShow >= 0 ? 0.0 : 1.0; bool any_ = false;
  for (int i = 0; i < uCount; i++) {
    bool idle = (aUse[i+1] & 256) != 0; if (idle && i != uShow) continue;
    float w = chosen(c, uv, i); if (i == uShow) shown = w;
    if (!idle && w > 0.0) { sum += w*(enc3(look(c, uv, i+1))-e); any_ = true; }
  }
  if (any_) r = dec3(max(e+sum, 0.0));
` : ''}  o = vec4(r, shown);
}`;

/** Pass 2a/2b: separable luminance unsharp mask with halo limit and edge masking. */
export const BLUR = `${COMMON}
uniform sampler2D uImg; uniform float uK[9]; uniform int uR; out vec4 o;
float E(ivec2 p){ return enc1(dot(texelFetch(uImg, clamp(p, ivec2(0), textureSize(uImg,0)-1), 0).rgb, LUMA)); }
void main(){ ivec2 p = ivec2(gl_FragCoord.xy); float e = E(p), s = e*uK[0]; for (int k=1;k<=uR;k++) s += (E(p-ivec2(k,0))+E(p+ivec2(k,0)))*uK[k]; o = vec4(s, e, 0.0, 1.0); }`;
export const SHARPEN = `${COMMON}
uniform sampler2D uImg, uH; uniform float uK[9]; uniform int uR; uniform vec3 uS; out vec4 o; // amount limit masking
vec2 H(ivec2 p){ return texelFetch(uH, clamp(p, ivec2(0), textureSize(uH,0)-1), 0).rg; }
void main(){ ivec2 p = ivec2(gl_FragCoord.xy); vec2 c = H(p); float s = c.r*uK[0]; for (int k=1;k<=uR;k++) s += (H(p-ivec2(0,k)).r+H(p+ivec2(0,k)).r)*uK[k];
  float d = uS.y*tanh((c.g-s)/uS.y), m = 1.0;
  if (uS.z > 0.0) { vec2 g = vec2(H(p+ivec2(1,0)).g-H(p-ivec2(1,0)).g, H(p+ivec2(0,1)).g-H(p-ivec2(0,1)).g); m = 1.0-uS.z+uS.z*smooth1(0.0, 0.02+0.15*uS.z, length(g)); }
  vec4 t = texelFetch(uImg, p, 0); o = vec4(t.rgb*dec1(max(0.0, c.g+d*uS.x*m))/max(dec1(c.g), 1e-5), t.a); }`;

/** Vignette, grain and output encoding, shared by the screen and the exporter. */
const EFFECTS = `uniform mat3 uOut; uniform vec3 uOutTrc; // gamma, isSrgb, -
uniform vec4 uVig; uniform float uAspect; uniform vec4 uGrain; // cellScale amp rough on
float hash(ivec2 p){ uint h = (uint(p.x)*0x27d4eb2du) ^ (uint(p.y)*0x165667b1u); h = (h^(h>>15))*0x85ebca6bu; h = (h^(h>>13))*0xc2b2ae35u; return float((h^(h>>16))>>8)/8388607.5-1.0; }
float noise(vec2 q){ vec2 f = floor(q); ivec2 i = ivec2(f); vec2 a = q-f, u = a*a*(3.0-2.0*a); float p = hash(i), r = hash(i+ivec2(1,0)), s = hash(i+ivec2(0,1)), t = hash(i+ivec2(1,1)); return p+(r-p)*u.x+(s-p)*u.y+(p-r-s+t)*u.x*u.y; }
float oetf(float x){ x = clamp(x, 0.0, 1.0); return uOutTrc.y > 0.5 ? enc1(x) : pow(x, 1.0/uOutTrc.x); }
vec3 effects(vec3 c, vec2 uv, vec2 sp){
    if (uVig.x != 0.0) { vec2 w = abs(uv*2.0-1.0); float k = max(0.0,uVig.z)/100.0; w *= uAspect > 1.0 ? vec2(1.0, 1.0+(1.0/uAspect-1.0)*k) : vec2(1.0+(uAspect-1.0)*k, 1.0);
      float n = 2.0+max(0.0,-uVig.z)/100.0*6.0, d = pow(pow(w.x,n)+pow(w.y,n), 1.0/n)/pow(2.0,1.0/n), m = 0.25+0.65*uVig.y/100.0, f = 0.02+0.5*uVig.w/100.0; float e = uVig.x/100.0*2.5*smooth1(m-f, m+f, d); if (uVig.x < 0.0) e *= 1.0-0.65*smooth1(0.3, 1.0, dot(c, LUMA)); c *= exp2(e); }
    if (uGrain.w > 0.5) { vec2 g = sp*uGrain.x; float n = noise(g)*(1.0-0.5*uGrain.z)+noise(g*2.3+vec2(17.0,31.0))*(0.3+0.5*uGrain.z); vec3 e = enc3(c); float l = min(1.0,dot(e,LUMA)); c = dec3(e+n*uGrain.y*(0.25+3.0*l*(1.0-l))); }
  return c;
}
`;

/** Final pass: geometry, vignette, grain, output encoding, soft overlays. Runs at canvas resolution. */
export const FINISH = `${COMMON}
uniform sampler2D uImg, uBefore; uniform vec3 uViewX, uViewY; uniform vec3 uCropX, uCropY, uCropW; uniform vec2 uSize; // canvas px -> crop uv -> source px
uniform vec2 uClip; uniform float uSplit; uniform float uH; uniform vec3 uBack; uniform int uShowOutside; uniform float uTint;
out vec4 o;
${EFFECTS}void main(){
  vec3 q = vec3(gl_FragCoord.x, uH-gl_FragCoord.y, 1.0); vec2 uv = vec2(dot(uViewX, q), dot(uViewY, q));
  bool outside = any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)));
  float pw = dot(uCropW, vec3(uv,1.0)); vec2 sp = vec2(dot(uCropX, vec3(uv,1.0)), dot(uCropY, vec3(uv,1.0)))/pw;
  bool off = pw <= 0.0 || any(lessThan(sp, vec2(0.0))) || any(greaterThan(sp, uSize));
  if (off || (outside && uShowOutside == 0)) { o = vec4(uBack, 1.0); return; }
  bool before = uSplit >= 0.0 && uv.x < uSplit;
  vec4 t = before ? texture(uBefore, sp/uSize) : texture(uImg, sp/uSize); vec3 c = t.rgb;
  if (!before) {
    c = effects(c, uv, sp);
  }
  vec3 x = uOut*c; vec3 r = vec3(oetf(x.r), oetf(x.g), oetf(x.b));
  if (uClip.y > 0.5 && any(greaterThanEqual(r, vec3(0.9981)))) r = vec3(0.92,0.18,0.14);
  else if (uClip.x > 0.5 && all(lessThanEqual(r, vec3(0.0019)))) r = vec3(0.16,0.36,0.95);
  if (!before) r = mix(r, vec3(0.94,0.2,0.24), t.a*uTint);
  if (outside) r = mix(r, uBack, 0.72);
  o = vec4(r, 1.0);
}`;

/** Export: source pixels one to one, 16-bit RGB packed four components to a texel. */
export const PACK = `${COMMON}
uniform sampler2D uImg; uniform ivec4 uStrip; // width, first row, rows of padding above
uniform vec3 uInvX, uInvY, uInvW; // source px -> crop uv
${EFFECTS}out uvec4 o;
uvec3 at(int x, int y){
  if (x >= uStrip.x) return uvec3(0u);
  vec3 c = texelFetch(uImg, ivec2(x, y+uStrip.z), 0).rgb; vec2 sp = vec2(x, y+uStrip.y)+0.5; vec3 q = vec3(sp, 1.0);
  c = uOut*effects(c, vec2(dot(uInvX, q), dot(uInvY, q))/dot(uInvW, q), sp);
  return uvec3(vec3(oetf(c.r), oetf(c.g), oetf(c.b))*65535.0+0.5);
}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy); int k = p.x*4, r = k%3; uvec3 a = at(k/3, p.y), b = at(k/3+1, p.y);
  o = r == 0 ? uvec4(a, b.x) : r == 1 ? uvec4(a.yz, b.xy) : uvec4(a.z, b);
}`;
