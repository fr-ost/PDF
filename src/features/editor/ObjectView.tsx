/** Draws what was added to a page, in points of the displayed page. It looks the same in the saved file. */
import { memo } from 'react';
import { arrowHeadPath, arrowShaftEnd, markPath, markupBox, pointsToSvgPath, signatureToPoints, type EditorObject, type TextObject } from '../../pdf/engines/annotations';
import { HEAVY_OUTLINE } from '../../pdf/text/model';
import type { Matrix } from '../../pdf/matrix';
import { bundledFamily } from './liveFonts';
import { decorationsOf, runsOf, segmentsOf, type ShownText } from './shownText';

export const svgMatrix = (matrix: Matrix): string => `matrix(${matrix.join(' ')})`;

export const TextView = memo(function TextView({ shown, opacity }: { shown: ShownText; opacity: number }) {
  return (
    <g transform={svgMatrix(shown.matrix)} opacity={opacity} style={{ whiteSpace: 'pre', fontKerning: 'none', fontVariantLigatures: 'none', textRendering: 'geometricPrecision' }}>
      {runsOf(shown).flatMap((run, i) => {
        const { size, stretch, slant, color, heavy } = run.style;
        const look = { fontFamily: `"${bundledFamily(run.font ?? '')}", sans-serif`, fontSize: size, fill: color, ...(heavy && { stroke: color, strokeWidth: HEAVY_OUTLINE * size }) };
        return segmentsOf(run, shown.fonts.book).map(({ text, s }, k) => (
          <text key={`${i} ${k}`} transform={svgMatrix([stretch, 0, -slant, -1, s, run.t])} {...look}>
            {text}
          </text>
        ));
      })}
      {decorationsOf(shown).map(({ line, s0, s1, t }, i) => (
        <rect key={`line ${i}`} x={s0} y={t + line.offset - line.thickness / 2} width={Math.max(0, s1 - s0)} height={line.thickness} fill={line.color} />
      ))}
    </g>
  );
});

/** `url` is the file of an added picture. */
export const ObjectView = memo(function ObjectView({ object, url }: { object: Exclude<EditorObject, TextObject>; url?: string }) {
  const { opacity } = object;
  switch (object.type) {
    case 'draw':
      return <path d={pointsToSvgPath(object.points)} fill="none" stroke={object.color} strokeWidth={object.width} strokeLinecap="round" strokeLinejoin="round" opacity={opacity} />;
    case 'signature':
      return (
        <g opacity={opacity} fill="none" stroke={object.color} strokeWidth={Math.max(0.4, object.h * object.strokeRatio)} strokeLinecap="round" strokeLinejoin="round">
          {object.strokes.map((stroke, i) => (
            <path key={i} d={pointsToSvgPath(signatureToPoints(object, stroke))} />
          ))}
        </g>
      );
    case 'rect':
    case 'ellipse': {
      const { x, y, w, h, fill, stroke, strokeWidth } = object;
      const look = { fill: fill ?? 'none', stroke: stroke ?? 'none', strokeWidth: stroke ? strokeWidth : 0, opacity };
      return object.type === 'rect' ? <rect x={x} y={y} width={w} height={h} {...look} /> : <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...look} />;
    }
    case 'line':
    case 'arrow': {
      const [endX, endY] = object.type === 'arrow' ? arrowShaftEnd(object) : [object.x2, object.y2];
      return (
        <g opacity={opacity}>
          <line x1={object.x1} y1={object.y1} x2={endX} y2={endY} stroke={object.color} strokeWidth={object.width} strokeLinecap="round" />
          {object.type === 'arrow' ? <path d={arrowHeadPath(object)} fill={object.color} /> : null}
        </g>
      );
    }
    case 'highlight':
      return (
        <g fill={object.color} opacity={opacity}>
          {object.areas.map((area, i) => {
            const { x, y, w, h } = markupBox(object, area);
            return <rect key={i} x={x} y={y} width={w} height={h} />;
          })}
        </g>
      );
    case 'whiteout':
      return <rect x={object.x} y={object.y} width={object.w} height={object.h} fill={object.color} opacity={opacity} />;
    case 'mark': {
      const { path, width } = markPath(object);
      return width === undefined ? <path d={path} fill={object.color} opacity={opacity} /> : <path d={path} fill="none" stroke={object.color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" opacity={opacity} />;
    }
    case 'link':
      // Links cannot be seen in the file. Here they are.
      return <rect x={object.x} y={object.y} width={object.w} height={object.h} rx={1.5} fill="var(--page-accent)" fillOpacity={0.1} stroke="var(--page-accent)" strokeDasharray="4 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />;
    case 'image':
      return url ? <image href={url} x={object.x} y={object.y} width={object.w} height={object.h} opacity={opacity} preserveAspectRatio="none" /> : null;
  }
});
