import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { usePageHead } from '@/app/head';
import { useLocale } from '@/app/locale';
import { SiteFooter } from '@/app/SiteFooter';
import { SiteHeader } from '@/app/SiteHeader';
import { codecName } from '@/lib/format';
import type { Capabilities, CodecSupport } from '@/media/capabilities';
import { m } from '@/paraglide/messages.js';

function State({ ok, vixely = false }: { ok: boolean; vixely?: boolean }) {
	return (
		<span className={ok ? 'text-fg' : 'text-fg-faint'}>
			{ok ? (vixely ? m.available_vixely() : m.available()) : m.unavailable()}
		</span>
	);
}

function CodecTable({ title, codecs }: { title: string; codecs: CodecSupport[] }) {
	return (
		<section className="grid content-start gap-4">
			<h2 className="text-xl font-bold">{title}</h2>
			<div className="x-table-scroll" role="region" aria-label={title} tabIndex={0}>
				<table className="x-table">
					<thead>
						<tr>
							<th scope="col">{m.system_codec()}</th>
							<th scope="col">{m.system_decode()}</th>
							<th scope="col">{m.system_encode()}</th>
						</tr>
					</thead>
					<tbody>
						{codecs.map((codec) => (
							<tr key={codec.codec}>
								<td>{codecName(codec.codec)}</td>
								<td>
									<State ok={codec.decode} vixely={codec.decodedByVixely} />
								</td>
								<td>
									<State ok={codec.encode} vixely={codec.encodedByVixely} />
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}

function SystemScreen() {
	useLocale();
	usePageHead(m.system_title(), m.system_lede());
	const [caps, setCaps] = useState<Capabilities | null>(null);
	useEffect(() => {
		// Detection needs the media library: it loads once the page is shown and the browser idle.
		let live = true;
		const detect = () => {
			void import('@/media/capabilities')
				.then(async ({ detectCapabilities }) => detectCapabilities())
				.then((found) => {
					if (live) setCaps(found);
				});
		};
		if ('requestIdleCallback' in window) {
			const id = requestIdleCallback(detect, { timeout: 1500 });
			return () => {
				live = false;
				cancelIdleCallback(id);
			};
		}
		const id = setTimeout(detect, 300);
		return () => {
			live = false;
			clearTimeout(id);
		};
	}, []);

	const features: [string, boolean | string][] = caps
		? [
				[m.feature_webcodecs(), caps.webCodecs],
				[m.feature_isolation(), caps.crossOriginIsolated],
				[m.feature_webgl2(), caps.webgl2],
				[m.feature_offscreen(), caps.offscreenCanvas],
				[m.feature_save_picker(), caps.savePicker],
				[m.feature_opfs(), caps.opfs],
				[m.feature_wasm_simd(), caps.wasmSimd],
				[m.feature_wasm_threads(), caps.wasmThreads],
				[m.feature_core(), caps.coreVersion ?? false],
			]
		: [];

	return (
		<div className="flex min-h-full flex-col">
			<SiteHeader />
			<main className="x-container grid flex-1 content-start gap-12 pt-[clamp(3rem,7vw,5rem)]">
				<div className="grid gap-3.5">
					<h1 className="x-display max-w-[18ch]">{m.system_title()}</h1>
					<p className="text-md text-fg-faint max-w-[52ch]">{m.system_lede()}</p>
				</div>

				{caps ? (
					<div className="grid grid-cols-[repeat(auto-fit,minmax(min(22rem,100%),1fr))] gap-x-8 gap-y-12">
						<section className="grid content-start gap-4">
							<h2 className="text-xl font-bold">{m.system_features()}</h2>
							<div className="x-table-scroll" role="region" aria-label={m.system_features()} tabIndex={0}>
								<table className="x-table">
									<thead>
										<tr>
											<th scope="col">{m.system_feature()}</th>
											<th scope="col">{m.system_status()}</th>
										</tr>
									</thead>
									<tbody>
										{features.map(([label, value]) => (
											<tr key={label}>
												<td>{label}</td>
												<td>
													{typeof value === 'string' ? (
														<span className="x-tabular">{value}</span>
													) : (
														<State ok={value} />
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</section>
						<CodecTable title={m.system_video_codecs()} codecs={caps.video} />
						<CodecTable title={m.system_audio_codecs()} codecs={caps.audio} />
					</div>
				) : (
					<p className="text-sm text-fg-faint">{m.system_checking()}</p>
				)}
			</main>
			<SiteFooter />
		</div>
	);
}

export const Route = createFileRoute('/system')({ component: SystemScreen });
