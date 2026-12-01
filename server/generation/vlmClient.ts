import {operatorActorPosition,personAtImagePosition,translatedOperatorAction,positionedActorSubject} from './operatorActionTranslation';
import {sharedOllamaContextLength} from "./sharedOllamaContext";
import {displayTranslationSubset} from "./displayTranslationSubset";
/**
 * Local VLM scenario planner via Ollama.
 * Replaces the Gemini "predictFutureScenarios" text step.
 */
import { withoutLightingChanges,uniqueActionPerson,occupiedHandSides } from "./fidelity";
import { bothArmsHolding } from "./handConflict";
import { parseClockVisible, type ScenarioResult } from "../../services/promptBuilder";
import { withEnglishSpan, withJapaneseSpan } from "./spanFix";
import { isPastDistance, pastJapaneseText, pastScenePrediction } from "./pastScene";
import { groundTruthNote, hasBigArmMotion, isWeakScenario, mentionsSeveralPeople, modestMotion, recentPersonPhrase, spanPhrase, synthesizeEmptyRoom, synthesizeScenarios, type PersonInfo } from "./peopleDescribe";
import { emptyRoomObjectChange, extractObjects, isNoChangeSentence } from "./scenarioGuard";
import { allPresenceZero, EMPTY_ROOM_STAYS, emptyRoomVariant, emptyScenesNeedingChange, isStaysText, isUnusableRoomChange, resolveEmptyScene, resolveRecentPersonScene, samePlan, type EmptyRoomSceneDecision } from "./emptyRoomDecision";
import { ACTION_FAMILIES, actionFamily, badJapaneseCaption, familyRepeats, familySentence, inventsObject, offeredFamilies, withHeldObjectFirst, plainCaption, recentSceneActions, recentSceneFamilies, rememberSceneAction, suggestFamilies, type ActionFamily } from "./toneEnforce";
import { mentionsPerson } from "./scenarioGuard";
import { createHash } from "node:crypto";
import { guardRetries, timeBudgetMs, withVlmExtras } from "./rulebook";
import { findFabricatedObjects, objectReminder, observedObjectContext } from "./objectGuard";
import { buildExtraSentence, buildSceneExtrasNote, preserveActionConditions, resolveActionPhrase, SCENE_KEYS, serverExtraDescription, type SceneExtras } from "./sceneExtras";
import {
  applySafeFallback,
  occupancySourceOf,
  findDuplicateScenarios,
  findFabricatedScenarios,
  isUnoccupied,
  sceneWithoutPeople,
  type GuardRecord,
} from "./scenarioGuard";

/** Model stays loaded between the calls of one VLM phase (describe, plan, judge...); the final translation call unloads it. */
const PHASE_KEEP_ALIVE = process.env.VLM_PHASE_KEEP_ALIVE ?? "2m";
const OLLAMA_URL = (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/$/, "");
const VLM_MODEL = process.env.VLM_MODEL || "gemma3:latest";
const VLM_TIMEOUT_MS = Number(process.env.VLM_TIMEOUT_MS || "120000");

const DATA_URL_PATTERN = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/;

function toBareBase64(imageDataUrl: string): string {
  const match = imageDataUrl.match(DATA_URL_PATTERN);
  if (!match) throw new Error("vlmClient: unsupported image data URL");
  return match[1];
}

/**
 * The shared prompt asks for a Japanese scenario_description; the 4B local VLM then also writes
 * prediction_prompt in Japanese. Plan in English only and translate for display afterwards.
 */
export function stripJapaneseDescriptionRule(prompt: string): string {
  return prompt.replace(/Write scenario_description in Japanese[^\n]*?always keep that exact time phrase\.?/g, "");
}

/**
 * G-26: a scenario BEFORE this frame is the earlier state that led into it (see PAST-SCENE CONTRACT in the prompt),
 * consistent with HISTORY; never a change that ends in the present ("now", "currently").
 */
export const PAST_SCENE_JSON_RULE =
  "A scenario BEFORE this frame (a past scenario) follows the PAST-SCENE CONTRACT: this frame is the END state and its prediction_prompt describes the EARLIER state that led into it " +
  "(decide from HISTORY / STATE LEDGER whether the current activity started within its time span: if it was already going on or HISTORY is unclear, a slightly earlier moment of the same activity; only if it is clearly new, reverse the most recent action), " +
  "written as that state, never as a change that ends in the present (no 'now', 'currently', 'originally ... now', 'then', 'will'), and never a new unrelated action. ";

const JSON_INSTRUCTION =
  "\n\nFIRST decide who is visible and write scene_description. IF NO PERSON is visible in this frame (the room is empty), " +
  "NO scenario may mention any person, people, hands, arms, he, she or they: there is nobody, so describe only changes of objects that are already visible " +
  "(keep architecture, camera, screen contents, lighting, brightness, colours and white balance unchanged). An existing movable object may move or rotate naturally when supported by the visible scene and time span; otherwise keep it in place. Preserve each original object's identity, count, real-world size and continuous structure; never make it vanish or replace it. Do not invent an invisible mover or an unsupported large displacement. Write only affirmative object-state changes (never sentences such as 'Nobody enters' or 'no one is present'). This overrides every example below that mentions people. " +
  "Each prediction_prompt MUST be a short image-EDIT instruction (max 2 sentences) that " +
  "describes ONLY what changes from the given frame — the new actions, poses and positions of the people who are visible (only if any), " +
  "and nearby object states. Do NOT re-describe the room, camera, lighting or the " +
  "people's appearance; those stay identical. Base every change on what is actually visible in " +
  "this frame (no curtains, windows or objects that are not present). " +
  "If, and only if, a person is visible: for every person whose arms or hands move, state the FINAL position of BOTH arms/hands " +
  '(e.g. "his right hand leaves the keyboard and picks up the paper on the right while his left hand stays on the keyboard"); ' +
  'describe the resulting pose, never an action added on top of the current pose (no bare "also reaches"). ' +
  // 2026-11-12 QA: a Rubik's cube on the far desk was "picked up" 6 times; the model drew a second cube in the hand and left the first.
  "A person only handles objects within arm's reach of where they are now (their own desk, lap, chair or hands); never pick up, turn or use an object on another desk, a shelf or the far side of the room: such an object stays exactly where it is. " +
  "Follow the per-scenario direction and time span, and the People and Tone instructions given above (how far before or after this frame each scenario is, how much people appear or move, how calm or dramatic); a new person may enter only when the People instruction allows it, always from a frame edge or door and never in the middle of the scene. In an empty room nobody enters unless the People instruction allows it. " +
  PAST_SCENE_JSON_RULE +
  "Never change anyone's hairstyle, hair length or hair colour. " +
  "Never write large arm motions (raising both hands or arms overhead, stretching, waving, banzai) unless an operator MAIN EVENT asks for it; only small posture changes, sitting down or standing up, walking and turning are allowed. " +
  "Do not add, duplicate or remove objects. Existing movable furniture or loose items may change position only when the scenario and visible physical support justify it; do not invent a mover, move unrelated objects, or enlarge the amount of movement to hide errors. A dark monitor stays dark; all screen contents and lighting stay unchanged. If an object must move, say it is moved FROM its original spot TO the new one and the original spot becomes empty. " +
  "If a person is visible, every person keeps exactly two arms and two hands, and nobody is ever duplicated.\n" +
  'Return ONLY a JSON object of the form ' +
  '{"clock_visible":false,"scene_description":"...","scenarios":[{"prediction_prompt":"...","scenario_description":"...","label":"..."}]}. ' +
  '"clock_visible" is a boolean: true ONLY if a clock, a digital time readout, or a physical ' +
  "number/flip sign showing a time is clearly visible in this frame; false if there is none or " +
  "you are unsure. Do not guess true. " +
  '"scene_description" is a plain English description (1-2 short sentences, max about 100 characters) of what is visible in this frame right now; describe only what is seen, no predictions. ' +
  "Also return a top-level string field foreground_object (next to scene_description): the object that is very close to the camera and large in the frame, described with its REAL size and distance, " +
  "e.g. 'the backrest of an ordinary office chair about 50 cm wide, right in front of the camera'; use an empty string when there is none. " +
  "Likewise, in scene_description describe any such near-camera object by its real-world size, not as a big structure. " +
  "LANGUAGE: write EVERY text field (prediction_prompt, scenario_description, scene_description) in English only. Begin each scenario_description with its time span in English (e.g. \"30 seconds later,\" or \"2 minutes 30 seconds before,\"). A past scenario_description is written in the past tense (e.g. \"30 seconds before, the cup was still on the desk.\"). The Japanese version is produced in a separate step. " +
  "No markdown, no commentary.";

// Context and output budget. The prompt+image is ~2.9k tokens; num_ctx must hold it plus the output.
const VLM_NUM_CTX = sharedOllamaContextLength();
const VLM_NUM_PREDICT = Number(process.env.VLM_NUM_PREDICT || "2048");

interface OllamaGenerateResponse {
  response?: string;
  thinking?: string;
  done_reason?: string;
  eval_count?: number;
  prompt_eval_count?: number;
  error?: string;
}

/** The exact /api/generate body used for scenario planning (exported for diagnostics scripts). */
export function buildPlanRequestBody(prompt: string, imageDataUrl: string) {
  return {
    model: VLM_MODEL,
    prompt: stripJapaneseDescriptionRule(prompt) + withVlmExtras(JSON_INSTRUCTION),
    images: [toBareBase64(imageDataUrl)],
    stream: false,
    // Keep the limited output budget for the scenario JSON. Qwen3-VL can
    // otherwise exhaust num_predict on thinking and return no response text.
    think: false,
    format: "json",
    // Release the VLM from VRAM right after planning so ComfyUI/Qwen gets the
    // full GPU for the image step (they don't fit at the same time on 24 GB).
    keep_alive: PHASE_KEEP_ALIVE,
    options: { temperature: 0.9, num_predict: VLM_NUM_PREDICT, num_ctx: VLM_NUM_CTX } as Record<string, number>,
  };
}

/**
 * Replaceable model behind the planner (default: Ollama). The Gemini path injects its own so the
 * guard, people facts, history, extras and Japanese display text run identically for both.
 */
export interface PlannerLlm {
  model: string;
  /** One planner call with the source frame; returns the raw JSON text. */
  plan(prompt: string, imageDataUrl: string, signal?: AbortSignal): Promise<string>;
  /** Short text-only call (extras translation, judge, Japanese display text); returns the raw text. */
  text(prompt: string, signal?: AbortSignal): Promise<string>;
}

/** Filled by planScenariosLocal when passed as `trace`. */
export interface PlanTrace {
  promptFull?: string | null;
  rawResponse?: string | null;
  model?: string;
  /** Fabricated-person guard outcome (see scenarioGuard.ts). */
  guard?: GuardRecord;
  /** Caption "air" phrase for this capture (place + atmosphere, e.g. カーテンの吊るされた閑散としたワークスペース); inserted by server.ts. */
  captionSetting?: string;
  /** Scene indexes whose caption is a server template (operator extras) and must not get the phrase. */
  captionSettingSkip?: number[];
  /** The describe call said the single person faces away, but the planner's scene showed the front: corrected to "toward". */
  facingCorrected?: boolean;
  /** People present: action family per scene, whether the planner was re-asked for a repeated family, scenes replaced by a template. */
  actionFamilies?: { families: string[]; retried: boolean; replaced: number[] };
  /** Empty room: scenes whose plan was changed for distinctness / the one-unchanged-scene rule, and how. */
  emptyDistinct?: { changed: Array<{ index: number; source: "planner" | "replan" | "pool" | "kept" }>; keepStays: number | null };
}

