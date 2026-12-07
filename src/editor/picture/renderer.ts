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
import {
	BLUR_FRAGMENT,
	type BlurUniform,
	COLOR_FRAGMENT,
	type ColorUniform,
	type FinishUniform,
	MAX_ZONES,
	PASS_VERTEX,
	VERTEX,
} from './shaders';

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
