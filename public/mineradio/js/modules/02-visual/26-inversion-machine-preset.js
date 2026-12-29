'use strict';

// 反转机器 (preset 21). Reference: Shadertoy "The Inversion Machine" by Kali (view 4dsGD7),
// supplied by the requester. This is a single Image pass and is ported as written: the inversion
// distance field (`de`), the orthogonal normal probe, the Blinn-Phong-ish light, the 60-step
// raymarch with its static accumulation, and the per-frame random tear/noise terms. The only
// rewrites are the environment preamble (GLSL3, dynamic step count), the reference's four literals
// as uniforms, an opaque output alpha, and the removal of the reference's 60-second demo fade-out
// (a music preset must not go black after a minute).
//
// Licence UNVERIFIED — the Shadertoy page carries no licence header we can read; see the sidecar,
// NOTICE.md and docs/THIRD_PARTY_PORTS.md before distributing a build with this preset.
//
// The app's particles/background layers are suppressed; the official default stage lyrics are
// rendered over the pass, as in DVD待机.

var INVERSION_PRESET_INDEX = 21;

var INVERSION_SCHEMA = {
  steps: { def: 60, min: 20, max: 80, kind: 'count', rebuild: 'live' },
  width: { def: 0.22, min: 0.1, max: 0.4, kind: 'unit', rebuild: 'live' },
  scale: { def: 4, min: 2, max: 8, kind: 'unit', rebuild: 'live' },
  detail: { def: 0.002, min: 0.001, max: 0.008, kind: 'unit', rebuild: 'live' },
  speed: { def: 1, min: 0.2, max: 2, kind: 'ratio', rebuild: 'live' },
  exposure: { def: 1, min: 0.5, max: 2, kind: 'ratio', rebuild: 'live' },
  theme: { def: 1, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  specular: { def: 1, min: 0, max: 2, kind: 'ratio', rebuild: 'live' },
  glow: { def: 1, min: 0, max: 2, kind: 'ratio', rebuild: 'live' },
  squareness: { def: 0, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  corner: { def: 0, min: 0, max: 0.12, kind: 'unit', rebuild: 'live' },
  surfaceNoise: { def: 0, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  noiseFreq: { def: 2.5, min: 0.5, max: 8, kind: 'unit', rebuild: 'live' },
  carve: { def: 0, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  beatShake: { def: 1, min: 0, max: 2, kind: 'ratio', rebuild: 'live' },
  shakeDecay: { def: 8, min: 1, max: 20, kind: 'unit', rebuild: 'live' },
  handheld: { def: 0.35, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  endSnow: { def: 1, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  snowLead: { def: 2.5, min: 0.5, max: 8, kind: 'unit', rebuild: 'live' },
  cloudMix: { def: 1, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  cloudScale: { def: 0.5, min: 0.25, max: 1, kind: 'ratio', rebuild: 'live' },
  lightning: { def: 1, min: 0, max: 2, kind: 'ratio', rebuild: 'live' },
  cloudDim: { def: 0.7, min: 0, max: 1.5, kind: 'ratio', rebuild: 'live' },
  boltCount: { def: 2, min: 0, max: 4, kind: 'count', rebuild: 'live' },
  boltNear: { def: 0.5, min: 0.2, max: 2.5, kind: 'unit', rebuild: 'live' },
  boltFar: { def: 1.9, min: 0.4, max: 4, kind: 'unit', rebuild: 'live' },
  boltThick: { def: 1, min: 0.2, max: 3, kind: 'ratio', rebuild: 'live' },
  boltBright: { def: 1, min: 0, max: 3, kind: 'ratio', rebuild: 'live' },
  boltRate: { def: 1, min: 0.1, max: 4, kind: 'ratio', rebuild: 'live' },
  grain: { def: 1, min: 0, max: 3, kind: 'ratio', rebuild: 'live' },
  scanFreq: { def: 300, min: 60, max: 900, kind: 'unit', rebuild: 'live' },
  scanStrength: { def: 1, min: 0, max: 3, kind: 'ratio', rebuild: 'live' },
  tear: { def: 0.3, min: 0, max: 1, kind: 'ratio', rebuild: 'live' },
  noiseDrive: { def: 1, min: 0, max: 2, kind: 'ratio', rebuild: 'live' },
  dropSize: { def: 2, min: 0.4, max: 4, kind: 'ratio', rebuild: 'live' },
  dropDrive: { def: 1, min: 0, max: 2, kind: 'ratio', rebuild: 'live' },
  dropFade: { def: 1.6, min: 0.2, max: 5, kind: 'unit', rebuild: 'live' }
};

var INVERSION_QUAD_VS_GLSL3 = 'void main() { gl_Position = vec4(position.xy, 0.999999, 1.0); }';

var INVERSION_ARC_GLSL = `
// Lightning helpers shared by the cloud pass and the foreground's in-front-of-the-machine bolts.
vec2 rotate(vec2 p, float a)
{
    return vec2(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a));
}

float hash1(float p)
{
    return fract(sin(p * 172.435) * 29572.683) - 0.5;
}

float ns(float p)
{
    float fr = fract(p);
    float fl = floor(p);
    return mix(hash1(fl), hash1(fl + 1.0), fr);
}

float fbm(float p)
{
    return (ns(p) * 0.4 + ns(p * 2.0 - 10.0) * 0.125 + ns(p * 8.0 + 10.0) * 0.025);
}

float fbmd(float p)
{
    float h = 0.01;
    return atan(fbm(p + h) - fbm(p - h), h);
}

float arcsmp(float x, float seed)
{
    return fbm(x * 3.0 + seed * 1111.111) * (1.0 - exp(-x * 5.0));
}

float arc(vec2 p, float seed, float len)
{
    p *= len;
    float v = abs(p.y - arcsmp(p.x, seed));
    v += exp((2.0 - p.x) * -4.0);
    v = exp(v * -60.0) + exp(v * -10.0) * 0.6;
    v *= smoothstep(0.0, 0.05, p.x);
    return v;
}

float arcc(vec2 p, float sd)
{
    float v = 0.0;
    float rnd = fract(sd);
    float sp = 0.0;
    v += arc(p, sd, 1.0);
    for(int i = 0; i < 4; i++)
    {
        sp = rnd + 0.01;
        vec2 mrk = vec2(sp, arcsmp(sp, sd));
        v += arc(rotate(p - mrk, fbmd(sp)), mrk.x, mrk.x * 0.4 + 1.5);
        rnd = fract(sin(rnd * 195.2837) * 1720.938);
    }
    return v;
}
`;

var INVERSION_SOURCE_FS = `precision highp float;
out vec4 outColor;
uniform vec3 iResolution;
uniform float iTime;
uniform int iFrame;
uniform vec4 iMouse;
uniform int uSteps;
uniform float uWidth;
uniform float uScale;
uniform float uDetail;
uniform float uExposure;
uniform vec3 uLightColor;
uniform float uThemeMix;
uniform float uSpecular;
uniform float uGlow;
uniform float uSquareness;
uniform float uCorner;
uniform float uSurfaceNoise;
uniform float uNoiseFreq;
uniform float uCarve;
uniform float uBeatShake;
uniform float uHandheld;
uniform float uSnow;
uniform sampler2D uCloudTex;
uniform float uCloudReady;
uniform float uCloudMix;
uniform float uBolt;
uniform float uBoltCount;
uniform float uBoltNear;
uniform float uBoltFar;
uniform float uBoltThick;
uniform float uBoltBright;
uniform float uBoltRate;
uniform float uGrain;
uniform float uScanFreq;
uniform float uScanStrength;
uniform float uTear;
uniform float uNoiseDrive;

// "The Inversion Machine" by Kali — body kept as written.
vec3 lightdir = -vec3(.2, .5, 1.);
mat2 rot;

float rand(vec2 co) {
    return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);
}

${INVERSION_ARC_GLSL}

float hash13(vec3 p3) {
    p3 = fract(p3 * .1031);
    p3 += dot(p3, p3.zyx + 31.32);
    return fract((p3.x + p3.y) * p3.z);
}

float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3. - 2. * f);
    float a = hash13(i + vec3(0., 0., 0.));
    float b = hash13(i + vec3(1., 0., 0.));
    float c = hash13(i + vec3(0., 1., 0.));
    float d = hash13(i + vec3(1., 1., 0.));
    float e = hash13(i + vec3(0., 0., 1.));
    float g = hash13(i + vec3(1., 0., 1.));
    float h = hash13(i + vec3(0., 1., 1.));
    float k = hash13(i + vec3(1., 1., 1.));
    return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y),
               mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}

float fbm3(vec3 p) {
    float sum = 0.;
    float amp = .5;
    for (int i = 0; i < 3; i++) {
        sum += amp * noise3(p);
        p = p * 2.03 + 17.1;
        amp *= .5;
    }
    return sum / .875;
}

float sdRoundBox2(vec2 q, vec2 b, float r) {
    vec2 d = abs(q) - b + r;
    return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r;
}

float tube2(vec2 q, float w, float corner, float squareness) {
    float circle = length(q) - w;
    if (squareness <= 0.) return circle;
    float box = sdRoundBox2(q, vec2(w), clamp(corner, 0., w));
    return mix(circle, box, squareness);
}

float de(vec3 p) {
    float t = iTime;
    float dotp = dot(p, p);
    p.x += sin(t * 40.) * .007 * uBeatShake;
    p = p / dotp * uScale;
    p = sin(p + vec3(sin(1. + t) * 2., -t, -t * 2.));
    float w = uWidth;
    if (uSurfaceNoise > 0.) {
        float n = fbm3(p * uNoiseFreq + vec3(0., iTime * .12, 0.)) - .5;
        w = max(.005, uWidth * (1. + uSurfaceNoise * n * 1.9));
    }
    float d = tube2(p.yz, w, uCorner, uSquareness);
    d = min(d, tube2(p.xz, w, uCorner, uSquareness));
    d = min(d, tube2(p.xy, w, uCorner, uSquareness));
    d = min(d, length(p * p * p) - w * .3);
    if (uCarve > 0.) {
        float n2 = fbm3(p * uNoiseFreq * 1.7 + vec3(iTime * .18, 0., 0.));
        // The carve is masked by the distance from the middle of the repeated cell: the core of every
        // block stays solid and only the outer part is eaten, far enough out that the noise can cut a
        // wall in two. It is a mask on the SUBTRACTED volume, not on the noise, so the cut still has
        // the noise's own ragged edge.
        float carveMask = smoothstep(.28, .98, length(p));
        float hole = (.45 + .30 * uCarve) - n2 * 1.15;
        if (hole > 0.) d = max(d, -hole * uWidth * 1.8 * carveMask);
    }
    float stepScale = max(.35, 1. - .2 * uSurfaceNoise - .35 * uCarve);
    return d * stepScale * dotp / uScale;
}

vec3 normal(vec3 p) {
    vec3 e = vec3(0.0, uDetail, 0.0);
    return normalize(vec3(
        de(p + e.yxx) - de(p - e.yxx),
        de(p + e.xyx) - de(p - e.xyx),
        de(p + e.xxy) - de(p - e.xxy)
    ));
}

vec3 light(in vec3 p, in vec3 dir) {
    vec3 ldir = normalize(lightdir);
    vec3 n = normal(p);
    vec3 theme = mix(vec3(1.0), uLightColor, uThemeMix);
    float sh = 1.;
    float diff = max(0., dot(ldir, -n)) + .1 * max(0., dot(normalize(dir), -n));
    vec3 r = reflect(ldir, n);
    float spec = max(0., dot(dir, -r)) * sh;
    return vec3(diff) + theme * pow(spec, 20.) * .7 * uSpecular;
}

vec3 raymarch(in vec3 from, in vec3 dir, in vec2 fragCoord, out float hitT, out float hit) {
    vec2 uv = fragCoord.xy / iResolution.xy * 2. - 1.;
    uv.y *= iResolution.y / iResolution.x;
    float st, d, totdist = st = 0.;
    vec3 col;
    vec3 p;
    vec3 theme = mix(vec3(1.0), uLightColor, uThemeMix);
    float ra = rand(uv.xy * iTime) - .5;
    float ras = max(0., sign(-.5 + rand(vec2(1.3456, .3573) * floor(30. + iTime * 20.))));
    float rab = rand(vec2(1.2439, 2.3453) * floor(10. + iTime * 40.)) * ras;
    float rac = rand(vec2(1.1347, 1.0331) * floor(40. + iTime));
    float ral = rand(1. + floor(uv.yy * uScanFreq) * iTime) - .5;
    for (int i = 0; i < uSteps; i++) {
        p = from + totdist * dir;
        d = de(p);
        if (d < uDetail || totdist > 2.) break;
        totdist += d;
        st += max(0., .04 - d);
    }
    hit = d < uDetail ? 1. : 0.;
    hitT = totdist;
    vec2 li = uv * rot;
    float radial = .45 * pow(1.5 - min(1., length(li + vec2(0., -.6))), 1.5);
    vec3 cloud = texture(uCloudTex, fragCoord.xy / iResolution.xy).rgb;
    vec3 backg = mix(vec3(radial), cloud, clamp(uCloudMix * uCloudReady, 0., 1.));
    if (d < uDetail) {
        col = light(p - uDetail * dir, dir);
    } else {
        col = backg;
    }
    col += theme * smoothstep(0., 1., st) * .8 * (.1 + rab) * uGlow;
    col += theme * pow(max(0., 1. - length(p)), 8.) * (.5 + 10. * rab) * uGlow;
    col += theme * pow(max(0., 1. - length(p)), 30.) * 50. * uGlow;
    col = mix(col, backg, 1.0 - exp(-.25 * pow(totdist, 3.)));
    // Bolts on camera-facing planes at their own depths. A bolt nearer than the machine's hit is
    // drawn over the machine; one behind it is skipped, because the machine already covers it. That
    // single depth test is what makes the tunnel's lightning interleave with the machine.
    float cov = 0.;
    vec4 brnd = vec4(0.13, 0.27, 0.41, 0.59);
    for (int b = 0; b < 4; b++) {
        if (float(b) >= uBoltCount) break;
        brnd = fract(sin(brnd * 1.111111) * 298729.258972);
        float bts = brnd.z * 4. * 1.61803398875 + 1.;
        float bp = iTime * uBoltRate / bts + brnd.y;
        float bfl = floor(bp);
        float bfr = bp - bfl;
        float bdur = brnd.x * .2 + .05;
        float bint = max(smoothstep(.1 + bdur, bdur, bfr), uBolt * (.55 + .45 * brnd.x));
        if (bint <= .001) continue;
        float az = uBoltNear + brnd.w * max(0., uBoltFar - uBoltNear);
        float tB = (az - from.z) / max(1e-4, dir.z);
        if (tB <= 0.) continue;
        if (hit > .5 && tB > hitT) continue;
        vec3 hp = from + dir * tB;
        float ba = brnd.x + bfl * 2.39996;
        vec2 tg = vec2(cos(ba), sin(ba));
        vec2 puv = vec2(dot(hp.xy, tg), dot(hp.xy, vec2(-tg.y, tg.x)));
        if (abs(puv.x) > 2. || abs(puv.y) > 2.) continue;
        float seed = floor(iTime * 17. * uBoltRate + brnd.y) * .033333;
        float v = arcc(vec2(1. - abs(puv.x), puv.y * sign(puv.x)) * .8 * (1.4 / max(.15, uBoltThick)), seed);
        cov = max(cov, v * bint);
    }
    col = mix(col, mix(vec3(.9, .7, .7), theme, uThemeMix * .6), clamp(cov * uBoltBright, 0., 1.));
    if (rac > 1. - uTear * (1. + uNoiseDrive)) col = col * .7 + vec3((.3 + ra + ral * .5) * mod(uv.y + iTime * 2., .25));
    float snow = max(max(0., 3. - iTime) / 3., uSnow);
    col = mix(col, theme * (.5 + ra + ral * .5), snow);
    return col + ra * .03 * uGrain + (ral * .1 * uScanStrength + ra * .1) * rab * uGrain * (1. + uNoiseDrive);
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    float t = iTime * .2;
    vec2 uv = fragCoord.xy / iResolution.xy * 2. - 1.;
    uv.y *= iResolution.y / iResolution.x;
    vec3 from = vec3(0., 0.1, -1.2);
    float mt = floor(iTime * 24.);
    vec2 mech = vec2(rand(vec2(mt, 1.7)), rand(vec2(mt, 9.3))) * 2. - 1.;
    float mechRoll = rand(vec2(mt, 4.1)) * 2. - 1.;
    vec2 hand = vec2(sin(iTime * 1.7 + 1.2) + .55 * sin(iTime * 3.1 + 4.),
                     sin(iTime * 1.3 + 2.1) + .55 * sin(iTime * 2.7 + .7));
    vec2 shake = mech * uBeatShake * .02 + hand * uHandheld * .003;
    float shakeRoll = mechRoll * uBeatShake * .035 + hand.x * uHandheld * .002;
    uv += shake;
    vec3 dir = normalize(vec3(uv, 1.));
    rot = mat2(cos(t + shakeRoll), sin(t + shakeRoll), -sin(t + shakeRoll), cos(t + shakeRoll));
    dir.xy = dir.xy * rot;
    float hitT, hit;
    vec3 col = raymarch(from, dir, fragCoord, hitT, hit);
    col = pow(max(col, 0.), vec3(1.25)) * uExposure;
    fragColor = vec4(col, 1.0);
}
`;

var INVERSION_SOURCE_FS_FULL = INVERSION_SOURCE_FS + `
void main() {
  vec4 fragColor = vec4(0.0);
  mainImage(fragColor, gl_FragCoord.xy);
  outColor = fragColor;
}
`;

// Volumetric cloud tunnel background, ported from Shadertoy view XlsGRs ("Volumetric cloud
// tunnel, a single light source, lightning and raindrops", srtuss, 2015). The body is kept as
// written; the changes are the GLSL3 preamble, the generated 256x256 iChannel0 noise texture, and
// the same camera shake / view roll the inversion pass uses, so the background turns with it.
var INVERSION_CLOUD_FS = `precision highp float;
out vec4 outColor;
uniform vec3 iResolution;
uniform float iTime;
uniform int iFrame;
uniform sampler2D iChannel0;
uniform float uBeatShake;
uniform float uHandheld;
uniform vec3 uLightColor;
uniform float uThemeMix;
uniform float uLightning;
uniform float uCloudDim;
uniform float uDropAmt;
uniform float uDropSize;

${INVERSION_ARC_GLSL}

#define pi 3.1415926535897932384626433832795

struct ITSC
{
    vec3 p;
    float dist;
    vec3 n;
    vec2 uv;
};

ITSC raycylh(vec3 ro, vec3 rd, vec3 c, float r)
{
    ITSC i;
    i.dist = 1e38;
    vec3 e = ro - c;
    float a = dot(rd.xy, rd.xy);
    float b = 2.0 * dot(e.xy, rd.xy);
    float cc = dot(e.xy, e.xy) - r;
    float f = b * b - 4.0 * a * cc;
    if(f > 0.0)
    {
        f = sqrt(f);
        float t = (-b + f) / (2.0 * a);
        if(t > 0.001)
        {
            i.dist = t;
            i.p = e + rd * t;
            i.n = -vec3(normalize(i.p.xy), 0.0);
        }
    }
    return i;
}

void tPlane(inout ITSC hit, vec3 ro, vec3 rd, vec3 o, vec3 n, vec3 tg, vec2 si)
{
    vec2 uv;
    ro -= o;
    float t = -dot(ro, n) / dot(rd, n);
    if(t < 0.0)
        return;
    vec3 its = ro + rd * t;
    uv.x = dot(its, tg);
    uv.y = dot(its, cross(tg, n));
    if(abs(uv.x) > si.x || abs(uv.y) > si.y)
        return;
    {
        hit.dist = t;
        hit.uv = uv;
    }
    return;
}

float hsh(float x)
{
    return fract(sin(x * 297.9712) * 90872.2961);
}

float nseI(float x)
{
    float fl = floor(x);
    return mix(hsh(fl), hsh(fl + 1.0), smoothstep(0.0, 1.0, fract(x)));
}


float nse3d(in vec3 x)
{
    vec3 p = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    vec2 uv = (p.xy + vec2(37.0, 17.0) * p.z) + f.xy;
    vec2 rg = textureLod(iChannel0, (uv + .5) / 256., 0.).yx;
    return mix(rg.x, rg.y, f.z);
}

float nse(vec2 p)
{
    return texture(iChannel0, p).x;
}

float density2(vec2 p, float z, float t)
{
    float v = 0.0;
    float fq = 1.0, am = 0.5, mvfd = 1.0;
    vec2 rnd = vec2(0.3, 0.7);
    for(int i = 0; i < 7; i++)
    {
        rnd = fract(sin(rnd * 14.4982) * 2987253.28612);
        v += nse(p * fq + t * (rnd - 0.5)) * am;
        fq *= 2.0;
        am *= 0.5;
        mvfd *= 1.3;
    }
    return v * exp(z * z * -2.0);
}

float densA = 1.0, densB = 2.0;

float fbm(vec3 p)
{
    vec3 q = p;
    p += (nse3d(p * 3.0) - 0.5) * 0.3;
    float mtn = iTime * 0.15;
    float v = 0.0;
    float fq = 1.0, am = 0.5;
    for(int i = 0; i < 6; i++)
    {
        v += nse3d(p * fq + mtn * fq) * am;
        fq *= 2.0;
        am *= 0.5;
    }
    return v;
}

float fbmHQ(vec3 p)
{
    vec3 q = p;
    q.xy = rotate(p.xy, iTime);
    p += (nse3d(p * 3.0) - 0.5) * 0.4;
    float mtn = iTime * 0.2;
    float v = 0.0;
    float fq = 1.0, am = 0.5;
    for(int i = 0; i < 9; i++)
    {
        v += nse3d(p * fq + mtn * fq) * am;
        fq *= 2.0;
        am *= 0.5;
    }
    return v;
}

float density(vec3 p)
{
    vec2 pol = vec2(atan(p.y, p.x), length(p.yx));
    float v = fbm(p);
    float fo = (pol.y - 1.5);
    v *= exp(fo * fo * -5.0);
    float edg = 0.3;
    return smoothstep(edg, edg + 0.1, v);
}

float densityHQ(vec3 p)
{
    vec2 pol = vec2(atan(p.y, p.x), length(p.yx));
    float v = fbmHQ(p);
    float fo = (pol.y - 1.5);
    v *= exp(fo * fo * -5.0);
    float edg = 0.3;
    return smoothstep(edg, edg + 0.1, v);
}

vec2 drop(inout vec2 p)
{
    vec2 mv = iTime * vec2(0.5, -1.0) * 0.15;
    float drh = 0.0;
    float hl = 0.0;
    vec4 rnd = vec4(0.1, 0.2, 0.3, 0.4);
    for(int i = 0; i < 20; i++)
    {
        rnd = fract(sin(rnd * 2.184972) * 190723.58961);
        float fd = fract(iTime * 0.2 + rnd.w);
        fd = exp(fd * -4.0);
        float r = 0.025 * uDropSize * (rnd.w * 1.5 + 1.0);
        float sz = 0.35;
        vec2 q = (fract((p - mv) * sz + rnd.xy) - 0.5) / sz;
        mv *= 1.06;
        q.y *= -1.0;
        float l = length(q + pow(abs(dot(q, vec2(1.0, 0.4))), 0.7) * (fd * 0.2 + 0.1));
        if(l < r)
        {
            float h = sqrt(r * r - l * l);
            drh = max(drh, h * fd * uDropAmt);
        }
        hl += exp(length(q - vec2(-0.02, 0.01)) * -30.0) * 0.4 * fd * uDropAmt;
    }
    p += drh * 5.0;
    return vec2(drh, hl);
}









// The inversion pass and this background must shake and roll together. These are the same
// formulas and uniforms as the foreground's mainImage.
float shakeRand(vec2 co)
{
    return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);
}

void mainImage(out vec4 fragColor, in vec2 fragCoord)
{
    vec2 uv = fragCoord.xy / iResolution.xy;
    uv = 2.0 * uv - 1.0;
    uv.x *= iResolution.x / iResolution.y;

    float mt = floor(iTime * 24.);
    vec2 mech = vec2(shakeRand(vec2(mt, 1.7)), shakeRand(vec2(mt, 9.3))) * 2. - 1.;
    float mechRoll = shakeRand(vec2(mt, 4.1)) * 2. - 1.;
    vec2 hand = vec2(sin(iTime * 1.7 + 1.2) + .55 * sin(iTime * 3.1 + 4.),
                     sin(iTime * 1.3 + 2.1) + .55 * sin(iTime * 2.7 + .7));
    vec2 shake = mech * uBeatShake * .02 + hand * uHandheld * .003;
    float shakeRoll = mechRoll * uBeatShake * .035 + hand.x * uHandheld * .002;
    uv += shake;

    vec2 drh = drop(uv);

    float camtm = iTime * 0.15;
    vec3 ro = vec3(cos(camtm), 0.0, camtm);
    vec3 rd = normalize(vec3(uv, 1.2));
    rd.xz = rotate(rd.xz, sin(camtm) * 0.4);
    rd.yz = rotate(rd.yz, sin(camtm * 1.3) * 0.4);
    float viewT = iTime * .2;
    mat2 viewRot = mat2(cos(viewT + shakeRoll), sin(viewT + shakeRoll),
                        -sin(viewT + shakeRoll), cos(viewT + shakeRoll));
    rd.xy = rd.xy * viewRot;

    vec3 sun = normalize(vec3(0.2, 1.0, 0.1));
    float sd = sin(fragCoord.x * 0.01 + fragCoord.y * 3.333333333 + iTime) * 1298729.146861;
    vec2 tunnelUv = uv;
    vec3 themeTint = mix(vec3(1.0), uLightColor, uThemeMix);
    float bolt = clamp(uLightning, 0.0, 2.0);

    vec3 col;
    float dacc = 0.0, lacc = 0.0;
    vec3 light = vec3(cos(iTime * 8.0) * 0.5, sin(iTime * 4.0) * 0.5, ro.z + 4.0 + sin(iTime));

    ITSC tunRef;
    #define STP 15
    for(int i = 0; i < STP; i++)
    {
        ITSC itsc = raycylh(ro, rd, vec3(0.0), densB + float(i) * (densA - densB) / float(STP) + fract(sd) * 0.07);
        float d = density(itsc.p);
        vec3 tol = light - itsc.p;
        float dtol = length(tol);
        tol = tol * 0.1 / dtol;
        float dl = density(itsc.p + tol);
        lacc += max(d - dl, 0.0) * exp(dtol * -0.2);
        dacc += d;
        tunRef = itsc;
    }
    dacc /= float(STP);
    ITSC itsc = raycylh(ro, rd, vec3(0.0), 4.0);
    vec3 sky = vec3(0.6, 0.3, 0.2);
    sky *= 0.9 * pow(fbmHQ(itsc.p), 2.0);
    lacc = max(lacc * 0.3 + 0.3, 0.0);
    vec3 cloud = pow(vec3(lacc), vec3(0.7, 1.0, 1.0) * 1.0);
    col = mix(sky, cloud, dacc) * uCloudDim;
    col *= exp(tunRef.dist * -0.1);
    col += drh.y * uCloudDim;

    vec4 rnd = vec4(0.1, 0.2, 0.3, 0.4);
    float arcv = 0.0, arclight = 0.0;
    for(int i = 0; i < 3; i++)
    {
        float v = 0.0;
        rnd = fract(sin(rnd * 1.111111) * 298729.258972);
        float ts = rnd.z * 4.0 * 1.61803398875 + 1.0;
        float arcfl = floor(iTime / ts + rnd.y) * ts;
        float arcfr = fract(iTime / ts + rnd.y) * ts;

        ITSC arcits;
        arcits.dist = 1e38;
        float arca = rnd.x + arcfl * 2.39996;
        float arcz = ro.z + 1.0 + rnd.x * 12.0;
        tPlane(arcits, ro, rd, vec3(0.0, 0.0, arcz), vec3(0.0, 0.0, -1.0),
               vec3(cos(arca), sin(arca), 0.0), vec2(2.0));

        float arcseed = floor(iTime * 17.0 + rnd.y);
        if(arcits.dist < 20.0)
        {
            arcits.uv *= 0.8;
            v = arcc(vec2(1.0 - abs(arcits.uv.x), arcits.uv.y * sign(arcits.uv.x)) * 1.4, arcseed * 0.033333);
        }
        float arcdur = rnd.x * 0.2 + 0.05;
        float arcint = smoothstep(0.1 + arcdur, arcdur, arcfr);
        arcint = max(arcint, bolt * (0.55 + 0.45 * rnd.x));
        v *= arcint;
        arcv += v;
        arclight += exp(abs(arcz - tunRef.p.z) * -0.3) *
                    fract(sin(arcseed) * 198721.6231) * arcint;
    }
    vec3 arccol = vec3(0.9, 0.7, 0.7);
    col += arclight * arccol * (0.5 + 1.2 * bolt);
    col = mix(col, arccol, clamp(arcv * (0.65 + 0.9 * bolt), 0.0, 1.0));
    col += arccol * bolt * 0.25 * exp(-length(tunnelUv) * 2.2);
    float farMask = smoothstep(1.25, 0.15, length(tunnelUv));
    col *= mix(0.25, 1.0, farMask);
    col = pow(col, vec3(1.0, 0.8, 0.5) * 1.5) * 1.5;
    col = pow(col, vec3(1.0 / 2.2));
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 base = mix(vec3(luma), col, 0.25);
    vec3 themed = base * themeTint * 1.35;
    col = mix(col, themed, uThemeMix);
    fragColor = vec4(col, 1.0);
}
`;

var INVERSION_CLOUD_FS_FULL = INVERSION_CLOUD_FS + `
void main() {
  vec4 fragColor = vec4(0.0);
  mainImage(fragColor, gl_FragCoord.xy);
  outColor = fragColor;
}
`;

var inversionState = {
  built: false,
  error: '',
  mat: null,
  pass: null,
  geometry: null,
  size: null,
  clock: 0,
  frames: 0,
  lyricScene: null,
  lightCss: '',
  beatShake: 0,
  shakeActive: 0,
  lowEnv: 0,
  dropEnv: 0,
  snow: 0,
  cloudMat: null,
  cloudPass: null,
  cloudTarget: null,
  cloudNoiseTex: null,
  cloudFallbackTex: null,
  cloudReady: false,
  cloudError: ''
};

function inversionClamp(value, min, max) {
  var n = Number(value);
  if (!isFinite(n)) n = min;
  return Math.min(max, Math.max(min, n));
}

function inversionParam(key) {
  var spec = INVERSION_SCHEMA[key];
  var raw = (typeof inversionTuning !== 'undefined' && inversionTuning && inversionTuning[key] !== undefined)
    ? inversionTuning[key]
    : (spec ? spec.def : 0);
  return spec ? inversionClamp(raw, spec.min, spec.max) : Number(raw) || 0;
}

function inversionPresetIsActive() {
  return typeof fx !== 'undefined' && !!fx && Number(fx.preset) === INVERSION_PRESET_INDEX;
}

function inversionApplyKnobs() {
  var u = inversionState.mat && inversionState.mat.uniforms;
  if (!u) return;
  u.uSteps.value = Math.max(1, Math.round(inversionParam('steps')));
  u.uWidth.value = inversionParam('width');
  u.uScale.value = inversionParam('scale');
  u.uDetail.value = inversionParam('detail');
  u.uExposure.value = inversionParam('exposure');
  u.uThemeMix.value = inversionParam('theme');
  u.uSpecular.value = inversionParam('specular');
  u.uGlow.value = inversionParam('glow');
  u.uSquareness.value = inversionParam('squareness');
  u.uCorner.value = inversionParam('corner');
  u.uSurfaceNoise.value = inversionParam('surfaceNoise');
  u.uNoiseFreq.value = inversionParam('noiseFreq');
  u.uCarve.value = inversionParam('carve');
  u.uCloudMix.value = inversionParam('cloudMix');
  u.uBoltCount.value = inversionParam('boltCount');
  u.uBoltNear.value = inversionParam('boltNear');
  u.uBoltFar.value = inversionParam('boltFar');
  u.uBoltThick.value = inversionParam('boltThick');
  u.uBoltBright.value = inversionParam('boltBright');
  u.uBoltRate.value = inversionParam('boltRate');
  u.uGrain.value = inversionParam('grain');
  u.uScanFreq.value = inversionParam('scanFreq');
  u.uScanStrength.value = inversionParam('scanStrength');
  u.uTear.value = inversionParam('tear');
}

function inversionLyricLightCss() {
  if (typeof effectiveLyricPalette === 'function') {
    try {
      var pal = effectiveLyricPalette(null);
      if (pal && pal.primary) return pal.primary;
    } catch (_) {}
  }
  if (typeof fx !== 'undefined' && fx && fx.lyricColorPrimary) return fx.lyricColorPrimary;
  return '#ffffff';
}

function inversionUpdateLightColor() {
  var u = inversionState.mat && inversionState.mat.uniforms;
  if (!u) return;
  var css = inversionLyricLightCss();
  if (css === inversionState.lightCss) return;
  inversionState.lightCss = css;
  var color = u.uLightColor.value;
  try {
    if (typeof color.setStyle === 'function') color.setStyle(css);
    else color.set(css);
  } catch (_) {
    color.setRGB(1, 1, 1);
  }
}

function inversionBuildCloud() {
  if (inversionState.cloudMat) return true;
  try {
    var size = 256;
    var data = new Uint8Array(size * size * 4);
    var seed = 0x6d2b79f5;
    for (var i = 0; i < data.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = seed & 255;
      data[i + 1] = (seed >>> 8) & 255;
      data[i + 2] = (seed >>> 16) & 255;
      data[i + 3] = 255;
    }
    var noiseTex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    noiseTex.wrapS = THREE.RepeatWrapping;
    noiseTex.wrapT = THREE.RepeatWrapping;
    noiseTex.minFilter = THREE.LinearFilter;
    noiseTex.magFilter = THREE.LinearFilter;
    noiseTex.needsUpdate = true;

    var mat = new THREE.ShaderMaterial({
      uniforms: {
        iResolution: { value: new THREE.Vector3(1, 1, 1) },
        iTime: { value: 0 },
        iFrame: { value: 0 },
        iChannel0: { value: noiseTex },
        uBeatShake: { value: 0 },
        uHandheld: { value: 0 },
        uLightColor: { value: new THREE.Color(1, 1, 1) },
        uThemeMix: { value: 1 },
        uLightning: { value: 0 },
        uCloudDim: { value: 0.7 },
        uDropAmt: { value: 0 },
        uDropSize: { value: 2 }
      },
      glslVersion: THREE.GLSL3,
      vertexShader: INVERSION_QUAD_VS_GLSL3,
      fragmentShader: INVERSION_CLOUD_FS_FULL,
      depthTest: false,
      depthWrite: false,
      transparent: false
    });
    var geometry = new THREE.PlaneGeometry(2, 2);
    var scene = new THREE.Scene();
    var camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var mesh = new THREE.Mesh(geometry, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
    var target = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false
    });
    target.texture.generateMipmaps = false;
    inversionState.cloudNoiseTex = noiseTex;
    inversionState.cloudMat = mat;
    inversionState.cloudPass = { scene: scene, camera: camera, mesh: mesh, geometry: geometry };
    inversionState.cloudTarget = target;
    inversionState.cloudError = '';
    return true;
  } catch (err) {
    inversionState.cloudError = String(err && (err.message || err)).slice(0, 200);
    return false;
  }
}

function inversionRenderCloud(w, h) {
  if (inversionState.cloudError || !inversionState.cloudMat || !inversionState.cloudTarget) return false;
  var target = inversionState.cloudTarget;
  var scale = inversionParam('cloudScale');
  var cw = Math.max(2, Math.round(w * scale));
  var ch = Math.max(2, Math.round(h * scale));
  if (target.width !== cw || target.height !== ch) target.setSize(cw, ch);
  var m = inversionState.cloudMat.uniforms;
  m.iResolution.value.set(cw, ch, 1);
  m.iTime.value = inversionState.mat.uniforms.iTime.value;
  m.iFrame.value = inversionState.frames | 0;
  m.uBeatShake.value = inversionState.mat.uniforms.uBeatShake.value;
  m.uHandheld.value = inversionState.mat.uniforms.uHandheld.value;
  m.uLightColor.value.copy(inversionState.mat.uniforms.uLightColor.value);
  m.uThemeMix.value = inversionState.mat.uniforms.uThemeMix.value;
  m.uLightning.value = inversionState.beatShake * inversionParam('lightning');
  m.uCloudDim.value = inversionParam('cloudDim');
  var prevAutoClear = renderer.autoClear;
  try {
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.clear(true, true, false);
    renderer.render(inversionState.cloudPass.scene, inversionState.cloudPass.camera);
    return true;
  } catch (err) {
    inversionState.cloudError = String(err && (err.message || err)).slice(0, 200);
    return false;
  } finally {
    renderer.setRenderTarget(null);
    renderer.autoClear = prevAutoClear;
  }
}

function inversionBuildScene() {
  if (inversionState.built) return true;
  if (typeof THREE === 'undefined') {
    inversionState.error = 'THREE is not available';
    return false;
  }
  try {
    var fallback = new THREE.DataTexture(new Uint8Array([64, 64, 64, 255]), 1, 1, THREE.RGBAFormat);
    fallback.needsUpdate = true;
    inversionState.cloudFallbackTex = fallback;
    var geometry = new THREE.PlaneGeometry(2, 2);
    var mat = new THREE.ShaderMaterial({
      uniforms: {
        iResolution: { value: new THREE.Vector3(1, 1, 1) },
        iTime: { value: 0 },
        iFrame: { value: 0 },
        iMouse: { value: new THREE.Vector4(0, 0, 0, 0) },
        uSteps: { value: 60 },
        uWidth: { value: 0.22 },
        uScale: { value: 4 },
        uDetail: { value: 0.002 },
        uExposure: { value: 1 },
        uLightColor: { value: new THREE.Color(1, 1, 1) },
        uThemeMix: { value: 1 },
        uSpecular: { value: 1 },
        uGlow: { value: 1 },
        uSquareness: { value: 0 },
        uCorner: { value: 0 },
        uSurfaceNoise: { value: 0 },
        uNoiseFreq: { value: 2.5 },
        uCarve: { value: 0 },
        uBeatShake: { value: 0 },
        uHandheld: { value: 0 },
        uSnow: { value: 0 },
        uCloudTex: { value: fallback },
        uCloudReady: { value: 0 },
        uCloudMix: { value: 1 },
        uBolt: { value: 0 },
        uBoltCount: { value: 2 },
        uBoltNear: { value: 0.5 },
        uBoltFar: { value: 1.9 },
        uBoltThick: { value: 1 },
        uBoltBright: { value: 1 },
        uBoltRate: { value: 1 },
        uGrain: { value: 1 },
        uScanFreq: { value: 300 },
        uScanStrength: { value: 1 },
        uTear: { value: 0.3 },
        uNoiseDrive: { value: 0 }
      },
      glslVersion: THREE.GLSL3,
      vertexShader: INVERSION_QUAD_VS_GLSL3,
      fragmentShader: INVERSION_SOURCE_FS_FULL,
      depthTest: false,
      depthWrite: false,
      transparent: false
    });
    var scene = new THREE.Scene();
    var camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var mesh = new THREE.Mesh(geometry, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
    inversionState.geometry = geometry;
    inversionState.mat = mat;
    inversionState.pass = { scene: scene, camera: camera, mesh: mesh };
    inversionState.size = new THREE.Vector2();
    inversionState.clock = 0;
    inversionState.frames = 0;
    inversionState.built = true;
    inversionState.error = '';
    inversionApplyKnobs();
    inversionBuildCloud();
    return true;
  } catch (err) {
    inversionState.error = String(err && (err.message || err)).slice(0, 200);
    return false;
  }
}

function inversionUpdateLayer(now, dt, sonicFrame) {
  if (!inversionPresetIsActive()) return false;
  if (!inversionState.built && !inversionBuildScene()) return false;
  inversionApplyKnobs();
  inversionUpdateLightColor();
  var step = Math.max(0, Math.min(0.12, Number(dt) || 0));
  var audioClock = (typeof audio !== 'undefined' && audio && isFinite(audio.currentTime) && audio.currentTime > 0)
    ? Number(audio.currentTime)
    : 0;
  if (audioClock > 0) inversionState.clock = audioClock;
  else inversionState.clock += step;
  inversionState.mat.uniforms.iTime.value = inversionState.clock * inversionParam('speed');
  inversionState.mat.uniforms.iFrame.value = inversionState.frames | 0;
  var audioNow = (typeof audio !== 'undefined') ? audio : null;
  var playingNow = !!(audioNow && !audioNow.paused && !audioNow.ended);
  inversionState.shakeActive += ((playingNow ? 1 : 0) - inversionState.shakeActive) * Math.min(1, step * 8);
  if (playingNow && typeof beatOnsetFlag !== 'undefined' && beatOnsetFlag) {
    inversionState.beatShake = 1;
  } else {
    inversionState.beatShake *= Math.exp(-step * inversionParam('shakeDecay'));
  }
  if (inversionState.beatShake < 0.001) inversionState.beatShake = 0;
  var snowTarget = 0;
  if (audioNow && isFinite(audioNow.duration) && audioNow.duration > 0) {
    var remain = audioNow.duration - Number(audioNow.currentTime || 0);
    var lead = inversionParam('snowLead');
    if (remain <= lead) {
      snowTarget = inversionParam('endSnow') * Math.min(1, Math.max(0, 1 - Math.max(0, remain) / lead));
    }
  }
  inversionState.snow += (snowTarget - inversionState.snow) * Math.min(1, step * 6);
  inversionState.mat.uniforms.uBeatShake.value = inversionState.beatShake * inversionParam('beatShake');
  inversionState.mat.uniforms.uHandheld.value = inversionState.shakeActive * inversionParam('handheld');
  inversionState.mat.uniforms.uSnow.value = inversionState.snow;
  inversionState.mat.uniforms.uBolt.value = inversionState.beatShake * inversionParam('lightning');
  var low = 0;
  if (sonicFrame) {
    low = Math.max(Number(sonicFrame.bass) || 0, Number(sonicFrame.lowDrive) || 0);
  }
  inversionState.lowEnv += (Math.min(1, low) - inversionState.lowEnv) * Math.min(1, step * 12);
  inversionState.mat.uniforms.uNoiseDrive.value = inversionState.lowEnv * inversionParam('noiseDrive');
  // Drops breathe with the level: a quick rise, a slow fade (the knob's seconds to 1/e), so a loud
  // passage leaves rain on the glass that dries off after the music settles.
  if (inversionState.cloudMat && inversionState.cloudMat.uniforms.uDropAmt) {
    var dropTarget = sonicFrame ? Math.max(0, Math.min(1.5, Number(sonicFrame.energy) || Number(sonicFrame.bass) || 0)) : 0;
    var dropFade = Math.max(0.2, inversionParam('dropFade'));
    var dropK = dropTarget > inversionState.dropEnv ? Math.min(1, step * 6) : Math.min(1, step / dropFade);
    inversionState.dropEnv += (dropTarget - inversionState.dropEnv) * dropK;
    inversionState.cloudMat.uniforms.uDropAmt.value = inversionState.dropEnv * inversionParam('dropDrive');
    inversionState.cloudMat.uniforms.uDropSize.value = inversionParam('dropSize');
  }
  inversionState.frames++;
  void now;
  return true;
}

function inversionRenderLyricsOverlay() {
  var group = (typeof stageLyrics !== 'undefined' && stageLyrics) ? stageLyrics.group : null;
  if (!group || !group.visible || typeof camera === 'undefined' || !camera) return false;
  if (!inversionState.lyricScene) inversionState.lyricScene = new THREE.Scene();
  var parent = group.parent;
  inversionState.lyricScene.add(group);
  try {
    renderer.autoClear = false;
    renderer.render(inversionState.lyricScene, camera);
    return true;
  } finally {
    if (parent) parent.add(group);
  }
}

function inversionRenderFrame() {
  if (!inversionPresetIsActive()) return false;
  if (typeof renderer === 'undefined' || !renderer) return false;
  if (!inversionState.built && !inversionBuildScene()) return false;
  if (!inversionState.size) inversionState.size = new THREE.Vector2();
  renderer.getDrawingBufferSize(inversionState.size);
  var w = Math.max(32, inversionState.size.x || 1);
  var h = Math.max(32, inversionState.size.y || 1);
  inversionState.mat.uniforms.iResolution.value.set(w, h, 1);
  var cloudOn = inversionParam('cloudMix') > 0.0001;
  var cloudOk = cloudOn && inversionRenderCloud(w, h);
  inversionState.cloudReady = !!cloudOk;
  inversionState.mat.uniforms.uCloudReady.value = cloudOk ? 1 : 0;
  inversionState.mat.uniforms.uCloudTex.value = cloudOk && inversionState.cloudTarget
    ? inversionState.cloudTarget.texture
    : inversionState.cloudFallbackTex;
  var prevAutoClear = renderer.autoClear;
  try {
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.render(inversionState.pass.scene, inversionState.pass.camera);
    inversionRenderLyricsOverlay();
    return true;
  } catch (err) {
    inversionState.error = String(err && (err.message || err)).slice(0, 200);
    renderer.setRenderTarget(null);
    return false;
  } finally {
    renderer.autoClear = prevAutoClear;
  }
}

function inversionDisposeScene() {
  if (inversionState.mat) inversionState.mat.dispose();
  if (inversionState.geometry) inversionState.geometry.dispose();
  if (inversionState.cloudMat) inversionState.cloudMat.dispose();
  if (inversionState.cloudPass) {
    if (inversionState.cloudPass.geometry) inversionState.cloudPass.geometry.dispose();
    inversionState.cloudPass.scene.clear();
  }
  if (inversionState.cloudTarget) inversionState.cloudTarget.dispose();
  if (inversionState.cloudNoiseTex) inversionState.cloudNoiseTex.dispose();
  if (inversionState.cloudFallbackTex) inversionState.cloudFallbackTex.dispose();
  if (inversionState.lyricScene) {
    inversionState.lyricScene.clear();
    inversionState.lyricScene = null;
  }
  inversionState.built = false;
  inversionState.mat = null;
  inversionState.geometry = null;
  inversionState.pass = null;
  inversionState.size = null;
  inversionState.cloudMat = null;
  inversionState.cloudPass = null;
  inversionState.cloudTarget = null;
  inversionState.cloudNoiseTex = null;
  inversionState.cloudFallbackTex = null;
  inversionState.cloudReady = false;
  inversionState.cloudError = '';
  inversionState.clock = 0;
  inversionState.frames = 0;
  inversionState.lightCss = '';
  inversionState.beatShake = 0;
  inversionState.shakeActive = 0;
  inversionState.snow = 0;
}

function applyInversionMachinePresetNow(prev, next) {
  var on = Number(next) === INVERSION_PRESET_INDEX;
  var was = Number(prev) === INVERSION_PRESET_INDEX;
  if (on) {
    inversionBuildScene();
    if (typeof markRenderInteraction === 'function') markRenderInteraction('inversion-machine-preset');
  } else if (was) {
    inversionDisposeScene();
  }
  return on;
}

function inversionMachineStatus() {
  return {
    active: inversionPresetIsActive(),
    built: inversionState.built,
    frames: inversionState.frames,
    clock: inversionState.clock,
    steps: inversionState.mat ? inversionState.mat.uniforms.uSteps.value : 0,
    light: inversionState.lightCss,
    beatShake: inversionState.beatShake,
    snow: inversionState.snow,
    cloudReady: inversionState.cloudReady,
    cloudError: inversionState.cloudError,
    error: inversionState.error
  };
}

// The reference is the whole screen; the app's particle layers are suppressed, but the official
// default stage lyrics are composed over the pass.
if (typeof registerVisualTakeoverOwner === 'function') {
  registerVisualTakeoverOwner({
    id: 'inversion-machine',
    isActive: inversionPresetIsActive,
    suppresses: {
      particles: true, bloom: true, float: true, backCover: true,
      starRiver: true, ripples: true, lyricsParticles: false, stageLyrics: false
    }
  });
}