/** Retries after a scenario set invents people in an empty room: rulebook guard.guardRetries (env VLM_GUARD_RETRIES overrides). */
/** Planning phase: at most this many planner calls and this much wall time before retries stop (then last resort). */
// Empty room: ONE planner call (then server-side templates); people present: at most 2 calls within the budget.
// Time budget: rulebook guard.timeBudgetMs (env VLM_TIME_BUDGET_MS overrides).
const NO_PEOPLE_REMINDER =
  "\n\nREMINDER: the frame description shows NO person. Keep objects, lighting and screens exactly as in the input; " +
  "do not write person, people, he, she, they, hand or arm.";

/**
 * 2026-11-06 (HANDOVER §8-1): empty room -> every scenario a DIFFERENT small change of a visible object. Appended to the planner
 * prompt when the detector found nobody (the per-scene rules are enforced again after planning: emptyScenesNeedingChange).
 */
export const EMPTY_ROOM_VARIETY_NOTE =
  "\n\nEMPTY ROOM: nobody is in this frame. Give EACH scenario a DIFFERENT small, plausible change of ONE object that is clearly visible in this frame, " +
  "sized to its time span (AFTER: what has changed by then; BEFORE: the earlier state that led to this frame). Examples: a chair turned or pushed under the desk, " +
  "a door left ajar, a curtain pushed aside by a draught, a bag slumped or moved, a box shifted, papers pushed askew, a laptop lid tilted. " +
  "Never the same object with the same change in two scenarios; never an object that is not in this frame; no person. At most ONE scenario may say that nothing changes.";

/** Scene text that can only describe a person seen from the FRONT (face, eyes, glasses on the collar, facing the camera). */
export const frontFacingEvidence = (scene: string): boolean =>
  (/\b(?:eyes? (?:are |is )?(?:closed|open|shut|half-closed)|(?:his|her|their) eyes|looking (?:down|downward)|looks (?:down|downward)|gazing (?:down|downward))\b/i.test(String(scene ?? "")) &&
    !/\bback (?:is )?(?:turned )?(?:to|toward|towards) the camera\b|\bfrom behind\b|\bfacing away\b|\bback of (?:his|her|their|the) head\b/i.test(String(scene ?? ""))) ||
  /\b(?:facing|faces|faced) (?:the camera|forward|toward the camera|towards the camera|the viewer)\b|\b(?:looking|looks|gazing|gazes) (?:at|into|toward|towards) the camera\b|\b(?:smil\w*|grin\w*|his face|her face|their face|facial)\b|\bglasses (?:hanging|hooked|tucked|clipped)\b[^.]{0,30}\b(?:collar|shirt|neckline|chest)\b|\bfrom the front\b/i.test(String(scene ?? ""));
/** "…, with their back to the camera" and similar back-view tails removed from a plan. */
export const withoutBackView = (text: string): string =>
  String(text ?? "").replace(/,?\s*(?:with (?:their|his|her) back (?:turned )?(?:to|toward|towards) the camera|seen from behind|back of (?:the|their|his|her) head (?:to|toward|towards) the camera)/gi, "").replace(/\s+\./g, ".").trim();

/** Capture key for the per-scene action history: one NOW image = one capture (a re-plan of the same image is the same capture). */
export const captureKeyOf = (imageDataUrl: string): string => createHash("sha1").update(String(imageDataUrl ?? "")).digest("hex").slice(0, 12);

/** Visible objects text for the action families: what the people hold / wear / sit at (the describe facts). */
export const peopleObjectsText = (people: PersonInfo[] | undefined): string =>
  (people ?? []).map((p) => [p.holding, p.worn, p.clothes, p.pose, p.position].filter(Boolean).join(" ")).join(" ");

/**
 * 2026-11-06 (HANDOVER §8-7): planner note for people-present frames: the families offered per scene (unused by that scene letter in
 * the last 5 captures, different between scenes) and that scene letter's last plans as a do-not-repeat list.
 */
export function actionVarietyNote(sceneCount: number, backView: boolean, objectsText: string, capture: string): string {
  const sugg = suggestFamilies(sceneCount, backView, objectsText, capture);
  const families = ACTION_FAMILIES.filter((f) => f.front).map((f) => f.label).join("; ");
  const lines = sugg.map((list, i) => {
    const recent = recentSceneActions(i, capture).slice(-15);
    return `Scenario ${i + 1}: choose from ${list.map((f) => `"${f.label}"`).join(" / ") || "any family above"}.` +
      (recent.length ? ` Scenario ${i + 1} recently showed (do not repeat): ${recent.map((x) => `"${x.replace(/"/g, "'").slice(0, 90)}"`).join(" | ")}.` : "");
  });
  return "\n\nACTION VARIETY: each scenario's action must come from a DIFFERENT everyday action family, one the same scenario has not shown recently. " +
    `Families: ${families}. Use a family that needs an object only when that object is visible. ` +
    "Avoid holding an object against the chest, reaching to the side and plain leaning forward: they were used far too often. " +
    (backView ? "The person is seen from behind: express the action with the arms and upper body, readable from behind; no face, eyes or gaze, no hands in front of the chest. " : "") +
    lines.join(" ");
}

/** Validates one re-planned empty-room change: a real change of an object named in the scene, distinct from `used`, no person/light/screen. */
export function validEmptyChange(text: string, scene: string, used: readonly string[]): boolean {
  const t = String(text ?? "").trim();
  if (t.length < 12 || t.length > 300 || /[\u3040-\u30ff\u4e00-\u9fff]/.test(t)) return false;
  if (isStaysText(t) || isUnusableRoomChange(t) || mentionsPerson(t) || withoutLightingChanges(t) !== t) return false;
  if (inventsObject(t, scene, [])) return false;
  return !used.some((u) => samePlan(u, t));
}

/** One short text call: a different small change for each listed empty scene (null on any failure). */
async function replanEmptyScenes(args: { scene: string; scenes: Array<{ index: number; distance: number }>; used: string[]; signal?: AbortSignal }): Promise<Map<number, string> | null> {
  const prompt =
    `An empty room seen by a fixed camera: "${args.scene.replace(/"/g, "'").slice(0, 500)}". ` +
    `Write one small, plausible physical change of ONE object named in that description for each scenario below, a different object or change for each. ` +
    `No person, no lighting, no screen content; never an object that is not named. Already used (do not repeat): ${args.used.map((u) => `"${u.replace(/"/g, "'")}"`).join(" | ") || "none"}. ` +
    args.scenes.map((s) => `Scenario ${s.index + 1}: ${Math.abs(s.distance)} seconds ${s.distance < 0 ? "BEFORE this frame (describe the earlier state that led to the photo)" : "AFTER this frame"}.`).join(" ") +
    ` Answer JSON {"changes":[{"scenario":1,"change":"one English sentence"}]}.`;
  try {
    const res = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: VLM_MODEL, prompt, stream: false, think: false, format: "json", keep_alive: PHASE_KEEP_ALIVE,
        options: { temperature: 0.6, num_predict: 300, num_ctx: sharedOllamaContextLength() } }),
      signal: args.signal ? AbortSignal.any([args.signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000),
    });
    if (!res.ok) return null;
    const parsed = JSON.parse(((await res.json()) as OllamaGenerateResponse).response || "{}");
    const out = new Map<number, string>();
    for (const c of Array.isArray(parsed?.changes) ? parsed.changes : []) {
      const i = Number(c?.scenario) - 1;
      if (args.scenes.some((s) => s.index === i) && typeof c?.change === "string") out.set(i, c.change.trim());
    }
    return out;
  } catch (error) {
    if (args.signal?.aborted) throw error;
    return null;
  }
}

