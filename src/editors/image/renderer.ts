import { shownAt } from '@/editor/overlays/model';
import {
	type Adjustments,
	createImageDoc,
	type ImageDoc,
	NEUTRAL_ADJUSTMENTS,
	orientedSize,
	type Rect,
	type Rotation,
	type Size,
	sourceTransform,
} from './document';

/** Most zones blurred at once in one picture. */
const MAX_ZONES = 16;

/** `a` after `b`, for column-major 3×3 matrices: a point goes through `b`, then `a`. */
function multiply(a: Float32Array, b: Float32Array): Float32Array {
	const out = new Float32Array(9);
	for (let column = 0; column < 3; column++) {
		for (let row = 0; row < 3; row++) {
			let sum = 0;
			for (let k = 0; k < 3; k++) sum += (a[k * 3 + row] ?? 0) * (b[column * 3 + k] ?? 0);
			out[column * 3 + row] = sum;
		}
	}
	return out;
}

const VERTEX = `#version 300 es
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

const COLOR_FRAGMENT = `#version 300 es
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

const PASS_VERTEX = `#version 300 es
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
const BLUR_FRAGMENT = `#version 300 es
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

type ColorUniform =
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

type BlurUniform = 'uInput' | 'uStep' | 'uRadius' | 'uFinish' | 'uFlipY' | FinishUniform;

type FinishUniform =
	| 'uVignette'
	| 'uGrain'
	| 'uGrainSize'
	| 'uSeed'
	| 'uDither'
	| 'uOpaque'
	| 'uFade'
	| 'uHasOverlay'
	| 'uOverlay';

const FINISH_UNIFORMS: FinishUniform[] = [
	'uVignette',
	'uGrain',
	'uGrainSize',
	'uSeed',
	'uDither',
	'uOpaque',
	'uFade',
	'uHasOverlay',
	'uOverlay',
];

export interface RenderOptions {
	/** Area of the oriented image to draw, in pixels. */
	region: Rect;
	/** Ignore the adjustments, to compare with the original. */
	original?: boolean;
	/** Flatten transparency on white, for formats without an alpha channel. */
	opaque?: boolean;
	/** Draw upside down, so `readPixels` returns rows from the top. */
	flipY?: boolean;
	/** Moves the grain: a video passes its time, so the grain lives instead of sitting on the screen. */
	seed?: number;
	/** Time in the source video, in seconds: only the zones shown then are blurred. */
	time?: number;
	/** How the picture is scaled: smoothly, or keeping hard pixels, for pixel art. */
	sampling?: Sampling;
	/** How visible the picture is, from 1 down to 0 for black: a video's fades. */
	fade?: number;
}

export type Sampling = 'smooth' | 'pixel';

/** Size of a zone's blocks at its strongest, as a share of the output's shorter side. */
const ZONE_BLOCK = 0.07;

/** Grains across the picture's shorter side: about 1.5 pixels each in 1080p, as 35 mm film shows. */
const GRAIN_ACROSS = 720;

/** Spread of the grain at 100, in shares of full brightness. */
const GRAIN_STRENGTH = 0.28;

/** Blur radius at 100, as a share of the picture's shorter side: the same look at any size. */
const BLUR_SHARE = 0.03;

function compile(gl: WebGL2RenderingContext, type: number, code: string): WebGLShader {
	const shader = gl.createShader(type);
	if (!shader) throw new Error('Could not create a shader');
	gl.shaderSource(shader, code);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
		throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader error');
	return shader;
}

/** Pixel size of a picture handed to WebGL, when it says. */
function pictureSize(source: TexImageSource): Size | null {
	if (typeof VideoFrame !== 'undefined' && source instanceof VideoFrame)
		return { width: source.displayWidth, height: source.displayHeight };
	if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement)
		return { width: source.videoWidth, height: source.videoHeight };
	if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement)
		return { width: source.naturalWidth, height: source.naturalHeight };
	if ('width' in source && typeof source.width === 'number' && typeof source.height === 'number')
		return { width: source.width, height: source.height };
	return null;
}

class Program<U extends string> {
	readonly program: WebGLProgram;
	private readonly locations = new Map<U, WebGLUniformLocation | null>();

