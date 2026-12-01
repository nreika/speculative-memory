import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decideEmptyRoomScenes, isStaysText, samePlan, sceneSkipPlan, emptyRoomActivityMin, emptyRoomObjectChance, emptyRoomRoll, minutesSince, resolveEmptyScene, EMPTY_ROOM_STAYS, type EmptyRoomSceneDecision } from './emptyRoomDecision';
import { planScenariosLocal } from './vlmClient';
import { isNoChangeSentence } from './scenarioGuard';

const KEYS = ['gen_a', 'gen_b', 'gen_c'];
const base = { sceneKeys: KEYS, activityWindowMin: 3, objectChance: 0.3 };

test('roll: first 32 bits of sha256(key) / 2^32, reproducible and per scene', () => {
  const expected = createHash('sha256').update('cap-1:gen_b').digest().readUInt32BE(0) / 2 ** 32;
  assert.equal(emptyRoomRoll('cap-1:gen_b'), expected);
  assert.equal(emptyRoomRoll('cap-1:gen_b'), emptyRoomRoll('cap-1:gen_b'));
  assert.notEqual(emptyRoomRoll('cap-1:gen_a'), emptyRoomRoll('cap-1:gen_b'));
  assert.notEqual(emptyRoomRoll('cap-1:gen_a'), emptyRoomRoll('cap-1:gen_a:object'));
  const r = emptyRoomRoll('cap-1:gen_a');
  assert.ok(r >= 0 && r < 1);
});

test('person threshold: drawn iff roll < chance (0 = never, 1 = always), decisions repeat for the same capture', () => {
  const d = decideEmptyRoomScenes({ ...base, captureId: 'cap-7', emptyRoomPersonChance: 0.5, recentPerson: true, activityMinutesAgo: 1 });
  for (const x of d) {
    assert.equal(x.roll, emptyRoomRoll(`cap-7:${x.sceneKey}`));
    assert.equal(x.personDrawn, x.roll < 0.5);
    assert.equal(x.reason, 'chance');
    assert.equal(x.emptyRoomPersonChance, 0.5);
  }
  assert.deepEqual(decideEmptyRoomScenes({ ...base, captureId: 'cap-7', emptyRoomPersonChance: 0.5, recentPerson: true, activityMinutesAgo: 1 }), d);
  assert.ok(decideEmptyRoomScenes({ ...base, captureId: 'cap-7', emptyRoomPersonChance: 0, recentPerson: true, activityMinutesAgo: 1 }).every((x) => !x.personDrawn));
  assert.ok(decideEmptyRoomScenes({ ...base, captureId: 'cap-7', emptyRoomPersonChance: 1, recentPerson: true, activityMinutesAgo: 1 }).every((x) => x.personDrawn));
  // Over many captures the share is close to the chance.
  let drawn = 0;
  for (let i = 0; i < 2000; i += 1) drawn += decideEmptyRoomScenes({ ...base, captureId: `c${i}`, emptyRoomPersonChance: 0.3, recentPerson: true, activityMinutesAgo: null }).filter((x) => x.personDrawn).length;
  assert.ok(Math.abs(drawn / 6000 - 0.3) < 0.03, String(drawn / 6000));
});

test('an operator instruction naming a person draws the recent person regardless of chance; no recent person never draws', () => {
  const d = decideEmptyRoomScenes({ ...base, captureId: 'cap-9', emptyRoomPersonChance: 0, recentPerson: true, activityMinutesAgo: null, extras: { gen_b: '人物が窓の方へ歩く', gen_c: 'The chair turns slightly' } });
  assert.deepEqual(d.map((x) => [x.personDrawn, x.reason]), [[false, 'chance'], [true, 'operator_mention'], [false, 'chance']]);
  const none = decideEmptyRoomScenes({ ...base, captureId: 'cap-9', emptyRoomPersonChance: 1, recentPerson: false, activityMinutesAgo: 0.5, extras: { gen_a: 'The person waves' } });
  assert.ok(none.every((x) => !x.personDrawn && x.reason === 'no_recent_person'));
});