export async function planScenariosLocal(args: {
  imageDataUrl: string;
  prompt: string;
  scenarioCount: number;
  /** Optional out-param: receives the full prompt sent and the raw model response (for the archive). */
  trace?: PlanTrace;
  /** Aborting closes the request, which makes Ollama stop generating. */
  signal?: AbortSignal;
  /** A person was seen recently (RECENT_PERSON_WINDOW_MIN): people in scenarios are not treated as invented. */
  allowPerson?: boolean;
  /**
   * G-24/G-25 per-scene decisions for an unoccupied frame (server/generation/emptyRoomDecision.ts). When given, the recent
   * person is drawn only in scenes with personDrawn, and the other empty scenes get an object change or are skipped.
   * Absent = the old behaviour (allowPerson for every scene, object change whenever the scene asks for no change).
   */
  emptyRoomScenes?: EmptyRoomSceneDecision[];
  /** Person detector verdict on the source frame (server/presence/personDetect.ts); true = occupied regardless of the text. */
  detector?: { person: boolean | null; count?: number; elapsedMs: number; doneReason?: string; raw?: string };
  /** People described by the short image call (detector said person=true). */
  people?: PersonInfo[];
  /** Signed seconds per scene (for synthesized scenarios). */
  sceneDistances?: number[];
  /** Cap on planner calls (default: 2 when people are present, else 1). */
  maxAttempts?: number;
  /** TD sceneExtras: each is checked after planning; one retry with a stronger instruction when not reflected. */
  sceneExtras?: SceneExtras;
  /** Model to call instead of Ollama (Gemini path). */
  llm?: PlannerLlm;
  /** History-based intents of future scenes without an operator direction (historyIntent.ts): they replace the planner's text. */
  historyIntents?: Partial<Record<"gen_a" | "gen_b" | "gen_c", { goal: string; goalJa: string; en: string; caption: string }>>;
}): Promise<ScenarioResult[]> {
  const body = buildPlanRequestBody(args.prompt, args.imageDataUrl);
  if (args.people && args.people.length > 0) {
    body.prompt = groundTruthNote(args.people, args.detector?.count) + "\n\n" + body.prompt;
  }
  const captureKey = captureKeyOf(args.imageDataUrl);
  const peopleCount = args.people?.length ?? 0;
  let backViewPeople = (args.people ?? []).some((p) => p.facing === "away");
  const familyObjects = peopleObjectsText(args.people);
  // QA 2026-11-06 15:46:24 A: the woman was ALREADY scratching her head in NOW; "scratches the back of the head" showed nothing new.
  // Families of the people's current pose / holding (sitting itself is not an action) are never proposed and are rejected as repeats.
  const nowFamilies = new Set((args.people ?? []).map((p) => actionFamily(`The person ${[p.pose, p.holding].filter(Boolean).join(", ").replace(/\b(?:seated|sitting|sits|standing|stands)\b(?: (?:in|on|at) (?:a|an|the) (?:\w+ )?(?:chair|stool|seat|desk|table|sofa))?/gi, "")}.`)).filter((f) => f !== "other" && f !== "static"));
  // Objects of this frame for the empty-room changes: the planner's scene text BEFORE person text is removed (live 2026-11-06 15:28:
  // "A cluttered office desk with two monitors, a keyboard ...; a person ..." became "An empty room." and no change was possible),
  // plus the belongings named by the describe call (detector.raw).
  let rawPlannerScene = "";
  const describedBelongings = Array.from(String(args.detector?.raw ?? "").matchAll(/"name"\s*:\s*"([^"]{1,60})"/g), (m) => m[1]).join(", ");
  const objectSceneOf = (sceneNow: string) => [sceneNow, rawPlannerScene, describedBelongings].filter(Boolean).join(". ");
  // Recent person drawn into an empty frame: the action comes from the action-family pool (back-view variants, unused by that scene
  // letter recently, different between scenes) instead of the three canned phrases (peopleDescribe.recentPersonPhrase).
  let recentFamilies: ActionFamily[][] | null = null;
  const recentPhrase = (i: number): string => {
    recentFamilies ??= suggestFamilies(args.scenarioCount, true, objectSceneOf(""), captureKey, 1);
    const f = recentFamilies[i]?.[0];
    return f ? familySentence(f, "The person", true, objectSceneOf("")).replace(/^The person /, "").replace(/\.$/, "") : recentPersonPhrase(i);
  };
  if (peopleCount > 0 && args.scenarioCount > 1) body.prompt += actionVarietyNote(args.scenarioCount, backViewPeople, familyObjects, captureKey);
  else if (args.detector?.person === false && args.scenarioCount > 1) body.prompt += EMPTY_ROOM_VARIETY_NOTE;
  const planStarted = Date.now();
  let planCalls = 0;
  const MAX_PLAN_ATTEMPTS = Math.max(
    1,
    args.maxAttempts ?? (process.env.VLM_MAX_PLAN_ATTEMPTS ? Number(process.env.VLM_MAX_PLAN_ATTEMPTS) : args.people && args.people.length > 0 ? 2 : 1)
  );
  const canRetry = () => planCalls < MAX_PLAN_ATTEMPTS && Date.now() - planStarted < timeBudgetMs();
  if (args.trace) {
    args.trace.promptFull = body.prompt;
    args.trace.model = args.llm?.model ?? body.model;
  }

  let lastCount = 0;
  let parseFailures = 0;
  let duplicateRetried = false;
  let detectorRetried = false;
  let objectRetried = false;
  let armRetried = false;
  let familyRetried = false;
  const detectedPerson = args.detector?.person === true;
  const allow = args.allowPerson === true || detectedPerson;
  // The short detector call is more reliable than the long planner: when it says nobody is there, a person named in
  // scene_description is a hallucination (the planner then 'sees' people and edits objects around them).
  // The detector + describe call is authoritative when it says nobody (people = 0): a person named in scene_description alone
  // never makes the frame occupied (the 4B planner invents people in empty frames; this drew people into an empty room).
  // Occupied = the detector/describe call found a person. Recent-person drawing needs a past detector hit (allowPerson).
  const detectorEmpty = args.detector?.person === false;
  const sceneEmpty = (text: string) => detectorEmpty || isUnoccupied(text);
  const detectorDisagrees = (text: string) => args.detector?.person === false && !isUnoccupied(text);
  // Recent person drawn in scene i (empty frame): every scene with allowPerson, or only the scenes the per-scene roll chose.
  const personScene = (i: number) => args.allowPerson === true && (args.emptyRoomScenes ? args.emptyRoomScenes[i]?.personDrawn === true : true);
  let armsRaisedIdx: number[] = [];
  // sceneExtras are NOT left to the planner: each is rewritten into one concrete English sentence about the
  // person already in the photo (short image call) and the scene is written by the server (no judge call).
  const extrasEnglish: SceneExtras = {};
  const extrasResolved: Record<string, string> = {};
  const extrasJa: Record<string, string> = {};
  const extrasStatusMap: Record<string, string> = {};
  let extrasState: Record<string, { reflected: boolean; retried: boolean; synthesized?: boolean; source?: "server"; text?: string; english?: string }> | undefined;
  const extrasOverrides = new Map<number, string>();
  if (args.sceneExtras && args.detector?.person === false) {
    // Detector says nobody: the planner is not told the person-actions (G-03). They stay resolved below in case the planner's text names a person.
    body.prompt = body.prompt.replace(buildSceneExtrasNote(args.sceneExtras), "");
  }
  if (args.sceneExtras) {
    // Detector empty: extras that need a person are off, also when a recent person is drawn (from behind, modest motion).
    // Always resolved: the detector can miss people (truncated JSON, cut-off persons); whether an extra is applied is decided
    // after planning from the detector OR the planner's text (applyServerExtras).
    for (const key of SCENE_KEYS) {
      const ja = args.sceneExtras[key];
      if (!ja) continue;
      // Action: dictionary first, else a pure text translation (no image: the model would describe the current pose).
      // Dictionary only on an exact whole phrase; otherwise the meaning-preserving text translation, used verbatim.
      const located=operatorActorPosition(ja);
      const positioned=located.position?personAtImagePosition(args.people??[],located.position):undefined;
      const poseActor=positioned??(args.people?.length===1?args.people[0]:undefined);
      const resolved=await resolveActionPhrase(located.actionText,(text,pose)=>translateActionPhrase(text,args.signal,args.llm,pose),poseActor?.pose);
      let actionEn = resolved.en;
      if (!actionEn) actionEn = `performs: ${ja}`;
      extrasJa[key] = located.position?ja:resolved.ja ?? ja;
      actionEn=translatedOperatorAction(ja,actionEn,located.position);
      const baseSentence = located.position?buildExtraSentence(actionEn).replace('The person already in the photo',positionedActorSubject(located.position,positioned?.clothes)):buildExtraSentence(actionEn,args.people?.[0]?.clothes);
      const actor=positioned??uniqueActionPerson(baseSentence,args.people??[]);
      // A both-hands object (tablet in both hands, arms crossed/hugging) moves to one arm when the extra needs a hand.
      const sentence = preserveActionConditions(ja,baseSentence,actor?occupiedHandSides(actor):[],actor?bothArmsHolding(actor)?.item:undefined);
      extrasResolved[key] = sentence;
      extrasEnglish[key] = sentence;
      console.error(`[extras] ${key}: "${ja}" -> ${sentence}`);
    }
    const note = buildSceneExtrasNote(args.sceneExtras, false, extrasEnglish);
    if (note && Object.keys(extrasEnglish).length > 0) {
      body.prompt = body.prompt.replace(buildSceneExtrasNote(args.sceneExtras), note);
    }
  }
  /** Replace every extra's scene by the server-written one (only where a person really is in the frame). */
  const applyServerExtras = (list: ScenarioResult[], personThere: boolean): ScenarioResult[] => {
    if (Object.keys(extrasResolved).length === 0) return applyHistoryIntents(list, personThere);
    if (!personThere) {
      for (const key of Object.keys(extrasResolved)) {
        extrasStatusMap[key] = "ignored: frame empty";
        console.error(`[extras] ${key}: ignored: frame empty${args.allowPerson === true ? " (recent person drawn from behind)" : ""}`);
      }
      return list;
    }
    const dists = args.sceneDistances ?? [30, 30, -30];
    const st: NonNullable<typeof extrasState> = {};
    const out = list.map((s, i) => {
      const key = SCENE_KEYS[i];
      const en = key ? extrasResolved[key] : undefined;
      const text = key ? args.sceneExtras?.[key] : undefined;
      if (!key || !en || !text) return s;
      const ja = serverExtraDescription(dists[i] ?? 30, extrasJa[key] ?? text, args.people?.[0]?.clothes);
      extrasOverrides.set(i, ja);
      st[key] = { reflected: true, retried: false, synthesized: true, source: "server", text, english: en };
      // English here: the normal translation step makes the display text from the concrete sentence.
      return { ...s, prediction_prompt: en, scenario_description: `${spanPhrase(dists[i] ?? 30)} ${en.charAt(0).toLowerCase()}${en.slice(1)}` };
    });
    extrasState = st;
    return applyHistoryIntents(out, personThere);
  };
  /** History intents (2026-11-06): future scenes without an operator direction, people present. The detailed action is the
   * prediction_prompt; the short caption becomes the display sentence (translated like every other scene). */
  const appliedIntents: NonNullable<GuardRecord["historyIntent"]> = {};
  const intentKeyAt = (i: number) => { const key = SCENE_KEYS[i]; return key && args.historyIntents?.[key] && !extrasResolved[key] ? key : undefined; };
  const applyHistoryIntents = (list: ScenarioResult[], personThere: boolean): ScenarioResult[] => {
    if (!args.historyIntents || !personThere) return list;
    const dists = args.sceneDistances ?? [30, 30, -30];
    return list.map((s, i) => {
      const key = intentKeyAt(i);
      if (!key || s.skipped) return s;
      const it = args.historyIntents![key]!;
      appliedIntents[key] = it;
      console.error(`[intent] ${key}: goal "${it.goal}" -> ${it.en}`);
      return { ...s, prediction_prompt: it.en, scenario_description: `${spanPhrase(dists[i] ?? 30)} ${it.caption.charAt(0).toLowerCase()}${it.caption.slice(1)}` };
    });
  };
  const finishWith = async (list: ScenarioResult[]): Promise<ScenarioResult[]> => {
    if (args.trace?.guard && Object.keys(appliedIntents).length) args.trace.guard.historyIntent = { ...appliedIntents };
    // The leading time span comes from each scene's signed distance, not from the model (before and after translation).
    const spanDists = args.sceneDistances ?? [30, 30, -30];
    // Empty room: a scene that would ask for no change ("The pipes remain exactly as in the input", or nothing left after the
    // lighting filter) becomes one small change of a movable object in the frame; the no-change text only when none exists.
    const emptyFrame = sceneEmpty(list[0]?.scene_now ?? "") && !detectedPerson;
    // Planner's own text per scene (lighting removed) and the scenes it declared unchanged: used by the distinctness step below.
    const plannerKept = list.map((x) => withoutLightingChanges(x.prediction_prompt));
    const plannerNoChange = new Set(list.flatMap((x, i) => (isStaysText(plannerKept[i]) && String(x.prediction_prompt ?? "").trim() ? [i] : [])));
    list = list.map((x, i) => {
      const kept = withoutLightingChanges(x.prediction_prompt);
      const emptyFinal = emptyFrame && !personScene(i);
      const decision = args.emptyRoomScenes?.[i];
      if (emptyFrame && personScene(i) && decision) {
        // G-24 gate is authoritative also in a scene that draws the recent person: when objectAllowed=false the planner's own
        // object changes ("the bin shifts / is opened", joined as "..., while ...") are dropped; only the person's quiet motion stays.
        const r = resolveRecentPersonScene({ decision, kept, personOnly: `The person ${recentPhrase(i)}.` });
        if (r !== kept) console.error(`[empty-room] scene ${i + 1}: object change dropped (${decision.objectBlockedReason}); person-only motion`);
        return { ...x, prediction_prompt: r };
      }
      if (emptyFinal && decision) {
        // G-24: object change only after recent activity + roll; otherwise the scene is skipped (no "remains the same").
        const r = resolveEmptyScene({ decision, kept, isNoChange: isNoChangeSentence,
          objectChange: () => emptyRoomObjectChange(list[0]?.scene_now, list[0]?.foreground_object, spanDists[i] ?? 30, i) });
        decision.skipped = !!r.skipped;
        if (!r.skipped) delete decision.skipReason;
        if (r.skipped) { decision.skipReason = r.skipped; console.error(`[empty-room] scene ${i + 1} skipped: ${r.skipped}`); return { ...x, prediction_prompt: "", skipped: r.skipped }; }
        return { ...x, prediction_prompt: r.text };
      }
      if (emptyFinal && (!kept || isNoChangeSentence(kept))) {
        const change = emptyRoomObjectChange(list[0]?.scene_now, list[0]?.foreground_object, spanDists[i] ?? 30, i);
        if (change) return { ...x, prediction_prompt: change };
      }
      return { ...x, prediction_prompt: kept || 'Keep the scene exactly as in the input.' };
    });
    if (emptyFrame) list = await distinctEmptyScenes(list, plannerKept, plannerNoChange, spanDists);
    // G-26: a past scene keeps the EARLIER state ("was originally A, now B" -> "A"; no "then/will" tail).
    list = list.map((x, i) => {
      if (x.skipped || !isPastDistance(spanDists[i])) return x;
      const p = pastScenePrediction(x.prediction_prompt);
      if (p !== x.prediction_prompt) console.error(`[past] scene ${i + 1}: present-result phrasing rewritten to the earlier state`);
      return { ...x, prediction_prompt: p };
    });
    const spanned = list.map((x, i) => ({ ...x, scenario_description: x.skipped ? "" : withEnglishSpan(x.prediction_prompt, spanDists[i] ?? 30) }));
    // Caption "air" (空気感): the place + atmosphere phrase for this capture, made in parallel with the translation (display text only).
    // Local (Ollama) planning only: the paid Gemini path gets no extra call.
    const settingPromise = !args.llm && list.some((x) => !x.skipped)
      ? describeCaptionSetting(list[0]?.scene_now ?? "", args.detector?.count ?? args.people?.length, args.signal, args.llm)
      : Promise.resolve(null);
    const out = (await translateDisplayTextToJapanese(spanned, args.signal, args.llm,process.env.VLM_SKIP_OVERRIDDEN_TRANSLATIONS==='true'?extrasOverrides:undefined)).map((x, i) => ({
      ...x,
      scenario_description: isPastDistance(spanDists[i])
        ? pastJapaneseText(withJapaneseSpan(x.scenario_description, spanDists[i] ?? 30))
        : withJapaneseSpan(x.scenario_description, spanDists[i] ?? 30),
    }));
    // Recent person drawn into an empty frame: the display text always names the subject ("人物は…").
    if (args.allowPerson === true && !detectedPerson) {
      out.forEach((x, i) => {
        if (!personScene(i) || x.skipped) return;
        // only where the sentence's subject is the person (never on an environment sentence such as "the box is pushed...")
        if (!/^the person\b/i.test(list[i]?.prediction_prompt ?? "")) return;
        const m = x.scenario_description.match(/^((?:[0-9０-９]+分)?[0-9０-９]+秒[後前]、)(.*)$/);
        if (m && !/人|男|女|彼|誰/.test(m[2])) out[i] = { ...x, scenario_description: `${m[1]}人物は${m[2]}` };
      });
    }
    // Extras scenes: the display sentence is a server template (no translation).
    extrasOverrides.forEach((ja, i) => {
      if (out[i]) out[i] = { ...out[i], scenario_description: ja };
    });
    // Place + atmosphere phrase: only RECORDED here. server.ts inserts it after Tone enforcement / back-view fallbacks, which rewrite the
    // captions (and would drop it); operator extras keep their own text (captionSettingSkip).
    const captionSetting = await settingPromise;
    if (captionSetting && args.trace) {
      args.trace.captionSetting = captionSetting;
      args.trace.captionSettingSkip = [...extrasOverrides.keys()];
    }
    // Skipped empty-room scenes carry no text at all (never a "remains the same" sentence).
    out.forEach((x, i) => { if (list[i]?.skipped) out[i] = { ...x, prediction_prompt: "", scenario_description: "", skipped: list[i].skipped }; });
    if (args.emptyRoomScenes && emptyFrame && args.trace?.guard) args.trace.guard.emptyRoom = args.emptyRoomScenes;
    // Per-scene action history (people present): the next captures' do-not-repeat list and family ban.
    list.forEach((x, i) => { if (!x.skipped && x.prediction_prompt && (peopleCount > 0 || detectedPerson || (emptyFrame && personScene(i)))) rememberSceneAction(i, x.prediction_prompt, captureKey); });
    return out;
  };
  /**
   * Empty room (HANDOVER §8-1): at most ONE scene stays unchanged (the NOW photo), unless every scene has Presence 0; no two scenes
   * say the same thing. A scene that must change takes, in order: the planner's own change for it, one re-plan text call (local
   * only; the paid path makes no extra call), a deterministic per-scene room change from the pool; else it stays as it is.
   */
  const distinctEmptyScenes = async (list: ScenarioResult[], plannerKept: string[], plannerNoChange: Set<number>, dists: number[]): Promise<ScenarioResult[]> => {
    const scene = objectSceneOf(list[0]?.scene_now ?? "");
    const candidates = list.flatMap((x, i) => (!x.skipped && !personScene(i) ? [i] : []));
    const allStaysAllowed = allPresenceZero(args.emptyRoomScenes, list.length);
    const plan = emptyScenesNeedingChange({ texts: list.map((x) => x.prediction_prompt), candidates, plannerNoChange, decisions: args.emptyRoomScenes, allStaysAllowed });
    const changed: Array<{ index: number; source: "planner" | "replan" | "pool" | "kept" }> = [];
    const out = list.map((x) => ({ ...x }));
    // The one unchanged scene uses the fixed sentence, so the image step returns the NOW photo (editPrompt.isEmptyRoomNoChange).
    if (plan.keepStays !== null && out[plan.keepStays].prediction_prompt !== EMPTY_ROOM_STAYS) out[plan.keepStays] = { ...out[plan.keepStays], prediction_prompt: EMPTY_ROOM_STAYS };
    if (plan.change.length === 0) {
      if (args.trace) args.trace.emptyDistinct = { changed, keepStays: plan.keepStays };
      return out;
    }
    const usedExcept = (i: number) => out.flatMap((x, j) => (j !== i && !x.skipped && !(plan.change.includes(j) && !changed.some((c) => c.index === j)) ? [x.prediction_prompt] : []));
    const setText = (i: number, text: string, source: "planner" | "replan" | "pool") => {
      out[i] = { ...out[i], prediction_prompt: text };
      changed.push({ index: i, source });
      if (args.emptyRoomScenes?.[i]) { args.emptyRoomScenes[i].skipped = false; delete args.emptyRoomScenes[i].skipReason; }
    };
    // 1) the planner's own change for that scene (dropped earlier by the object gate)
    for (const i of plan.change) {
      const own = plannerKept[i];
      if (own && own !== out[i].prediction_prompt && validEmptyChange(own, scene, usedExcept(i))) setText(i, own, "planner");
    }
    // 2) one re-plan (local text call)
    let left = plan.change.filter((i) => !changed.some((c) => c.index === i));
    if (left.length && !args.llm) {
      const re = await replanEmptyScenes({ scene, scenes: left.map((i) => ({ index: i, distance: dists[i] ?? 30 })), used: out.flatMap((x, j) => (left.includes(j) || x.skipped ? [] : [x.prediction_prompt])), signal: args.signal });
      for (const i of left) {
        const t = re?.get(i);
        if (t && validEmptyChange(t, scene, usedExcept(i))) setText(i, t, "replan");
      }
    }
    // 3) deterministic pool variant per scene
    left = plan.change.filter((i) => !changed.some((c) => c.index === i));
    for (const i of left) {
      const used = usedExcept(i);
      const v = emptyRoomVariant(scene, dists[i] ?? 30, i, used, list[0]?.foreground_object ?? undefined)
        ?? (() => { const c = emptyRoomObjectChange(scene, list[0]?.foreground_object, dists[i] ?? 30, i + 1); return c && !used.some((u) => samePlan(u, c)) ? c : null; })();
      if (v) setText(i, v.replace(/:\s+(?:its|their|the) earlier [^.]*\./i, "."), "pool");
      else changed.push({ index: i, source: "kept" });
    }
    console.error(`[empty-room] distinct scenes: ${changed.map((c) => `${"ABC"[c.index] ?? c.index + 1}=${c.source}`).join(", ")}; unchanged scene: ${plan.keepStays === null ? "-" : "ABC"[plan.keepStays]}`);
    if (args.trace) args.trace.emptyDistinct = { changed, keepStays: plan.keepStays };
    return out;
  };
  const fabricatedPerAttempt: number[][] = [];
  let lastGood: ScenarioResult[] | null = null;
  for (let attempt = 0; attempt < MAX_PLAN_ATTEMPTS; attempt += 1) {
    planCalls += 1;
    if (fabricatedPerAttempt.length > 0) body.prompt = body.prompt.replace(NO_PEOPLE_REMINDER, "") + NO_PEOPLE_REMINDER;
    let json: OllamaGenerateResponse;
    if (args.llm) {
      json = { response: await args.llm.plan(body.prompt, args.imageDataUrl, args.signal), done_reason: "stop" };
    } else {
      const res = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: args.signal
          ? AbortSignal.any([args.signal, AbortSignal.timeout(VLM_TIMEOUT_MS)])
          : AbortSignal.timeout(VLM_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`vlmClient: Ollama ${res.status} ${await res.text()}`);
      }
      json = (await res.json()) as OllamaGenerateResponse;
      if (json.error) throw new Error(`vlmClient: Ollama error — ${json.error}`);
    }

    if (args.trace) args.trace.rawResponse = json.response || "";
    const scenarios = parseScenarios(json.response || "");
    lastCount = scenarios.length;
    if (scenarios.length < args.scenarioCount) {
      // Never go dark: say why the output was unusable (empty response + long thinking = think:false ignored).
      console.error(
        `vlmClient: attempt ${attempt + 1} parsed ${scenarios.length}/${args.scenarioCount} ` +
          `done_reason=${json.done_reason} prompt_eval=${json.prompt_eval_count} eval=${json.eval_count} ` +
          `response_len=${(json.response || "").length} thinking_len=${(json.thinking || "").length}
` +
          `  response: ${(json.response || "").slice(0, 500)}
` +
          (json.thinking ? `  thinking: ${json.thinking.slice(0, 500)}
` : "")
      );
    }
    if (scenarios.length >= args.scenarioCount) {
      const picked = scenarios.slice(0, args.scenarioCount);
      const scene = picked[0]?.scene_now ?? "";
      rawPlannerScene = scene;
      // What the people are doing in NOW per the planner's own scene text ("sits at a desk scratching her head", "chin resting on his hand"):
      // those families are "already true" and rejected for every scene, including the past one (15-46-24 A, 15-41-45 C).
      for (const m of scene.matchAll(/\b(?:scratching|rubbing|drinking|sipping|typing|writing|stretching|yawning|leaning (?:back|forward|over)|holding [^,.;]{1,30} (?:to|against) (?:his|her|their) chest|(?:his|her|their) chin (?:resting|propped|on)[^,.;]{0,20}|resting (?:his|her|their) chin[^,.;]{0,20}|on (?:the|a|his|her|their) phone|looking at (?:the|a|his|her|their) phone)[^,.;]{0,30}/gi)) {
        const f = actionFamily(`The person is ${m[0]}.`);
        if (f !== "other" && f !== "static") nowFamilies.add(f);
      }
      // 2026-11-06 15:37:50: describe said facing "away", but the planner saw the front ("looking down with glasses hanging from his shirt
      // collar") and the NOW photo shows the face: the back view was invented. Front-only evidence in the scene text wins for a single
      // person; "with their back to the camera" is removed from the plans and the person's facing is corrected (downstream prompts use it).
      if (peopleCount === 1 && args.people![0].facing === "away" && frontFacingEvidence(scene)) {
        console.error(`[guard] facing: describe said away but the scene shows the front ("${scene.slice(0, 100)}"); back view dropped`);
        args.people![0].facing = "toward";
        backViewPeople = false;
        for (const x of picked) x.prediction_prompt = withoutBackView(x.prediction_prompt);
        if (args.trace) args.trace.facingCorrected = true;
      }
      const bad = findFabricatedScenarios(scene, picked, allow, detectorEmpty);
      fabricatedPerAttempt.push(bad);
      if (detectedPerson && isUnoccupied(scene) && !detectorRetried && canRetry() && !(args.people && args.people.length > 0)) {
        detectorRetried = true;
        lastGood = picked;
        console.error('[guard] detector found a person but scene_description names none -> retry once');
        body.prompt = body.prompt + "\n\nA person detector found at least one person in this frame: describe them (position, pose, clothes) in scene_description and base the scenarios on them.";
        continue;
      }
      lastGood = picked;
      if (bad.length > 0 && fabricatedPerAttempt.length <= guardRetries() && canRetry()) {
        console.error(
          `[guard] attempt ${attempt + 1}: person invented in empty room (scene="${scene.slice(0, 120)}") ` +
            `scenarios ${bad.map((i) => i + 1).join(",")} -> retry ${fabricatedPerAttempt.length}/${guardRetries()}`
        );
        continue;
      }
      // Large arm motions are not chosen by the planner (only operator extras may ask for them): word match plus a short
      // semantic check per scene (no image, no retry: time), then replaced by a modest motion.
      const armIdx: number[] = [];
      const personish = !sceneEmpty(scene) || allow || detectedPerson;
      const extrasWillApply = detectedPerson || !sceneEmpty(scene);
      await Promise.all(
        picked.map(async (sc, i) => {
          const key = SCENE_KEYS[i];
          if (key && extrasResolved[key] && extrasWillApply) return;
          if (hasBigArmMotion(sc.prediction_prompt)) {
            armIdx.push(i);
            return;
          }
          // Only scenes that talk about arms/hands/reaching/lifting get the (1-2 s) semantic check: time budget.
          if (personish && ARM_WORDS_RE.test(sc.prediction_prompt) && (await judgeArmsRaised(sc.prediction_prompt, args.signal, args.llm))) armIdx.push(i);
        })
      );
      armIdx.sort((x, y) => x - y);
      armsRaisedIdx = armIdx;
      // Objects the frame does not contain (a jacket pulled from a chair that is not there): one re-ask, then replaced.
      const objectContext=observedObjectContext(scene,args.people,picked[0]?.foreground_object);
      const objFab = bad.length === 0 ? findFabricatedObjects(objectContext, picked) : [];
      if (objFab.length > 0 && !objectRetried && canRetry()) {
        objectRetried = true;
        const words = Array.from(new Set(objFab.flatMap((f) => f.words)));
        console.error(`[guard] fabricated objects in scenarios ${objFab.map((f) => `${f.index + 1}:${f.words.join("/")}`).join(", ")} -> retry once`);
        body.prompt = body.prompt + objectReminder(objectContext, words);
        continue;
      }
      // Action families (people present, HANDOVER §8-7): a family the same scene letter used in the last 5 captures, or another
      // scene of this capture, is rejected: one re-ask naming unused families, then a family template (below).
      const familySkip = new Set(picked.flatMap((_, i) => ((SCENE_KEYS[i] && extrasResolved[SCENE_KEYS[i]] && extrasWillApply) || intentKeyAt(i) ? [i] : [])));
      const withNow = (reps: ReturnType<typeof familyRepeats>, plans: string[]) => [...reps, ...plans.flatMap((p, i) => (!familySkip.has(i) && !reps.some((r) => r.index === i) && nowFamilies.has(actionFamily(p)) ? [{ index: i, family: actionFamily(p), why: "recent" as const }] : []))];
      const famRep = peopleCount > 0 && bad.length === 0 ? withNow(familyRepeats(picked.map((x) => x.prediction_prompt), captureKey, familySkip), picked.map((x) => x.prediction_prompt)) : [];
      // The paid (Gemini) path makes no extra planner call for this: the template below handles a repeat.
      if (famRep.length > 0 && !familyRetried && !args.llm && canRetry()) {
        familyRetried = true;
        const sugg = suggestFamilies(picked.length, backViewPeople, familyObjects, captureKey);
        console.error(`[guard] repeated action family: ${famRep.map((r) => `${r.index + 1}:${r.family}(${r.why})`).join(", ")} -> retry once`);
        body.prompt += "\n\nREPEATED ACTION: " + famRep.map((r) => `Scenario ${r.index + 1} repeated "${ACTION_FAMILIES.find((f) => f.id === r.family)?.label ?? r.family}"; use one of: ${sugg[r.index].map((f) => `"${f.label}"`).join(" / ")}.`).join(" ");
        continue;
      }
      // Repeated scenarios: one re-ask; if still repeated in an empty room, vary with scene-object templates.
      const dups = bad.length === 0 ? findDuplicateScenarios(picked) : [];
      if (dups.length > 0 && !duplicateRetried && canRetry()) {
        duplicateRetried = true;
        console.error(`[guard] duplicate: scenarios ${dups.map((i) => i + 1).join(",")} repeat an earlier one -> retry once`);
        continue;
      }
      const emptyRoom = sceneEmpty(scene) && !allow;
      const dupReplaced = dups.length > 0 && emptyRoom ? dups : [];
      if (dups.length > 0) {
        console.error(
          `[guard] duplicate: still repeated after retry (${dups.map((i) => i + 1).join(",")}); ` +
            (dupReplaced.length ? "replaced with scene-object variations" : "kept (room not empty)")
        );
      }
      // Empty room, single planner call: weak answers ("No change.") are replaced by server templates too.
      const weak: number[] = [];
      if (emptyRoom && !detectedPerson) {
        picked.forEach((s, i) => {
          if (isWeakScenario(s.prediction_prompt) && !bad.includes(i) && !dupReplaced.includes(i)) weak.push(i);
        });
        for (const f of objFab) if (!bad.includes(f.index) && !dupReplaced.includes(f.index) && !weak.includes(f.index)) weak.push(f.index);
        if (objFab.length > 0) console.error(`[guard] fabricated objects still present after retry: replaced by environmental templates (${objFab.map((f) => f.words.join('/')).join(', ')})`);
      }
      let final = applySafeFallback(picked, [...bad, ...dupReplaced, ...weak], args.sceneDistances);
      if (weak.length > 0) {
        const synthEmpty = synthesizeEmptyRoom({ distances: args.sceneDistances ?? [30, 30, -30], objects: extractObjects(scene), count: picked.length, scene, foregroundObject: picked[0]?.foreground_object });
        final = final.map((s, i) => (weak.includes(i) ? { ...s, prediction_prompt: synthEmpty[i].prediction_prompt, scenario_description: synthEmpty[i].scenario_description } : s));
        console.error(`[guard] weak empty-room scenarios ${weak.map((i) => i + 1).join(",")} replaced by server templates`);
      }
      if (armIdx.length > 0) {
        final = final.map((x, i) => {
          if (!armIdx.includes(i)) return x;
          const motion = modestMotion(args.people, i);
          return { ...x, prediction_prompt: motion, scenario_description: `${(x.scenario_description.match(/^[^,]{0,40},/) ?? ["Shortly after,"])[0]} ${motion.charAt(0).toLowerCase()}${motion.slice(1)}` };
        });
        console.error(`[guard] large arm motion replaced by modest motion in scenarios ${armIdx.map((i) => i + 1).join(",")}`);
      }
      // Occupied frame with a fabricated object left: the scene's event is written from the people description.
      if (objFab.length > 0 && !(emptyRoom && !detectedPerson) && args.people && args.people.length > 0) {
        const s = synthesizeScenarios({
          people: args.people, distances: args.sceneDistances ?? [30, 30, -30], extrasEnglish: {}, extras: {}, keys: SCENE_KEYS, base: picked,
        });
        final = final.map((x, i) => (objFab.some((f) => f.index === i) ? { ...x, prediction_prompt: s.scenes[i].prediction_prompt, scenario_description: s.scenes[i].scenario_description } : x));
        console.error(`[guard] fabricated objects replaced by people-based scenes: ${objFab.map((f) => f.index + 1).join(",")}`);
      }
      if (objFab.length > 0 && !(emptyRoom && !detectedPerson) && !(args.people && args.people.length > 0)) {
        final = final.map((x, i) => {
          if (!objFab.some((f) => f.index === i) || armsRaisedIdx.includes(i)) return x;
          const motion = modestMotion(undefined, i);
          return { ...x, prediction_prompt: motion, scenario_description: `${(x.scenario_description.match(/^[^,]{0,40},/) ?? ["Shortly after,"])[0]} ${motion.charAt(0).toLowerCase()}${motion.slice(1)}` };
        });
        console.error(`[guard] fabricated objects replaced by modest motions (no people record): ${objFab.map((f) => f.index + 1).join(",")}`);
      }
      // Family still repeated after the re-ask (checked after every other replacement above): a template of an unused family (actor named by clothes when several people are there).
      const famReplaced: number[] = [];
      if (peopleCount > 0 && bad.length === 0) {
        const still = withNow(familyRepeats(final.map((x) => x.prediction_prompt), captureKey, familySkip), final.map((x) => x.prediction_prompt));
        if (still.length) {
          // Per scene: offered families not used by that letter recently (suggestFamilies with a large per-scene count gave scene A the whole pool).
          const poolFor = (i: number) => { const banned = recentSceneFamilies(i, 5, captureKey); const all = offeredFamilies(backViewPeople, familyObjects); const fresh = all.filter((f) => !banned.has(f.id) && !nowFamilies.has(f.id)); return fresh.length ? fresh : all; };
          const actorOf = (): string => {
            if (peopleCount < 2) return "The person";
            const p = (args.people ?? []).find((x) => x.facing === "away") ?? args.people![0];
            return p?.clothes ? `The person in the ${p.clothes}` : p?.position ? `The person at the ${p.position}` : "The person";
          };
          for (const r of still) {
            const others = new Set(final.map((x, j) => (j === r.index ? "" : actionFamily(x.prediction_prompt))));
            const pick = poolFor(r.index).find((f) => !others.has(f.id) && f.id !== r.family);
            if (!pick) continue;
            const t = familySentence(pick, actorOf(), backViewPeople, familyObjects) + (peopleCount > 1 ? " Everybody else stays exactly as they are." : "");
            const lead = (final[r.index].scenario_description.match(/^[^,]{0,40},/) ?? ["Shortly after,"])[0];
            const shown = t.replace(/\s*Everybody else stays exactly as they are\.$/, "");
            final = final.map((x, j) => (j === r.index ? { ...x, prediction_prompt: t, scenario_description: `${lead} ${shown.charAt(0).toLowerCase()}${shown.slice(1)}` } : x));
            famReplaced.push(r.index);
          }
          if (famReplaced.length) console.error(`[guard] repeated action family after retry: scenes ${famReplaced.map((i) => i + 1).join(",")} replaced by unused-family templates`);
        }
      }
      // One person holding an object (describe `holding`): a two-hand / other-object plan puts it down first (15:48:18 A).
      if (peopleCount === 1) final = final.map((x, i) => (familySkip.has(i) ? x : { ...x, prediction_prompt: withHeldObjectFirst(x.prediction_prompt, args.people![0].holding) }));
      if (args.trace && peopleCount > 0) args.trace.actionFamilies = { families: final.map((x) => actionFamily(x.prediction_prompt)), retried: familyRetried, replaced: famReplaced };
      // Recent person drawn into an empty frame: exactly ONE person whose quiet motion is the main clause of every scene;
      // planner text that only describes the environment becomes a subordinate clause.
      const recentDraw = args.allowPerson === true && args.detector?.person === false && sceneEmpty(scene);
      if (recentDraw) {
        const span = (x: ScenarioResult) => (x.scenario_description.match(/^[^,]{0,40},/) ?? ["Shortly after,"])[0];
        final = final.map((x, i) => {
          if (!personScene(i)) return x;
          const pred = x.prediction_prompt;
          const phrase = recentPhrase(i);
          if (mentionsSeveralPeople(pred)) {
            const t = `The person ${phrase}.`;
            console.error(`[guard] recent person: several people named in scenario ${i + 1}; replaced by a one-person scene`);
            return { ...x, prediction_prompt: t, scenario_description: `${span(x)} ${t.charAt(0).toLowerCase()}${t.slice(1)}` };
          }
          if (/^the person\b/i.test(pred)) return x;
          const env = pred.trim().replace(/[.]+$/, "");
          const t = `The person ${phrase}, while ${env.charAt(0).toLowerCase()}${env.slice(1)}.`;
          return { ...x, prediction_prompt: t, scenario_description: `${span(x)} ${t.charAt(0).toLowerCase()}${t.slice(1)}` };
        });
      }
      // Last resort: a person was detected but the planner still says "empty / No change" -> write the scenes here.
      let synthesized = false;
      let sceneFinal = scene;
      if (detectorDisagrees(scene)) {
        sceneFinal = sceneWithoutPeople(scene);
        console.error(`[guard] detector/text disagree: detector found nobody but scene_description names a person ("${scene.slice(0, 100)}"); detector wins: unoccupied, person text removed`);
        final = final.map((x) => ({ ...x, scene_now: sceneFinal }));
      }
      if (detectedPerson && isUnoccupied(scene) && args.people && args.people.length > 0) {
        const s = synthesizeScenarios({
          people: args.people,
          distances: args.sceneDistances ?? [30, 30, -30],
          extrasEnglish: extrasEnglish as Record<string, string | undefined>,
          extras: (args.sceneExtras ?? {}) as Record<string, string | undefined>,
          keys: SCENE_KEYS,
          base: picked,
        });
        final = s.scenes;
        sceneFinal = s.sceneNow;
        synthesized = true;
        console.error(`[guard] synthesized scenarios from the described people (planner kept denying them): ${s.sceneNow}`);
      }
      final = applyServerExtras(final, synthesized || detectedPerson || !sceneEmpty(scene));
      const record: GuardRecord = {
        people: args.people,
        synthesized,
        planMs: Date.now() - planStarted,
        planCalls,
        unoccupied: sceneEmpty(scene) && !detectedPerson,
        attempts: fabricatedPerAttempt.length,
        fabricatedPerAttempt,
        replaced: bad,
        scene: sceneFinal,
        recentPersonAllowed: args.allowPerson === true,
        detector: args.detector,
        occupancySource: occupancySourceOf(!sceneEmpty(scene) && scene.length > 0, args.detector?.person),
        detectorRetried,
        duplicates: dups,
        duplicateRetried,
        detectorDisagree: detectorDisagrees(scene),
        armsRaised: armsRaisedIdx,
        fabricatedObjects: objFab,
        objectRetried,
        extras: extrasState, extrasStatus: extrasStatusMap,
      };
      if (args.trace) args.trace.guard = record;
      if (bad.length > 0) {
        console.error(`[guard] replaced scenarios ${bad.map((i) => i + 1).join(",")} with the safe empty-room fallback after ${record.attempts} attempts`);
      } else if (record.attempts > 1) {
        console.error(`[guard] clean scenarios after ${record.attempts} attempts`);
      }
      return finishWith(final);
    }
    parseFailures += 1;
    if (parseFailures >= 3 && !lastGood) break;
  }

  if (lastGood) {
    const lastScene = lastGood[0]?.scene_now ?? "";
    rawPlannerScene ||= lastScene;
    const bad = findFabricatedScenarios(lastScene, lastGood, allow, detectorEmpty);
    if (args.trace) {
      args.trace.guard = { people: args.people, planMs: Date.now() - planStarted, planCalls, extras: extrasState, extrasStatus: extrasStatusMap, detector: args.detector, occupancySource: occupancySourceOf(!isUnoccupied(lastScene) && lastScene.length > 0, args.detector?.person), detectorRetried, unoccupied: isUnoccupied(lastScene) && !detectedPerson, attempts: fabricatedPerAttempt.length, fabricatedPerAttempt, replaced: bad, scene: lastScene, recentPersonAllowed: args.allowPerson === true };
    }
    const finalLast = applyServerExtras(applySafeFallback(lastGood, bad), detectedPerson || !sceneEmpty(lastScene));
    if (args.trace?.guard) args.trace.guard.extras = extrasState;
    return finishWith(finalLast);
  }

  // Nothing usable from the planner: write the scenes here instead of failing the capture.
  {
    const distances = args.sceneDistances ?? [30, 30, -30];
    const blanks = Array.from({ length: args.scenarioCount }, (_, i) => ({ prediction_prompt: "", scenario_description: "", label: `Timeline ${i + 1}` })) as ScenarioResult[];
    let scenes: ScenarioResult[];
    let sceneNow: string;
    if (args.people && args.people.length > 0) {
      const s = synthesizeScenarios({
        people: args.people, distances, extrasEnglish: extrasEnglish as Record<string, string | undefined>,
        extras: (args.sceneExtras ?? {}) as Record<string, string | undefined>, keys: SCENE_KEYS, base: blanks,
      });
      scenes = s.scenes;
      sceneNow = s.sceneNow;
    } else {
      scenes = synthesizeEmptyRoom({ distances, count: args.scenarioCount }).map((s) => ({ ...s, scene_now: "" }) as ScenarioResult);
      sceneNow = "";
    }
    scenes = applyServerExtras(scenes.map((s) => ({ ...s, scene_now: sceneNow, clock_visible: false })), !!(args.people && args.people.length > 0));
    console.error(`[guard] planner returned no usable scenarios (${lastCount}); synthesized by the server`);
    if (args.trace) {
      args.trace.guard = {
        people: args.people, synthesized: true, planMs: Date.now() - planStarted, planCalls, detector: args.detector,
        occupancySource: occupancySourceOf(false, args.detector?.person), detectorRetried,
        unoccupied: !detectedPerson, attempts: planCalls, fabricatedPerAttempt, replaced: [], scene: sceneNow,
        recentPersonAllowed: args.allowPerson === true,
        extras: extrasState, extrasStatus: extrasStatusMap,
      };
    }
    return finishWith(scenes);
  }
}

