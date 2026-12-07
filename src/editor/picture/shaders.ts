/** Most zones blurred at once in one picture. */
export const MAX_ZONES = 16;

export const VERTEX = `#version 300 es
in vec2 aPosition;
uniform mat3 uTransform;
uniform bool uFlipY;
out vec2 vUv;
out vec2 vOut;
void main() {
	// Output coordinates with a top left origin, mapped to the source texture. Flipped when the
	// pixels are read back, since readPixels returns rows from the bottom.
	float v = (aPosition.y + 1.0) * 0.5;
	vOut = vec2((aPosition.x + 1.0) * 0.5, uFlipY ? v : 1.0 - v);
	vUv = (uTransform * vec3(vOut, 1.0)).xy;
	gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

/** Vignette, grain, dithering and flattening: the last steps, on the picture at its output size. */
const FINISH = `
uniform float uVignette;
uniform float uGrain;
/** Output pixels across one grain: grain keeps its size relative to the picture. */
uniform float uGrainSize;
uniform float uSeed;
uniform bool uDither;
uniform bool uOpaque;
/** 1 shows the picture, 0 is black: a video's fade in and out. */
uniform float uFade;
/** Cached text, stickers and burned subtitles composited on the GPU over the picture. */
uniform bool uHasOverlay;
uniform sampler2D uOverlay;

float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

/** A hash without the patterns sin() shows at large coordinates. */
float hash(vec2 p) {
	vec3 q = fract(vec3(p.xyx) * 0.1031);
	q += dot(q, q.yzx + 33.33);
	return fract((q.x + q.y) * q.z);
}

/** Smooth noise: random values at whole coordinates, blended between them. */
float blob(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
}

/**
 * Film grain around 0: clumps of silver of uneven sizes, two scales of smooth noise over a touch
 * of fine noise, rather than one random value per screen pixel.
 */
float grain(vec2 p) {
	return blob(p) * 0.5 + blob(p * 2.13 + 19.1) * 0.3 + hash(p * 3.7) * 0.2 - 0.5;
}