test('object gate: activity within EMPTY_ROOM_ACTIVITY_MIN AND object roll < EMPTY_ROOM_OBJECT_CHANCE', () => {
  const all = (activity: number | null, chance: number) => decideEmptyRoomScenes({ ...base, objectChance: chance, captureId: 'cap-3', emptyRoomPersonChance: 0, recentPerson: false, activityMinutesAgo: activity });
  assert.ok(all(null, 1).every((x) => !x.objectAllowed && x.objectBlockedReason === 'no_recent_activity'));
  assert.ok(all(3.5, 1).every((x) => !x.objectAllowed && x.objectBlockedReason === 'no_recent_activity'));
  assert.ok(all(2.9, 1).every((x) => x.objectAllowed && x.objectBlockedReason === null));
  assert.ok(all(1, 0).every((x) => !x.objectAllowed && x.objectBlockedReason === 'chance'));
  for (const x of all(1, 0.3)) {
    assert.equal(x.objectRoll, emptyRoomRoll(`cap-3:${x.sceneKey}:object`));
    assert.equal(x.objectAllowed, x.objectRoll < 0.3);
  }
  const forced = decideEmptyRoomScenes({ ...base, captureId: 'cap-3', emptyRoomPersonChance: 0, recentPerson: false, activityMinutesAgo: null, forceKeep: new Set(['gen_a']) });
  assert.deepEqual(forced.map((x) => x.objectAllowed), [true, false, false]);
});

test('env constants default to 3 min / 0.3 and accept overrides', () => {
  assert.equal(emptyRoomActivityMin({}), 3);
  assert.equal(emptyRoomObjectChance({}), 0.3);
  assert.equal(emptyRoomActivityMin({ EMPTY_ROOM_ACTIVITY_MIN: '5' }), 5);
  assert.equal(emptyRoomObjectChance({ EMPTY_ROOM_OBJECT_CHANCE: '0.75' }), 0.75);
  assert.equal(emptyRoomObjectChance({ EMPTY_ROOM_OBJECT_CHANCE: 'x' }), 0.3);
  assert.equal(minutesSince('2026-10-19T10:00:00Z', Date.parse('2026-10-19T10:02:30Z')), 2.5);
  assert.equal(minutesSince(undefined), null);
});

const decision = (over: Partial<EmptyRoomSceneDecision>): EmptyRoomSceneDecision => ({ sceneKey: 'gen_a', emptyRoomPersonChance: 0.3, roll: 0.9, personDrawn: false, reason: 'chance', objectChance: 0.3, objectRoll: 0.1, activityMinutesAgo: 1, activityWindowMin: 3, objectAllowed: true, objectBlockedReason: null, ...over });

test('resolveEmptyScene (2026-10-21 policy): an empty room is never skipped; without an object change the room stays empty', () => {
  const obj = () => 'The chair is turned a few degrees to the right.';
  assert.deepEqual(resolveEmptyScene({ decision: decision({ objectAllowed: false, objectBlockedReason: 'no_recent_activity' }), kept: 'The chair turns.', isNoChange: isNoChangeSentence, objectChange: obj }), { text: EMPTY_ROOM_STAYS });
  assert.deepEqual(resolveEmptyScene({ decision: decision({ objectAllowed: false, objectBlockedReason: 'chance' }), kept: 'x', isNoChange: isNoChangeSentence, objectChange: obj }), { text: EMPTY_ROOM_STAYS });
  assert.deepEqual(resolveEmptyScene({ decision: decision({}), kept: 'The pipes remain exactly as in the input', isNoChange: isNoChangeSentence, objectChange: () => null }), { text: EMPTY_ROOM_STAYS });
  assert.deepEqual(resolveEmptyScene({ decision: decision({}), kept: 'The pipes remain exactly as in the input', isNoChange: isNoChangeSentence, objectChange: obj }), { text: obj() });
  assert.deepEqual(resolveEmptyScene({ decision: decision({}), kept: 'The person sits down', isNoChange: isNoChangeSentence, objectChange: obj }), { text: obj() });
  assert.deepEqual(resolveEmptyScene({ decision: decision({}), kept: 'The box slides a little', isNoChange: isNoChangeSentence, objectChange: obj }), { text: 'The box slides a little' });
});

const FRAME = 'An empty workshop with a wooden chair, a plastic bin and exposed pipes.';
function mockPlanner(t: any, frame: string, scenes: string[]) {
  t.mock.method(globalThis, 'fetch', async (_i: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (!body.images) return new Response(JSON.stringify({ response: '{}' }));
    const item = (p: string) => ({ prediction_prompt: p, scenario_description: '30 seconds later, x.', label: 'L' });
    return new Response(JSON.stringify({ response: JSON.stringify({ clock_visible: false, scene_description: frame, scenarios: scenes.map(item) }) }));
  });
}
const IMG = 'data:image/jpeg;base64,dGVzdA==';