/**
 * A translation that describes no change at all ("remains seated", "does not move"). A state-keeping clause joined to a
 * real action ("stays seated on the chair and looks down at the desk") is a valid action and must not be rejected.
 */
export function isNoChangeAction(action: string): boolean {
  const noChange = /\b(remains?|stays?|keeps? still|without moving|does not move|no change|unchanged)\b/i;
  const parts = action.split(/\s*(?:,|;|\band\b|\bwhile\b|\bthen\b)\s*/i).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => noChange.test(p));
}

/** Pure text translation of a Japanese instruction into a short third-person English verb phrase ({"action": "..."}). */
export async function translateActionPhrase(text: string, signal?: AbortSignal, llm?: PlannerLlm, pose?: string): Promise<string | null> {
  const prompt =
    "Translate the COMPLETE Japanese instruction into a concise English action phrase. Preserve every verb, object, support surface, left/right/both-hand position, grip and held-object condition; never reduce multiple clauses to the first action. " +
    "〜たまま / 〜まま means the person keeps that state while doing the main action (座ったまま = stays seated, 立ったまま = keeps standing); 〜ながら means while; 〜ずに means without. " +
    // 2026-11-06 17:27 B: 「…人に後ろからのぞき込まれる」 was translated with the roles swapped ("peers from behind the person ...").
    "PASSIVE: 「Xに〜される / 〜られる / 〜まれる」 means X does the action TO the person in the photo; keep that direction (「白いシャツの人に後ろからのぞき込まれる」 -> \"is peered at from behind by a person in a white shirt, who leans in over their shoulder\"). " +
    "Screen/image left, right or center identifies the person in the image, never an anatomical hand. If the instruction says one hand or the other hand, keep those unspecified; do not assign left or right. Return the verb phrase without a person subject. " +
    (pose ? `The person is currently ${String(pose).replace(/[^A-Za-z ,-]/g, " ").trim().slice(0, 40)}. ` : "") +
    'e.g. 「立ち上がってる」 -> "stands up from the chair", 「帰ろうとしている」 -> "gets ready to leave and heads for the exit", 「椅子に座ったまま机を見る」 -> "stays seated on the chair and looks down at the desk", 「机に片手を置く」 -> "places one hand on the desk". ' +
    `Instruction: "${text}"\nOutput JSON {"action":"..."} only.`;
  try {
    let raw: string;
    if (llm) {
      raw = await llm.text(prompt, signal);
    } else {
      const res = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: VLM_MODEL,
          prompt,
          stream: false,
          think: false,
          format: "json",
          keep_alive: PHASE_KEEP_ALIVE,
          options: { temperature: 0, num_predict: 64, num_ctx: sharedOllamaContextLength() },
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
      });
      if (!res.ok) return null;
      raw = ((await res.json()) as OllamaGenerateResponse).response || "{}";
    }
    const a = JSON.parse(raw || "{}")?.action;
    if (typeof a !== "string" || !a.trim()) return null;
    const action = a.trim().slice(0, 160);
    return isNoChangeAction(action) ? null : action;
  } catch {
    return null;
  }
}

