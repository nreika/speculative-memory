/**
 * G-24 / G-25: what an UNOCCUPIED frame may show, decided per scene (A/B/C) with reproducible rolls.
 *   - recent person (<= RECENT_PERSON_WINDOW_MIN): drawn from behind iff roll(`${captureId}:${sceneKey}`) < emptyRoomPersonChance,
 *     or always when the operator instruction of that scene names a person; never without a recent person (G-01).
 *   - movable-object change: only when someone was in the room within EMPTY_ROOM_ACTIVITY_MIN (default 3) minutes AND
 *     roll(`${captureId}:${sceneKey}:object`) < EMPTY_ROOM_OBJECT_CHANCE (default 0.3). Long-empty rooms never move objects.
 *   - neither: the scene is skipped (not generated, no "remains the same" sentence).
 * Pure: no I/O besides reading the two env constants.
 */
import { createHash } from "node:crypto";
import { mentionsPerson } from "./scenarioGuard";

export const DEFAULT_EMPTY_ROOM_PERSON_CHANCE = 0.3;
export const DEFAULT_EMPTY_ROOM_ACTIVITY_MIN = 3;
export const DEFAULT_EMPTY_ROOM_OBJECT_CHANCE = 0.3;

export type EmptyRoomSkipReason = "no_recent_activity" | "no_movable_object" | "chance" | "duplicate_plan" | "translation_failed";

export interface EmptyRoomSceneDecision {
  sceneKey: string;
  emptyRoomPersonChance: number;
  /** Person roll r in [0,1): first 32 bits of sha256(`${captureId}:${sceneKey}`) / 2^32. */
  roll: number;
  personDrawn: boolean;
  /** Why the person is (not) drawn: operator_mention | chance | no_recent_person. */
  reason: "operator_mention" | "chance" | "no_recent_person";
  objectChance: number;
  objectRoll: number;
  /** Minutes since the last occupied frame (null = none known within the activity window). */
  activityMinutesAgo: number | null;
  activityWindowMin: number;
  /** Object change allowed: recent activity AND objectRoll < objectChance (or forced by an operator element). */
  objectAllowed: boolean;
  /** Reason the object change is not allowed (null when allowed). */
  objectBlockedReason: "no_recent_activity" | "chance" | null;
  /** An operator image element / scene mode forces the scene to be generated (never skipped). */
  forceKeep?: boolean;
  /** Filled after planning: the scene was skipped, and why. */
  skipped?: boolean;
  skipReason?: EmptyRoomSkipReason;
}

/** Reproducible value in [0,1) from the first 32 bits of sha256(key). */
export function emptyRoomRoll(key: string): number {
  return createHash("sha256").update(key).digest().readUInt32BE(0) / 2 ** 32;
}

const unit = (value: unknown): number | undefined => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
};

/** The empty room simply stays empty (English plan text; the caption is translated to natural Japanese). */
export const EMPTY_ROOM_STAYS = "The room stays empty and nothing in it has been moved; only the light changes slightly.";

export function emptyRoomActivityMin(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.EMPTY_ROOM_ACTIVITY_MIN);
  return env.EMPTY_ROOM_ACTIVITY_MIN?.trim() && Number.isFinite(n) && n >= 0 ? n : DEFAULT_EMPTY_ROOM_ACTIVITY_MIN;
}

export function emptyRoomObjectChance(env: NodeJS.ProcessEnv = process.env): number {
  return unit(env.EMPTY_ROOM_OBJECT_CHANCE) ?? DEFAULT_EMPTY_ROOM_OBJECT_CHANCE;
}

