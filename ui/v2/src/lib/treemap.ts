// Squarified treemap (Bruls et al., 2000). Produces near-square tiles
// where the area of each tile is proportional to its weight.

export interface Rect { x: number; y: number; w: number; h: number }
export type Tile<T> = T & Rect & { _area: number };

interface Internal<T> { item: T; weight: number; _area: number }

function shorter(r: Rect): number { return Math.min(r.w, r.h); }

function worst<T>(row: Internal<T>[], side: number): number {
  if (!row.length) return Infinity;
  let sum = 0, max = -Infinity, min = Infinity;
  for (const x of row) {
    sum += x._area;
    if (x._area > max) max = x._area;
    if (x._area < min) min = x._area;
  }
  const s2 = side * side;
  return Math.max((s2 * max) / (sum * sum), (sum * sum) / (s2 * min));
}

function placeRow<T>(
  row: Internal<T>[],
  container: Rect,
  out: Tile<T>[]
): Rect {
  if (!row.length) return container;
  const sum = row.reduce((s, x) => s + x._area, 0);
  if (container.w >= container.h) {
    // Vertical row on the left edge
    const rowW = sum / container.h;
    let offY = 0;
    for (const it of row) {
      const h = it._area / rowW;
      out.push({ ...(it.item as object), x: container.x, y: container.y + offY, w: rowW, h, _area: it._area } as Tile<T>);
      offY += h;
    }
    return { x: container.x + rowW, y: container.y, w: container.w - rowW, h: container.h };
  } else {
    // Horizontal row on the top edge
    const rowH = sum / container.w;
    let offX = 0;
    for (const it of row) {
      const w = it._area / rowH;
      out.push({ ...(it.item as object), x: container.x + offX, y: container.y, w, h: rowH, _area: it._area } as Tile<T>);
      offX += w;
    }
    return { x: container.x, y: container.y + rowH, w: container.w, h: container.h - rowH };
  }
}

export function squarify<T>(
  items: T[],
  getWeight: (t: T) => number,
  bounds: Rect,
  minWeight = 0
): Tile<T>[] {
  const cleaned = items.filter((x) => getWeight(x) > minWeight);
  if (!cleaned.length || bounds.w <= 0 || bounds.h <= 0) return [];
  const total = cleaned.reduce((s, x) => s + Math.max(0, getWeight(x)), 0);
  if (total <= 0) return [];
  const area = bounds.w * bounds.h;
  const norm: Internal<T>[] = cleaned
    .map((item) => ({ item, weight: getWeight(item), _area: (getWeight(item) / total) * area }))
    .sort((a, b) => b._area - a._area);

  const out: Tile<T>[] = [];
  let cur = { ...bounds };
  let i = 0;
  let row: Internal<T>[] = [];

  while (i < norm.length) {
    const side = shorter(cur);
    const test = [...row, norm[i]];
    const before = row.length ? worst(row, side) : Infinity;
    const after = worst(test, side);
    if (row.length === 0 || after <= before) {
      row.push(norm[i]);
      i++;
    } else {
      cur = placeRow(row, cur, out);
      row = [];
    }
  }
  if (row.length) placeRow(row, cur, out);
  return out;
}