/**
 * One short call WITH the frame: the operator's instruction (Japanese or English, possibly several joined by " / ")
 * becomes ONE concrete English sentence about what the person already visible does next. null on failure.
 */
export async function rewriteExtraEnglish(
  text: string,
  imageDataUrl: string | null,
  signal?: AbortSignal,
  llm?: PlannerLlm
): Promise<string | null> {
  const prompt =
    "Rewrite the following Japanese instruction as ONE concrete English sentence describing what THE PERSON ALREADY VISIBLE IN THIS PHOTO does next " +
    (imageDataUrl
      ? "(keep their identity, clothes and position; name the action concretely, e.g. stands up, picks up the bag, walks toward the door). "
      : "(a person who is seated at a desk; name the PHYSICAL action concretely, e.g. raises one arm and waves, or leans forward and picks up the cup). ") +
    "It must be a CHANGE from what they are doing now, never \"remains seated\" or \"does not move\": " +
    `"${text}"\nReturn ONLY JSON: {"en":"..."}`;
  try {
    let raw: string;
    if (llm) {
      raw = imageDataUrl ? await llm.plan(prompt, imageDataUrl, signal) : await llm.text(prompt, signal);
    } else {
      const m = imageDataUrl ? imageDataUrl.match(DATA_URL_PATTERN) : null;
      if (imageDataUrl && !m) return null;
      const res = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: VLM_MODEL,
          prompt,
          ...(m ? { images: [m[1]] } : {}),
          stream: false,
          think: false,
          format: "json",
          keep_alive: PHASE_KEEP_ALIVE,
          options: { temperature: 0, num_predict: 64, num_ctx: sharedOllamaContextLength() },
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
      });
      if (!res.ok) return null;
      raw = ((await res.json()) as OllamaGenerateResponse).response || "{}";
    }
    const en = JSON.parse(raw || "{}")?.en;
    if (typeof en !== "string" || !en.trim()) return null;
    const sentence = en.trim().slice(0, 240);
    // A 4B model sometimes describes the current state instead of the change; refuse that and let the caller fall back.
    if (/\b(remains?|stays?|without moving|does not move|not moving|stationary|no change|unchanged|continues|keeps?)\b/i.test(sentence)) return null;
    const full = /^(the|a|an)\s/i.test(sentence) ? sentence : `The person already in the photo ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;
    return /[.!?]$/.test(full) ? full : `${full}.`;
  } catch {
    return null;
  }
}

const ARM_WORDS_RE = /\b(?:arms?|hands?|fingers?|stretch\w*|rais\w*|lift\w*|reach\w*|spread\w*|wav\w*|upward|overhead|above)\b/i;

/**
 * Meaning-level check (no image): does the described action raise an arm above shoulder level, stretch up, wave or spread
 * the arms wide? Any failure counts as false.
 */
export async function judgeArmsRaised(prediction: string, signal?: AbortSignal, llm?: PlannerLlm): Promise<boolean> {
  const prompt =
    "Does this action involve raising one or both arms/hands above shoulder level, stretching up, waving, or spreading the arms wide? " +
    `Action: "${prediction}"\nAnswer JSON only: {"arms_above_shoulders": true|false}`;
  try {
    let raw: string;
    if (llm) {
      raw = await llm.text(prompt, signal);
    } else {
      const res = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: VLM_MODEL,
          prompt,
          stream: false,
          think: false,
          format: "json",
          keep_alive: PHASE_KEEP_ALIVE,
          options: { temperature: 0, num_predict: 16, num_ctx: sharedOllamaContextLength() },
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
      });
      if (!res.ok) return false;
      raw = ((await res.json()) as OllamaGenerateResponse).response || "{}";
    }
    return JSON.parse(raw || "{}")?.arms_above_shoulders === true;
  } catch {
    return false;
  }
}

/** Japanese operator instruction -> one short English phrase (what the visible person does). null on failure. */
export async function translateExtraToEnglish(text: string, signal?: AbortSignal, llm?: PlannerLlm): Promise<string | null> {
  const prompt =
    "Translate this Japanese instruction into one short, concrete English sentence describing what the person in the photo is doing or about to do " +
    `(example style only, unrelated to the input: "raising one hand to wave at someone"). Instruction: "${text}"
