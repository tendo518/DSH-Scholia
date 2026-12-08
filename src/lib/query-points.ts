import type { PageSize, Placement, Rect } from '../shared/document.js'
import type { QueryPoint } from '../providers/types.js'

/** Points tried per annotation before giving up. */
const POINTS_PER_ANNOTATION = 6

/**
 * Build candidate points inside a rectangle, in page points.
 *
 * A hit needs to land on a glyph: whitespace answers nothing, and being a tenth
 * of a point off is a miss. So the centre is tried first, then a small spread.
 * @param rect - x, y, w, h as page fractions.
 * @param page - page width and height in typst points.
 * @returns points ordered by how likely they are to land on text.
 */
export function samplePoints(rect: Rect, page: PageSize): [number, number][] {
  const spots = [
    [0.5, 0.5],
    [0.08, 0.5],
    [0.5, 0.28],
    [0.3, 0.5],
    [0.7, 0.5],
    [0.5, 0.72],
  ]
  return spots.map(([fx, fy]) => [(rect.x + rect.w * fx) * page.width, (rect.y + rect.h * fy) * page.height])
}

/**
 * Points to try for one annotation, in order.
 * @param annotation - page number and rectangles in page fractions.
 * @param pageSize - that page's width and height in typst points.
 * @returns candidate queries, capped so one annotation cannot stall a send.
 */
export function queryPoints(annotation: Placement, pageSize: PageSize): QueryPoint[] {
  const rects = Array.isArray(annotation.rects) && annotation.rects.length > 0 ? annotation.rects : []
  const points: QueryPoint[] = []
  for (const rect of rects.slice(0, 3)) {
    for (const point of samplePoints(rect, pageSize)) points.push([annotation.page, point])
    if (points.length >= POINTS_PER_ANNOTATION) break
  }
  return points.slice(0, POINTS_PER_ANNOTATION)
}