test('planner: per-scene person (behind view only where chosen), object change where the gate allows, skip otherwise', async (t) => {
  mockPlanner(t, FRAME, ['The person walks to the desk.', 'The pipes remain exactly as in the input.', 'The person sits down.']);
  const decisions = [
    decision({ sceneKey: 'gen_a', personDrawn: true, roll: 0.1 }),
    decision({ sceneKey: 'gen_b', personDrawn: false, objectAllowed: true }),
    decision({ sceneKey: 'gen_c', personDrawn: false, objectAllowed: false, objectBlockedReason: 'no_recent_activity' }),
  ];
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, trace, allowPerson: true, emptyRoomScenes: decisions,
    detector: { person: false, count: 0, elapsedMs: 0 }, sceneDistances: [30, 30, -30] });
  assert.match(out[0].prediction_prompt, /^The person\b/);
  assert.equal(out[0].skipped, undefined);
  assert.doesNotMatch(out[1].prediction_prompt, /person|remain/i);
  assert.match(out[1].prediction_prompt, /chair|bin/);
  assert.equal(out[2].skipped, undefined);
  assert.match(out[2].prediction_prompt, /room stays empty/i);
  assert.deepEqual(trace.guard.emptyRoom.map((d: any) => [d.sceneKey, d.personDrawn, d.skipped ?? null, d.skipReason ?? null]), [['gen_a', true, null, null], ['gen_b', false, false, null], ['gen_c', false, false, null]]);
});

// 2026-11-06 (HANDOVER §8-1): at most ONE empty scene stays unchanged (NOW photo); the others show different small changes.
const assertDistinctEmpty = (out: Array<{ prediction_prompt: string; skipped?: unknown }>) => {
  assert.deepEqual(out.map((s) => s.skipped), [undefined, undefined, undefined]);
  assert.ok(out.filter((s) => isStaysText(s.prediction_prompt)).length <= 1, out.map((s) => s.prediction_prompt).join(' / '));
  out.forEach((s, i) => out.slice(0, i).forEach((u) => assert.ok(!samePlan(u.prediction_prompt, s.prediction_prompt), `${u.prediction_prompt} == ${s.prediction_prompt}`)));
  assert.ok(out.every((s) => !/\bperson\b/i.test(s.prediction_prompt)));
};
test('planner: no recent person and no recent activity -> every empty scene generates, one may stay, the others differ', async (t) => {
  mockPlanner(t, FRAME, ['The chair turns slightly.', 'The pipes remain exactly as in the input.', 'The bin shifts.']);
  const decisions = decideEmptyRoomScenes({ ...base, captureId: 'cap-x', emptyRoomPersonChance: 1, recentPerson: false, activityMinutesAgo: null });
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, allowPerson: false, emptyRoomScenes: decisions, detector: { person: false, count: 0, elapsedMs: 0 } });
  assertDistinctEmpty(out);
  // The planner's own changes are used first; scene B (planner said "remain") is the one unchanged scene.
  assert.match(out[0].prediction_prompt, /chair turns/);
  assert.ok(isStaysText(out[1].prediction_prompt));
  assert.match(out[2].prediction_prompt, /bin shifts/);
});

test('planner: Presence 0 on every scene -> all empty scenes may stay unchanged (NOW photo)', async (t) => {
  mockPlanner(t, FRAME, ['No change.', 'No change.', 'No change.']);
  const decisions = decideEmptyRoomScenes({ ...base, captureId: 'cap-y', emptyRoomPersonChance: 0, recentPerson: false, activityMinutesAgo: null, scenePresence: { gen_a: 0, gen_b: 0, gen_c: 0 } });
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, allowPerson: false, emptyRoomScenes: decisions, detector: { person: false, count: 0, elapsedMs: 0 } });
  assert.ok(out.every((s) => isStaysText(s.prediction_prompt)));
});

test('planner: three identical "stays" plans, re-plan returns nothing -> pool variants, all distinct', async (t) => {
  mockPlanner(t, 'An empty office with a desk chair, a door, a paper bag on the desk and a cardboard box.', ['No change.', 'No change.', 'No change.']);
  const decisions = decideEmptyRoomScenes({ ...base, captureId: 'cap-z', emptyRoomPersonChance: 0.5, recentPerson: false, activityMinutesAgo: null });
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, trace, allowPerson: false, emptyRoomScenes: decisions, detector: { person: false, count: 0, elapsedMs: 0 }, sceneDistances: [30, 30, -30] });
  assertDistinctEmpty(out);
  assert.equal(out.filter((s) => isStaysText(s.prediction_prompt)).length, 1);
  assert.equal(trace.emptyDistinct.changed.length, 2); // the guard's own templates or the pool
  const past = out[2];
  if (!isStaysText(past.prediction_prompt)) assert.match(past.prediction_prompt, /earlier|still/);
});

