// 2026-10-20: the 4B planner ignores the Tone sentence (TONE 1 scenes came back as "slightly turns the head").
// After planning, a scene whose wording contradicts its tone band is rewritten once by a short text-only call.
// Failure keeps the original plan (never blocks a capture).
import { toneBandIndex } from './rulebook';
import { spanChangeRequirement } from '../../services/promptBuilder';
import { sharedOllamaContextLength } from './sharedOllamaContext';

const WEAK_EN = /\b(slight|slightly|a little|small|subtle|subtly|barely|gently|gentle|minor|faint|tiny)\b/i;
const WEAK_JA = /(わずか|少し|軽く|ほんの|かすか|ちょっと|ゆっくり)/;
const STRONG_EN = /\b(stands? up|stood up|walks?|walked|leaves?|left the|jumps?|runs?|raises? (both|their|his|her) (arms|hands)|turns? around|lies? down|throws?|dances?|stretches?)\b/i;

// 2026-10-21: "posture remains unchanged / no visible movement" is a non-plan at any band above CALM (all three scenes of
// TSC-002 F010 came back like that and passed the tone check). A plan with a real body action verb is not static.
const STATIC_EN = /\b(remains?|remained|stays?|stayed|unchanged|no (visible |noticeable )?(change|movement|motion)|does not (move|change)|did not (move|change)|motionless|keeps? the same)\b/i;
const STATIC_JA = /(変化せず|変わらない|変わらず|変化(は)?(見られ|ない)|動き(は)?(見られ|ない)|動かない|変化なし|そのまま)/;

/**
 * Should the "is the planned action visible" question be asked at all? 2026-10-21 QA: ~58% of 121 action_not_shown rejections
 * were false (head / gaze / small posture actions, back views where the hands are not visible). Only a clear arm / hand / object /
 * whole-body action on a person who is not seen from behind is checked.
 */
export function actionIsCheckable(english: string, backView: boolean): boolean {
  if (backView) return false;
  const text = String(english ?? '');
  // 2026-11-06 17:17:54 C: "turns back" (turning the body round) was never checked and the caption kept the direction.
  const bodyAction = /\b(arms?|hands?|fingers?|stands?|stood|walks?|reach(es)?|lift(s|ed)?|pick(s|ed)?|grab(s|bed)?|push(es)?|pull(s|ed)?|carr(y|ies)|holds?|puts?|places?|open(s)?|close(s)?|drinks?|leans? (back|forward|in)|stretch(es)?|rais(es|ed)|turns? (around|round|back|away)|turning (around|round|back|away))\b/i.test(text);
  const headOnly = /\b(head|eyes?|gaze|blinks?|looks?|glances?|nods?|tilts?|face|smiles?|expression)\b/i.test(text);
  return bodyAction && !(headOnly && !/\b(arms?|hands?|stands?|reach(es)?|lift(s)?|pick(s)?|grab(s)?|turns? (around|round|back|away))\b/i.test(text));
}

export type ToneMismatch = 'too_weak' | 'too_strong' | 'implausible' | null;

/** Theatrical / unnatural movements nobody does in an office (2026-10-21 user feedback: "raises it high overhead with locked elbows").
 * 2026-11-12 QA: both arms straight out to the sides (a T-pose reaching past the frame, 16-56-11 C / 17-32-45 C). */
export const IMPLAUSIBLE = /\b(overhead|over (their|his|her|the) head|above (their|his|her|the) head|high above|locks? (the|their|his|her) elbows?|locked elbows?|fully extended|fully stretched|thrusts?|thrusting|triumph\w*|victor\w*|heroic\w*|dramatic\w*|theatrical\w*|shouts?|screams?)\b|\barms (?:straight |wide |fully )?(?:out )?to (?:the|both) sides?\b|\b(?:spreads?|spreading|flings?|throws?) (?:both |their |his |her )?arms (?:wide|out)\b/i;

/**
 * Back view (2026-10-21): any word that implies eyes, gaze, a face or an expression makes the image model draw a face on the
 * back of the head (the negative prompt does nothing at cfg 1.0). Head motion is allowed only as tilting / nodding seen from behind.
 */
export const BACK_VIEW_FORBIDDEN = /\b(eyes?|gaz(e|es|ed|ing)|look(s|ed|ing)?|glanc(e|es|ed|ing)|stare[sd]?|staring|face[sd]?|facing|smil(e|es|ed|ing)|laugh(s|ed|ing|ter)?|grin(s|ned|ning)?|scream(s|ed|ing)?|shout(s|ed|ing)?|yell(s|ed|ing)?|cr(y|ies|ied|ying)|blink(s|ed|ing)?|wink(s|ed|ing)?|expressions?|mouth|lips?|turns?\s+(?:\w+\s+){0,2}(head|face)|head\s+turns?|turns?\s+(?:sharply\s+|slowly\s+|quickly\s+)?(to|toward|towards)\b|turns?\s+(around|back))\b/i;
/** Hands hidden in front of the body produce tangled arms from behind ("holds the bottle against the chest"). */
export const BACK_VIEW_HANDS_HIDDEN = /\b(against|to|toward|towards|onto) (their|his|her|the) (chest|torso|stomach)\b|\bin front of (their|his|her|the) (body|chest|face|torso)\b|\bpulls? [\w\s]{0,24}(toward|towards) (themselves|their (body|chest))\b|\bhugs?\b|\bclutch(es)?\b/i;
export const backViewForbiddenHit = (english: string) => BACK_VIEW_FORBIDDEN.test(String(english ?? '')) || BACK_VIEW_HANDS_HIDDEN.test(String(english ?? ''));
const BACK_VIEW_SAFE: Array<{ en: string; ja: string }> = [
  { en: 'The person stretches both arms forward over the desk and rolls the shoulders, with their back to the camera.', ja: '両腕を前に伸ばして肩を回す。' },
  { en: 'The person leans the upper body forward over the desk, with their back to the camera.', ja: '上半身を机の方へ前かがみに倒す。' },
  { en: 'The person rubs the back of the neck with one hand, with their back to the camera.', ja: '片手で首の後ろをさする。' },
  { en: 'The person pushes the chair back a little and shifts the weight, with their back to the camera.', ja: '椅子を少し引いて体重を移す。' },
  { en: 'The person rests both elbows on the desk and leans in, with their back to the camera.', ja: '両ひじを机について身を乗り出す。' },
  { en: 'The person sits up straight and settles the shoulders, with their back to the camera.', ja: '背筋を伸ばして肩を落ち着かせる。' },
  { en: 'The back of the head tilts to one side while the person stretches the neck, with their back to the camera.', ja: '首を横へ傾けて伸ばす。' },
  { en: 'The person adjusts the sleeve of one arm with the other hand, with their back to the camera.', ja: '片方の袖をもう一方の手で直す。' },
  { en: 'The person leans back in the chair and lets both arms hang loosely, with their back to the camera.', ja: '椅子にもたれて両腕をだらりと下ろす。' },
];
let backViewRotation = 0;
/** In-place arm / upper-body action for a person seen from behind, with a fixed Japanese caption. */
export function backViewFallback(index: number, seconds: number | null, actor?: string, others = false): { prediction_prompt: string; scenario_description: string } {
  // 2026-11-06: from the action-family pool (back-view variants, unused by this scene letter recently), not the canned list
  // ("reaches to the side with one arm and takes a visible object" kept coming back). The old list stays only as a safety net.
  try { return familyFallback({ index, seconds, actor, others, backView: true, objectsText: 'chair desk' }); } catch { /* fall through */ }
  const pick = BACK_VIEW_SAFE[(Math.abs(Math.trunc(index)) + backViewRotation++) % BACK_VIEW_SAFE.length];
  const lead = typeof seconds === 'number' && Number.isFinite(seconds) ? `${Math.abs(Math.round(seconds))}秒${seconds < 0 ? '前' : '後'}、` : '';
  // With 2+ people the actor is named (by clothes / position) and the others stay as they are.
  const en = actor && actor.trim() ? pick.en.replace(/^The person/, actor.trim()) + (others ? ' Everybody else stays exactly as they are.' : '') : pick.en;
  return { prediction_prompt: en, scenario_description: `${lead}人物が${pick.ja}` };
}

