import { describe, expect, it } from 'bun:test';
import { FLAT_EQ } from '@/media/sound';
import { createVideoDoc } from '../video/document';
import type { SourceFormat } from './export';
import { audioSettingsForTrack, carryVideoAudio, takeVideoAudio, videoAudioDoc } from './from-video';

const baseTrack = { number: 2, decibels: 0, eq: FLAT_EQ, compress: 0, added: null as File | null };

describe('video to audio carry-over', () => {
	it('copies trim, cuts, speed, fades and track sound for an embedded track', () => {
		const video = {
			...createVideoDoc(30),
			trim: { start: 3, end: 25 },
			cuts: [{ start: 10, end: 12 }],
			speed: 1.5,
			fade: { in: 1, out: 2 },
		};
		const doc = videoAudioDoc(video, { ...baseTrack, decibels: 3.5, compress: 0.4 });
		expect(doc.trim).toEqual({ start: 3, end: 25 });
		expect(doc.cuts).toEqual([{ start: 10, end: 12 }]);
		expect(doc.speed).toBe(1.5);
		expect(doc.fadeIn).toBe(1);
		expect(doc.fadeOut).toBe(2);
		expect(doc.gain).toBe(3.5);
		expect(doc.compress).toBe(0.4);
	});

	it('keeps only track sound settings for an added audio file', () => {
		const added = new File([''], 'voice.mp3');
		const video = { ...createVideoDoc(30), trim: { start: 5, end: 15 }, speed: 2 };
		const doc = videoAudioDoc(video, { ...baseTrack, decibels: -4, added }, 45);
		expect(doc.duration).toBe(45);
		expect(doc.trim).toEqual({ start: 0, end: 45 });
		expect(doc.cuts).toEqual([]);
		expect(doc.speed).toBeUndefined();
		expect(doc.gain).toBe(-4);
	});

	it('carries and consumes edits once for the matching file', () => {
		const file = new File([''], 'clip.mp4');
		const other = new File([''], 'other.mp4');
		const video = { ...createVideoDoc(20), trim: { start: 2, end: 18 } };
		carryVideoAudio(file, video, baseTrack);
		expect(takeVideoAudio(other)).toBeNull();
		// A mismatching take clears pending; re-carry and take for the matching file.
		carryVideoAudio(file, video, baseTrack);
		const taken = takeVideoAudio(file);
		expect(taken?.track).toBe(2);
		expect(taken?.edits.trim).toEqual({ start: 2, end: 18 });
		expect(takeVideoAudio(file)).toBeNull();
	});

	it('builds copy settings by default and honours explicit track re-encoding', () => {
		const source: SourceFormat = { codec: 'aac', sampleRate: 48_000, channels: 2, bitrate: 192, bitDepth: 16 };
		expect(audioSettingsForTrack(source, null)).toMatchObject({ mode: 'copy', format: 'aac', bitrate: 192 });
		expect(audioSettingsForTrack(source, { codec: 'opus', bitrate: 128 })).toMatchObject({
			mode: 'encode',
			format: 'opus',
			bitrate: 128,
		});
	});
});