test('planner: an occupied frame ignores the empty-room decisions (nothing skipped)', async (t) => {
  mockPlanner(t, 'A man in a black shirt sits at a desk.', ['The man looks left.', 'The man types.', 'The man leans back.']);
  const decisions = decideEmptyRoomScenes({ ...base, captureId: 'cap-y', emptyRoomPersonChance: 0, recentPerson: false, activityMinutesAgo: null });
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, trace, emptyRoomScenes: decisions, detector: { person: true, count: 1, elapsedMs: 0 },
    people: [{ position: 'center', pose: 'sitting', clothes: 'black shirt', facing: 'toward' }] as any });
  assert.ok(out.every((s) => !s.skipped));
  assert.equal(trace.guard.emptyRoom, undefined);
});

test('skip plan: only generated scenes are published; expectedImageCount = generated count', () => {
  const plan = sceneSkipPlan([{}, { skipped: 'chance' }, {}]);
  assert.deepEqual(plan.generated, ['gen_a', 'gen_c']);
  assert.deepEqual(plan.skippedScenes, [{ sceneKey: 'gen_b', reason: 'chance' }]);
  assert.deepEqual(sceneSkipPlan([{ skipped: 'no_recent_activity' }, { skipped: 'no_movable_object' }, { skipped: 'chance' }]).generated, []);
  assert.deepEqual(sceneSkipPlan([{}, {}, {}]).skippedScenes, []);
});

import { activityMinutesFromRecent, resolveRecentPersonScene } from './emptyRoomDecision';
import { recentPersonPhrase } from './peopleDescribe';

test('activity source = recent person: minutes since its occupied frame (number), null only without a recent person', () => {
  const now = Date.parse('2026-10-19T06:22:04Z');
  assert.equal(activityMinutesFromRecent({ entry: { time: '2026-10-19T06:17:04Z' }, minutesAgo: 5 }, now), 5);
  assert.equal(activityMinutesFromRecent({ entry: { time: 'bad' }, minutesAgo: 4 }, now), 4);
  assert.equal(activityMinutesFromRecent(null, now), null);
});

test('resolveRecentPersonScene: objectAllowed=false drops the planner object change (person-only motion)', () => {
  const kept = 'The person stands quietly with their back to the camera, while the bin is slightly shifted to the right.';
  assert.equal(resolveRecentPersonScene({ decision: decision({ personDrawn: true, objectAllowed: false, objectBlockedReason: 'no_recent_activity' }), kept, personOnly: 'The person stands.' }), 'The person stands.');
  assert.equal(resolveRecentPersonScene({ decision: decision({ personDrawn: true }), kept, personOnly: 'The person stands.' }), kept);
});

// Offline reconstruction of the 2026-10-19 06:22:04Z archive (test-TSC-001-F004-L023-1792390925035): empty frame,
// recent person 5 min ago, operator extras naming a person; planner output copied from the archived rawResponse.
const ARCHIVE_0622 = {
  captureId: 'test-TSC-001-F004-L023-1792390925035',
  frame: 'An empty workshop with overhead fluorescent lights, metal ductwork, and translucent curtains dividing spaces. A large green and clear plastic storage bin is in the foreground.',
  scenes: [
    'The green and clear plastic storage bin is slightly shifted to the right, its lid tilted upward slightly.',
    'The storage bin is now fully open, with its lid lifted to the side, revealing the empty interior.',
    'The storage bin remains closed, with no visible movement, and the lid is flat and closed.',
  ],
  extras: { gen_a: '画面左の人物が、椅子に座ったまま机を見る。', gen_b: '画面左の人物が、片手を軽く上げる。', gen_c: '画面左の人物が、机に片手を置く。' },
};
const now0622 = Date.parse('2026-10-19T06:22:04.314Z');
const recent0622 = { entry: { time: new Date(now0622 - 5 * 60_000).toISOString() }, minutesAgo: 5 };