` +
    'Return ONLY JSON: {"en":"..."}';
  try {
    let raw: string;
    if (llm) {
      raw = await llm.text(prompt, signal);
    } else {
      const res = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: VLM_MODEL,
          prompt,
          stream: false,
          think: false,
          format: "json",
          keep_alive: PHASE_KEEP_ALIVE,
          options: { temperature: 0, num_predict: 48, num_ctx: sharedOllamaContextLength() },
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
      });
      if (!res.ok) return null;
      raw = ((await res.json()) as OllamaGenerateResponse).response || "{}";
    }
    const en = JSON.parse(raw || "{}")?.en;
    return typeof en === "string" && en.trim() ? en.trim().slice(0, 200) : null;
  } catch {
    return null;
  }
}

/**
 * Text-only yes/no check: does the English scenario fulfil the (Japanese) operator instruction?
 * Any failure counts as "ok" so the check never blocks a capture.
 */
export async function judgeExtraReflected(
  extra: string,
  scenario: Pick<ScenarioResult, "prediction_prompt" | "scenario_description">,
  signal?: AbortSignal,
  llm?: PlannerLlm
): Promise<boolean> {
  const judgePrompt =
    "Does this English scenario fulfil the Japanese instruction? " +
    `Instruction: "${extra}"
Scenario: "${scenario.prediction_prompt} ${scenario.scenario_description}"
` +
    'Answer ONLY with JSON: {"ok":true} or {"ok":false}.';
  const payload = JSON.stringify({
    model: VLM_MODEL,
    prompt: judgePrompt,
    stream: false,
    think: false,
    format: "json",
    keep_alive: PHASE_KEEP_ALIVE,
    options: { temperature: 0, num_predict: 16, num_ctx: sharedOllamaContextLength() },
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      let raw: string;
      if (llm) {
        raw = (await llm.text(judgePrompt, signal)) || "{}";
      } else {
        const res = await fetch(`${OLLAMA_URL}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
        });
        if (!res.ok) throw new Error(`Ollama ${res.status}`);
        raw = ((await res.json()) as OllamaGenerateResponse).response || "{}";
      }
      const ok = JSON.parse(raw)?.ok !== false;
      console.error(`[extras] judge "${extra}" -> ${ok} (raw ${raw.slice(0, 40)})`);
      return ok;
    } catch (err) {
      console.error(`[extras] judge call failed (attempt ${attempt + 1}): ${(err as Error).message}`);
    }
  }
  return true; // never block a capture on a failed judge
}

