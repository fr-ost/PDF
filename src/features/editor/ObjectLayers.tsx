/** Everything that was added to a page, in its order. */
import { memo, useEffect, useMemo } from 'react';
import type { EditorObject } from '../../pdf/engines/annotations';
import { bundledFace } from '../../pdf/text/bundled';
import type { Item } from './editor';
import { useDocument, useEditorState } from './hooks';
import { ObjectView, TextView } from './ObjectView';
import type { Session } from './session';

/** Neighbours in the order of the page that can share a layer. Highlights need one that is blended with what is below it. */
function layersOf(objects: readonly EditorObject[]): { isHighlight: boolean; objects: EditorObject[] }[] {
  const layers: { isHighlight: boolean; objects: EditorObject[] }[] = [];
  for (const object of objects) {
    const isHighlight = object.type === 'highlight' && !object.line;
    if (layers.at(-1)?.isHighlight !== isHighlight) layers.push({ isHighlight, objects: [] });
    layers.at(-1)!.objects.push(object);
  }
  return layers;
}

const itemOf = (object: EditorObject): Item => ({ page: object.page, kind: 'object', id: object.id });

export const ObjectLayers = memo(function ObjectLayers({ session: { document, editor, fonts }, index }: { session: Session; index: number }) {
  const { edits } = useEditorState(editor);
  useDocument(document);
  const { width, height } = document.sizes[index]!;
  const objects = useMemo(() => edits.objects.filter((object) => object.page === index), [edits.objects, index]);
  const layers = useMemo(() => layersOf(objects), [objects]);
  useEffect(() => {
    const used = objects.flatMap((object) => (object.type === 'text' ? object.styles.map(({ font }) => font) : []));
    void fonts.load(used.filter(bundledFace));
  }, [fonts, objects]);
  return layers.map(({ isHighlight, objects: some }, i) => (
    <svg key={i} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" style={isHighlight ? { mixBlendMode: 'multiply' } : undefined} aria-hidden>
      {some.map((object) => {
        if (object.type !== 'text') return <ObjectView key={object.id} object={object} url={object.type === 'image' ? document.pictures.get(object.assetId)?.url : undefined} />;
        const shown = editor.shown(itemOf(object));
        return shown ? <TextView key={object.id} shown={shown} opacity={object.opacity} /> : null;
      })}
    </svg>
  ));
});