	constructor(
		private readonly gl: WebGL2RenderingContext,
		vertex: string,
		fragment: string,
		names: U[],
	) {
		const program = gl.createProgram();
		if (!program) throw new Error('WebGL program allocation failed');
		const shaders = [compile(gl, gl.VERTEX_SHADER, vertex), compile(gl, gl.FRAGMENT_SHADER, fragment)];
		for (const shader of shaders) gl.attachShader(program, shader);
		// Both programs read the same quad at the same place.
		gl.bindAttribLocation(program, 0, 'aPosition');
		gl.linkProgram(program);
		// Linked, the program no longer needs its shaders: they go with it rather than with the context.
		for (const shader of shaders) {
			gl.detachShader(program, shader);
			gl.deleteShader(shader);
		}
		if (!gl.getProgramParameter(program, gl.LINK_STATUS))
			throw new Error(gl.getProgramInfoLog(program) ?? 'Link error');
		this.program = program;
		for (const name of names) this.locations.set(name, gl.getUniformLocation(program, name));
	}

	use(): void {
		this.gl.useProgram(this.program);
	}

	at(name: U): WebGLUniformLocation | null {
		return this.locations.get(name) ?? null;
	}

	dispose(): void {
		this.gl.deleteProgram(this.program);
	}
}

/** A picture drawn by one pass and read by the next. */
interface Target {
	texture: WebGLTexture;
	framebuffer: WebGLFramebuffer;
}

/**
 * Draws an image document with WebGL2. The same renderer draws the preview on screen and the
 * export at full size, which is what guarantees that the export matches the preview.
 */
export class ImageRenderer {
	private readonly gl: WebGL2RenderingContext;
	private readonly color: Program<ColorUniform>;
	private readonly blur: Program<BlurUniform>;
	private texture: WebGLTexture | null = null;
	/** Size the texture was made at: a picture the same size is written into it, not made anew. */
	private textureSize: Size | null = null;
	/** Cached GPU overlay layer (text, stickers, burned subtitles), bound to TEXTURE1 when active. */
	private overlayTexture: WebGLTexture | null = null;
	private overlaySize: Size | null = null;
	private hasOverlay = false;
	/** The quad every pass draws. */
	private readonly quad: WebGLBuffer;
	/** The blur's intermediate pictures, at the size of the canvas. */
	private targets: { width: number; height: number; pair: [Target, Target] } | null = null;
	/** Intermediate pictures in half floats where the GPU can draw them, to keep smooth gradients. */
	private readonly floatTargets: boolean;
	/** Whether mipmaps need to be generated before the next downscaled/zoned draw. */
	private mipmapsDirty = false;
	/** Size of the picture the document's coordinates refer to: a video's once turned upright. */
	private sourceSize: Size | null = null;
	/** Maps the upright picture to the texture, for videos stored turned (phones). */
	private base: Float32Array | null = null;
	/** Reusable zone uniform buffers so `render()` allocates nothing per frame. */
	private readonly zonePlaces = new Float32Array(MAX_ZONES * 4);
	private readonly zoneStyles = new Float32Array(MAX_ZONES * 3);

	constructor(private readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
		const gl = canvas.getContext('webgl2', {
			premultipliedAlpha: false,
			preserveDrawingBuffer: !(canvas instanceof OffscreenCanvas),
			antialias: false,
		});
		if (!gl) throw new Error('WebGL 2 is not available');
		this.gl = gl;
		this.floatTargets = gl.getExtension('EXT_color_buffer_float') !== null;

		this.color = new Program<ColorUniform>(gl, VERTEX, COLOR_FRAGMENT, [
			'uTransform',
			'uSource',
			'uExposure',
			'uBrightness',
			'uContrast',
			'uHighlights',
			'uShadows',
			'uSaturation',
			'uTemperature',
			'uTint',
			'uHue',
			'uSepia',
			'uFinish',
			'uFlipY',
			'uZoneCount',
			'uZones',
			'uZoneStyles',
			'uOutSize',
			...FINISH_UNIFORMS,
		]);
		this.blur = new Program<BlurUniform>(gl, PASS_VERTEX, BLUR_FRAGMENT, [
			'uInput',
			'uStep',
			'uRadius',
			'uFinish',
			'uFlipY',
			...FINISH_UNIFORMS,
		]);

		// Two triangles covering the whole output.
		const buffer = gl.createBuffer();
		this.quad = buffer;
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
	}