test('06:22 reconstructed: objectAllowed=false -> person-only motion in operator-mention scenes, no bin change; activityMinutesAgo is a number', async (t) => {
  mockPlanner(t, ARCHIVE_0622.frame, ARCHIVE_0622.scenes);
  const activity = activityMinutesFromRecent(recent0622, now0622);
  assert.equal(typeof activity, 'number');
  const decisions = decideEmptyRoomScenes({ ...base, captureId: ARCHIVE_0622.captureId, emptyRoomPersonChance: 0.3, recentPerson: true, extras: ARCHIVE_0622.extras, activityMinutesAgo: activity });
  assert.deepEqual(decisions.map((d) => [d.personDrawn, d.reason, d.objectAllowed, d.objectBlockedReason, d.activityMinutesAgo]), [0, 1, 2].map(() => [true, 'operator_mention', false, 'no_recent_activity', 5]));
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, allowPerson: true, emptyRoomScenes: decisions, sceneExtras: ARCHIVE_0622.extras,
    detector: { person: false, count: 0, elapsedMs: 0 }, people: [], sceneDistances: [15, 30, -30] });
  // 2026-11-06: one back-view family action per scene, different between scenes (not the canned recentPersonPhrase).
  assert.equal(new Set(out.map((s) => s.prediction_prompt)).size, 3);
  out.forEach((s) => {
    assert.match(s.prediction_prompt, /^The person .+, with their back to the camera\.$/);
    assert.doesNotMatch(`${s.prediction_prompt} ${s.scenario_description}`, /bin|lid|収納|蓋/i);
    assert.equal(s.skipped, undefined);
  });
});

test('06:22 reconstructed without the operator mention: roll-only person (rolls >= 0.3) + objectAllowed=false -> every scene generates, at most one unchanged', async (t) => {
  mockPlanner(t, ARCHIVE_0622.frame, ARCHIVE_0622.scenes);
  const decisions = decideEmptyRoomScenes({ ...base, captureId: ARCHIVE_0622.captureId, emptyRoomPersonChance: 0.3, recentPerson: true, activityMinutesAgo: activityMinutesFromRecent(recent0622, now0622) });
  assert.ok(decisions.every((d) => !d.personDrawn && !d.objectAllowed));
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, allowPerson: true, emptyRoomScenes: decisions,
    detector: { person: false, count: 0, elapsedMs: 0 }, people: [], sceneDistances: [15, 30, -30] });
  assertDistinctEmpty(out);
});

// 2026-11-06 (HANDOVER §8-1): mechanical distinctness of empty scenes.
import { allPresenceZero as apz, emptyRoomVariant, emptyScenesNeedingChange, isUnusableRoomChange, normalizePlan } from './emptyRoomDecision';

test('samePlan / normalizePlan: case, punctuation and articles do not make plans different', () => {
  assert.equal(normalizePlan('The chair is turned, slightly!'), 'chair turned');
  assert.ok(samePlan('The chair is turned a few degrees to the right.', 'the chair turned a few degrees to the right'));
  assert.ok(!samePlan('The chair is turned a few degrees to the right.', 'The door stands slightly ajar.'));
  assert.ok(isStaysText(EMPTY_ROOM_STAYS) && isStaysText('No change.') && isStaysText('') && !isStaysText('The bag has slumped to one side.'));
  assert.ok(isStaysText('The curtain is still fully drawn, with no visible movement from the previous moment.'));
  assert.ok(isUnusableRoomChange('indicating a small electronic device is powered on') && isUnusableRoomChange('The monitor shows a dark screen.') && !isUnusableRoomChange('The door stands ajar.'));
});