/** Quiet band ceiling used for a person seen from behind: an in-place arm / upper-body action, never a big move. */
export const BACK_VIEW_TONE_CAP = 0.44;

/** True when the (non-skipped) plans of a capture say practically the same thing (word overlap >= 0.8 for every pair). */
/** Word-overlap similarity (0..1) of two English plans. */
export function planSimilarity(a: string, b: string): number {
  const words = (x: string) => new Set(String(x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2));
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  const inter = [...A].filter((w) => B.has(w)).length;
  return inter / new Set([...A, ...B]).size;
}

export function plansNearIdentical(texts: string[]): boolean {
  const sets = texts.map((x) => new Set(String(x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2)));
  if (sets.length < 2 || sets.some((s) => s.size === 0)) return false;
  for (let i = 0; i < sets.length; i += 1) for (let j = i + 1; j < sets.length; j += 1) {
    const inter = [...sets[i]].filter((w) => sets[j].has(w)).length, union = new Set([...sets[i], ...sets[j]]).size;
    if (inter / union < 0.8) return false;
  }
  return true;
}

// 2026-10-21: at LIVELY/DRAMATIC a plan that only moves the head, eyes or face ("head tilts, eyes widen") is too weak
// as well: the image model then changes only the expression. It must move hands/arms/body or an object.
const POSTURE_UNCHANGED = /\b(?:keep(?:s|ing)?|maintain(?:s|ing)?) (?:their|his|her|the) (?:posture|body|pose) (?:unchanged|the same|still)\b|\b(?:posture|pose|body) (?:remains?|stays?) (?:unchanged|the same|still)\b/i;
const BODY_ACTION = /\b(lift|lifts|lifted|lifting|pick|picks|picked|holds? up|open|opens|opened|close|closes|pull|pulls|pulled|push|pushes|pushed|reach|reaches|reached|grab|grabs|grabbed|raise|raises|raised|carr(y|ies|ied)|put|puts|place|places|placed|slide|slides|slam|slams|swing|swings|throw|throws|wave|waves|point|points|gestur\w*|lean|leans|leaning|bend|bends|bending|twist|twists|turns? (their|his|her)? ?(whole )?(body|torso|upper body)|flip|flips|tilts? the|hug|hugs|clap|claps|stretch\w*|type|types|typing|write|writes|writing)\b/i;

/** A span of 5+ minutes needs a plan that really changes the state (activity step, object, posture), not the same gesture again. */
const CHANGE_WORDS = /\b(finish(es|ed)?|put(s)?\s+(\w+\s+){0,3}(down|aside|away)|sets?\s+(\w+\s+){0,3}(down|aside)|(has|have) (left|moved|finished|put|stopped)|no longer|moved? to|now (holds?|holding|sits?|sitting|stands?|standing|works?|working|reads?|reading)|different|another|instead|switch(es|ed)?|rearrang\w+|stack(s|ed)?|closes?|picks? up|takes? out|hands?\s+over|stopped|begins?|starts?|resum\w+)\b/i;
export const spanBand = (seconds: number | null | undefined): 'short' | 'step' | 'long' => {
  const s = Math.abs(typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : 30);
  return s <= 90 ? 'short' : s <= 360 ? 'step' : 'long';
};

export function toneMismatch(tone: number, english: string, japanese = '', seconds?: number | null): ToneMismatch {
  const band = toneBandIndex(Number.isFinite(tone) ? tone : 0.3);
  if (english && spanBand(seconds) !== 'short' && typeof seconds === 'number' && Math.abs(seconds) >= 300 && !CHANGE_WORDS.test(english)) return 'too_weak';
  if (english && IMPLAUSIBLE.test(english)) return 'implausible';
  if (band >= 1 && english && !BODY_ACTION.test(english) && (STATIC_EN.test(english) || STATIC_JA.test(japanese))) return 'too_weak';
  if (band >= 2 && (WEAK_EN.test(english) || WEAK_JA.test(japanese))) return 'too_weak';
  // 2026-11-06 live: "clearly turns their head to look at the monitors ... while keeping their posture unchanged" at Tone 1.
  if (band >= 2 && POSTURE_UNCHANGED.test(english)) return 'too_weak';
  if (band >= 2 && english && !BODY_ACTION.test(english)) return 'too_weak';
  if (band === 0 && STRONG_EN.test(english)) return 'too_strong';
  return null;
}

