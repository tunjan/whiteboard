// The DOM half of the shape scene: one absolutely positioned container per
// shape, holding that shape's own SVG.
//
// Both renderers mount these. `FlatShapeLayer` gives them every id on the page;
// the Canvas2D renderer gives them only the shapes it will not paint itself —
// the ones whose content is React artwork, a typeset document, or a live
// gesture — so the two implementations cannot disagree about what a bookmark or
// an equation looks like.
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import { react, type Signal } from '@tldraw/state';
import type { Shape } from '@whiteboard/shared';
import { CanvasScene, shapeMatrix, type SceneNode } from './engine/scene';
import { useSignalValue } from './engine/use-signal';
import { inverse, matrixCss } from './engine/matrix';
import { ShapeView } from './ShapeView';
import { shapeRegistry } from './shapes/shape-registry';
import { FrameChrome } from './shapes/frame';
import {
  FRAME_HEADING_FONT_SCREEN,
  frameHeadingLayout,
  frameHeadingSideTransform,
  frameHeadingText,
} from './frame-geometry';
import { inkPaint } from './ink-color';
import { useEraserCutStore } from './use-eraser-cut-store';
import { useFrameEditingStore } from './use-frame-editing-store';
import { useLiveStrokeStore } from './use-live-stroke-store';

/** The scene publishes both lists, so neither the overlay pass nor the cull
 * costs a per-shape subscription: DOM order is irrelevant here because every
 * container carries an explicit z-index. */
export const ShapeList = memo(function ShapeList({
  scene,
  containers,
  overlays,
  ids: idSignal,
  highlightIds: highlightSignal,
}: {
  scene: CanvasScene;
  containers: Map<string, HTMLDivElement>;
  overlays: Map<string, HTMLDivElement>;
  /** Which shapes this layer owns. Defaults to the whole page. */
  ids?: Signal<readonly string[]>;
  highlightIds?: Signal<readonly string[]>;
}) {
  const ids = useSignalValue(idSignal ?? scene.ids);
  const highlightIds = useSignalValue(highlightSignal ?? scene.highlightIds);
  return (
    <>
      {ids.map((id) => (
        <ShapeContainer key={id} node={scene.record(id)} containers={containers} />
      ))}
      {highlightIds.map((id) => (
        <HighlightOverlay key={id} node={scene.record(id)} overlays={overlays} />
      ))}
    </>
  );
});

/** Share the owner's transform, mask and visibility across both ink passes. */
export const HighlightOverlay = memo(function HighlightOverlay({ node, overlays }: {
  node: SceneNode;
  overlays: Map<string, HTMLDivElement>;
}) {
  const shape = useSignalValue(node.content);
  const ref = useRef<HTMLDivElement>(null);
  const fragments = useEraserCutStore((s) => s.fragments[node.id]);
  useLayoutEffect(() => {
    const element = ref.current!;
    overlays.set(node.id, element);
    element.style.display = node.scene.visible.get().has(node.id) ? '' : 'none';
    const update = () => {
      const style = node.presentation.get();
      // The live layer owns the stroke while it is being drawn; `shapeId` is
      // not a signal, hence the second subscription below.
      applyPresentation(
        element,
        useLiveStrokeStore.getState().shapeId === node.id
          ? { ...style, visibility: 'hidden' }
          : style,
      );
      const z = String(1_000_000 + node.z.get());
      if (element.style.zIndex !== z) element.style.zIndex = z;
    };
    const stop = react(`highlight overlay:${node.id}`, update);
    const unsubscribe = useLiveStrokeStore.subscribe(update);
    return () => { stop(); unsubscribe(); overlays.delete(node.id); };
  }, [node, overlays]);
  return <div ref={ref} data-highlight-overlay={node.id} style={{ position: 'absolute', width: 1, height: 1, transformOrigin: '0 0' }}>
    <ShapeSvg shape={shape}>
      {fragments ? <CutPreview node={node} fragments={fragments} inkPass="overlay" /> : shape ? <ShapeView shape={shape} inkPass="overlay" /> : null}
    </ShapeSvg>
  </div>;
});

type Presentation = ReturnType<SceneNode['presentation']['get']>;

/** Write only what differs: assigning an unchanged CSS property still dirties
 * the element for style recalculation. */
function applyPresentation(element: HTMLElement, style: Presentation) {
  for (const key of ['transform', 'clipPath', 'opacity', 'visibility'] as const)
    if (element.style[key] !== style[key]) element.style[key] = style[key];
}

