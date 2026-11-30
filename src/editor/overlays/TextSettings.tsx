import { AlignCenter, AlignLeft, AlignRight, Bold, Italic } from 'lucide-react';
import type { RefObject } from 'react';
import { Section } from '@/editor/panel-parts';
import { m } from '@/paraglide/messages.js';
import { FieldRow, Select, Slider } from '@/ui/fields';
import { type OverlayEditing, updateText } from './editing';
import { FONTS, fontInfo, type FontId, TEXT_STYLE_IDS, TEXT_STYLES, type TextOverlay, type TextStyleId } from './model';
import { ColorPicker, Toggle } from './OverlayControls';

const STYLE_LABELS: Record<TextStyleId, () => string> = {
	title: () => m.text_style_title(),
	body: () => m.text_style_body(),
	meme: () => m.text_style_meme(),
	caption: () => m.text_style_caption(),
	handwritten: () => m.text_style_handwritten(),
};

/** Where each style starts: memes at the top, captions near the bottom. */
export const STYLE_Y: Record<TextStyleId, number> = {
	title: 0.5,
	body: 0.5,
	meme: 0.1,
	caption: 0.85,
	handwritten: 0.5,
};

/** The words and look of a text layer. */
export function TextSettings({
	editing,
	text,
	textRef,
}: {
	editing: OverlayEditing;
	text: TextOverlay;
	textRef: RefObject<HTMLTextAreaElement | null>;
}) {
	const change = (next: Parameters<typeof updateText>[1]) => {
		editing.apply(updateText(text.id, next));
	};
	return (
		<>
			<Section title={m.text_content()}>
				<textarea
					ref={textRef}
					aria-label={m.text_content()}
					value={text.text}
					rows={Math.min(5, text.text.split('\n').length + 1)}
					onChange={(event) => {
						editing.preview(updateText(text.id, { text: event.target.value }));
					}}
					onBlur={editing.settle}
					className="bg-sunken text-body focus:shadow-[inset_0_0_0_1.5px_var(--ed)] w-full resize-none rounded-md px-3.5 py-2.5 outline-none"
				/>
			</Section>
			<Section title={m.text_style()}>
				<FieldRow label={m.text_font()} htmlFor="text-font">
					<Select
						id="text-font"
						value={text.font}
						options={FONTS.map((font) => ({ value: font.id, label: font.label }))}
						onChange={(font: FontId) => {
							change({ font });
						}}
					/>
				</FieldRow>
				<div className="flex gap-1">
					<Toggle
						label={m.text_bold()}
						pressed={text.bold}
						onClick={() => {
							change({ bold: !text.bold });
						}}
					>
						<Bold className="size-5" />
					</Toggle>
					<Toggle
						label={m.text_italic()}
						pressed={text.italic}
						onClick={() => {
							change({ italic: !text.italic });
						}}
					>
						<Italic className="size-5" />
					</Toggle>
					<span className="bg-line mx-1 w-px self-stretch" aria-hidden="true" />
					{(
						[
							['left', AlignLeft, m.text_align_left()],
							['center', AlignCenter, m.text_align_center()],
							['right', AlignRight, m.text_align_right()],
						] as const
					).map(([align, Icon, label]) => (
						<Toggle
							key={align}
							label={label}
							pressed={text.align === align}
							onClick={() => {
								change({ align });
							}}
						>
							<Icon className="size-5" />
						</Toggle>
					))}
				</div>
				<ColorPicker
					label={m.text_color()}
					value={text.color}
					onChange={(color) => {
						change({ color });
					}}
				/>
				<Slider
					label={m.text_outline()}
					value={Math.round(text.outline * 100)}
					min={0}
					max={30}
					format={String}
					onChange={(value) => {
						editing.preview(updateText(text.id, { outline: value / 100 }));
					}}
					onEnd={editing.settle}
				/>
				{text.outline > 0 && (
					<ColorPicker
						label={m.text_outline_color()}
						value={text.outlineColor}
						onChange={(outlineColor) => {
							change({ outlineColor });
						}}
					/>
				)}
				<div className="flex flex-wrap gap-2">
					{(
						[
							[
								m.text_box(),
								text.background !== null,
								{ background: text.background ? null : '#000000b3' },
							],
							[m.text_shadow(), text.shadow, { shadow: !text.shadow }],
						] as const
					).map(([label, pressed, next]) => (
						<button
							key={label}
							type="button"
							aria-pressed={pressed}
							onClick={() => {
								change(next);
							}}
							className="text-ui aria-pressed:bg-ed-soft aria-pressed:text-ed-text aria-pressed:shadow-[inset_0_0_0_1.5px_var(--ed)] rounded-full px-3.5 py-1.5 font-medium shadow-[inset_0_0_0_1px_var(--x-line-strong)] transition-colors"
						>
							{label}
						</button>
					))}
				</div>
				{text.background && (
					<ColorPicker
						label={m.text_box_color()}
						value={text.background}
						onChange={(color) => {
							// The box stays a little see-through, as captions are.
							change({ background: `${color}b3` });
						}}
					/>
				)}
			</Section>
		</>
	);
}

/** Starting looks for text, each written in its font. */
export function TextStyles({ onAdd }: { onAdd: (style: TextStyleId) => void }) {
	return (
		<div className="grid grid-cols-2 gap-2">
			{TEXT_STYLE_IDS.map((style) => {
				const look = TEXT_STYLES[style];
				const font = fontInfo(look.font);
				return (
					<button
						key={style}
						type="button"
						onClick={() => {
							onAdd(style);
						}}
						className="bg-sunken hover:bg-sunken-2 ease-spring grid h-16 place-items-center rounded-md px-2 transition-[background-color,transform] duration-200 motion-safe:active:scale-[0.97] motion-reduce:transition-none"
					>
						<span
							className="truncate text-[1.2rem] leading-none"
							style={{ fontFamily: `"${font.family}"`, fontWeight: look.bold && font.bold ? 700 : 400 }}
						>
							{STYLE_LABELS[style]()}
						</span>
					</button>
				);
			})}
		</div>
	);
}
