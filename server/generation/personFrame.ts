/**
 * Mechanical check (2026-10-21): a person must stay where and how big they are in NOW. QA found far / small / edge-cropped people
 * pulled to the near desk and enlarged (a tiny far person drawn 300 px tall at the front desk).
 * Boxes are [x1,y1,x2,y2] in pixels of their own image.
 */
export interface Dims { width: number; height: number }
export const PERSON_FRAME_LIMITS = { maxGrow: 1.6, minShrink: 0.55, maxShift: 0.25 };

export function personFrameShift(source: number[], sourceDims: Dims, output: number[], outputDims: Dims, limits = PERSON_FRAME_LIMITS): string | null {
  const ok = (b: number[], d: Dims) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[3] > b[1] && b[2] > b[0] && d.width > 0 && d.height > 0;
  if (!ok(source, sourceDims) || !ok(output, outputDims)) return null;
  const sh = (source[3] - source[1]) / sourceDims.height, oh = (output[3] - output[1]) / outputDims.height;
  const scx = (source[0] + source[2]) / 2 / sourceDims.width, ocx = (output[0] + output[2]) / 2 / outputDims.width;
  const ratio = oh / sh, shift = Math.abs(ocx - scx);
  if (ratio > limits.maxGrow) return `the person is ${ratio.toFixed(1)}x taller in the output than in the input (${Math.round(oh * 100)}% vs ${Math.round(sh * 100)}% of the frame height)`;
  if (ratio < limits.minShrink) return `the person is only ${ratio.toFixed(2)}x of the input size`;
  if (shift > limits.maxShift) return `the person moved ${Math.round(shift * 100)}% of the frame width sideways`;
  return null;
}

/**
 * person_resized (2026-11-06, QA 15-37-50 / 15-40-21 / 15-41-45 / 15-42-51): the background framing was unchanged (frame-align
 * scale 0.99-1.00) but the close person was redrawn smaller / pulled back. Short spans pin the size and place tightly; the old
 * loose limits (personFrameShift) stay only for spans over 5 minutes, where a person may really move.
 * Size evidence, in order: the face box height (YuNet, exactly one face in both images); else the body box height when the box is
 * not cut by the bottom edge; else (body cut by the bottom edge, typical close-up) only a SHRINKING box width counts, since a wider
 * box is usually extended arms. Shift: face centre, else body box centre (not used when the box width changed by > 25%: arms).
 */
/**
 * Several people (2026-11-06 17:44:39 B, operator: 「これは明らかにおかしいからはじいて」): the varsity-jacket person cut by the left
 * edge was moved to the centre and redrawn larger, while the added reference person crouched by the desk; the position/size check
 * ran only for one-person frames, so it was published. Every source person who is not the actor must still be found at their
 * NOW place: an output person box overlapping their NOW box (IoU on 0..1 coordinates) at least STAY_MIN_IOU. Boxes are the CPU
 * detector's [x0,y0,x1,y1] in pixels. `exempt`: indexes of source boxes allowed to move (the actor). null = everybody stayed.
 */
