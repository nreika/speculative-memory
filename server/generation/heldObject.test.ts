import test from 'node:test';
import assert from 'node:assert/strict';
import { heldObjectMismatch, heldObjectCorrection, heldObjectReason, observedHeldSentence, parseHeldObjectActions, withHeldObject } from './heldObject';
import { generateUniquePeople, targetedCorrection, type PeopleIntegrity } from './peopleIntegrity';

const hand = (contact: string, visibility = 'visible') => ({ visibility, height: 'below_shoulder', contact, palm: 'not_open' });
// The archived 2026-11-06_15-15-33 scene A observation (cup still at the mouth).
const holdingCup = [{ leftHand: hand('unclear', 'not_visible'), rightHand: hand('held_object'), handPositions: ['Right hand holding a cup with a straw near her mouth'] }];
const emptyHands = [{ leftHand: hand('surface_contact'), rightHand: hand('surface_contact'), handPositions: ['Left hand resting on the desk next to the cup', 'Right hand on the keyboard'] }];
const PUT_DOWN = 'The woman places the cup back on the desk and reaches for the black keyboard with her right hand.';
const PICK_UP = 'The woman picks up the cup from the desk and leans back in her chair.';

test('put-down mismatch: the cup is still held after "places the cup back on the desk"', () => {
  const m = heldObjectMismatch(PUT_DOWN, holdingCup);
  assert.ok(m);
  assert.equal(m.change, 'release');
  assert.equal(m.object, 'cup');
  assert.equal(heldObjectCorrection(heldObjectReason(m)), 'The cup is on the desk, not in the hand.');
  // the right hand still holds the cup, so "reaches ... with her right hand" is dropped from the observed caption
  assert.equal(observedHeldSentence(m), 'The woman is still holding the cup near the mouth.');
});

test('pick-up mismatch: no hand holds the cup after "picks up the cup"', () => {
  const m = heldObjectMismatch(PICK_UP, emptyHands);
  assert.ok(m);
  assert.equal(m.change, 'pickup');
  assert.equal(heldObjectCorrection(heldObjectReason(m)), 'The cup is in the hand, not on the desk.');
  assert.equal(observedHeldSentence(m), 'The woman leaves the cup on the desk and leans back in her chair.');
});

test('match: put-down with empty hands, pick-up with the cup in hand', () => {
  assert.equal(heldObjectMismatch(PUT_DOWN, emptyHands), null);
  assert.equal(heldObjectMismatch(PICK_UP, holdingCup), null);
  assert.equal(heldObjectMismatch('The man sets down the water bottle on the table.', [{ leftHand: hand('none'), rightHand: hand('surface_contact'), handPositions: ['Right hand on the table'] }]), null);
});

test('no object verb or uncertain observation: never a mismatch', () => {
  assert.deepEqual(parseHeldObjectActions('The woman leans back and stretches both arms over her head.'), []);
  assert.deepEqual(parseHeldObjectActions('The woman places her hand on the cup.'), []);
  assert.deepEqual(parseHeldObjectActions('The woman reaches for the black keyboard and takes a sip.'), []);
  assert.equal(heldObjectMismatch('The woman leans back in her chair.', holdingCup), null);
  // a grip with no named object, or unclear hands, cannot tell whether the cup was picked up
  assert.equal(heldObjectMismatch(PICK_UP, [{ leftHand: hand('unclear'), rightHand: hand('surface_contact'), handPositions: [] }]), null);
  assert.equal(heldObjectMismatch(PICK_UP, [{ leftHand: hand('held_object'), rightHand: hand('none'), handPositions: ['Left hand gripping something'] }]), null);
  // "holding" text without a held_object contact is not trusted for a put-down
  assert.equal(heldObjectMismatch(PUT_DOWN, [{ leftHand: hand('surface_contact'), rightHand: hand('surface_contact'), handPositions: ['Right hand holding a cup'] }]), null);
});

test('parses the common release / pick-up verbs', () => {
  const objectOf = (a: string) => parseHeldObjectActions(a).map((x) => `${x.change}:${x.object}`);
  assert.deepEqual(objectOf('The man puts down his phone.'), ['release:phone']);
  assert.deepEqual(objectOf('She sets the coffee mug down on the table.'), ['release:cup']);
  assert.deepEqual(objectOf('The woman lets go of the bottle.'), ['release:bottle']);
  assert.deepEqual(objectOf('The man grabs the tablet from the desk.'), ['pickup:tablet']);
  assert.deepEqual(objectOf('The woman puts the cup down and picks up her phone.'), ['release:cup', 'pickup:phone']);
});

test('withHeldObject turns a passing verdict into held_object_mismatch only', () => {
  const pass: PeopleIntegrity = { ok: true, sourceCount: 1, outputToSource: [0], reason: 'Every original person appears once' };
  const v = withHeldObject(pass, PUT_DOWN, holdingCup);
  assert.equal(v.ok, false);
  assert.equal(v.defect, 'held_object_mismatch');
  assert.match(targetedCorrection(v as PeopleIntegrity), /The cup is on the desk, not in the hand\./);
  assert.equal(withHeldObject(pass, PUT_DOWN, emptyHands), pass);
  const failed = { ...pass, ok: false as boolean | null, defect: 'framing_drift', reason: 'framing_drift: x' };
  assert.equal(withHeldObject(failed, PUT_DOWN, holdingCup), failed);
});

test('generateUniquePeople: mismatch without operator direction publishes the first image (no retry)', async () => {
  const corrections: string[] = [];
  let rejected = 0;
  const mismatch = withHeldObject({ ok: true, sourceCount: 1, outputToSource: [0], reason: 'ok' } as PeopleIntegrity, PUT_DOWN, holdingCup);
  const result = await generateUniquePeople({
    generate: async (attempt, correction) => { corrections.push(correction); return `image-${attempt}`; },
    inspect: async () => mismatch,
    rejected: () => { rejected++; },
    maxAttempts: 2,
    onExhausted: 'skip',
  });
  assert.equal(corrections.length, 1);
  assert.equal(rejected, 0);
  assert.equal((result as any).image, 'image-0');
  assert.equal((result as any).heldObjectMismatch, true);
  assert.equal(result.verdict.ok, true);
});

test('generateUniquePeople: with operator direction, one retry with the fix line, then publishes with heldObjectMismatch', async () => {
  const corrections: string[] = [];
  const mismatch = withHeldObject({ ok: true, sourceCount: 1, outputToSource: [0], reason: 'ok' } as PeopleIntegrity, PUT_DOWN, holdingCup);
  const result = await generateUniquePeople({
    generate: async (attempt, correction) => { corrections.push(correction); return `image-${attempt}`; },
    inspect: async () => mismatch,
    rejected: () => {},
    maxAttempts: 1,
    onExhausted: 'skip',
    retryHeldObject: true,
  });
  assert.equal(corrections.length, 2);
  assert.match(corrections[1], /The cup is on the desk, not in the hand\./);
  assert.equal((result as any).image, 'image-1');
  assert.equal((result as any).heldObjectMismatch, true);
  // a retry that matches is published normally
  let n = 0;
  const fixed = await generateUniquePeople({
    generate: async (attempt) => `image-${attempt}`,
    inspect: async () => (n++ ? { ok: true, sourceCount: 1, outputToSource: [0], reason: 'ok' } : mismatch),
    rejected: () => {},
    maxAttempts: 1,
    onExhausted: 'skip',
    retryHeldObject: true,
  });
  assert.equal((fixed as any).image, 'image-1');
  assert.equal((fixed as any).heldObjectMismatch, undefined);
});