/**
 * Replaces scenario_description and scene_now (display text for TD) with Japanese via a short
 * text-only call. prediction_prompt stays English. Falls back to the English text on any failure.
 */
/** G-26: an item that begins with "... before," describes the EARLIER moment: Japanese past tense, never 今では/現在. */
export const PAST_TRANSLATION_RULE =
  'An item whose time span says "before" describes an EARLIER moment: translate it in the Japanese past tense (…ていた／…していた) and never use 今では, 今は or 現在 in it. ';

let requireJapaneseCaptions=false;
export const setRequireJapaneseCaptions=(value:boolean)=>{requireJapaneseCaptions=value;};
/** Glossary for the caption translation (2026-10-21: "カメラの背中を向いて", 前傾 -> "前を向いて", untranslated "blink"). */
export const CAPTION_GLOSSARY =
  'Glossary: "with their back to the camera" -> 背を向けて (never カメラの背中); "leans forward" -> 前かがみになる; "stretches" -> 伸びをする; "blinks" -> まばたきをする; "rolls the shoulders" -> 肩を回す; "leans back in the chair" -> 椅子の背にもたれる; "scratches the head" -> 頭をかく, "scratches the neck" -> 首をかく (never かゆがる); "Everybody else stays exactly as they are" -> leave it out; "reaches to the side" -> 横へ手を伸ばす; "man" -> 男性 and "woman" -> 女性 (never 男子 / 女子 for adults); "the person" -> 人物 (never その人). Keep the object of every verb (write what is put down, picked up or opened: 「ボトルを机に置く」, never 「机に置く」). Plain form only (〜する / past 〜していた), never です・ます. Write ONE short natural sentence; translate every English word, never leave Latin words in the sentence. ';
/**
 * 2026-11-06: captions read as a bare action list ("机の上のノートパソコンを開く。") — "too bland". User's direction: not longer, not a pile
 * of onomatopoeia, but the PLACE and its 空気感 a still image can evoke ("カーテンの吊るされた閑散としたワークスペースで…").
 * Display text only; the English prediction_prompt that drives the image is untouched. The 4B model ignored a long "also add the setting"
 * rule inside the translation call (checked 2026-11-06), so the setting phrase is made by ONE separate short call per capture
 * (same place for A/B/C) and inserted after the time span of each caption.
 */
// The 4B model wrote a feature list when asked for a free phrase, so it only PICKS from closed lists (copied exactly) and the phrase is
// composed here: <fixture><mood><mood><place>, e.g. カーテンの吊るされた + 閑散とした + ワークスペース.
export const CAPTION_PLACES = ['ワークスペース', 'オフィス', '部屋', 'ロフト', 'スタジオ', '作業場', 'ラボ', '倉庫'] as const;
export const CAPTION_FIXTURES = ['カーテンの吊るされた', '配管のむき出しの', 'ガラスの仕切りのある', 'モニターの並ぶ', '窓の大きな', '箱の積まれた', '観葉植物のある', '机の並ぶ', '棚の並ぶ'] as const;
export const CAPTION_MOODS_QUIET = ['閑散とした', 'がらんとした', '人気のない', 'ひっそりとした', '静まり返った'] as const;
export const CAPTION_MOODS_LIVELY = ['にぎやかな', 'ざわついた'] as const;
export const CAPTION_LIGHTS = ['薄暗い', '明るい', '淡い光に包まれた', '柔らかな光の差し込む', '青白い光の'] as const;
// '使い込まれた' removed (QA 2026-11-06 15:42:51: "使い込まれた部屋" read oddly for an office).
export const CAPTION_LOOKS = ['雑然とした', '整然とした', '無機質な', '殺風景な', '生活感のある'] as const;
export function captionSettingPrompt(sceneEn: string, peopleCount: number | undefined): string {
  return (
    'Describe the place in this description by CHOOSING one value per field from the lists. Copy the Japanese words exactly. Choose only what the description actually shows; "" when nothing fits; never guess. ' +
    `"place": ${CAPTION_PLACES.join('／')}. ` +
    `"fixture" (one notable fixture clearly present): ${CAPTION_FIXTURES.join('／')}. ` +
    `"crowd" (how many people): ${[...CAPTION_MOODS_QUIET, ...CAPTION_MOODS_LIVELY].join('／')}. ` +
    `"light" (a dark room -> 薄暗い, a bright one -> 明るい): ${CAPTION_LIGHTS.join('／')}. ` +
    `"look" (state of the objects and surfaces): ${CAPTION_LOOKS.join('／')}. ` +
    (typeof peopleCount === 'number' ? `People visible in the frame: ${peopleCount}. ` : '') +
    `Description: "${sceneEn.replace(/"/g, "'").slice(0, 500)}"\n` +
    'Output JSON {"place":"","fixture":"","crowd":"","light":"","look":""} only.'
  );
}
/**
 * The fixture is taken from the scene text itself by keyword (priority order, first hit), not from the model: the 4B model skipped the curtains
 * in a scene that named them and could name fixtures that are not there. No keyword -> no fixture.
 */
export function fixtureFromScene(sceneEn: string): (typeof CAPTION_FIXTURES)[number] | '' {
  const s = String(sceneEn ?? '').toLowerCase();
  const rules: Array<[RegExp, (typeof CAPTION_FIXTURES)[number]]> = [
    [/curtain/, 'カーテンの吊るされた'],
    [/\b(exposed|visible)\b[^.;]{0,30}\b(pipes?|ducts?|ductwork)\b|\b(pipes?|ductwork)\b/, '配管のむき出しの'],
    [/glass (partitions?|walls?|panels?)/, 'ガラスの仕切りのある'],
    [/\b(large|big|tall|floor-to-ceiling)\b[^.;]{0,20}\bwindows?\b/, '窓の大きな'],
    [/\b(boxes|crates|cardboard)\b/, '箱の積まれた'],
    [/\b(plants?|greenery)\b/, '観葉植物のある'],
    [/\b(shelf|shelves|shelving)\b/, '棚の並ぶ'],
    [/\b(monitors?|screens?|displays?)\b/, 'モニターの並ぶ'],
    [/\b(desks?|tables?)\b/, '机の並ぶ'],
  ];
  return rules.find(([re]) => re.test(s))?.[1] ?? '';
}
const pickOne = <T extends string>(list: readonly T[], v: unknown): T | undefined => (typeof v === 'string' ? list.find((x) => x === v.trim()) : undefined);
/**
 * Composes <fixture><crowd><light or look><place> from the model's picks (at most two atmosphere words: the crowd word, then the light, else the look).
 * Facts beat the model: nobody in the frame -> a quiet crowd word is guaranteed (a lively one is replaced); 1-3 people -> no lively word and
 * no "人気のない"; 4+ people -> no quiet word. Nothing usable from the model, or no atmosphere word at all -> null (the caption stays as translated).
 */