export function decideEmptyRoomScenes(args: {
  captureId: string;
  sceneKeys: readonly string[];
  emptyRoomPersonChance: number;
  /** A usable recent person (<= 10 min, live or test-scope history). */
  recentPerson: boolean;
  /** Operator instruction per scene (sceneExtras: Continuous / One shot / scenario prompt). */
  extras?: Partial<Record<string, string | undefined>>;
  /** Minutes since the newest occupied frame (null = none). */
  activityMinutesAgo: number | null;
  activityWindowMin?: number;
  objectChance?: number;
  /** Scenes an operator image element / scene mode forces to be generated. */
  forceKeep?: ReadonlySet<string>;
  /** Per-scene Presence (0..1): the chance that the recently seen person appears in that scene (overrides emptyRoomPersonChance). */
  scenePresence?: Partial<Record<string, number>>;
}): EmptyRoomSceneDecision[] {
  const chance = unit(args.emptyRoomPersonChance) ?? DEFAULT_EMPTY_ROOM_PERSON_CHANCE;
  const windowMin = args.activityWindowMin ?? emptyRoomActivityMin();
  const objectChance = unit(args.objectChance) ?? emptyRoomObjectChance();
  const active = args.activityMinutesAgo !== null && Number.isFinite(args.activityMinutesAgo) && args.activityMinutesAgo <= windowMin;
  return args.sceneKeys.map((sceneKey) => {
    const roll = emptyRoomRoll(`${args.captureId}:${sceneKey}`);
    const objectRoll = emptyRoomRoll(`${args.captureId}:${sceneKey}:object`);
    const extra = args.extras?.[sceneKey];
    const mention = !!extra && mentionsPerson(extra);
    const sceneChance = unit(args.scenePresence?.[sceneKey]) ?? chance;
    const personDrawn = args.recentPerson && (mention || roll < sceneChance);
    const reason = !args.recentPerson ? "no_recent_person" : mention ? "operator_mention" : "chance";
    const forceKeep = args.forceKeep?.has(sceneKey) === true;
    const objectWins = active && objectRoll < objectChance;
    return {
      sceneKey,
      emptyRoomPersonChance: unit(args.scenePresence?.[sceneKey]) ?? chance,
      roll,
      personDrawn,
      reason,
      objectChance,
      objectRoll,
      activityMinutesAgo: args.activityMinutesAgo,
      activityWindowMin: windowMin,
      objectAllowed: objectWins || forceKeep,
      objectBlockedReason: objectWins || forceKeep ? null : active ? "chance" : "no_recent_activity",
      ...(forceKeep ? { forceKeep: true } : {}),
    };
  });
}

/** Minutes between an ISO time and now (null when missing/invalid). */
export function minutesSince(iso: string | undefined | null, now = Date.now()): number | null {
  const t = Date.parse(String(iso ?? ""));
  return Number.isFinite(t) ? Math.max(0, (now - t) / 60_000) : null;
}

/**
 * G-24 activity source = the recent-person source (live: sceneHistory latestPerson; test scope: latestTestPerson's newest
 * occupied replayed frame). Minutes since that frame; its rounded minutesAgo when the time is unreadable; null without one.
 * (A separate lookup limited to the 3-minute activity window returned null for a person seen 5 minutes ago.)
 */
export function activityMinutesFromRecent(recent: { entry: { time?: string }; minutesAgo?: number } | null | undefined, now = Date.now()): number | null {
  if (!recent) return null;
  const m = minutesSince(recent.entry?.time, now);
  if (m !== null) return m;
  return typeof recent.minutesAgo === "number" && Number.isFinite(recent.minutesAgo) ? recent.minutesAgo : null;
}

/**
 * Final text of an unoccupied scene that does NOT draw the recent person (planner text already lighting-filtered):
 * the kept planner change / an object change when allowed, otherwise a skip with its reason.
 */
export function resolveEmptyScene(args: {
  decision: EmptyRoomSceneDecision;
  kept: string;
  isNoChange: (text: string) => boolean;
  objectChange: () => string | null;
}): { text: string; skipped?: undefined } | { skipped: EmptyRoomSkipReason; text?: undefined } {
  const d = args.decision;
  // 2026-10-21 (user policy): an empty room is the natural state and is never skipped ("no recent activity" / "chance" /
  // "no movable object" used to leave the screens on a minutes-old image). Without an allowed object change the scene is
  // the room staying empty; the caption says so naturally.
  const stays = EMPTY_ROOM_STAYS;
  if (!d.objectAllowed) return { text: stays };
  const usable = args.kept && !args.isNoChange(args.kept) && !mentionsPerson(args.kept) ? args.kept : "";
  if (usable) return { text: usable };
  const change = args.objectChange();
  if (change) return { text: change };
  if (d.forceKeep) return { text: args.kept && !mentionsPerson(args.kept) ? args.kept : "Keep the scene exactly as in the input." };
  return { text: stays };
}