vec4 finish(vec3 c, float alpha, vec2 uv) {
	if (uVignette != 0.0) {
		// 0 in the middle, 1 in the corners, whatever the shape of the picture.
		float edge = smoothstep(0.2, 1.0, length((uv - 0.5) * 2.0) / 1.41421);
		c = uVignette > 0.0 ? c * (1.0 - edge * uVignette) : mix(c, vec3(1.0), edge * -uVignette);
	}
	if (uGrain > 0.0) {
		// A new pattern each picture, as each frame of film has its own grain.
		vec2 p = gl_FragCoord.xy / uGrainSize + vec2(hash(vec2(uSeed, 1.7)), hash(vec2(3.1, uSeed))) * 4096.0;
		float mono = grain(p);
		// Each colour layer of the film has its own grain, mostly alike.
		vec3 n = mono + vec3(grain(p + 71.3), grain(p + 143.9), grain(p + 211.7)) * 0.35;
		// Strongest in the middle tones, as on film: pure black and white hold none.
		float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
		float response = 0.2 + 0.8 * smoothstep(0.0, 1.0, 4.0 * l * (1.0 - l));
		c += n * uGrain * response;
	}
	// Half a step of noise breaks the banding that edits create in smooth gradients.
	if (uDither) c += (noise(gl_FragCoord.xy + 3.7) - 0.5) / 255.0;
	c = clamp(c, 0.0, 1.0);
	if (uHasOverlay) {
		vec4 ov = texture(uOverlay, uv);
		// Premultiplied Porter-Duff source-over; fade darkens picture and overlay together.
		c = ov.rgb + c * (1.0 - ov.a);
		alpha = ov.a + alpha * (1.0 - ov.a);
	}
	c *= uFade;
	if (uOpaque) return vec4(mix(vec3(1.0), c, alpha), 1.0);
	return vec4(c, alpha);
}`;

export const COLOR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
in vec2 vOut;
uniform sampler2D uSource;
uniform float uExposure;
uniform float uBrightness;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uSaturation;
uniform float uTemperature;
uniform float uTint;
uniform float uHue;
uniform float uSepia;
/** Straight to the output; otherwise the blur passes follow and finish the picture. */
uniform bool uFinish;
uniform mat3 uTransform;
/** Zones blurred or pixelated: centre and half size, as shares of the output. */
uniform int uZoneCount;
uniform vec4 uZones[${MAX_ZONES}];
/** Per zone: 1 to blur rather than pixelate, the size of a block in output pixels, 1 for an ellipse. */
uniform vec3 uZoneStyles[${MAX_ZONES}];
uniform vec2 uOutSize;
out vec4 outColor;
${FINISH}

/** The source under a point of the output, read at a detail level that suits a block of b pixels. */
vec4 sourceAt(vec2 p, float lod) { return textureLod(uSource, (uTransform * vec3(p, 1.0)).xy, lod); }

/** The mean colour of one block of the grid, from four points inside it. */
vec4 block(vec2 cell, float b, float lod) {
	vec4 sum = vec4(0.0);
	for (int i = 0; i < 4; i++) {
		vec2 at = (cell + vec2(float(i % 2) * 0.5 + 0.25, float(i / 2) * 0.5 + 0.25)) * b;
		sum += sourceAt(at / uOutSize, lod);
	}
	return sum * 0.25;
}

/** The picture blurred or pixelated where a zone covers it: nothing of the detail is left. */
vec4 zoned(vec4 source) {
	vec2 sourcePixels = vec2(textureSize(uSource, 0));
	float perOutput = length(vec2(uTransform[0][0], uTransform[0][1]) * sourcePixels) / uOutSize.x;
	for (int i = 0; i < ${MAX_ZONES}; i++) {
		if (i >= uZoneCount) break;
		vec4 zone = uZones[i];
		vec3 style = uZoneStyles[i];
		vec2 d = (vOut - zone.xy) / zone.zw;
		bool inside = style.z > 0.5 ? dot(d, d) <= 1.0 : max(abs(d.x), abs(d.y)) <= 1.0;
		if (!inside) continue;
		float b = style.y;
		float lod = log2(max(1.0, b * 0.5 * perOutput));
		vec2 px = vOut * uOutSize;
		if (style.x < 0.5) return block(floor(px / b), b, lod);
		// Blocks blended smoothly into each other: a blur that keeps no more than the pixelation.
		vec2 f = px / b - 0.5;
		vec2 c0 = floor(f);
		vec2 t = smoothstep(0.0, 1.0, f - c0);
		vec4 top = mix(block(c0, b, lod), block(c0 + vec2(1.0, 0.0), b, lod), t.x);
		vec4 bottom = mix(block(c0 + vec2(0.0, 1.0), b, lod), block(c0 + vec2(1.0, 1.0), b, lod), t.x);
		return mix(top, bottom, t.y);
	}
	return source;
}

vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

/** Exposure and white balance, which act on light, so in linear space. */
vec3 light(vec3 srgb) {
	vec3 c = toLinear(srgb) * exp2(uExposure);
	c *= vec3(1.0 + uTemperature * 0.3 + uTint * 0.1, 1.0 - uTint * 0.2, 1.0 - uTemperature * 0.3 + uTint * 0.1);
	return toSrgb(clamp(c, 0.0, 1.0));
}

void main() {
	// Read first, where every pixel reads: the level of detail needs its neighbours.
	vec4 source = zoned(texture(uSource, vUv));

	vec3 c = light(source.rgb);

	// Shadows bend the curve at the dark end only, weighted by how dark the pixel is.
	float l = luma(c);
	c = mix(c, pow(c, vec3(exp2(-uShadows))), 1.0 - smoothstep(0.0, 0.6, l));

	// Highlights move the upper half of the tones only, most at the top, so the middle tones stay
	// put, unlike brightness, which moves them most. Down, the light tones are pressed together
	// below white, keeping their order and colour: a white sky turns to detail. Up, they spread
	// towards white without clipping.
	if (uHighlights < 0.0) {
		l = luma(c);
		float over = max(l - 0.4, 0.0);
		c *= (l + uHighlights * 0.5 * over * over / 0.6) / max(l, 1e-4);
	} else if (uHighlights > 0.0) {
		c += uHighlights * (1.0 - c) * smoothstep(0.45, 1.0, luma(c)) * 0.8;
	}

	// Brightness, contrast and saturation act on perception, so they work in sRGB.
	c = pow(c, vec3(exp2(-uBrightness)));
	c = (c - 0.5) * (1.0 + uContrast) + 0.5;
	c = mix(vec3(luma(c)), c, 1.0 + uSaturation);

	if (uHue != 0.0) {
		// Turns the chroma around the grey axis, in YIQ, keeping the luma.
		float y = dot(c, vec3(0.299, 0.587, 0.114));
		vec2 iq = vec2(dot(c, vec3(0.596, -0.274, -0.322)), dot(c, vec3(0.211, -0.523, 0.312)));
		float s = sin(uHue);
		float k = cos(uHue);
		iq = vec2(iq.x * k - iq.y * s, iq.x * s + iq.y * k);
		c = vec3(y + 0.956 * iq.x + 0.621 * iq.y, y - 0.272 * iq.x - 0.647 * iq.y, y - 1.106 * iq.x + 1.703 * iq.y);
	}
	if (uSepia > 0.0) {
		vec3 tone = vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131)));
		c = mix(c, tone, uSepia);
	}
	c = clamp(c, 0.0, 1.0);
	outColor = uFinish ? finish(c, source.a, vOut) : vec4(c, source.a);
}`;