const TARGET = [
  'CALM: almost nothing changes; at most a tiny shift of gaze or fingers.',
  'QUIET: one small but visible change of pose or gaze.',
  'LIVELY: a clearly visible everyday action on an object that is already visible near the person (e.g. picking it up, drinking from it, opening it, pushing it aside), with the hands and arms in a clearly different position.',
  'BIG EVERYDAY MOVEMENT: a big but ordinary movement a real person would do in this room, clearly changing the body pose (e.g. stretching the arms and yawning, leaning back and laughing, pushing the chair back, taking a bottle and drinking, putting on a jacket). Never raise an object overhead, lock the elbows, thrust, strike a pose or act theatrically. The person stays at the same spot.',
];

export interface ToneRewrite { prediction_prompt: string; scenario_description: string }

// Recent rewritten actions (newest last) so high-tone scenes do not all become the same "pick it up" move.
const recentActions: string[] = [];
// 2026-11-05: "the person in the maroon sweater" from an earlier visitor leaked through this list into a later plan, and the
// image model re-dressed the current person in maroon. Actions are remembered without clothes; plans are re-aligned to the photo.
const GARMENT = String.raw`(?:sweater|cardigan|shirt|t-shirt|tee|top|tops|jacket|hoodie|turtleneck|coat|dress|blouse|sweatshirt|vest|knit|pullover|parka|uniform|outfit|clothes|clothing)`;
const CLOTHES_PHRASE = new RegExp(String.raw`\b(in|wearing) (?:the |a |an )?((?:[\w'’-]+ ){0,5}?` + GARMENT + String.raw`)\b`, 'gi');
/** "The person in the maroon sweater lifts …" -> "The person lifts …". */
export const withoutClothes = (action: string): string => String(action ?? '').replace(new RegExp(String.raw` ` + CLOTHES_PHRASE.source, 'gi'), '');
/**
 * Clothes named in a plan must be clothes seen in this photo. With one person, any other clothes become theirs; with several,
 * a phrase that matches nobody is dropped (the plan then says "the person", never an outfit nobody wears).
 */
export function alignClothes(english: string, clothes: string[]): string {
  const seen = clothes.map((c) => String(c ?? '').trim().toLowerCase()).filter(Boolean);
  if (!seen.length) return String(english ?? '');
  return String(english ?? '').replace(CLOTHES_PHRASE, (whole, verb: string, phrase: string) => {
    const said = phrase.toLowerCase();
    if (seen.some((c) => c === said || c.includes(said) || said.includes(c))) return whole;
    return seen.length === 1 ? `${verb} the ${clothes.map((c) => String(c ?? '').trim()).filter(Boolean)[0]}` : '';
  }).replace(/ {2,}/g, ' ').replace(/ ([,.])/g, '$1');
}
export function rememberToneAction(action: string): void { recentActions.push(withoutClothes(action).slice(0, 160)); if (recentActions.length > RECENT_ACTION_LIMIT) recentActions.shift(); }

/**
 * 2026-11-06 (HANDOVER §8-7): people-present plans kept repeating "bottle to chest" / "leans forward" / "reaches to the side".
 * Every plan is classified into an everyday ACTION FAMILY (first matching rule wins, specific before generic). The planner is
 * offered unused families per scene, and a plan whose family the same scene letter used in the last FAMILY_BAN_CAPTURES captures
 * is rejected (vlmClient.ts). `back` = a variant readable from behind (no face, no hands in front of the body); null = not offered
 * for a person seen from behind. `needs` = offered only when one of these objects is visible / held.
 */