/**
 * Final text of an unoccupied scene that DOES draw the recent person: the object gate stays authoritative. With
 * objectAllowed=false any planner object change is dropped and only the person's motion (`personOnly`) remains; with an
 * allowed object change the planner text is kept.
 */
export function resolveRecentPersonScene(args: { decision: EmptyRoomSceneDecision; kept: string; personOnly: string }): string {
  if (args.decision.objectAllowed && args.kept) return args.kept;
  return args.personOnly;
}

/**
 * Publication plan of one capture after planning: which scene keys are generated (and get a capture.saved datagram /
 * browser batch entry) and which are skipped. expectedImageCount sent to TD = generated.length.
 */
export function sceneSkipPlan(scenarios: ReadonlyArray<{ skipped?: EmptyRoomSkipReason }>): {
  generated: string[];
  skippedScenes: Array<{ sceneKey: "gen_a" | "gen_b" | "gen_c"; reason: EmptyRoomSkipReason }>;
} {
  const key = (i: number) => `gen_${String.fromCharCode(97 + i)}` as "gen_a" | "gen_b" | "gen_c";
  return {
    generated: scenarios.flatMap((s, i) => (s.skipped ? [] : [key(i)])),
    skippedScenes: scenarios.flatMap((s, i) => (s.skipped ? [{ sceneKey: key(i), reason: s.skipped }] : [])),
  };
}

/**
 * 2026-11-06 (HANDOVER §8-1): in empty rooms A, B and C all became EMPTY_ROOM_STAYS (identical texts, three NOW copies).
 * Rules now: each empty scene shows a DIFFERENT small change of an object seen in the frame; the "nothing changes" scene (which
 * returns the NOW photo) is allowed for at most ONE scene per capture, unless the operator set Presence 0 for every scene.
 */
const STAYS_RE = /\b(?:room|scene|everything)\b[^.]{0,30}\b(?:stays?|remains?)\b[^.]{0,20}\b(?:empty|unchanged|the same)\b|\bnothing\b[^.]{0,30}\b(?:moved|changes?|moves|happens)\b|\bexactly as in the input\b|^\s*no change\b|\bremains? (?:unchanged|the same|stationary)\b/i;
/** "with no visible movement", "still displaying the same diagram": a sentence that names an object but changes nothing. */
const NO_CHANGE_RE = /\bno (?:visible |noticeable |apparent )?(?:movement|motion|change|difference)s?\b|\b(?:still|remains?|stays?)\b[^.]{0,40}\bthe same\b|\bunchanged\b/i;
/** A plan that changes nothing (would return the NOW photo). */
export const isStaysText = (text: string | null | undefined): boolean => !String(text ?? '').trim() || STAYS_RE.test(String(text)) || NO_CHANGE_RE.test(String(text));
/**
 * Not a usable room change although it is not a "nothing changes" sentence: a screen state (screens keep their contents:
 * FIXED_LIGHTING) or a clause fragment left by the lighting filter ("indicating a small device is powered on").
 */
export const isUnusableRoomChange = (text: string | null | undefined): boolean => {
  const t = String(text ?? '').trim();
  return /^[a-z]/.test(t) || /\b(?:screens?|monitors?|displays?|devices?)\b[^.]{0,40}\b(?:on|off|powered|wakes?|sleeps?|dark|lit|shows?|showing|displays?|displaying|glows?)\b/i.test(t);
};
/** Normalised plan text used for the distinctness check (case, punctuation and articles ignored). */
export const normalizePlan = (text: string): string =>
  String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(?:the|a|an|of|its|it|is|are|now|still|slightly|little)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** Two plans say the same thing: equal after normalisation, or word overlap >= 0.8 (same measure as toneEnforce.plansNearIdentical). */
export function samePlan(a: string, b: string): boolean {
  const na = normalizePlan(a), nb = normalizePlan(b);
  if (!na || !nb) return na === nb;
  if (na === nb) return true;
  const A = new Set(na.split(' ').filter((w) => w.length > 2)), B = new Set(nb.split(' ').filter((w) => w.length > 2));
  if (!A.size || !B.size) return false;
  const inter = [...A].filter((w) => B.has(w)).length;
  return inter / new Set([...A, ...B]).size >= 0.8;
}
/** Every empty scene of this capture has Presence 0 (operator setting): then all of them may stay unchanged. */
export const allPresenceZero = (decisions: ReadonlyArray<Pick<EmptyRoomSceneDecision, 'emptyRoomPersonChance'>> | undefined, count: number): boolean =>
  !!decisions && decisions.length >= count && decisions.slice(0, count).every((d) => d.emptyRoomPersonChance === 0);