export function composeCaptionSetting(picked: unknown, peopleCount?: number): string | null {
  const p = (picked ?? {}) as { place?: unknown; fixture?: unknown; crowd?: unknown; light?: unknown; look?: unknown };
  const pickedPlace = pickOne(CAPTION_PLACES, p.place);
  const fixture = pickOne(CAPTION_FIXTURES, p.fixture) ?? '';
  let crowd: string = pickOne([...CAPTION_MOODS_QUIET, ...CAPTION_MOODS_LIVELY], p.crowd) ?? '';
  const light = pickOne(CAPTION_LIGHTS, p.light) ?? '';
  const look = pickOne(CAPTION_LOOKS, p.look) ?? '';
  if (!pickedPlace && !fixture && !crowd && !light && !look) return null;
  const quiet = (m: string) => (CAPTION_MOODS_QUIET as readonly string[]).includes(m);
  const lively = (m: string) => (CAPTION_MOODS_LIVELY as readonly string[]).includes(m);
  if (peopleCount === 0) { if (!quiet(crowd)) crowd = CAPTION_MOODS_QUIET[0]; }
  else if (typeof peopleCount === 'number' && peopleCount >= 4) { if (quiet(crowd)) crowd = ''; }
  else if (typeof peopleCount === 'number' && (lively(crowd) || crowd === '人気のない')) crowd = '';
  const words = [crowd, light || look].filter(Boolean);
  if (words.length === 0) return null;
  // No place picked: desks -> 作業場 ("机の並ぶ…作業場"), otherwise 部屋.
  return `${fixture}${words.join('')}${pickedPlace ?? (fixture === '机の並ぶ' ? '作業場' : '部屋')}`;
}
/** One short text call for the setting phrase of a capture; null on any failure (the caption then stays as translated). */
export async function describeCaptionSetting(sceneEn: string, peopleCount: number | undefined, signal?: AbortSignal, llm?: PlannerLlm): Promise<string | null> {
  if (!sceneEn.trim()) return null;
  const prompt = captionSettingPrompt(sceneEn, peopleCount);
  try {
    let raw: string;
    if (llm) {
      raw = await llm.text(prompt, signal);
    } else {
      const res = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: VLM_MODEL,
          prompt,
          stream: false,
          think: false,
          format: "json",
          keep_alive: process.env.OLLAMA_KEEP_ALIVE ?? "0",
          options: { temperature: 0.3, num_predict: 96, num_ctx: sharedOllamaContextLength() },
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
      });
      if (!res.ok) return null;
      raw = ((await res.json()) as OllamaGenerateResponse).response || "{}";
    }
    const parsed = JSON.parse(raw || "{}");
    const picked = parsed && typeof parsed === 'object' ? parsed : {};
    // A usable model answer is required (without one: no setting); then the fixture comes from the scene text (see fixtureFromScene).
    if (!composeCaptionSetting({ ...picked, fixture: '' }, peopleCount)) return null;
    return composeCaptionSetting({ ...picked, fixture: fixtureFromScene(sceneEn) }, peopleCount);
  } catch {
    return null;
  }
}
/** "30秒後、〜" -> "30秒後、<setting>で、〜". Text without a leading time span, or already naming the place, is returned unchanged. */
export function insertCaptionSetting(description: string, setting: string | null | undefined): string {
  description = plainCaption(description);
  if (!setting || !description) return description;
  const m = description.match(/^((?:[0-9０-９]+分)?[0-9０-９]+秒[後前]、)(.*)$/s);
  if (!m || !m[2].trim() || m[2].startsWith(setting)) return description;
  // "部屋は空で、…" would repeat what the setting phrase already says (an empty room): drop that clause.
  const rest = m[2].replace(/^(?:部屋|室内|空間)は(?:空|無人)(?:で|であり|のまま|になっており)、/, '').trim();
  return `${m[1]}${setting}で、${rest || m[2]}`;
}
const CAPTION_FIXES: Array<[RegExp, string]> = [
  [/カメラの背中を向いて/g, '背を向けて'], [/カメラに背中を向けて/g, '背を向けて'], [/カメラの背中/g, '背中'],
  [/的同时/g, 'と同時に'], [/同时/g, '同時に'], [/股上/g, '膝の上'],
  [/\bblinks?\b/gi, 'まばたき'], [/\bblinking\b/gi, 'まばたき'],
  [/[；;]\s*/g, '。'],
  // QA 2026-11-06: adults are 男性 / 女性 (never 男子 / 女子); stiff その人 -> 人物.
  [/目をかゆがり/g, '目をこすり'], [/目をかゆがる/g, '目をこする'], [/頭をかゆがり/g, '頭をかき'], [/頭をかゆがる/g, '頭をかく'], [/首をかゆがり/g, '首をかき'], [/首をかゆがる/g, '首をかく'],
  [/男子/g, '男性'], [/女子/g, '女性'], [/その人物/g, '人物'], [/その人(?=[はがのをに])/g, '人物'],
];
/**
 * A transitive verb whose object was dropped in translation (「机の上に置く。」: what is put down?). Checked per clause; the caption is
 * re-translated once when one is found (translateDisplayTextToJapanese).
 */
/** Odd nominalised / -garu forms the 4B model produces (「かゆがり」, 「うれしげに」): the caption is re-translated once. */
export const captionOddForm = (text: string): boolean => /[ぁ-ん](?:がり|がって|げに)(?:[、。]|ながら|つつ)|かゆが/.test(String(text ?? ""));
export function captionMissingObject(text: string): boolean {
  const clauses = String(text ?? '').replace(/^(?:[0-9０-９]+分)?[0-9０-９]+秒[前後]、/, '').split(/[、。]/).map((c) => c.trim()).filter(Boolean);
  return clauses.some((c) => /(?:置く|置いた|置いていた|取る|取った|手に取る|持ち上げる|持ち上げた|拾う|拾い上げる|下ろす|動かす|動かした|渡す|開ける|開けた|閉じる|閉めた|押す|押した|引く|引いた|片づける|しまう)$/.test(c) && !/を/.test(c));
}
/** Mechanical clean-up of a translated caption (glossary leftovers); never changes a clean Japanese sentence. */
export function fixJapaneseCaption(text: string): string {
  let out = String(text ?? '');
  for (const [re, to] of CAPTION_FIXES) out = out.replace(re, to);
  out = plainCaption(out);
  // A caption cut off mid-sentence ("…姿勢はややリラックスしており、頭は。"): the dangling clause is dropped.
  out = out.replace(/、[^、。]{0,12}(は|が|を|に|で|と|も|の)。$/, '。');
  return out;
}
export async function translateDisplayTextToJapanese(
  scenarios: ScenarioResult[],
  signal?: AbortSignal,
  llm?: PlannerLlm,
  displayOverrides:ReadonlyMap<number,string>=new Map(),
  retried=false
): Promise<ScenarioResult[]> {
  const sceneNow = scenarios[0]?.scene_now ?? "";
  const subset=displayTranslationSubset(scenarios.map(s=>s.scenario_description),displayOverrides);
  const payload = { scene: sceneNow, items: subset.items };
  try {
    let outRaw: string;
    if (llm) {
      outRaw = await llm.text(
        "Translate every string in this JSON from English into natural Japanese. Keep the JSON structure and the same number of items. " +
          'Write a leading time span as Japanese, e.g. "30 seconds later," -> "30秒後、", "2 minutes 30 seconds before," -> "2分30秒前、". ' +
          PAST_TRANSLATION_RULE + CAPTION_GLOSSARY +
          'Return ONLY JSON of the form {"scene":"...","items":["..."]}.\n' +
          JSON.stringify(payload),
        signal
      );
    } else {
    const res = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: VLM_MODEL,
        prompt:
          "Translate every string in this JSON from English into natural Japanese. Keep the JSON structure and the same number of items. " +
          'Write a leading time span as Japanese, e.g. "30 seconds later," -> "30秒後、", "2 minutes 30 seconds before," -> "2分30秒前、". ' +
          PAST_TRANSLATION_RULE + CAPTION_GLOSSARY +
          'Return ONLY JSON of the form {"scene":"...","items":["..."]}.\n' +
          JSON.stringify(payload),
        stream: false,
        think: false,
        format: "json",
        keep_alive: process.env.OLLAMA_KEEP_ALIVE ?? "0",
        options: { temperature: 0.2, num_predict: VLM_NUM_PREDICT, num_ctx: VLM_NUM_CTX },
      }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(VLM_TIMEOUT_MS)])
        : AbortSignal.timeout(VLM_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Ollama ${res.status}`);
    outRaw = ((await res.json()) as OllamaGenerateResponse).response || "{}";
    }
    const out = JSON.parse(outRaw || "{}");
    const items: unknown = out?.items;
    if (!Array.isArray(items) || items.length !== subset.items.length) throw new Error("item count mismatch");
    const descriptions=subset.restore(items).map((d)=>typeof d==='string'?(retried&&requireJapaneseCaptions?fixJapaneseCaption(d).replace(/[A-Za-z]{4,}/g,'').replace(/\s{2,}/g,' '):fixJapaneseCaption(d)):d);
    // 2026-10-21: captions are always Japanese. A translation that came back with no Japanese at all (or failed, below) is retried once.
    if(!retried&&requireJapaneseCaptions&&(descriptions.some((d,i)=>typeof d==='string'&&d.trim()&&(/[A-Za-z]{5,}/.test(d)||captionMissingObject(d)||captionOddForm(d)||badJapaneseCaption(d)||/[时这个们说为进还对关开动头问间门机场]/.test(d)||!/[\u3040-\u30ff\u4e00-\u9fff]/.test(d))&&!displayOverrides.has(i))||(typeof out?.scene==='string'&&out.scene.trim()&&!/[぀-ヿ一-鿿]/.test(out.scene)))){
      console.warn('vlmClient: translation returned non-Japanese text; retrying once');
      return translateDisplayTextToJapanese(scenarios,signal,llm,displayOverrides,true);
    }
    const scene = typeof out?.scene === "string" && out.scene.trim() ? out.scene.trim() : sceneNow;
    return scenarios.map((s, i) => ({
      ...s,
      scenario_description: descriptions[i],
      scene_now: scene,
    }));
  } catch (err) {
    if(!retried&&requireJapaneseCaptions&&!signal?.aborted){
      console.warn(`vlmClient: Japanese translation failed (${(err as Error).message}); retrying once`);
      return translateDisplayTextToJapanese(scenarios,signal,llm,displayOverrides,true);
    }
    // Captions are always Japanese: a scene whose description is still English is not published (the screen keeps its previous image).
    // Enabled by the server at start-up (setRequireJapaneseCaptions); unit tests with mocked translation keep the English fallback.
    if(!requireJapaneseCaptions){console.error(`vlmClient: Japanese translation failed, keeping English text — ${(err as Error).message}`);return scenarios;}
    console.error(`vlmClient: Japanese translation failed twice, skipping scenes without a Japanese caption — ${(err as Error).message}`);
    return scenarios.map((s) => (!s.skipped && typeof s.scenario_description === 'string' && s.scenario_description.trim() && !/[\u3040-\u30ff\u4e00-\u9fff]/.test(s.scenario_description) ? { ...s, skipped: 'translation_failed' as const } : s));
  }
}

export function parseScenarios(raw: string): ScenarioResult[] {
  let text = raw.trim();
  // Strip ```json fences if the model added them despite format:json.
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end === -1) return [];
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      return [];
    }
  }

  // Missing / unparseable -> false ("not visible"); one scene-level flag copied onto each scenario.
  const clockVisible = parseClockVisible((parsed as any)?.clock_visible);
  const sceneNow = String((parsed as any)?.scene_description ?? "").trim();
  const foregroundObject = String((parsed as any)?.foreground_object ?? "").trim().slice(0, 200);

  const list = Array.isArray((parsed as any)?.scenarios)
    ? (parsed as any).scenarios
    : Array.isArray(parsed)
      ? parsed
      : [];

  return list
    .map((item: any) => ({
      prediction_prompt: String(item?.prediction_prompt ?? item?.prompt ?? "").trim(),
      scenario_description: String(
        item?.scenario_description ?? item?.description ?? ""
      ).trim(),
      label: String(item?.label ?? "").trim(),
    }))
    .filter(
      (item: ScenarioResult) =>
        item.prediction_prompt.length > 0 && item.scenario_description.length > 0
    )
    .map((item: ScenarioResult, index: number) => ({
      ...item,
      label: item.label || `Timeline ${index + 1}`,
      clock_visible: clockVisible,
      scene_now: sceneNow,
      ...(foregroundObject ? { foreground_object: foregroundObject } : {}),
    }));
}

export async function vlmReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export const vlmConfig = { url: OLLAMA_URL, model: VLM_MODEL };