export const STAY_MIN_IOU = 0.35;
export function sourcePeopleStayed(sourceBoxes: number[][], sourceDims: Dims, outputBoxes: number[][], outputDims: Dims, exempt: ReadonlySet<number> = new Set()): { defect: 'person_moved'; why: string } | null {
  const norm = (b: number[], d: Dims) => [b[0] / d.width, b[1] / d.height, b[2] / d.width, b[3] / d.height];
  const iou = (a: number[], b: number[]) => {
    const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const inter = w * h, union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
    return union > 0 ? inter / union : 0;
  };
  const outs = outputBoxes.map((b) => norm(b, outputDims));
  for (let i = 0; i < sourceBoxes.length; i += 1) {
    if (exempt.has(i)) continue;
    const s = norm(sourceBoxes[i], sourceDims);
    const best = Math.max(0, ...outs.map((o) => iou(s, o)));
    if (best < STAY_MIN_IOU) return { defect: 'person_moved', why: `source person ${i + 1} (not the actor) is no longer at their place (best box overlap ${best.toFixed(2)}, min ${STAY_MIN_IOU})` };
  }
  return null;
}
/** Index of the source box that contains a head box (0..1000 of the frame), or -1. */
export function boxOfHead(headBox: readonly number[] | null | undefined, boxes: number[][], dims: Dims): number {
  if (!headBox || headBox.length !== 4) return -1;
  const cx = ((headBox[0] + headBox[2]) / 2000) * dims.width, cy = ((headBox[1] + headBox[3]) / 2000) * dims.height;
  let best = -1, bestArea = Infinity;
  boxes.forEach((b, i) => { const a = (b[2] - b[0]) * (b[3] - b[1]); if (cx >= b[0] && cx <= b[2] && cy >= b[1] && cy <= b[3] && a < bestArea) { best = i; bestArea = a; } });
  return best;
}
export interface FaceBoxFraction { x: number; y: number; width: number; height: number }
export const PERSON_RESIZE_LIMITS = {
  short: { maxSpanSec: 60, minRatio: 0.9, maxRatio: 1.1, maxShift: 0.15 }, // 2026-11-06 QA: 0.85-0.9 outputs were still visibly pulled back
  medium: { maxSpanSec: 300, minRatio: 0.75, maxRatio: 1.33, maxShift: 0.2 },
};
export const PERSON_RESIZED_FIX = 'Keep the person exactly the same size and position in the frame as in the input; do not pull back.';
export function personResize(source: number[], sourceDims: Dims, output: number[], outputDims: Dims, spanSec: number,
  faces?: { source?: FaceBoxFraction[] | null; output?: FaceBoxFraction[] | null }, limits = PERSON_RESIZE_LIMITS): { defect: 'person_resized' | 'person_moved'; why: string } | null {
  const span = Math.abs(Number.isFinite(spanSec) ? spanSec : 0);
  const tier = span <= limits.short.maxSpanSec ? limits.short : span <= limits.medium.maxSpanSec ? limits.medium : null;
  if (!tier) { const why = personFrameShift(source, sourceDims, output, outputDims); return why ? { defect: 'person_moved', why } : null; }
  const ok = (b: number[], d: Dims) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[3] > b[1] && b[2] > b[0] && d.width > 0 && d.height > 0;
  if (!ok(source, sourceDims) || !ok(output, outputDims)) return null;
  const sf = faces?.source?.length === 1 ? faces.source[0] : null, of = faces?.output?.length === 1 ? faces.output[0] : null;
  const bottomCut = source[3] >= 0.97 * sourceDims.height && output[3] >= 0.97 * outputDims.height;
  const widthRatio = ((output[2] - output[0]) / outputDims.width) / ((source[2] - source[0]) / sourceDims.width);
  let ratio: number | null = null, what = '';
  if (sf && of && sf.height > 0) { ratio = of.height / sf.height; what = 'face height'; }
  else if (!bottomCut) { ratio = ((output[3] - output[1]) / outputDims.height) / ((source[3] - source[1]) / sourceDims.height); what = 'body height'; }
  else if (widthRatio < 1) { ratio = widthRatio; what = 'body width (cut by the bottom edge)'; }
  let shift: number | null = null;
  if (sf && of) shift = Math.abs((of.x + of.width / 2) - (sf.x + sf.width / 2));
  else if (widthRatio >= 0.8 && widthRatio <= 1.25) shift = Math.abs((output[0] + output[2]) / 2 / outputDims.width - (source[0] + source[2]) / 2 / sourceDims.width);
  const sec = `${Math.round(span)} s span`;
  if (ratio !== null && (ratio < tier.minRatio || ratio > tier.maxRatio)) return { defect: 'person_resized', why: `the person's ${what} is ${ratio.toFixed(2)}x of the input (allowed ${tier.minRatio}-${tier.maxRatio} for a ${sec})` };
  if (shift !== null && shift > tier.maxShift) return { defect: 'person_resized', why: `the person moved ${Math.round(shift * 100)}% of the frame width (allowed ${Math.round(tier.maxShift * 100)}% for a ${sec})` };
  return null;
}
