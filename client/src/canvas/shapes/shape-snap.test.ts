import { describe, expect, it } from 'vitest';
import type { Point } from '@whiteboard/shared';
import { adjustSnapped, snapStroke } from './shape-snap';

/** Seeded PRNG so a sloppy fixture is the same sloppy fixture every run. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.5;
  };
}

/**
 * Trace `corners` the way a hand does: dense samples, a slow wobble along each
 * edge, jitter, and an overshoot past the start when closing.
 */
function sloppy(corners: Point[], { closed = true, wobble = 3, seed = 1 } = {}): Point[] {
  const noise = rng(seed);
  const path = closed ? [...corners, corners[0]!] : corners;
  const out: Point[] = [];
  for (let e = 0; e < path.length - 1; e++) {
    const a = path[e]!;
    const b = path[e + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const nx = -(b.y - a.y) / len;
    const ny = (b.x - a.x) / len;
    const steps = Math.ceil(len / 3);
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      const off = Math.sin(t * Math.PI) * wobble + noise() * 1.5;
      out.push({ x: a.x + (b.x - a.x) * t + nx * off, y: a.y + (b.y - a.y) * t + ny * off });
    }
  }
  const end = path[path.length - 1]!;
  out.push(closed ? { x: end.x + 8, y: end.y + 5 } : { ...end });
  return out;
}

function sloppyEllipse(rx: number, ry: number, seed = 1): Point[] {
  const noise = rng(seed);
  return Array.from({ length: 120 }, (_, i) => {
    const a = (i / 115) * 2 * Math.PI; // a little past a full turn
    const r = 1 + Math.sin(a * 3) * 0.03 + noise() * 0.01;
    return { x: 200 + Math.cos(a) * rx * r, y: 200 + Math.sin(a) * ry * r };
  });
}

/** Corners of a closed snapped ring (drops the repeated closing point). */
const corners = (ring: Point[] | null) => ring?.slice(0, -1) ?? [];

