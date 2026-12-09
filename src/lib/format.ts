import { getLocale } from '@/paraglide/runtime.js';

/** Thin space, used as a thousands separator in technical values (`12 000 kb/s`). */
const THIN_SPACE = ' ';

export function groupDigits(value: number): string {
	return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, THIN_SPACE);
}

/** What the language writes between a number and its decimals. */
export function decimalMark(): string {
	return getLocale() === 'fr' ? ',' : '.';
}

/** A number with a fixed count of decimals, written as the language writes them: `0.5`, `0,5`. */
export function decimal(value: number, digits: number): string {
	return value.toFixed(digits).replace('.', decimalMark());
}

/**
 * Decimal units, like operating systems show file sizes: 1 MB = 1 000 000 bytes. French writes
 * them in octets: `12,5 Mo`.
 */
export function formatBytes(bytes: number): string {
	const french = getLocale() === 'fr';
	if (bytes < 1000) return `${bytes} ${french ? 'o' : 'B'}`;
	const units = french ? ['Ko', 'Mo', 'Go', 'To'] : ['KB', 'MB', 'GB', 'TB'];
	let value = bytes / 1000;
	let unit = 0;
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1000;
		unit += 1;
	}
	// From gigabytes on, two decimals: 4.37 GB, the precision a film's size is told with.
	if (unit >= 2) return `${decimal(value, 2)} ${units[unit]}`;
	return `${value >= 100 ? Math.round(value) : decimal(value, 1)} ${units[unit]}`;
}

/** A percentage as each language writes it: `25%` in English, `25 %` in French (a narrow no-break space). */
export function formatPercent(value: number | string): string {
	return getLocale() === 'fr' ? `${value}\u202f%` : `${value}%`;
}

/** Editing timecode `HH:MM:SS:FF`, with frames counted at the given rate. */
export function formatTimecode(seconds: number, fps = 30): string {
	const safe = Math.max(0, seconds);
	const frames = Math.floor((safe % 1) * Math.round(fps) + 1e-6);
	const whole = Math.floor(safe);
	const parts = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60, frames];
	return parts.map((part) => String(part).padStart(2, '0')).join(':');
}

/** Bits per second: kilobits up to 10,000, then megabits with two decimals. */
export function formatBitrate(bits: number): string {
	const kilobits = bits / 1000;
	return kilobits < 10_000 ? `${groupDigits(kilobits)} kb/s` : `${decimal(kilobits / 1000, 2)} Mb/s`;
}

