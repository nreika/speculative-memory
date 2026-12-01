/**
 * held_object_mismatch (2026-11-06, scene A 15:15: the plan said "places the cup back on the desk", the published image still
 * showed the cup at her mouth with the planned caption). action_not_shown stays warn-only (the VLM yes/no was 58-83% wrong);
 * this is a NARROW mechanical check on one fact the inspection already records reliably: which object a hand holds.
 *
 * 1. The final action is parsed for a release verb (places / puts down / sets down / releases / lets go of X) or a pick-up
 *    verb (picks up / lifts / grabs / takes X) on a small portable object X.
 * 2. The output observation (observationFacts.people: hand contact + handPositions, e.g. "Right hand holding a cup with a
 *    straw") is read: X still held after a release, or X not held after a pick-up, is a mismatch.
 * 3. The scene loop retries once with heldObjectCorrection; a second mismatch is published with a caption rewritten to the
 *    observed state (observedHeldSentence, translated by the normal caption translation).
 * Uncertain observations (unclear hands, no hand text) never produce a mismatch.
 */

/** Object groups: the first word is the name used in corrections and captions; the rest are words the observation may use. */
const OBJECT_GROUPS: readonly (readonly string[])[] = [
  ['cup', 'cups', 'mug', 'mugs', 'glass', 'tumbler', 'teacup', 'coffee', 'drink'],
  ['bottle', 'bottles', 'can', 'flask'],
  ['phone', 'smartphone', 'cellphone', 'mobile'],
  ['tablet', 'ipad'],
  ['book', 'books'],
  ['notebook', 'notepad'],
  ['pen', 'pencil', 'marker', 'stylus'],
  ['paper', 'papers', 'document', 'documents', 'sheet', 'sheets', 'printout'],
  ['folder', 'file'],
  ['bag', 'backpack', 'handbag', 'tote', 'pouch'],
  ['snack', 'sandwich', 'banana', 'apple', 'cookie', 'food'],
  ['remote', 'controller'],
];
const groupOf = (word: string) => OBJECT_GROUPS.find((g) => g.includes(word.toLowerCase())) ?? null;

export type HeldChange = 'release' | 'pickup';
export interface HeldObjectAction { change: HeldChange; object: string; surface: string; subject: string; rest: string }

const RELEASE = /\b(?:places?|placing|puts?|putting|sets?|setting|lays?|laying|releases?|releasing|lets?\s+go\s+of|letting\s+go\s+of|drops?|dropping)\b/gi;
const PICKUP = /\b(?:picks?\s+up|picking\s+up|lifts?(?:\s+up)?|lifting(?:\s+up)?|grabs?|grabbing|takes?(?:\s+hold\s+of)?|taking(?:\s+hold\s+of)?)\b/gi;
/** The leading person phrase of the action ("The woman", "The man in the blue shirt"); anything else becomes "The person". */
const PERSON_SUBJECT = /^(?:(?:the|a|an)\s+(?:[a-z-]+\s+){0,3}?(?:woman|man|person|girl|boy|student|worker)(?:\s+(?:in|with)\s+(?:the\s+|a\s+)?(?:[a-z-]+\s+){0,3}?(?:shirt|t-shirt|jacket|hoodie|sweater|dress|cardigan|coat|hair|cap|beanie|glasses))?|she|he)\b/i;
const DETERMINERS = new Set(['the', 'her', 'his', 'their', 'a', 'an', 'its', 'this', 'that']);
const PARTICLES = new Set(['down', 'back', 'up', 'away', 'aside']);
/** Words that end the object phrase (prevents "places her hand on the cup" from reading as a release of the cup). */
const STOP = new Set(['on', 'in', 'at', 'to', 'with', 'from', 'of', 'into', 'onto', 'near', 'beside', 'next', 'by', 'and', 'while', 'hand', 'hands', 'arm', 'arms', 'head', 'elbow', 'elbows', 'finger', 'fingers', 'chin', 'face', 'weight', 'foot', 'feet', 'leg', 'legs', 'glasses', 'breath', 'seat', 'step', 'look', 'sip', 'bite', 'turn', 'break']);