export const RECENT_ACTION_LIMIT = 15;
// 8 (was 5): "jacket off one shoulder" came back in A after 6 captures (QA 15:43:57 / 15:50:06).
export const FAMILY_BAN_CAPTURES = 8;
export interface ActionFamily { id: string; label: string; re: RegExp; front: string; back: string | null; needs?: RegExp }
export const ACTION_FAMILIES: ActionFamily[] = [
  { id: 'drink', label: 'drink', re: /\b(drinks?|drinking|sips?|sipping|takes? a (sip|drink|swig))\b/i, front: 'takes a drink from the {obj}, the other hand resting on the desk', back: null, needs: /\b(bottle|cup|mug|glass|can|tumbler|thermos)\b/i },
  // QA 2026-11-06: "chin on hand" came back 5 times in a row (and is what NOW already shows): classified so it can be banned, never offered.
  { id: 'chin-rest', label: 'rest the chin on the hand', re: /\bchin (?:rests?|resting|propped|is propped|on (?:his|her|their|the) hands?)\b|\brest(?:s|ing)? (?:his|her|their) chin\b|\bchin in (?:his|her|their) hands?\b/i, front: '', back: null },
  { id: 'rub-eyes', label: 'rub the eyes / yawn', re: /\b(rubs? (the |their |his |her )?(eyes|face|temples?)|yawns?|yawning)\b/i, front: 'rubs the eyes with one hand and yawns, the other hand resting on the desk', back: null },
  { id: 'scratch-head', label: 'scratch the head / rub the neck', re: /\b(scratch(es|ing)?|rubs? (the |their |his |her )?(neck|head|shoulder|back of)|back of (the |their |his |her )?(neck|head))\b/i, front: 'scratches the back of the head with one hand, the other hand resting on the desk', back: 'rubs the back of the neck with one hand, the other arm resting on the desk, with their back to the camera' },
  { id: 'stretch', label: 'stretch', re: /\bstretch(es|ing|ed)?\b/i, front: 'stretches with the fingers laced, pushing both hands forward and leaning back in the chair', back: 'stretches by rolling both shoulders back and leaning back in the chair, with their back to the camera' },
  { id: 'jacket', label: 'put on / take off the jacket', re: /\b(puts? on|takes? off|pulls? on|slips? (on|off|into|out of)|shrugs? (on|off|into|out of)|zips? up|unzips?)\b|\b(jacket|coat|hoodie|cardigan|sweater)\b[^.]{0,30}\b(on|off)\b/i, front: 'takes the {obj} off one shoulder', back: 'pulls the {obj} off one shoulder, the arm bent out to the side, with their back to the camera', needs: /\b(jacket|coat|hoodie|cardigan|parka|blazer)\b/i },
  { id: 'phone', label: 'look at the phone', re: /\b(phone|smartphone|mobile)\b/i, front: 'picks up the phone and scrolls it with the thumb', back: null, needs: /\b(phone|smartphone|mobile)\b/i },
  { id: 'write', label: 'write', re: /\b(writes?|writing|wrote|jots?|scribbles?|notes? (something )?down)\b/i, front: 'writes a note on the {obj} with a pen', back: 'bends over the desk writing on the {obj}, the writing arm out to the side, with their back to the camera', needs: /\b(paper|papers|notebook|notepad|document|sheet)\b/i },
  { id: 'type', label: 'type', re: /\b(typ(e|es|ing|ed)|keyboard|keys)\b/i, front: 'types on the keyboard with both hands', back: 'types on the keyboard with both elbows out to the sides, with their back to the camera', needs: /\b(keyboard|laptop|computer)\b/i },
  { id: 'bag', label: 'open / close the bag', re: /\b(bag|backpack|tote|rucksack|purse|pouch)\b/i, front: 'opens the {obj} beside the desk and looks inside', back: 'opens the {obj} at their side with one hand, with their back to the camera', needs: /\b(bag|backpack|tote|rucksack|purse|pouch)\b/i },
  { id: 'tidy', label: 'tidy the desk', re: /\b(tid(y|ies|ying)|stacks?|stacking|arrang(e|es|ing)|organi[sz](e|es|ing)|straighten(s|ing)? (the |a |up )?(papers?|desk|items|things|stack|pile)|sorts?|sorting|clears? (the|a|up))\b/i, front: 'pushes the items on the desk into a neat pile with both hands', back: 'sweeps the items on the desk into a neat pile with both arms, with their back to the camera', needs: /\b(desk|table)\b/i },
  { id: 'lean-back', label: 'lean back', re: /\b(leans? back|leaning back|leaned back|reclin\w*|sinks? back|slumps? back)\b/i, front: 'leans back in the chair with both hands behind the head', back: 'leans back in the chair and lets both arms hang down at the sides, with their back to the camera', needs: /\b(chair|seat|stool|sofa|seated|sits|sitting)\b/i },
  { id: 'lean-forward', label: 'lean forward', re: /\b(leans? (forward|in|over|toward)|leaning (forward|in|over)|hunch\w*|bends? (forward|over))\b/i, front: 'leans forward over the desk on both elbows', back: 'leans the upper body forward over the desk, with their back to the camera', needs: /\b(desk|table|counter)\b/i },
  // Classified only, never offered: "rolls the chair back and turns it" was a near-copy of NOW (QA 15:46:24 C, 15:48:18 B).
  { id: 'chair', label: 'adjust the chair', re: /\b(chair|seat|stool)\b/i, front: '', back: null, needs: /\b(chair|seat|stool|seated|sits|sitting)\b/i },
  { id: 'shelf', label: 'stand up to reach a shelf', re: /\b(shel(f|ves)|stands? up|stood up|rises|gets? up|on tiptoe)\b/i, front: 'stands up and reaches to the shelf behind the desk', back: null, needs: /\b(shel(f|ves)|cabinet|rack)\b/i },
  { id: 'hold-chest', label: 'hold an object to the chest', re: /\b(against|to|toward|towards) (their|his|her|the) (chest|torso|stomach)\b|\bhugs?\b|\bclutch(es)?\b/i, front: '', back: null },
  { id: 'reach-side', label: 'reach to the side', re: /\breach(es|ing|ed)? (out |over )?(to|toward|towards|for|across)\b/i, front: '', back: null },
  { id: 'posture', label: 'sit up / roll the shoulders', re: /\b(roll(s|ing)? (the |their |his |her |both )?shoulders?|shrugs?|sits? up|straightens? (up|the back|their back)|shifts? (the |their |his |her )?weight|settles?)\b/i, front: 'straightens up and rolls both shoulders back', back: 'straightens up and rolls both shoulders back, with their back to the camera' },
  { id: 'pick-put', label: 'pick up / put down an object', re: /\b(picks? up|puts? (\w+ ){0,3}down|sets? (\w+ ){0,3}(down|aside)|places?|lifts?|grabs?|takes?|moves? the|pushes? the|pulls? the|slides? the)\b/i, front: 'picks up the {obj} and puts it down at the other side of the desk', back: 'moves the {obj} to the other side of the desk with one arm, with their back to the camera', needs: /\b(bottle|cup|mug|book|notebook|box|paper|papers|folder|tablet|can|glass)\b/i },
  { id: 'head', label: 'look / turn the head', re: /\b(looks?|looking|glances?|gaz\w*|turns? (the |their |his |her )?head|nods?|tilts?|stares?)\b/i, front: '', back: null },
  { id: 'static', label: 'no movement', re: /\b(remains? unchanged|stays? unchanged|unchanged|no (visible |noticeable )?(movement|motion|change)|no changes? (needed|required|occurs?)|remains? (completely |exactly )?identical|identical (to|with) (the )?(input|original|photo|frame)|does not move|motionless|remains? (still|the same)|without moving (the |his |her |their )?(head|hands?|arms?|body)|as (before|in the (photo|frame|input))|(small|subtle|calm|minor),? (calm |small |subtle )?adjustments?)\b/i, front: '', back: null },
];
/** Japanese caption body (after "人物が") of each family template: [front, back]. */
export const FAMILY_JA: Record<string, [string, string]> = {
  drink: ['机の上の飲み物を手に取って飲む。', ''],
  'rub-eyes': ['片手で目をこすってあくびをする。', ''],
  'scratch-head': ['片手で後頭部をかく。', '片手で首の後ろをさする。'],
  stretch: ['両腕を横に大きく伸ばす。', '両腕を肩の高さで横に大きく伸ばす。'],
  jacket: ['上着を片方の肩から外す。', '上着を片方の肩から外す。'],
  phone: ['スマートフォンを手に取って親指で操作する。', ''],
  write: ['紙にペンでメモを書く。', '机にかがんで紙に書き込む。'],
  type: ['両手でキーボードを打つ。', '両ひじを張ってキーボードを打つ。'],
  bag: ['机の横のかばんを開けて中を見る。', '横のかばんを片手で開ける。'],
  tidy: ['両手で机の上の物をひとまとめに寄せる。', '両腕で机の上の物をひとまとめに寄せる。'],
  chair: ['椅子を後ろに引いて少し横に向ける。', '椅子を少し引いて横に向ける。'],
  shelf: ['立ち上がって机の後ろの棚に手を伸ばす。', ''],
  'lean-back': ['椅子にもたれて両手を頭の後ろで組む。', '椅子にもたれて両腕をだらりと下ろす。'],
  'lean-forward': ['両ひじをついて机に身を乗り出す。', '上半身を机の方へ倒す。'],
  posture: ['背筋を伸ばして両肩を後ろに回す。', '背筋を伸ばして両肩を後ろに回す。'],
  'pick-put': ['机の上の物を持ち上げて反対側に置く。', '片腕で机の上の物を反対側へ動かす。'],
};
/** Japanese name of each family (sceneNotes: which family a fallback used). */
export const FAMILY_NAME_JA: Record<string, string> = {
  drink: '飲み物を飲む', 'rub-eyes': '目をこする・あくび', 'scratch-head': '頭をかく・首をさする', stretch: '伸びをする', jacket: '上着を着る・脱ぐ',
  phone: 'スマートフォンを見る', write: '書く', type: 'キーボードを打つ', bag: 'かばんを開け閉めする', tidy: '机を片づける', chair: '椅子を動かす',
  shelf: '立って棚に手を伸ばす', 'lean-back': '背もたれに寄りかかる', 'lean-forward': '前かがみになる', posture: '背筋を伸ばす・肩を回す',
  'pick-put': '物を持ち上げる・置く',
};
let familyFallbackRotation = 0;
/**
 * A body action from the family pool when a plan / rewrite must be replaced (2026-11-06: the canned "reaches to the side with one arm
 * and takes a visible object" and the weak-word swap "clearly turns their head ... posture unchanged" were published at Tone 1).
 * Skips families used by this scene letter in the last 5 captures and by the recent rewrites; rotates between calls.
 */