/**
 * Small, plausible room changes for an empty frame, one family per object kind; each needs its object NAMED in the scene text
 * (nothing new is ever introduced). No lighting or screen changes: fidelity.withoutLightingChanges / FIXED_LIGHTING keep the
 * exposure, shadows and screen contents of the photo, so those would be filtered out or contradicted downstream.
 * `future` = the state `span` later; `past` = the earlier state, before it became what the photo shows (G-26: photo = end state).
 */
interface RoomVariant { id: string; needs: RegExp; future: (o: string, big: boolean) => string; past: (o: string, big: boolean) => string }
const ROOM_VARIANTS: RoomVariant[] = [
  { id: 'chair-turn', needs: /\b(?:office chair|swivel chair|desk chair|chair|stool)s?\b/i,
    future: (o, big) => `The ${o} is turned ${big ? 'about twenty degrees' : 'a few degrees'} toward the desk.`,
    past: (o, big) => `The ${o} is turned ${big ? 'about twenty degrees' : 'a few degrees'} away from the desk.` },
  { id: 'door-ajar', needs: /\bdoors?\b/i,
    future: (o, big) => `The ${o} stands ${big ? 'half' : 'slightly'} ajar.`,
    past: (o) => `The ${o} stands slightly ajar.` },
  { id: 'curtain-sway', needs: /\bcurtains?\b/i,
    future: (o) => `The ${o} hangs with a soft fold pushed to one side, as if moved by a draught.`,
    past: (o) => `The ${o} hangs with a soft fold pushed to one side.` },
  { id: 'blind-tilt', needs: /\b(?:blinds?|shades?)\b/i,
    future: (o) => `The ${o} hangs a few centimetres lower on one side.`,
    past: (o) => `The ${o} hangs a few centimetres lower on one side.` },
  { id: 'bag-moved', needs: /\b(?:paper bag|tote bag|backpack|bag|tote)s?\b/i,
    future: (o, big) => `The ${o} has slumped ${big ? 'onto its side' : 'a little to one side'} where it stands.`,
    past: (o) => `The ${o} stands upright a few centimetres further along.` },
  { id: 'box-shift', needs: /\b(?:cardboard box|box|bin|crate|container)(?:es|s)?\b/i,
    future: (o, big) => `The ${o} sits ${big ? 'about fifteen centimetres' : 'a few centimetres'} further from the wall.`,
    past: (o) => `The ${o} sits a few centimetres closer to the wall.` },
  { id: 'cup-moved', needs: /\b(?:mug|cup|bottle|glass|can)s?\b/i,
    future: (o) => `The ${o} stands a hand's width further along the desk.`,
    past: (o) => `The ${o} stands a hand's width further along the desk.` },
  { id: 'papers-shift', needs: /\b(?:papers?|documents?|notebooks?|folders?|books?)\b/i,
    future: (o) => `The ${o} on the desk ${/s$/.test(o) ? 'lie' : 'lies'} slightly askew, one edge pushed out of line.`,
    past: (o) => `The ${o} on the desk ${/s$/.test(o) ? 'lie' : 'lies'} squarer.` },
  { id: 'laptop-lid', needs: /\blaptops?\b/i,
    future: (o) => `The lid of the ${o} is tilted a little further back.`,
    past: (o) => `The lid of the ${o} is tilted a little further forward.` },
  { id: 'cable-moved', needs: /\b(?:cables?|cords?|wires?)\b/i,
    future: (o) => `The ${o} on the floor lies in a slightly different loose curve.`,
    past: (o) => `The ${o} on the floor lies in a slightly different loose curve.` },
  { id: 'keyboard-shift', needs: /\bkeyboards?\b/i,
    future: (o) => `The ${o} sits a few centimetres further back on the desk, slightly askew.`,
    past: (o) => `The ${o} sits a few centimetres closer to the desk edge.` },
  { id: 'mouse-moved', needs: /\b(?:computer mouse|mouse)\b/i,
    future: (o) => `The ${o} lies a hand's width further to the side of the keyboard.`,
    past: (o) => `The ${o} lies a hand's width further to the side.` },
  { id: 'chair-pushed', needs: /\b(?:office chair|swivel chair|desk chair|chair|stool)s?\b/i,
    future: (o, big) => `The ${o} is pushed ${big ? 'about twenty centimetres' : 'a few centimetres'} further under the desk.`,
    past: (o) => `The ${o} stands a few centimetres further out from the desk.` },
];
/**
 * Deterministic room change for empty scene `index` that differs from every text in `used`; null when the scene text names no
 * object any variant can use. Rotation starts at the scene index so A, B and C begin with different families.
 * `foreground` = the planner's foreground_object (never moved unless the scene names a second one of its kind).
 */