function objectAfter(text: string, from: number): { object: string; end: number } | null {
  const re = /[a-z-]+/gi;
  re.lastIndex = from;
  let m: RegExpExecArray | null, n = 0, sawDet = false;
  while ((m = re.exec(text)) && n < 6) {
    const w = m[0].toLowerCase();
    // only spaces (and particles) between the verb and the object phrase
    if (/[.,;:!?]/.test(text.slice(from, m.index))) return null;
    n++;
    if (PARTICLES.has(w) && !sawDet) continue;
    if (DETERMINERS.has(w)) { if (sawDet) return null; sawDet = true; continue; }
    // "glasses" next to drink words is a cup; worn glasses are a stop word
    if (w === 'glasses') return null;
    const g = groupOf(w);
    if (g) {
      // a compound like "water bottle" / "coffee cup": the last object word of the phrase wins
      const next = /^\s+([a-z-]+)/i.exec(text.slice(m.index + m[0].length));
      const g2 = next ? groupOf(next[1]) : null;
      if (g2) return { object: g2[0], end: m.index + m[0].length + next![0].length };
      return { object: g[0], end: m.index + m[0].length };
    }
    if (STOP.has(w)) return null;
  }
  return null;
}

/** Release / pick-up of a portable object in the final action (first sentence). Several changes may appear. */
export function parseHeldObjectActions(action?: string): HeldObjectAction[] {
  const text = String(action ?? '').split(/(?<=[.!?])\s+/)[0] ?? '';
  const out: HeldObjectAction[] = [];
  for (const [change, re] of [['release', RELEASE], ['pickup', PICKUP]] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const hit = objectAfter(text, m.index + m[0].length);
      if (!hit || out.some((o) => o.object === hit.object)) continue;
      const tail = text.slice(hit.end);
      const surface = /\b(?:on|onto|from|off)\s+(?:the\s+)?(desk|table|counter|shelf|floor|chair|lap|sofa|bench)\b/i.exec(tail.split(/\s+and\s+/i)[0] ?? '')?.[1]?.toLowerCase() ?? 'desk';
      const subject = PERSON_SUBJECT.exec(text.slice(0, m.index))?.[0].trim() ?? '';
      const andAt = tail.search(/\s+and\s+/i);
      const rest = andAt >= 0 ? tail.slice(andAt).replace(/^\s+and\s+/i, '').replace(/[.!?\s]+$/, '').trim() : '';
      out.push({ change, object: hit.object, surface, subject, rest });
    }
  }
  return out;
}

type Hand = { visibility?: string; contact?: string } | undefined;
export interface HeldObservationPerson { leftHand?: Hand; rightHand?: Hand; handPositions?: string[] }
const HOLD_WORDS = /\b(hold|holds|holding|held|grip|grips|gripping|grasp|grasps|grasping|clutch|clutching|carry|carrying|carries|lift|lifting|lifts|raising|raises|cradl\w*|drinking|sipping)\b/i;
const NEGATED = /\b(not|no longer|without|empty|next to|beside|near(?:by)?|toward|towards|reaching)\b/i;

function heldNames(entry: string): string[] {
  if (!HOLD_WORDS.test(entry)) return [];
  const words = entry.toLowerCase().match(/[a-z-]+/g) ?? [];
  const names: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const g = groupOf(words[i]);
    if (!g) continue;
    // the object directly after the hold verb, not one the hand is merely next to
    const before = words.slice(Math.max(0, i - 4), i).join(' ');
    if (NEGATED.test(before)) continue;
    names.push(g[0]);
  }
  return names;
}

export interface HeldObjectObserved { held: boolean | null; hand?: 'left' | 'right'; atMouth?: boolean }