	setSource(source: ImageBitmap): void {
		this.upload(source);
		this.sourceSize = { width: source.width, height: source.height };
		this.base = null;
	}

	/**
	 * A picture of a video, `size` as stored (square pixels) and `rotation` the video's own, applied
	 * before the document's: the document sees the picture upright, as players show it.
	 */
	setFrame(source: TexImageSource, size: Size, rotation: Rotation): void {
		this.upload(source);
		const upright = orientedSize(size, rotation);
		this.sourceSize = upright;
		this.base =
			rotation === 0
				? null
				: sourceTransform({ ...createImageDoc(), rotation }, size, { x: 0, y: 0, ...upright });
	}

	/**
	 * Uploads a cached overlay layer (text, stickers, burned subtitles) to composite on the GPU,
	 * or clears it when `null`. Reuses the GPU texture when dimensions are unchanged.
	 */
	setOverlay(source: TexImageSource | null): void {
		if (!source) {
			this.hasOverlay = false;
			return;
		}
		const gl = this.gl;
		this.overlayTexture ??= gl.createTexture();
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
		const size = pictureSize(source);
		if (size && this.overlaySize?.width === size.width && this.overlaySize.height === size.height)
			gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
		else {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
			this.overlaySize = size;
		}
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.activeTexture(gl.TEXTURE0);
		this.hasOverlay = true;
	}

	/** Whether a picture was given: until then, nothing is drawn. */
	get ready(): boolean {
		return this.texture !== null;
	}

	private upload(source: TexImageSource): void {
		const gl = this.gl;
		// Video pictures come one after the other: the same texture takes each.
		this.texture ??= gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		const size = pictureSize(source);
		if (size && this.textureSize?.width === size.width && this.textureSize.height === size.height)
			gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
		else {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
			this.textureSize = size;
		}
		// Mipmaps are generated lazily in render() only when downscaling or blurring zones.
		this.mipmapsDirty = true;
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	}