/** A length in hours, minutes and seconds: `1 h 58 min 32 s`, `4 min 02 s`, `12 s`. */
export function formatLength(seconds: number): string {
	const whole = Math.round(Math.max(0, seconds));
	const h = Math.floor(whole / 3600);
	const m = Math.floor(whole / 60) % 60;
	const s = String(whole % 60).padStart(2, '0');
	if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min ${s} s`;
	if (m > 0) return `${m} min ${s} s`;
	return `${whole} s`;
}

/** Ruler labels: `0:40`, `1:04`, `1:02:10`. */
export function formatClock(seconds: number): string {
	const whole = Math.max(0, Math.round(seconds));
	const h = Math.floor(whole / 3600);
	const mm = Math.floor(whole / 60) % 60;
	const ss = String(whole % 60).padStart(2, '0');
	return h > 0 ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

/**
 * Millisecond time, for audio where there are no frames: `0:04.250`, `12:30.000`, `1:02:10.500`.
 * French writes `0:04,250`. Rounded to the millisecond first, so 59.9996 reads `1:00.000` rather than `0:60.000`.
 */
export function formatPreciseTime(seconds: number, like?: number): string {
	const ms = Math.round(Math.max(0, seconds) * 1000);
	const whole = Math.floor(ms / 1000);
	const h = Math.floor(whole / 3600);
	const mm = Math.floor(whole / 60) % 60;
	const ss = `${String(whole % 60).padStart(2, '0')}${decimalMark()}${String(ms % 1000).padStart(3, '0')}`;
	// Written as long as `like` would be, so a time shown beside a length keeps its width.
	const longest = like === undefined ? 0 : Math.round(Math.max(0, like) * 1000);
	if (h > 0 || longest >= 3_600_000) return `${h}:${String(mm).padStart(2, '0')}:${ss}`;
	return `${String(mm).padStart(longest >= 600_000 ? 2 : 1, '0')}:${ss}`;
}

/**
 * Reads a time typed by the user: `1:04.25`, `64.25`, `64,25`, `1:02:03`. Returns null when the
 * text is not a time.
 */
export function parseTime(text: string): number | null {
	const parts = text.trim().replace(',', '.').split(':');
	if (parts.length > 3 || parts.some((part) => !/^\d*\.?\d*$/.test(part) || part === '' || part === '.')) {
		return null;
	}
	return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

/** Common broadcast rates are shown the way editors write them: 29.97, 23.976, 60. */
export function formatFrameRate(fps: number): string {
	const known = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];
	const match = known.find((rate) => Math.abs(rate - fps) < 0.02);
	const value = match ?? Math.round(fps * 100) / 100;
	return `${getLocale() === 'fr' ? String(value).replace('.', ',') : value} fps`;
}

export function formatSampleRate(hz: number): string {
	return `${groupDigits(hz)} Hz`;
}

const CODEC_NAMES: Record<string, string> = {
	avc: 'H.264',
	hevc: 'HEVC',
	vp8: 'VP8',
	vp9: 'VP9',
	av1: 'AV1',
	prores: 'ProRes',
	aac: 'AAC',
	opus: 'Opus',
	mp3: 'MP3',
	vorbis: 'Vorbis',
	flac: 'FLAC',
	ac3: 'AC-3',
	eac3: 'E-AC-3',
	dts: 'DTS',
	truehd: 'TrueHD',
	alac: 'ALAC',
};

export function codecName(codec: string): string {
	if (codec in CODEC_NAMES) return CODEC_NAMES[codec] ?? codec;
	if (codec.startsWith('pcm-')) return `PCM ${codec.slice(4).toUpperCase()}`;
	return codec.toUpperCase();
}

/** Shutter speed as photographers write it: `1/250 s`, `0.5 s` is `1/2 s`, long exposures `2 s`. */
export function formatShutter(seconds: number): string {
	if (seconds >= 1) return `${Math.round(seconds * 10) / 10} s`;
	return `1/${Math.round(1 / seconds)} s`;
}

export function formatAperture(fNumber: number): string {
	return `f/${Math.round(fNumber * 10) / 10}`;
}

export function formatFocalLength(millimetres: number): string {
	return `${Math.round(millimetres * 10) / 10} mm`;
}

/** EXIF dates (`2026:07:14 18:32:05`, local time of the camera) in the user's language. */
export function formatExifDate(value: string, locale: string): string {
	const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})/.exec(value);
	if (!match) return value;
	const [, y, mo, d, h, mi] = match.map(Number);
	const date = new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0);
	return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function formatCoordinates(latitude: number, longitude: number): string {
	const lat = `${Math.abs(latitude).toFixed(4)}° ${latitude < 0 ? 'S' : 'N'}`;
	const lon = `${Math.abs(longitude).toFixed(4)}° ${longitude < 0 ? 'W' : 'E'}`;
	return `${lat}, ${lon}`;
}

/** Signed decibels with a true minus sign: `+3.0`, `−1.2`, `0.0`. */
export function signedDb(db: number): string {
	const rounded = Math.round(db * 10) / 10;
	return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${decimal(Math.abs(rounded), 1)}`;
}

export function formatDb(db: number): string {
	return `${signedDb(db)} dB`;
}

/** Lowercase, without accents: what matching ignores. */
export function searchable(text: string): string {
	return text
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase();
}