const ShapeContainer = memo(function ShapeContainer({
  node,
  containers,
}: {
  node: SceneNode;
  containers: Map<string, HTMLDivElement>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    containers.set(node.id, element);
    element.style.display = node.scene.visible.get().has(node.id) ? '' : 'none';
    const stop = react(`position:${node.id}`, () => {
      applyPresentation(element, node.presentation.get());
      const z = String(node.z.get());
      if (element.style.zIndex !== z) element.style.zIndex = z;
    });
    return () => {
      stop();
      containers.delete(node.id);
    };
  }, [node, containers]);
  return (
    <div
      ref={ref}
      data-shape-id={node.id}
      style={{
        position: 'absolute',
        width: 1,
        height: 1,
        transformOrigin: '0 0',
      }}
    >
      <ShapeContent node={node} />
    </div>
  );
});

const ShapeContent = memo(function ShapeContent({ node }: { node: SceneNode }) {
  const shape = useSignalValue(node.content);
  const fragments = useEraserCutStore((s) => s.fragments[node.id]);
  let content: ReactNode = null;
  if (shape && fragments)
    content = <CutPreview node={node} fragments={fragments} inkPass="underlay" />;
  else if (shape?.type === 'frame')
    content = (
      <>
        <FrameChrome frame={shape} showTitle={false} />
        <LiveFrameHeading node={node} />
      </>
    );
  else if (shape) content = <ShapeView shape={shape} inkPass="underlay" />;
  return <ShapeSvg shape={shape}>{content}</ShapeSvg>;
});

/**
 * The shape's SVG, laid out over the box its artwork covers.
 *
 * The box is what Safari culls against. With a 1x1 SVG whose artwork is all
 * overflow, it kept a stale extent for a stroke that grew after mounting (a
 * peer's live ink), and any partial repaint over it — a crossing stroke, a
 * followed camera — cleared the ink without drawing it back. Resizing a real
 * box makes it lay the extent out again. The viewBox keeps user units equal to
 * shape-local pixels, and whole pixels keep the ink on the same grid. Overflow
 * stays visible for what bounds leave out: shadows, frame headings.
 */
function ShapeSvg({ shape, children }: { shape: Shape | undefined; children: ReactNode }) {
  const b = shape && shapeRegistry.getFor(shape)?.getBounds(shape);
  let x = 0, y = 0, w = 1, h = 1;
  if (b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) {
    x = Math.floor(b.minX) - 1;
    y = Math.floor(b.minY) - 1;
    w = Math.max(1, Math.ceil(b.maxX) + 1 - x);
    h = Math.max(1, Math.ceil(b.maxY) + 1 - y);
  }
  return (
    <svg
      width={w}
      height={h}
      viewBox={`${x} ${y} ${w} ${h}`}
      overflow="visible"
      style={{ position: 'absolute', left: x, top: y, maxWidth: 'none', overflow: 'visible' }}
    >
      {children}
    </svg>
  );
}

/** Keep the heading upright and screen-sized without reconciling shape content. */
function LiveFrameHeading({ node }: { node: SceneNode }) {
  const ref = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    const group = ref.current!;
    const text = group.querySelector('text')!;
    const update = () => {
      const frame = node.shape.get();
      if (frame?.type !== 'frame') return;
      const zoom = node.scene.camera.get().z;
      const layout = frameHeadingLayout(frame, zoom);
      group.setAttribute(
        'transform',
        frameHeadingSideTransform(layout.side, frame.props.w, frame.props.h) ??
          '',
      );
      group.style.display =
        useFrameEditingStore.getState().editingId === frame.id ? 'none' : '';
      text.setAttribute('x', String(layout.x + 6 / zoom));
      text.setAttribute('y', String(layout.y + layout.height / 2));
      text.setAttribute('font-size', String(FRAME_HEADING_FONT_SCREEN / zoom));
      text.setAttribute('stroke-width', String(3 / zoom));
      text.setAttribute(
        'fill',
        inkPaint(frame.props.color ?? 'var(--color-muted-foreground)'),
      );
      text.textContent = frameHeadingText(frame.props.name, layout, zoom);
    };
    const stop = react('position frame heading', update);
    const unsubscribe = useFrameEditingStore.subscribe(update);
    return () => {
      stop();
      unsubscribe();
    };
  }, [node]);
  return (
    <g ref={ref} data-frame-heading>
      <text
        data-slot="frame-heading"
        fontFamily="'Inter Variable', system-ui, sans-serif"
        fontWeight={550}
        dominantBaseline="central"
        paintOrder="stroke"
        stroke="var(--color-background)"
        strokeLinejoin="round"
      />
    </g>
  );
}

function CutPreview({
  node,
  fragments,
  inkPass,
}: {
  node: SceneNode;
  fragments: Shape[];
  inkPass?: 'underlay' | 'overlay';
}) {
  // Fragments still use page coordinates. Cancel only their owner's transform;
  // the owner's clip, opacity and stacking slot continue to apply.
  const shape = useSignalValue(node.shape);
  if (!shape) return null;
  return (
    <g transform={matrixCss(inverse(shapeMatrix(shape)))}>
      {fragments.map((piece) => (
        <ShapeView key={piece.id} shape={piece} inkPass={inkPass} />
      ))}
    </g>
  );
}