	private createTarget(width: number, height: number): Target {
		const gl = this.gl;
		const texture = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, texture);
		if (this.floatTargets)
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
		else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		const framebuffer = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		return { texture, framebuffer };
	}

	private blurTargets(width: number, height: number): [Target, Target] {
		if (this.targets?.width === width && this.targets.height === height) return this.targets.pair;
		this.releaseTargets();
		const pair: [Target, Target] = [this.createTarget(width, height), this.createTarget(width, height)];
		this.targets = { width, height, pair };
		return pair;
	}

	private releaseTargets(): void {
		if (!this.targets) return;
		for (const target of this.targets.pair) {
			this.gl.deleteTexture(target.texture);
			this.gl.deleteFramebuffer(target.framebuffer);
		}
		this.targets = null;
	}

	private setFinish<U extends string>(
		program: Program<U | FinishUniform>,
		adjust: Adjustments,
		options: { original: boolean; opaque: boolean; seed: number; fade: number },
	): void {
		const gl = this.gl;
		gl.uniform1f(program.at('uVignette'), (adjust.vignette / 100) * 0.85);
		gl.uniform1f(program.at('uGrain'), (adjust.grain / 100) * GRAIN_STRENGTH);
		gl.uniform1f(
			program.at('uGrainSize'),
			Math.max(1, Math.min(this.canvas.width, this.canvas.height) / GRAIN_ACROSS),
		);
		gl.uniform1f(program.at('uSeed'), options.seed % 1000);
		gl.uniform1i(program.at('uDither'), options.original ? 0 : 1);
		gl.uniform1i(program.at('uOpaque'), options.opaque ? 1 : 0);
		gl.uniform1f(program.at('uFade'), options.fade);
		const overlayActive = this.hasOverlay && this.overlayTexture !== null;
		gl.uniform1i(program.at('uHasOverlay'), overlayActive ? 1 : 0);
		gl.uniform1i(program.at('uOverlay'), 1);
		if (overlayActive) {
			gl.activeTexture(gl.TEXTURE1);
			gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
			gl.activeTexture(gl.TEXTURE0);
		}
	}

	render(
		doc: ImageDoc,
		{
			region,
			original = false,
			opaque = false,
			flipY = false,
			seed = 0,
			time,
			sampling = 'smooth',
			fade = 1,
		}: RenderOptions,
	): void {
		const gl = this.gl;
		if (!this.texture || !this.sourceSize) return;
		const adjust: Adjustments = original ? NEUTRAL_ADJUSTMENTS : doc.adjust;
		const { width, height } = this.canvas;
		const radius = (adjust.blur / 100) * BLUR_SHARE * Math.min(width, height);
		const blurred = radius >= 0.5;
		if (!blurred && this.targets) this.releaseTargets();
		const pair = blurred ? this.blurTargets(width, height) : null;

		// Colours, straight to the canvas, or to the first picture of the blur.
		const color = this.color;
		color.use();
		gl.viewport(0, 0, width, height);
		gl.bindFramebuffer(gl.FRAMEBUFFER, pair ? pair[0].framebuffer : null);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		const pixel = sampling === 'pixel';
		const hasZones = !original && doc.overlays.some((overlay) => overlay.kind === 'zone' && shownAt(overlay, time));
		const downscaled = region.width > width * 1.05 || region.height > height * 1.05;
		const useMipmaps = !pixel && (downscaled || hasZones);
		if (useMipmaps && this.mipmapsDirty) {
			gl.generateMipmap(gl.TEXTURE_2D);
			this.mipmapsDirty = false;
		}
		gl.texParameteri(
			gl.TEXTURE_2D,
			gl.TEXTURE_MIN_FILTER,
			pixel ? gl.NEAREST : useMipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
		);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, pixel ? gl.NEAREST : gl.LINEAR);
		gl.uniform1i(color.at('uSource'), 0);
		this.setZones(doc, original, time);
		const transform = sourceTransform(doc, this.sourceSize, region);
		gl.uniformMatrix3fv(color.at('uTransform'), false, this.base ? multiply(this.base, transform) : transform);
		gl.uniform1f(color.at('uExposure'), adjust.exposure / 50);
		gl.uniform1f(color.at('uBrightness'), adjust.brightness / 100);
		gl.uniform1f(color.at('uContrast'), adjust.contrast < 0 ? adjust.contrast / 125 : adjust.contrast / 100);
		gl.uniform1f(color.at('uHighlights'), adjust.highlights / 100);
		gl.uniform1f(color.at('uShadows'), (adjust.shadows / 100) * 1.2);
		gl.uniform1f(color.at('uSaturation'), adjust.saturation / 100);
		gl.uniform1f(color.at('uTemperature'), adjust.temperature / 100);
		gl.uniform1f(color.at('uTint'), adjust.tint / 100);
		gl.uniform1f(color.at('uHue'), (adjust.hue * Math.PI) / 180);
		gl.uniform1f(color.at('uSepia'), adjust.sepia / 100);
		gl.uniform1i(color.at('uFinish'), pair ? 0 : 1);
		// Intermediate pictures are drawn upright; only the last pass flips.
		gl.uniform1i(color.at('uFlipY'), !pair && flipY ? 1 : 0);
		this.setFinish(color, adjust, { original, opaque, seed, fade });
		gl.drawArrays(gl.TRIANGLES, 0, 6);
		if (!pair) return;

		// The blur, across then down; the second pass finishes the picture on the canvas.
		const blur = this.blur;
		blur.use();
		gl.uniform1i(blur.at('uInput'), 0);
		gl.uniform1f(blur.at('uRadius'), radius);
		this.setFinish(blur, adjust, { original, opaque, seed, fade });
		const passes: [Target, WebGLFramebuffer | null, [number, number], boolean][] = [
			[pair[0], pair[1].framebuffer, [1 / width, 0], false],
			[pair[1], null, [0, 1 / height], true],
		];
		for (const [input, output, step, last] of passes) {
			gl.bindFramebuffer(gl.FRAMEBUFFER, output);
			gl.bindTexture(gl.TEXTURE_2D, input.texture);
			gl.uniform2f(blur.at('uStep'), step[0], step[1]);
			gl.uniform1i(blur.at('uFinish'), last ? 1 : 0);
			gl.uniform1i(blur.at('uFlipY'), last && flipY ? 1 : 0);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
		}
	}

	/** The zones to blur or pixelate at `time`, as the colour pass reads them. */
	private setZones(doc: ImageDoc, original: boolean, time: number | undefined): void {
		const gl = this.gl;
		const color = this.color;
		const { width, height } = this.canvas;
		const unit = Math.min(width, height);
		const zones = original
			? []
			: doc.overlays.filter((overlay) => overlay.kind === 'zone' && shownAt(overlay, time)).slice(0, MAX_ZONES);
		const places = this.zonePlaces;
		const styles = this.zoneStyles;
		if (zones.length > 0) {
			zones.forEach((zone, index) => {
				if (zone.kind !== 'zone') return;
				const side = zone.size * unit;
				places[index * 4] = zone.x;
				places[index * 4 + 1] = zone.y;
				places[index * 4 + 2] = (side * zone.aspect) / 2 / width;
				places[index * 4 + 3] = side / 2 / height;
				const block = Math.max(2, unit * ZONE_BLOCK * (0.12 + 0.88 * zone.strength));
				styles[index * 3] = zone.effect === 'blur' ? 1 : 0;
				styles[index * 3 + 1] = block;
				styles[index * 3 + 2] = zone.round ? 1 : 0;
			});
			gl.uniform4fv(color.at('uZones'), places);
			gl.uniform3fv(color.at('uZoneStyles'), styles);
		}
		gl.uniform1i(color.at('uZoneCount'), zones.length);
		gl.uniform2f(color.at('uOutSize'), width, height);
	}

	/** Straight RGBA pixels of the last render. Render with `flipY` to get rows from the top. */
	readPixels(): Uint8Array {
		const { width, height } = this.canvas;
		const pixels = new Uint8Array(width * height * 4);
		this.gl.readPixels(0, 0, width, height, this.gl.RGBA, this.gl.UNSIGNED_BYTE, pixels);
		return pixels;
	}

	/**
	 * The same pixels as `readPixels`, read without holding the page: the GPU copies them into a
	 * buffer while the page goes on, and they are taken once it is done. A 12 MP picture otherwise
	 * stops the page for most of a second.
	 */
	async readPixelsAsync(): Promise<Uint8Array> {
		const gl = this.gl;
		const { width, height } = this.canvas;
		const pixels = new Uint8Array(width * height * 4);
		const buffer = gl.createBuffer();
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
		gl.bufferData(gl.PIXEL_PACK_BUFFER, pixels.byteLength, gl.STREAM_READ);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
		const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
		gl.flush();
		try {
			if (sync) {
				for (;;) {
					const state = gl.clientWaitSync(sync, 0, 0);
					if (state === gl.WAIT_FAILED) throw new Error('The GPU did not answer');
					if (state === gl.ALREADY_SIGNALED || state === gl.CONDITION_SATISFIED) break;
					// waits for the GPU, a step at a time
					await new Promise((resolve) => setTimeout(resolve, 4));
				}
			}
			gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
			gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
			gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
			return pixels;
		} finally {
			if (sync) gl.deleteSync(sync);
			gl.deleteBuffer(buffer);
		}
	}

	dispose(releaseContext = this.canvas instanceof OffscreenCanvas): void {
		if (this.texture) this.gl.deleteTexture(this.texture);
		if (this.overlayTexture) this.gl.deleteTexture(this.overlayTexture);
		this.releaseTargets();
		this.color.dispose();
		this.blur.dispose();
		this.gl.deleteBuffer(this.quad);
		this.texture = null;
		this.textureSize = null;
		this.overlayTexture = null;
		this.overlaySize = null;
		this.hasOverlay = false;
		this.mipmapsDirty = false;
		if (releaseContext) this.gl.getExtension('WEBGL_lose_context')?.loseContext();
	}
}