/** Whether any observed person holds `object`: true / false, or null when the observation cannot tell. */
export function observedHolding(object: string, people: HeldObservationPerson[] = []): HeldObjectObserved {
  const hands = people.flatMap((p) => [['left', p.leftHand], ['right', p.rightHand]] as const);
  const gripping = hands.filter(([, h]) => h?.contact === 'held_object');
  const entries = people.flatMap((p) => (Array.isArray(p.handPositions) ? p.handPositions.map(String) : []));
  const holdingIt = entries.filter((e) => heldNames(e).includes(object));
  if (holdingIt.length && gripping.length) {
    const side = /\bleft\b/i.test(holdingIt[0]) ? 'left' : /\bright\b/i.test(holdingIt[0]) ? 'right' : gripping.length === 1 ? gripping[0][0] : undefined;
    return { held: true, hand: side, atMouth: holdingIt.some((e) => /\b(mouth|lips|face|chin|drinking|sipping)\b/i.test(e)) };
  }
  if (holdingIt.length || !people.length) return { held: null };
  const visible = hands.filter(([, h]) => h?.visibility === 'visible');
  if (!visible.length || visible.some(([, h]) => !h?.contact || h.contact === 'unclear')) return { held: null };
  // A gripping hand whose text names another object (and not this one) does not hold it; a grip with no named object is unknown.
  if (gripping.length) return entries.some((e) => heldNames(e).length) ? { held: false } : { held: null };
  return { held: false };
}

export interface HeldObjectMismatch extends HeldObjectAction { observed: HeldObjectObserved }

/** First planned release/pick-up the observation contradicts, or null (match, no object verb, or uncertain observation). */
export function heldObjectMismatch(action: string | undefined, people: HeldObservationPerson[] | undefined): HeldObjectMismatch | null {
  for (const a of parseHeldObjectActions(action)) {
    const observed = observedHolding(a.object, people ?? []);
    if ((a.change === 'release' && observed.held === true) || (a.change === 'pickup' && observed.held === false)) return { ...a, observed };
  }
  return null;
}

export const HELD_OBJECT_DEFECT = 'held_object_mismatch';
export function heldObjectReason(m: HeldObjectMismatch): string {
  return m.change === 'release'
    ? `${HELD_OBJECT_DEFECT}: planned to put down the ${m.object} (on the ${m.surface}) but it is still held`
    : `${HELD_OBJECT_DEFECT}: planned to pick up the ${m.object} (from the ${m.surface}) but no hand holds it`;
}
/** The retry sentence ("The cup is on the desk, not in the hand."), read back from the rejection reason. */
export function heldObjectCorrection(reason: string): string {
  const m = /held_object_mismatch: planned to (put down|pick up) the ([a-z]+) \((?:on|from) the ([a-z]+)\)/.exec(reason);
  if (!m) return '';
  return m[1] === 'put down' ? `The ${m[2]} is on the ${m[3]}, not in the hand.` : `The ${m[2]} is in the hand, not on the ${m[3]}.`;
}

/** Wrap a verdict that passed every other check: a contradicted held object makes it a rejection. */
export function withHeldObject<T extends { ok: boolean | null; reason: string; defect?: string }>(verdict: T, action: string | undefined, people: HeldObservationPerson[] | undefined): T {
  if (verdict.ok !== true) return verdict;
  const m = heldObjectMismatch(action, people);
  return m ? { ...verdict, ok: false, defect: HELD_OBJECT_DEFECT, reason: heldObjectReason(m) } : verdict;
}

/**
 * English sentence of the OBSERVED state for the caption (translated like every caption), e.g.
 * "The woman is still holding the cup near the mouth and reaches for the black keyboard." A remaining clause that needs the
 * hand that still holds the object, or that mentions the object again, is dropped.
 */
export function observedHeldSentence(m: HeldObjectMismatch): string {
  const subject = m.subject ? m.subject.charAt(0).toUpperCase() + m.subject.slice(1) : 'The person';
  let rest = m.rest;
  if (rest && (new RegExp(`\\b${m.object}\\b|\\bit\\b`, 'i').test(rest) || parseHeldObjectActions(rest).length)) rest = '';
  if (rest && m.change === 'release' && m.observed.hand && new RegExp(`\\b${m.observed.hand}\\s+hand\\b`, 'i').test(rest)) rest = '';
  if (rest && m.change === 'release' && !m.observed.hand && /\b(?:both|right|left)\s+hands?\b/i.test(rest)) rest = '';
  const head = m.change === 'release'
    ? `${subject} is still holding the ${m.object}${m.observed.atMouth ? ' near the mouth' : ''}`
    : `${subject} leaves the ${m.object} on the ${m.surface}`;
  return `${head}${rest ? ` and ${rest}` : ''}.`;
}