export const PASS_VERTEX = `#version 300 es
in vec2 aPosition;
uniform bool uFlipY;
out vec2 vUv;
void main() {
	// Intermediate pictures are stored bottom row first, as the passes drew them.
	vUv = (aPosition + 1.0) * 0.5;
	if (uFlipY) vUv.y = 1.0 - vUv.y;
	gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

/** One direction of a Gaussian blur, at most 2 × 40 + 1 samples however wide. */
export const BLUR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uInput;
/** One texel along the direction of this pass. */
uniform vec2 uStep;
uniform float uRadius;
uniform bool uFinish;
out vec4 outColor;
${FINISH}

void main() {
	int taps = int(min(ceil(uRadius), 40.0));
	float spacing = uRadius / float(taps);
	float sigma = uRadius / 2.5;
	vec4 sum = vec4(0.0);
	float total = 0.0;
	for (int i = -40; i <= 40; i++) {
		if (i < -taps || i > taps) continue;
		float offset = float(i) * spacing;
		float weight = exp(-offset * offset / (2.0 * sigma * sigma));
		vec4 texel = texture(uInput, vUv + uStep * offset);
		// Premultiplied, so transparent pixels don't bleed their colour into the edges.
		sum += vec4(texel.rgb * texel.a, texel.a) * weight;
		total += weight;
	}
	sum /= total;
	vec3 c = sum.a > 0.0 ? sum.rgb / sum.a : vec3(0.0);
	// The picture is stored bottom row first: flip back to a top left origin for the vignette.
	vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
	outColor = uFinish ? finish(c, sum.a, uv) : vec4(c, sum.a);
}`;

export type ColorUniform =
	| 'uTransform'
	| 'uSource'
	| 'uExposure'
	| 'uBrightness'
	| 'uContrast'
	| 'uHighlights'
	| 'uShadows'
	| 'uSaturation'
	| 'uTemperature'
	| 'uTint'
	| 'uHue'
	| 'uSepia'
	| 'uFinish'
	| 'uFlipY'
	| 'uZoneCount'
	| 'uZones'
	| 'uZoneStyles'
	| 'uOutSize'
	| FinishUniform;

export type BlurUniform = 'uInput' | 'uStep' | 'uRadius' | 'uFinish' | 'uFlipY' | FinishUniform;

export type FinishUniform =
	| 'uVignette'
	| 'uGrain'
	| 'uGrainSize'
	| 'uSeed'
	| 'uDither'
	| 'uOpaque'
	| 'uFade'
	| 'uHasOverlay'
	| 'uOverlay';
