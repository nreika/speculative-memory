import test from 'node:test';
import assert from 'node:assert/strict';
import {describeActorAction,parseObservedAction,actorSubject} from './observedAction';
import {actionBackView} from './fidelity';
import {actionIsCheckable} from './toneEnforce';

// 2026-11-06 17:17:54: actor in front (side view), a second person in the background facing away.
const people=[{position:'center front',clothes:'grey t-shirt with cat logo',facing:'side',pose:'seated in a chair'},{position:'left background',clothes:'black t-shirt with red Chinese characters, grey beanie',facing:'away',pose:'seated at desk'}] as any;
const IMG='data:image/png;base64,AAAA';

test('the planned-action check follows the actor, and "turns back" is a checkable body action', () => {
 const plan='The person in the grey t-shirt with cat logo turns back.';
 assert.equal(actionIsCheckable(plan,false),true);
 assert.equal(actionIsCheckable('The person turns around to face the camera.',false),true);
 assert.equal(actionIsCheckable('The person looks to the left.',false),false);// head only: unchanged
 assert.equal(actionBackView(plan,people,false),false);// the background person faces away, the actor does not
 assert.equal(actionBackView('The person in the black t-shirt with red Chinese characters stretches.',people,false),true);
 assert.equal(actionBackView('Both people stand up.',people,false),true);// actor unknown: anybody facing away
 assert.equal(actionBackView(plan,people,true),true);// recent person drawn from behind
});

test('parseObservedAction: one sentence about a person; malformed or off-topic answers are null', () => {
 assert.equal(parseObservedAction(JSON.stringify({sentence:'The person in the grey t-shirt sits facing forward, holding a white tube in both hands'})),'The person in the grey t-shirt sits facing forward, holding a white tube in both hands.');
 assert.equal(parseObservedAction(JSON.stringify({sentence:'A woman sits.'})),null);
 assert.equal(parseObservedAction(JSON.stringify({sentence:'The photo shows a person sitting at a desk.'})),null);
 assert.equal(parseObservedAction(JSON.stringify({sentence:'Two monitors stand on the desk behind the chair.'})),null);
 assert.equal(parseObservedAction('not json'),null);
 assert.equal(actorSubject({clothes:'a grey t-shirt'}),'The person in the grey t-shirt');
 assert.equal(actorSubject(undefined),'The person');
});

test('describeActorAction: asks about the actor only; failures are null', async () => {
 let seen='';
 const llm=async(prompt:string,b64:string)=>{seen=prompt;assert.equal(b64,'AAAA');return JSON.stringify({sentence:'The person in the grey t-shirt with cat logo sits facing forward, holding a white tube in both hands.'});};
 assert.match(await describeActorAction(IMG,people[0],{llm}) ?? '',/^The person in the grey t-shirt with cat logo sits facing forward/);
 assert.match(seen,/the person in the grey t-shirt with cat logo \(center front\)/);assert.match(seen,/no other people/);
 assert.equal(await describeActorAction(IMG,people[0],{llm:async()=>{throw new Error('down');}}),null);
 assert.equal(await describeActorAction('not a data url',people[0],{llm}),null);
});