export function emptyRoomVariant(scene: string, distanceSec: number, index: number, used: readonly string[], foreground?: string): string | null {
  const text = String(scene ?? '');
  const abs = Math.abs(Number.isFinite(distanceSec) ? distanceSec : 30);
  const big = abs >= 120;
  const n = ROOM_VARIANTS.length;
  for (let k = 0; k < n; k += 1) {
    const v = ROOM_VARIANTS[(index * 4 + k) % n];
    const m = text.match(v.needs);
    if (!m) continue;
    // The foreground object (next to the camera) never moves: the edit would change the framing. Another one of its kind may.
    if (foreground && v.needs.test(foreground) && (text.match(new RegExp(v.needs.source, 'gi')) ?? []).length < 2) continue;
    // One object of its kind: "curtains" -> "curtain" (the templates are singular); papers keep their own plural handling.
    const obj = v.id === 'papers-shift' ? m[0].toLowerCase() : m[0].toLowerCase().replace(/(box|crate)es$/, '$1').replace(/([^s])s$/, '$1');
    const out = distanceSec < 0 ? v.past(obj, big) : v.future(obj, big);
    if (!used.some((u) => samePlan(u, out))) return out;
  }
  return null;
}

/**
 * Which empty scenes must get a new change: all scenes that stay unchanged except ONE (unless every scene has Presence 0),
 * and every scene whose plan repeats an earlier scene. `keepStays` = the one scene allowed to stay unchanged: the first scene
 * the planner itself declared unchanged (`plannerNoChange`), else the stays scene with the lowest objectRoll (reproducible).
 * Indices outside `candidates` (person scenes, skipped scenes) are never touched but still count for the duplicate check.
 */
export function emptyScenesNeedingChange(args: {
  texts: readonly string[];
  candidates: readonly number[];
  plannerNoChange?: ReadonlySet<number>;
  decisions?: ReadonlyArray<Pick<EmptyRoomSceneDecision, 'emptyRoomPersonChance' | 'objectRoll'>>;
  /** Every scene of the capture has Presence 0: unchanged scenes are all allowed. */
  allStaysAllowed?: boolean;
}): { change: number[]; keepStays: number | null } {
  const cand = new Set(args.candidates);
  const stays = args.candidates.filter((i) => isStaysText(args.texts[i]));
  const unusable = args.candidates.filter((i) => !isStaysText(args.texts[i]) && isUnusableRoomChange(args.texts[i]));
  let keepStays: number | null = null;
  if (stays.length) {
    const declared = stays.find((i) => args.plannerNoChange?.has(i));
    keepStays = declared ?? [...stays].sort((a, b) => (args.decisions?.[a]?.objectRoll ?? a) - (args.decisions?.[b]?.objectRoll ?? b))[0];
  }
  // An unusable change (screen state, fragment) is a stays scene when no other scene stays, else it changes too.
  if (keepStays === null && unusable.length && !args.allStaysAllowed) keepStays = unusable[0];
  const change = new Set<number>(args.allStaysAllowed ? [] : [...stays, ...unusable].filter((i) => i !== keepStays));
  // Duplicates among the remaining (changing) texts: the later scene is changed.
  args.texts.forEach((t, i) => {
    if (!cand.has(i) || change.has(i) || i === keepStays || isStaysText(t)) return;
    if (args.texts.slice(0, i).some((u, j) => !change.has(j) && j !== keepStays && !isStaysText(u) && samePlan(u, t))) change.add(i);
  });
  return { change: [...change].sort((a, b) => a - b), keepStays: args.allStaysAllowed ? null : keepStays };
}