export function familyFallback(args: { index: number; seconds: number | null; actor?: string; others?: boolean; backView: boolean; objectsText?: string; avoid?: string; tone?: number }): { prediction_prompt: string; scenario_description: string; family: string; familyJa: string } {
  const recent = new Set([...recentSceneFamilies(args.index), ...recentActions.slice(-6).map(actionFamily), args.avoid ? actionFamily(args.avoid) : '']);
  const pool0 = offeredFamilies(args.backView, args.objectsText ?? '').filter((f) => FAMILY_JA[f.id]?.[args.backView ? 1 : 0]);
  // With a Tone given, only families whose sentence meets that Tone ("rubs the eyes and yawns" is too weak at Tone 1).
  const strong = typeof args.tone === 'number' ? pool0.filter((f) => !toneMismatch(args.tone!, familySentence(f, 'The person', args.backView, args.objectsText ?? ''), '', args.seconds)) : pool0;
  const pool = strong.length ? strong : pool0;
  const fresh = pool.filter((f) => !recent.has(f.id));
  const list = fresh.length ? fresh : pool;
  const f = list[(Math.abs(Math.trunc(args.index)) + familyFallbackRotation++) % list.length];
  const lead = typeof args.seconds === 'number' && Number.isFinite(args.seconds) ? `${Math.abs(Math.round(args.seconds))}秒${args.seconds < 0 ? '前' : '後'}、` : '';
  const actor = args.actor && args.actor.trim() ? args.actor.trim() : 'The person';
  const en = familySentence(f, actor, args.backView, args.objectsText ?? '') + (args.others ? ' Everybody else stays exactly as they are.' : '');
  // The WHOLE action sentence is the family template (only the actor is kept): nothing of the replaced plan survives.
  return { prediction_prompt: en, scenario_description: `${lead}人物が${FAMILY_JA[f.id][args.backView ? 1 : 0]}`, family: f.id, familyJa: FAMILY_NAME_JA[f.id] ?? f.label };
}
/**
 * Caption register (2026-11-06 QA): plain form only (「…する」 / past 「…していた」), never です・ます; one leading time span only
 * ("…座っていた。30秒前、彼は…" repeated the span in the middle). Mechanical; a clean caption is returned unchanged.
 */
const MASU_FIXES: Array<[RegExp, string]> = [
  [/ていました/g, 'ていた'], [/ています/g, 'ている'], [/でいました/g, 'でいた'], [/でいます/g, 'でいる'],
  [/させました/g, 'させた'], [/させます/g, 'させる'], [/しました/g, 'した'], [/([一-鿿゠-ヿ]{2})します/g, '$1する'],
  [/なりました/g, 'なった'], [/なります/g, 'なる'], [/ありました/g, 'あった'], [/あります/g, 'ある'],
  [/でした/g, 'だった'], [/です([。、])/g, 'だ$1'], [/ません/g, 'ない'],
];
export function plainCaption(text: string): string {
  let out = String(text ?? '');
  for (const [re, to] of MASU_FIXES) out = out.replace(re, to);
  // a second time span inside the caption (keep the leading one): "。30秒前、彼は" -> "。彼は"
  out = out.replace(/([。、])\s*(?:[0-9０-９]+分)?[0-9０-９]+秒[前後](?:に|には)?、/g, '$1');
  // QA 2026-11-06 15:53:22 / 15:54:08 (after the restart): Chinese leftovers and broken endings in captions.
  out = out.replace(/的同时/g, 'と同時に').replace(/同时/g, '同時に').replace(/进行/g, '').replace(/カメラの背を向けて/g, 'カメラに背を向けて').replace(/カメラの背中を向けて/g, 'カメラに背を向けて')
    .replace(/([一-龯]{2})始め(る|た)/g, '$1し始め$2')               // 調整始めた -> 調整し始めた
    .replace(/(^|、|[0-9０-９]秒[前後]、)人は/g, '$1人物は')           // 人は -> 人物は
    .replace(/([けえめせれべねてで])て。$/, '$1る。')                // ichidan verb left in て-form at the end: 向けて。 -> 向ける。
    .replace(/(向け|続け|開け|かけ|上げ|下げ|乗せ|寄せ|伸ばし|止め)て。$/, (_m, v: string) => (v.endsWith('し') ? `${v.slice(0, -1)}す。` : `${v}る。`));
  return out;
}
/** A caption that is still broken after the mechanical fixes (Chinese words, a て-form ending): re-translated / rejected. */
export const badJapaneseCaption = (text: string): boolean =>
  /的同时|同时|进行|将会|[们这为还对关间说]|的[、。]|[：:]|前の位置[^。]*前の位置/.test(String(text ?? '')) || /て。$/.test(String(text ?? '').trim());