describe('snapStroke', () => {
  it('snaps a sloppy scalene triangle to its own three corners', () => {
    const tri = [
      { x: 0, y: 200 },
      { x: 60, y: 0 },
      { x: 260, y: 180 },
    ];
    const result = corners(snapStroke(sloppy(tri)));
    expect(result).toHaveLength(3);
    for (const c of tri) {
      const nearest = Math.min(...result.map((p) => Math.hypot(p.x - c.x, p.y - c.y)));
      expect(nearest).toBeLessThan(15);
    }
  });

  it('closes the ring so the stroke reads as filled', () => {
    const ring = snapStroke(sloppy([{ x: 0, y: 200 }, { x: 100, y: 0 }, { x: 200, y: 200 }]))!;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('squares up a wonky rectangle and lays it on the axes', () => {
    const quad = [
      { x: 2, y: 0 },
      { x: 300, y: 6 },
      { x: 296, y: 152 },
      { x: -4, y: 148 },
    ];
    const result = corners(snapStroke(sloppy(quad, { seed: 7 })));
    expect(result).toHaveLength(4);
    const xs = new Set(result.map((p) => Math.round(p.x)));
    const ys = new Set(result.map((p) => Math.round(p.y)));
    expect(xs.size).toBe(2);
    expect(ys.size).toBe(2);
  });

  it('keeps a rhombus a rhombus', () => {
    const result = corners(
      snapStroke(sloppy([{ x: 100, y: 0 }, { x: 200, y: 60 }, { x: 100, y: 120 }, { x: 0, y: 60 }])),
    );
    expect(result).toHaveLength(4);
    expect(new Set(result.map((p) => Math.round(p.x))).size).toBe(3);
  });

  it('snaps a wobbly circle to a true circle', () => {
    const ring = snapStroke(sloppyEllipse(100, 95))!.slice(0, -1);
    expect(ring.length).toBeGreaterThan(20);
    const cx = ring.reduce((sum, p) => sum + p.x, 0) / ring.length;
    const cy = ring.reduce((sum, p) => sum + p.y, 0) / ring.length;
    const radii = ring.map((p) => Math.hypot(p.x - cx, p.y - cy));
    expect(Math.max(...radii) - Math.min(...radii)).toBeLessThan(0.5);
  });

  it('keeps a clearly oval ellipse oval', () => {
    const ring = snapStroke(sloppyEllipse(160, 80))!;
    const xs = ring.map((p) => p.x);
    const ys = ring.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(1.6 * (Math.max(...ys) - Math.min(...ys)));
  });

  it('straightens a shaky line and levels a near-horizontal one', () => {
    const result = snapStroke(sloppy([{ x: 0, y: 0 }, { x: 300, y: 12 }], { closed: false, wobble: 4 }));
    expect(result).toHaveLength(2);
    expect(result![1]!.y).toBeCloseTo(result![0]!.y, 6);
  });

  it('levels a line up to 8 degrees off, and no further', () => {
    const at = (degrees: number) => {
      const a = (degrees * Math.PI) / 180;
      return snapStroke(
        Array.from({ length: 20 }, (_, i) => ({ x: i * 10 * Math.cos(a), y: i * 10 * Math.sin(a) })),
      )![1]!.y;
    };
    expect(at(7)).toBeCloseTo(0);
    expect(at(10)).toBeGreaterThan(30);
  });

  it.each([
    ['an S curve', Array.from({ length: 80 }, (_, i) => ({ x: Math.sin((i / 79) * 2 * Math.PI) * 60, y: i * 4 }))],
    ['a loose spiral', Array.from({ length: 120 }, (_, i) => {
      const a = (i / 119) * 4 * Math.PI;
      return { x: Math.cos(a) * (20 + i), y: Math.sin(a) * (20 + i) };
    })],
    ['a zig-zag scribble', sloppy([{ x: 0, y: 0 }, { x: 40, y: 100 }, { x: 80, y: 0 }, { x: 120, y: 100 }, { x: 160, y: 0 }], { closed: false })],
    ['too few samples', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]],
  ])('leaves %s alone', (_, points) => {
    expect(snapStroke(points)).toBeNull();
  });
});

describe('adjustSnapped', () => {
  const box = (points: Point[]) => {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(
      (n) => Math.round(n * 100) / 100 + 0,
    );
  };
  const rect = [[0, 0], [100, 0], [100, 60], [0, 60], [0, 0]].map(([x, y]) => ({ x: x!, y: y! }));
  const circle = Array.from({ length: 73 }, (_, i) => ({
    x: 50 + 50 * Math.cos((i / 72) * 2 * Math.PI),
    y: 50 + 50 * Math.sin((i / 72) * 2 * Math.PI),
  }));

  it('takes the end of a line along, and lays it level when nearly so', () => {
    const line = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
    expect(adjustSnapped(line, { x: 102, y: 1 }, { x: 82, y: 81 })).toEqual([
      { x: 0, y: 0 },
      { x: 80, y: 80 },
    ]);
    const [, end] = adjustSnapped(line, { x: 100, y: 0 }, { x: 200, y: 6 });
    expect(end!.y).toBeCloseTo(0);
  });

  it('scales a rectangle about its middle when pulled straight out', () => {
    expect(box(adjustSnapped(rect, { x: 100, y: 60 }, { x: 150, y: 90 }))).toEqual([-50, -30, 150, 90]);
    expect(box(adjustSnapped(rect, { x: 0, y: 0 }, { x: 25, y: 15 }))).toEqual([25, 15, 75, 45]);
  });

  /** `p` turned by `degrees` about `c`. */
  const turned = (p: Point, degrees: number, c = { x: 50, y: 30 }) => {
    const a = (degrees * Math.PI) / 180;
    const [dx, dy] = [p.x - c.x, p.y - c.y];
    return {
      x: c.x + dx * Math.cos(a) - dy * Math.sin(a),
      y: c.y + dx * Math.sin(a) + dy * Math.cos(a),
    };
  };
  const expectShape = (actual: Point[], expected: Point[]) =>
    expected.forEach((p, i) => {
      expect(actual[i]!.x).toBeCloseTo(p.x);
      expect(actual[i]!.y).toBeCloseTo(p.y);
    });

  it('turns with the pen, landing level or upright when nearly so', () => {
    const corner = { x: 100, y: 60 };
    const by = (degrees: number) => adjustSnapped(rect, corner, turned(corner, degrees));
    expectShape(by(30), rect.map((p) => turned(p, 30)));
    expectShape(by(7), rect);
    expectShape(by(-84), rect.map((p) => turned(p, -90)));
  });

  it('levels a rectangle that snapped at a tilt', () => {
    const tilted = rect.map((p) => turned(p, 25));
    expectShape(adjustSnapped(tilted, tilted[2]!, turned(tilted[2]!, -20)), rect);
  });

  it('never shrinks a shape to nothing', () => {
    const [x0, y0, x1, y1] = box(adjustSnapped(rect, { x: 100, y: 60 }, { x: 50.5, y: 30.3 }));
    expect(x1! - x0!).toBeCloseTo(5);
    expect(y1! - y0!).toBeCloseTo(3);
  });

  it('keeps a circle round', () => {
    expect(box(adjustSnapped(circle, { x: 50, y: 0 }, { x: 50, y: -50 }))).toEqual([-50, -50, 150, 150]);
  });

  it('follows a pen that came to rest halfway along a long side', () => {
    const triangle = [[100, 100], [0, 100], [0, 0], [100, 100]].map(([x, y]) => ({ x: x!, y: y! }));
    const [x0, , x1] = box(adjustSnapped(triangle, { x: 50, y: 50 }, { x: 66, y: 34 }));
    expect(x1! - x0!).toBeGreaterThan(150);
  });

  it('stays steady when grabbed at the inner corner of an L', () => {
    const ell = [[0, 0], [200, 0], [200, 100], [100, 100], [100, 200], [0, 200], [0, 0]].map(
      ([x, y]) => ({ x: x!, y: y! }),
    );
    const [x0, y0, x1, y1] = box(adjustSnapped(ell, { x: 100, y: 100 }, { x: 110, y: 110 }));
    expect(Math.max(x1! - x0!, y1! - y0!)).toBeLessThan(260);
  });
});