test('emptyScenesNeedingChange: at most one unchanged scene (planner-declared first, else lowest objectRoll); duplicates change', () => {
  const S = EMPTY_ROOM_STAYS;
  assert.deepEqual(emptyScenesNeedingChange({ texts: [S, S, S], candidates: [0, 1, 2], decisions: [{ emptyRoomPersonChance: 0.3, objectRoll: 0.9 }, { emptyRoomPersonChance: 0.3, objectRoll: 0.1 }, { emptyRoomPersonChance: 0.3, objectRoll: 0.5 }] }), { change: [0, 2], keepStays: 1 });
  assert.deepEqual(emptyScenesNeedingChange({ texts: [S, S, S], candidates: [0, 1, 2], plannerNoChange: new Set([2]) }), { change: [0, 1], keepStays: 2 });
  assert.deepEqual(emptyScenesNeedingChange({ texts: ['The door stands ajar.', 'THE DOOR stands ajar!', 'The bag moved.'], candidates: [0, 1, 2] }), { change: [1], keepStays: null });
  // person scene 0 is not a candidate but still counts for duplicates
  assert.deepEqual(emptyScenesNeedingChange({ texts: ['The box shifts.', 'The box shifts.', S], candidates: [1, 2] }), { change: [1], keepStays: 2 });
  assert.deepEqual(emptyScenesNeedingChange({ texts: [S, S, S], candidates: [0, 1, 2], allStaysAllowed: true }), { change: [], keepStays: null });
  assert.ok(apz([{ emptyRoomPersonChance: 0 }, { emptyRoomPersonChance: 0 }, { emptyRoomPersonChance: 0 }], 3));
  assert.ok(!apz([{ emptyRoomPersonChance: 0 }, { emptyRoomPersonChance: 0.4 }, { emptyRoomPersonChance: 0 }], 3));
});

test('emptyRoomVariant: only objects named in the scene, different per scene, past = earlier state, foreground object never moves', () => {
  const scene = 'A dark office with a desk chair, a door, a paper bag on the desk and a cardboard box.';
  const a = emptyRoomVariant(scene, 30, 0, [])!;
  const b = emptyRoomVariant(scene, 30, 1, [a])!;
  const c = emptyRoomVariant(scene, -30, 2, [a, b])!;
  assert.ok(a && b && c);
  assert.ok(!samePlan(a, b) && !samePlan(a, c) && !samePlan(b, c));
  assert.doesNotMatch(c, /:/); // past form: plain earlier state, no colon tail (QA 16:04:00)
  for (const t of [a, b, c]) assert.doesNotMatch(t, /\b(?:curtain|blind|laptop|cable|person|light|shadow)\b/i);
  assert.equal(emptyRoomVariant('Bare white walls.', 30, 0, []), null);
  assert.equal(emptyRoomVariant('An office with a chair in the foreground.', 30, 0, [], 'the backrest of a chair'), null);
});


// Live capture 2026-11-06_15-28-25 (camera-1793946505257): empty NOW, recent person, Presence A 0.73 / B 0.28 / C 0.39. The planner's scene
// named a person (removed -> "An empty room."), A became a canned phrase and B = C = "The room stays empty ...".
test('live 15:28:25: empty NOW + recent person + Presence 0.73/0.28/0.39 -> three distinct texts, at most one unchanged, A from the family pool', async (t) => {
  const raw = 'A cluttered office desk with two monitors, a keyboard, and various objects; a person in a white shirt is visible in the background, seated and facing side.';
  mockPlanner(t, raw, [
    'The person in the white shirt has shifted their head slightly to the right, looking at the monitors, while their hands remain on the desk.',
    'The person in the white shirt leans back in the chair.',
    'The person in the white shirt was typing on the keyboard.',
  ]);
  const decisions = decideEmptyRoomScenes({ ...base, captureId: 'camera-1793946505257', emptyRoomPersonChance: 0.73, recentPerson: true, activityMinutesAgo: 6,
    scenePresence: { gen_a: 0.734177, gen_b: 0.28, gen_c: 0.39 } }).map((d, i) => ({ ...d, personDrawn: i === 0 }));
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: IMG, prompt: 'p', scenarioCount: 3, trace, allowPerson: true, emptyRoomScenes: decisions,
    detector: { person: false, count: 0, elapsedMs: 0, raw: '{"people": [], "belongings": [{"name": "white paper bag", "on": "desk"}, {"name": "green cable", "on": "floor"}]}' },
    people: [], sceneDistances: [30, 30, -30] });
  assert.deepEqual(out.map((s) => s.skipped), [undefined, undefined, undefined]);
  assert.match(out[0].prediction_prompt, /^The person .+with their back to the camera/);
  assert.doesNotMatch(out[0].prediction_prompt, /stands quietly|sits quietly|walks slowly|stretches both arms forward over the desk and rolls the shoulders|takes a visible object/);
  const texts = out.map((s) => s.prediction_prompt);
  texts.forEach((x, i) => texts.slice(0, i).forEach((u) => assert.ok(!samePlan(u, x), `${u} == ${x}`)));
  assert.ok(texts.filter((x) => isStaysText(x)).length <= 1, texts.join(' / '));
  assert.ok(texts.slice(1).every((x) => !/\bperson\b/i.test(x)));
});