/** Plans that change nothing visible, whatever else they name (QA 2026-11-06: 15:38:50 B, 15:37:50 / 15:40:21 / 15:41:45 B, 15:41:45 C). */
export const NO_OP_PLAN = /\bno changes? (?:is )?(?:needed|required|occurs?)\b|\bremains? (?:completely |exactly )?identical\b|\bwithout moving (?:the |his |her |their )?(?:head|hands?|arms?|body)\b|\b(?:small|subtle|calm|minor),? (?:calm |small |subtle )?adjustments?\b|\bas (?:before|in the (?:photo|frame|input))\b|\bposture (?:remains?|stays?) (?:unchanged|still|the same)\b/i;
const HELD_NOUN = /\b(smartphone|phone|bottle|cup|mug|pen|pencil|notebook|book|tablet|papers?|folder|bag|cable|can|glass|remote|mouse|laptop|camera|controller|box)\b/i;
/** Families that need both hands or another object (the held one must be dealt with first). */
const HANDS_BUSY_FAMILIES = new Set(['write', 'type', 'tidy', 'drink', 'phone', 'bag', 'jacket', 'pick-put', 'stretch', 'shelf', 'rub-eyes', 'lean-back']);
/**
 * QA 2026-11-06 15:48:18 A: NOW shows the man holding a phone, the plan was "writes a note on the paper with a pen", and the image kept the
 * phone in the other hand. When the person holds an object that the plan does not mention and the plan needs both hands / another
 * object, the plan first puts the held object down: "The man puts the phone down on the desk, then writes a note ...".
 */
