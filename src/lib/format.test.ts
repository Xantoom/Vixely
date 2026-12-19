import { describe, expect, it } from 'bun:test';
import { getLocale, overwriteGetLocale } from '@/paraglide/runtime.js';
import {
	formatBitrate,
	formatBytes,
	formatLength,
	formatClock,
	formatCoordinates,
	formatExifDate,
	formatFrameRate,
	formatPreciseTime,
	formatShutter,
	formatTimecode,
	groupDigits,
	parseTime,
} from './format';

describe('format', () => {
	it('groups digits with thin spaces', () => {
		expect(groupDigits(2500)).toBe('2 500');
		expect(groupDigits(48000)).toBe('48 000');
		expect(groupDigits(999)).toBe('999');
	});

	it('formats sizes in decimal units', () => {
		expect(formatBytes(512)).toBe('512 B');
		expect(formatBytes(11_917_000)).toBe('11.9 MB');
		expect(formatBytes(245_000_000)).toBe('245 MB');
		expect(formatBytes(4_300_000_000)).toBe('4.30 GB');
		expect(formatBytes(4_372_000_000)).toBe('4.37 GB');
	});

	it('formats timecodes with frames', () => {
		expect(formatTimecode(26.4)).toBe('00:00:26:12');
		expect(formatTimecode(64)).toBe('00:01:04:00');
		expect(formatTimecode(3725.5, 25)).toBe('01:02:05:12');
		expect(formatTimecode(-1)).toBe('00:00:00:00');
	});

	it('formats ruler clocks', () => {
		expect(formatClock(64)).toBe('1:04');
		expect(formatClock(3730)).toBe('1:02:10');
	});

	it('writes decimals as the language does, and reads them back', () => {
		const before = getLocale();
		overwriteGetLocale(() => 'fr');
		try {
			expect(formatPreciseTime(4.25)).toBe('0:04,250');
			expect(parseTime('0:04,250')).toBe(4.25);
		} finally {
			overwriteGetLocale(() => before);
		}
	});

	it('formats and reads millisecond times', () => {
		expect(formatPreciseTime(4.25)).toBe('0:04.250');
		expect(formatPreciseTime(59.9996)).toBe('1:00.000');
		// Beside a length, as long as it: the time keeps its width while playing.
		expect(formatPreciseTime(268.393, 1347.243)).toBe('04:28.393');
		expect(formatPreciseTime(268.393, 3700)).toBe('0:04:28.393');
		expect(formatPreciseTime(4.25, 30)).toBe('0:04.250');
		expect(formatPreciseTime(3730.5)).toBe('1:02:10.500');
		expect(parseTime('1:04.25')).toBe(64.25);
		expect(parseTime('64,5')).toBe(64.5);
		expect(parseTime('1:02:03')).toBe(3723);
		expect(parseTime(' 12 ')).toBe(12);
		expect(parseTime('1:x')).toBeNull();
		expect(parseTime('')).toBeNull();
		expect(parseTime('1::2')).toBeNull();
	});

	it('names frame rates like editors do', () => {
		expect(formatFrameRate(29.97002997)).toBe('29.97 fps');
		expect(formatFrameRate(23.976)).toBe('23.976 fps');
		expect(formatFrameRate(12.5)).toBe('12.5 fps');
	});

	it('formats exposure values like photographers', () => {
		expect(formatShutter(0.004)).toBe('1/250 s');
		expect(formatShutter(0.5)).toBe('1/2 s');
		expect(formatShutter(2)).toBe('2 s');
	});

	it('formats EXIF dates and coordinates', () => {
		expect(formatExifDate('2026:07:14 18:32:05', 'en-GB')).toBe('14 Jul 2026, 18:32');
		expect(formatExifDate('not a date', 'en-GB')).toBe('not a date');
		expect(formatCoordinates(48.85821, -2.29449)).toBe('48.8582° N, 2.2945° W');
	});

	it('writes bitrates and lengths', () => {
		expect(formatBitrate(640_000)).toBe('640 kb/s');
		expect(formatBitrate(9_800_000)).toBe('9\u2009800 kb/s');
		expect(formatBitrate(18_524_000)).toBe('18.52 Mb/s');
		expect(formatLength(7112)).toBe('1 h 58 min 32 s');
		expect(formatLength(242)).toBe('4 min 02 s');
		expect(formatLength(12.4)).toBe('12 s');
	});
});
