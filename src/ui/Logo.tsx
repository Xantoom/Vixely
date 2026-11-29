import { Brand } from 'xantoom-design/react';

/**
 * The Vixely mark, from the design system's logos: the V selected for editing, inside the box and the four square
 * handles an editor draws around what you transform. One drawing on every background; decorative beside the name.
 */
export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
	// A size class on the mark (md:size-8) sizes the drawing too.
	return <Brand name="vixely" size={size} className={`[&>svg]:size-full ${className ?? ''}`} />;
}