export function withHeldObjectFirst(plan: string, holding: string | null | undefined): string {
  const text = String(plan ?? '');
  const held = String(holding ?? '').match(HELD_NOUN)?.[1]?.toLowerCase();
  if (!held || /^\s*(?:nothing|none)\b/i.test(String(holding))) return text;
  if (new RegExp(`\\b${held === 'smartphone' ? '(?:smart)?phone' : held}s?\\b`, 'i').test(text)) return text;
  if (!HANDS_BUSY_FAMILIES.has(actionFamily(text))) return text;
  const m = text.match(/^(The (?:person|man|woman)(?: (?:in|wearing) the [\w' -]+?)?) ([a-z]+(?:s|es)\b.*)$/);
  if (!m) return text;
  return `${m[1]} puts the ${held} down on the desk, then ${m[2]}`;
}
/** The family of one English plan ('other' when no rule matches). */
export function actionFamily(english: string): string {
  // The actor's description ("the person (blue shirt, black backpack)", "in the grey hoodie") is not the action.
  const text = withoutClothes(String(english ?? '')).replace(/\([^)]*\)/g, ' ');
  // A no-op wins over any object word in it ("makes a small, calm adjustment to his chair ... without moving his head or hands").
  if (NO_OP_PLAN.test(text)) return 'static';
  return ACTION_FAMILIES.find((f) => f.re.test(text))?.id ?? 'other';
}
/** Families that may be offered for this person (the overused generic ones -- hold-chest, reach-side, head -- are only classified). */
export function offeredFamilies(backView: boolean, objectsText = ''): ActionFamily[] {
  const edgeCut = /\b(edge|cut off|cropped|partial(ly)?|partly visible|half visible)\b/i.test(objectsText);
  return ACTION_FAMILIES.filter((f) => f.front && (!backView || f.back) && (!f.needs || f.needs.test(objectsText)) && !(edgeCut && (f.id === 'stretch' || f.id === 'shelf')));
}
/** The object a family template acts on ("{obj}"), taken from the visible objects text. */
export function familyObject(f: ActionFamily, objectsText: string): string | undefined {
  return f.needs ? (objectsText.match(f.needs)?.[0]?.toLowerCase()) : undefined;
}
/** One concrete sentence of family `f` for `actor` ("The person", "The person in the grey hoodie"). */
export function familySentence(f: ActionFamily, actor: string, backView: boolean, objectsText = ''): string {
  const tpl = (backView ? f.back : f.front) || f.front;
  return `${actor} ${tpl.replace('{obj}', familyObject(f, objectsText) ?? 'object')}.`;
}

// Per scene letter (index 0 = A): the plans of recent captures, newest last. One capture = one NOW image (a re-plan of the same
// image replaces that capture's entry instead of adding a new one).
const sceneHistory: Array<Array<{ capture: string; text: string; family: string }>> = [];
export function rememberSceneAction(sceneIndex: number, english: string, capture: string): void {
  const text = withoutClothes(String(english ?? '')).trim();
  if (!text || !Number.isInteger(sceneIndex) || sceneIndex < 0) return;
  const list = (sceneHistory[sceneIndex] ??= []);
  const entry = { capture, text: text.slice(0, 160), family: actionFamily(text) };
  if (list.length && list[list.length - 1].capture === capture) list[list.length - 1] = entry;
  else list.push(entry);
  while (list.length > RECENT_ACTION_LIMIT) list.shift();
}
/** Last RECENT_ACTION_LIMIT plans of this scene letter (newest last), clothes removed. */
export const recentSceneActions = (sceneIndex: number, capture?: string): string[] =>
  (sceneHistory[sceneIndex] ?? []).filter((x) => x.capture !== capture).map((x) => x.text);
/** Families this scene letter used in its last `captures` captures (the current capture excluded; 'other' never counts). */
export function recentSceneFamilies(sceneIndex: number, captures = FAMILY_BAN_CAPTURES, capture?: string): Set<string> {
  const list = (sceneHistory[sceneIndex] ?? []).filter((x) => x.capture !== capture);
  return new Set(list.slice(-captures).map((x) => x.family).filter((f) => f !== 'other'));
}
/**
 * Scenes whose plan repeats a family: used by the same scene letter in the last FAMILY_BAN_CAPTURES captures, or by an earlier
 * scene of this capture. `skip` = scenes not checked (operator extras, no person). 'other' never counts as a repeat.
 */
export function familyRepeats(plans: string[], capture?: string, skip: ReadonlySet<number> = new Set()): Array<{ index: number; family: string; why: 'recent' | 'same_capture' | 'no_op' }> {
  const out: Array<{ index: number; family: string; why: 'recent' | 'same_capture' | 'no_op' }> = [];
  const seen = new Set<string>();
  plans.forEach((p, i) => {
    if (skip.has(i)) return;
    const f = actionFamily(p);
    if (f === 'other') return;
    if (f === 'static') out.push({ index: i, family: f, why: 'no_op' });
    else if (recentSceneFamilies(i, FAMILY_BAN_CAPTURES, capture).has(f)) out.push({ index: i, family: f, why: 'recent' });
    else if (seen.has(f)) out.push({ index: i, family: f, why: 'same_capture' });
    seen.add(f);
  });
  return out;
}
/**
 * Per scene, unused families in a stable order: not used by that scene letter in the last FAMILY_BAN_CAPTURES captures and
 * different between scenes of this capture. The start rotates with the history length so captures do not all begin at 'drink'.
 */
export function suggestFamilies(sceneCount: number, backView: boolean, objectsText = '', capture?: string, perScene = 3): ActionFamily[][] {
  const pool = offeredFamilies(backView, objectsText);
  const taken = new Set<string>();
  return Array.from({ length: sceneCount }, (_, i) => {
    const banned = recentSceneFamilies(i, FAMILY_BAN_CAPTURES, capture);
    const start = ((sceneHistory[i]?.length ?? 0) * 5 + i * 3) % Math.max(1, pool.length);
    const ordered = [...pool.slice(start), ...pool.slice(0, start)];
    const picks = ordered.filter((f) => !banned.has(f.id) && !taken.has(f.id)).slice(0, perScene);
    const chosen = picks.length ? picks : ordered.filter((f) => !taken.has(f.id)).slice(0, perScene);
    chosen.forEach((f) => taken.add(f.id));
    return chosen;
  });
}
/** Test hook. */
export const resetSceneActionHistory = (): void => { sceneHistory.length = 0; recentActions.length = 0; };
/** The last actions used (newest last): passed to the planner as "do not repeat". */
export const recentActionList = (): string[] => [...recentActions];

// 2026-10-21: the rewrite invented a coffee mug that was not in the photo; the image model then re-drew the person
// standing in the middle with a phantom mug (malformed). Only objects observed in the photo may be used, and a person
// at the frame edge / seen from behind gets an in-place action (no re-composition).
export function toneRewritePrompt(tone: number, english: string, japanese: string, seconds: number | null, objects: string[] = [], cautious = false, backView = false): string {
  const band = toneBandIndex(Number.isFinite(tone) ? tone : 0.3);
  const span = typeof seconds === 'number' && Number.isFinite(seconds) ? `${Math.abs(seconds)} seconds ${seconds < 0 ? 'earlier' : 'later'}` : 'a moment later';
  return [
    `Rewrite ONE planned action for a single still photo taken ${span}. Required intensity — ${TARGET[band]}`,
    `The photo shows the state ${span}: it must be ${spanChangeRequirement(seconds ?? 30)}. Objects seen anywhere in the recent footage of this room may be used; never an object that was not in this room.`,
    'Keep exactly the same people (count, who they are, where they are), the same objects and the same room. Do not add people or objects. Do not mention faces turning to the camera.',
    'Replace weak words (slightly, a little, small, わずか, 少し) with one concrete verb on a specific object that is visible in the scene (pick up, put down, open, drink from, write on, push aside). Do NOT make the person stand up, step back, walk away, leave the frame or turn toward the camera; their face stays as hidden as in the original.',
    objects.length ? `Objects actually visible in the photo (use ONLY these, never any other object): ${objects.join(', ')}.` : 'No movable object is visible in the photo: use a clear hand or arm gesture without any object; do not mention any object that is not already in the original action.',
    cautious ? 'The person is at the edge of the frame or seen from behind: keep them in exactly the same place, size, posture base (seated stays seated) and facing (the back stays toward the camera; never turn around, no face, never stand up). Express the required intensity ONLY with the arms, hands and upper body, in a way that reads clearly from behind. At LIVELY or the big band use a big ordinary in-place action such as stretching with the hands pushed forward, rubbing the back of the neck, leaning back in the chair, rolling the chair to one side, or sweeping the items on the desk into a pile. Never raise anything overhead.' : '',
    backView ? 'The person is seen from behind: NEVER use the words eyes, gaze, looks, glances, stares, face, smile, expression or mouth, and never turn the head toward the camera. Head motion is allowed only as the back of the head tilting or nodding. Use the arms and upper body, in a way that is readable from behind WITHOUT hands in front of the body: stretch the arms out, rub the back of the neck, lean back, roll the shoulders, move an object across the desk; never hold or hug something against the chest.' : '',
    `Original action (English): ${english}`,
    `Original action (Japanese): ${japanese}`,
    recentActions.length ? 'Do not repeat these recently used actions; choose a different object or a different verb: ' + recentActions.join(' | ') : '',
    // 2026-11-06 (HANDOVER §8-7): the rewrite itself kept producing "holds it against the chest" / "reaches to the side".
    recentActions.length ? `Use a different kind of action than these recently used ones: ${[...new Set(recentActions.slice(-FAMILY_BAN_CAPTURES * 3).map(actionFamily).filter((f) => f !== 'other'))].map((f) => ACTION_FAMILIES.find((x) => x.id === f)?.label ?? f).join(', ')}.` : '',
    'Answer JSON: {"prediction_prompt": English, one sentence}.',
  ].join('\n');
}


const OBJECT_NOUNS = ['mug', 'cup', 'bottle', 'glass', 'phone', 'smartphone', 'book', 'notebook', 'folder', 'box', 'bin', 'container', 'lid', 'bag', 'backpack', 'laptop', 'keyboard', 'mouse', 'pen', 'pencil', 'paper', 'papers', 'document', 'tablet', 'camera', 'microphone', 'mic', 'headphones', 'chair', 'umbrella', 'jacket', 'coat', 'tote', 'can', 'snack', 'food', 'plate', 'remote'];
/** True when the rewrite names an object that is neither in the observed objects nor in the original action. */
export function inventsObject(rewrite: string, original: string, objects: string[]): boolean {
  const known = (objects.join(' ') + ' ' + original).toLowerCase();
  for (const noun of OBJECT_NOUNS) {
    if (new RegExp(`\\b${noun}s?\\b`, 'i').test(rewrite) && !new RegExp(`\\b${noun}`, 'i').test(known)) return true;
  }
  return false;
}

async function ollamaJson(prompt: string, schema: object, numPredict: number, signal: AbortSignal | undefined, fetchImpl: typeof fetch | undefined): Promise<any | null> {
  const url = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const res = await (fetchImpl ?? fetch)(`${url}/api/generate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: process.env.VLM_MODEL || 'gemma3:latest', prompt, stream: false, think: false, keep_alive: process.env.VLM_PHASE_KEEP_ALIVE ?? '2m',
      format: schema, options: { temperature: 0.2, num_predict: numPredict, num_ctx: sharedOllamaContextLength() } }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { response?: string; done_reason?: string };
  if (json.done_reason === 'length') return null;
  try { return JSON.parse(json.response || '{}'); } catch { return null; }
}

export async function rewriteForTone(args: { tone: number; english: string; japanese: string; seconds: number | null; objects?: string[]; cautious?: boolean; backView?: boolean; signal?: AbortSignal; fetchImpl?: typeof fetch }): Promise<ToneRewrite | null> {
  try {
    // Step 1: the English action only.
    const v1 = await ollamaJson(toneRewritePrompt(args.tone, args.english, args.japanese, args.seconds, args.objects ?? [], !!args.cautious, !!args.backView),
      { type: 'object', properties: { prediction_prompt: { type: 'string' } }, required: ['prediction_prompt'] }, 200, args.signal, args.fetchImpl);
    const en = String(v1?.prediction_prompt ?? '').trim();
    if (en.length < 12 || en.length > 600) return null;
    if (toneMismatch(args.tone, en, '', args.seconds)) return null;
    if (args.backView && backViewForbiddenHit(en)) return null;
    if (inventsObject(en, args.english, args.objects ?? [])) return null;
    // 2026-10-20 A/B: standing up / stepping back / leaping broke the framing and turned faces to the camera.
    if (/\b(stands? up|stood up|steps? back|walks?|leaves?|leaps?|jumps?|turns? (to|toward) the camera|turns? around|turn(s|ed)? to look (back|behind)|looks? (back|behind)|glances? (back|behind)|turns? (his|her|their) (head|body|face) (back|around))\b/i.test(en)) return null;
    // Chinese/Japanese inside the English instruction (seen 2026-10-20) or a copy of a recent action is refused.
    if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(en)) return null;
    const norm = (t: string) => t.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
    if (recentActions.some((r) => norm(r) === norm(en))) return null;
    // Step 2: the Japanese caption, translated from the NEW English (never from the original Japanese).
    const lead = (/^\s*(\d+\s*(秒|分)[前後]、)/.exec(args.japanese)?.[1])
      ?? (typeof args.seconds === 'number' && Number.isFinite(args.seconds) ? `${Math.abs(Math.round(args.seconds))}秒${args.seconds < 0 ? '前' : '後'}、` : '');
    const v2 = await ollamaJson(`Translate this action into ONE natural Japanese sentence for a photo caption. Start the sentence with "${lead}". Describe only what the English says; do not add other actions. English: ${en}\nAnswer JSON: {"japanese": the sentence}.`,
      { type: 'object', properties: { japanese: { type: 'string' } }, required: ['japanese'] }, 200, args.signal, args.fetchImpl);
    // The 4B model sometimes appends English ("…向きChanged.") to the Japanese line: cut trailing Latin text, end with 。
    let ja = String(v2?.japanese ?? '').trim().replace(/[\sA-Za-z0-9.,;:'"!?()\-]+$/, '').replace(/[、,]$/, '');
    if (lead && ja && !ja.startsWith(lead.replace(/\s/g, ''))) ja = lead + ja.replace(/^\d+\s*(秒|分)[前後]、?/, '');
    if (ja && !/[。！？]$/.test(ja)) ja += '。';
    ja = plainCaption(ja);
    if (badJapaneseCaption(ja)) return null;
    if (/[A-Za-z]{3,}/.test(ja) || ja.length < 4 || ja.length > 300 || WEAK_JA.test(ja)) return null;
    rememberToneAction(en);
    return { prediction_prompt: en, scenario_description: ja };
  } catch (error) {
    if (args.signal?.aborted) throw error;
    return null;
  }
}

/** Fallback when the rewrite call fails: swap weak words for clear ones (too_weak) or soften strong verbs (too_strong). */
export function forceToneWording(mismatch: Exclude<ToneMismatch, null>, english: string, japanese: string, opts?: { tone?: number; seconds?: number | null; index?: number; objectsText?: string }): ToneRewrite & { family?: string; familyJa?: string } {
  if (mismatch === 'too_weak') {
    const en = english.replace(/\b(slightly|subtly|gently|barely|faintly)\b/gi, 'clearly').replace(/\b(slight|subtle|gentle|minor|faint|tiny|small)\b/gi, 'large').replace(/\ba little\b/gi, 'a lot');
    const ja = japanese.replace(/わずかに|少し|軽く|ほんの少し|かすかに|ちょっと/g, '大きく').replace(/わずかな|小さな|かすかな/g, '大きな').replace(/ゆっくり/g, '勢いよく');
    // The swap is re-validated: still no body action / head-only / posture kept unchanged -> a family-pool body action instead.
    // QUIET band only: the swap is kept when it passes the check. LIVELY / BIG (Tone >= 0.45) always get a whole family action
    // (15:42:51 A, Tone 1: "leans back clearly in his chair ... keeping his chin on his hand and gaze downward" was contradictory).
    const tone = opts?.tone ?? 0.6;
    if (toneBandIndex(tone) < 2 && !toneMismatch(tone, en, ja, opts?.seconds ?? null)) return { prediction_prompt: en, scenario_description: ja };
    const actor = english.match(/^(The (?:person|man|woman)(?: (?:in|wearing) the [\w' -]{1,40}?(?:shirt|t-shirt|sweater|hoodie|jacket|top|coat|dress|blouse|sweatshirt|cardigan|vest))?)\b/i)?.[1];
    const backView = /\bback (?:is )?(?:to|toward|towards) the camera\b|\bfrom behind\b/i.test(english);
    const seconds = opts?.seconds ?? (Number(/^\s*(\d+)\s*秒/.exec(japanese)?.[1]) * (/^\s*\d+\s*秒前/.test(japanese) ? -1 : 1) || null);
    return familyFallback({ index: opts?.index ?? 0, seconds, actor, backView, objectsText: `${opts?.objectsText ?? ''} chair desk`, avoid: english, tone });
  }
  return { prediction_prompt: 'Almost nothing changes: ' + english.replace(STRONG_EN, 'shifts their weight'), scenario_description: japanese };
}
