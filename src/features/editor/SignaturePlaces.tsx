/** The places of a form where nobody has signed yet, as buttons on the page. */
import { memo, useEffect, useRef } from 'react';
import { Signature } from 'lucide-react';
import type { SignaturePlace } from '../../pdf/forms/model';
import type { Editor } from './editor';

/** Width of the words and the icon, compared with the size of the letters. */
const WORDS = 7.2;
const ICON = 1.6;

export const SignaturePlaces = memo(function SignaturePlaces({ editor, places, wanted, zoom, isUsable, onSign }: {
  editor: Editor;
  places: readonly SignaturePlace[];
  /** The one that someone asked for. */
  wanted: SignaturePlace | undefined;
  /** Pixels per point. */
  zoom: number;
  /** Other tools can be used on top of them. */
  isUsable: boolean;
  onSign: (place: SignaturePlace) => void;
}) {
  return places.length ? (
    <div className="pointer-events-none absolute inset-0" inert={!isUsable} data-form>
      {places.map((place) => <Place key={`${place.area.x} ${place.area.y}`} place={place} zoom={zoom} isWanted={place === wanted} onSign={() => onSign(place)} onLeave={() => editor.leavePlace(place)} />)}
    </div>
  ) : null;
});

function Place({ place: { area, label }, zoom, isWanted, onSign, onLeave }: { place: SignaturePlace; zoom: number; isWanted: boolean; onSign: () => void; onLeave: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isWanted) button.current!.focus({ preventScroll: true });
  }, [isWanted]);
  const [width, height] = [area.w * zoom, area.h * zoom];
  const size = Math.min(15, Math.max(8, 0.42 * height), 0.8 * height);
  return (
    <button
      ref={button}
      type="button"
      title={label ?? 'Add your signature here'}
      aria-label={label ? `Sign here: ${label}` : 'Sign here'}
      onClick={onSign}
      onBlur={onLeave}
      className="sign-place"
      style={{ left: area.x * zoom, top: area.y * zoom, width, height, fontSize: size }}
      data-testid="sign-place"
    >
      {width > ICON * size ? <Signature size={1.35 * size} strokeWidth={2} aria-hidden className="shrink-0" /> : null}
      {width > WORDS * size ? 'Sign here' : null}
    </button>
  );
}
