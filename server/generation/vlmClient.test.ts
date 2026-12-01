import test from 'node:test';
import assert from 'node:assert/strict';
import { planScenariosLocal } from './vlmClient';
import {compactPeopleInstruction} from './compactPeople';

test('server extras retain support lost by the short translation before replacing a correct raw plan',async t=>{
 const bodies:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body));bodies.push(body);
  if(body.images)return Response.json({response:JSON.stringify({clock_visible:false,scene_description:'A person sits at a desk with a chair and laptop.',scenarios:[{prediction_prompt:'The person stands up, placing both hands on the edge of the desk as they rise.',scenario_description:'Standing with desk support.',label:'A'}]})});
  if(body.prompt.startsWith('Translate the COMPLETE'))return Response.json({response:JSON.stringify({action:'stands up from the desk'})});
  return Response.json({response:'{}'});
 });
 const trace:any={};const people=[{position:'center',pose:'seated in a chair',clothes:'white shirt',facing:'away',holding:'',holdingFacts:[{item:'laptop',hand:'both' as const,evidence:'surface_contact' as const}]}];
 const out=await planScenariosLocal({imageDataUrl:'data:image/jpeg;base64,dGVzdA==',prompt:'p',scenarioCount:1,maxAttempts:1,trace,people,detector:{person:true,count:1,elapsedMs:1},sceneExtras:{gen_a:'立ち上がってる / 人物が机に手をついて立ち上がろうとする。既存の人物以外は追加しない。'}});
 assert.match(out[0].prediction_prompt,/stands up from the desk/);assert.match(out[0].prediction_prompt,/Hand use: places one existing hand on the desk; exactly two hands/);assert.match(trace.guard.extras.gen_a.english,/places one existing hand on the desk/);
 assert.match(compactPeopleInstruction(people,1,out[0].prediction_prompt),/places one existing hand on the desk/);
 const translations=bodies.filter(b=>b.prompt.startsWith('Translate the COMPLETE'));assert.equal(translations.length,1);assert.equal(translations[0].options.num_predict,64);assert.match(translations[0].prompt,/currently seated in a chair/);assert.equal(translations[0].images,undefined);
 assert.equal(bodies.filter(b=>b.images).length,1,'only the existing planning image call');
});
test('source both-hand grip keeps the translated desk support action and says how the occupied hands do it',async t=>{
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body));return Response.json({response:body.images?JSON.stringify({clock_visible:false,scene_description:'A person holds a cable in both hands beside a desk.',scenarios:[{prediction_prompt:'The person stands up.',scenario_description:'Stands.',label:'A'}]}):body.prompt.startsWith('Translate the COMPLETE')?JSON.stringify({action:'stands up while placing both hands on the desk'}):'{}'});
 });
 const out=await planScenariosLocal({imageDataUrl:'data:image/jpeg;base64,dGVzdA==',prompt:'p',scenarioCount:1,maxAttempts:1,people:[{position:'center',pose:'standing',clothes:'blue sweatshirt',facing:'away',holding:'cable in both hands'}],detector:{person:true,count:1,elapsedMs:1},sceneExtras:{gen_a:'机に両手をついて立ち上がる。既存の人物以外は追加しない。'}});
 const p=out[0].prediction_prompt;
 assert.match(p,/stands up while placing both hands on the desk/);assert.doesNotMatch(p,/cannot use an occupied hand/);
 assert.match(p,/Hand use: places both existing hands on the desk; a hand that holds an object keeps holding it while resting on the desk \(or sets the object down on the desk first\); exactly two hands/);assert.match(p,/Never add an extra hand or arm/);
});

test('local image planning disables thinking so the output budget reaches scenario JSON', async (t) => {
  const requestedBodies: any[] = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    assert.match(String(input), /\/api\/generate$/);
    const body = JSON.parse(String(init?.body));
    requestedBodies.push(body);

    // Model the observed failure: thinking consumes the output limit before
    // any answer is returned. No real Ollama or image generation is called.
    if (body.think !== false) {
      return new Response(JSON.stringify({ response: '', done_reason: 'length' }));
    }
    return new Response(JSON.stringify({
      done_reason: 'stop',
      response: JSON.stringify({
        clock_visible: false,
        scene_description: 'A person is sitting at a desk.',
        scenarios: [
          { prediction_prompt: 'The person stands up.', scenario_description: 'Standing.', label: 'A' },
          { prediction_prompt: 'The person turns left.', scenario_description: 'Turning.', label: 'B' },
          { prediction_prompt: 'The person rests both hands.', scenario_description: 'Resting.', label: 'C' },
        ],
      }),
    }));
  });

  const scenarios = await planScenariosLocal({
    imageDataUrl: 'data:image/jpeg;base64,dGVzdA==',
    prompt: 'Describe three possible scenes.',
    scenarioCount: 3, maxAttempts: 3,
  });

  assert.equal(requestedBodies.length, 4, 'one planning call (no retries), one short arm check (only the scene that names hands), one translation call and one caption-setting call');
  assert.ok(requestedBodies.slice(1).every((b) => b.images === undefined), 'every other call is text-only');
  assert.equal(requestedBodies[0].think, false);
  assert.equal(requestedBodies[0].options.num_predict, 2048);
  assert.equal(requestedBodies[0].options.num_ctx, 8192);
  assert.deepEqual(requestedBodies[0].images, ['dGVzdA==']);
  assert.deepEqual(scenarios.map((scene) => scene.label), ['A', 'B', 'C']);
  assert.ok(scenarios.every((scene) => scene.scene_now === 'A person is sitting at a desk.'));
});

test('guard: retries when people are invented in an empty room, then returns clean scenarios', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (!body.images) return new Response(JSON.stringify({ response: '{}' })); // translation: fall back to English
    calls += 1;
    const bad = calls === 1;
    const item = (p: string) => ({ prediction_prompt: p, scenario_description: '30 seconds later, x.', label: 'L' });
    return new Response(JSON.stringify({
      done_reason: 'stop',
      response: JSON.stringify({
        clock_visible: false,
        scene_description: 'An empty office with chairs, shelves and a screen.',
        scenarios: bad
          ? [item('The person on the right leans back.'), item('A chair rotates.'), item('The light dims.')]
          : [item('A chair rotates.'), item('The light dims.'), item('A screen goes dark.')],
      }),
    }));
  });
  const trace: any = {};
  const out = await planScenariosLocal({
    imageDataUrl: 'data:image/jpeg;base64,dGVzdA==', prompt: 'p', scenarioCount: 3, maxAttempts: 3, trace,
  });
  assert.equal(calls, 2);
  assert.equal(out.length, 3);
  assert.equal(trace.guard.unoccupied, true);
  assert.deepEqual(trace.guard.replaced, []);
  assert.equal(trace.guard.attempts, 2);
});

function mockPlan(t: any, sceneFor: (call: number) => string, promptFor: (call: number) => string) {
  let calls = 0;
  const prompts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_i: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (!body.images) return new Response(JSON.stringify({ response: '{}' }));
    calls += 1;
    prompts.push(body.prompt);
    const item = (p: string) => ({ prediction_prompt: p, scenario_description: '30 seconds later, x.', label: 'L' });
    return new Response(JSON.stringify({ response: JSON.stringify({
      clock_visible: false, scene_description: sceneFor(calls),
      scenarios: [item(promptFor(calls) + ' It happens quickly near the left monitor.'), item('A cable on the floor shifts slightly under the table.'), item('Overhead lamps brighten a little, reflecting on the shelf boxes.')],
    }) }));
  });
  return { calls: () => calls, prompts };
}

test('occupancy: detector true + no person in text -> one retry with the detector note, then occupied', async (t) => {
  const m = mockPlan(t, (c) => (c === 1 ? 'An office with chairs.' : 'A woman sits at the left desk with a monitor, a cable, a table, lamps, a shelf and boxes.'), () => 'The woman turns her head.');
  const trace: any = {};
  await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,dGVzdA==', prompt: 'p', scenarioCount: 3, maxAttempts: 3, trace, detector: { person: true, count: 1, elapsedMs: 900 } });
  assert.equal(m.calls(), 2);
  assert.match(m.prompts[1], /A person detector found at least one person/);
  assert.equal(trace.guard.unoccupied, false);
  assert.equal(trace.guard.occupancySource, 'both');
  assert.equal(trace.guard.detector.count, 1);
});

test('occupancy: detector true but the text never names a person -> still occupied, no empty-room scenario replacement', async (t) => {
  mockPlan(t, () => 'An office with chairs, a monitor, a cable, a table, lamps, a shelf and boxes.', () => 'The woman turns her head.');
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,dGVzdA==', prompt: 'p', scenarioCount: 3, maxAttempts: 3, trace, detector: { person: true, elapsedMs: 5 } });
  assert.equal(trace.guard.unoccupied, false);
  assert.equal(trace.guard.occupancySource, 'detector');
  assert.deepEqual(trace.guard.replaced, []);
  assert.match(out[0].prediction_prompt, /woman/);
});

test('occupancy: detector null + no person in text -> unoccupied (text only)', async (t) => {
  mockPlan(t, () => 'An empty office with chairs.', () => 'The light dims.');
  const trace: any = {};
  await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,dGVzdA==', prompt: 'p', scenarioCount: 3, maxAttempts: 3, trace, detector: { person: null, elapsedMs: 5 } });
  assert.equal(trace.guard.unoccupied, true);
  assert.equal(trace.guard.occupancySource, 'none');
});

test('occupancy: detector false (people 0) and the text names a person -> the detector wins: unoccupied, person scenes replaced, text cleaned', async (t) => {
  mockPlan(t, () => 'An office with desks and a monitor. Two people stand near a desk.', () => 'The man stands.');
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,dGVzdA==', prompt: 'p', scenarioCount: 3, trace, maxAttempts: 1, detector: { person: false, count: 0, elapsedMs: 5 }, sceneDistances: [30, 30, 150] });
  assert.equal(trace.guard.unoccupied, true);
  assert.equal(trace.guard.occupancySource, 'none');        // 'text' never decides occupancy
  assert.equal(trace.guard.detectorDisagree, true);
  assert.equal(trace.guard.scene, 'An office with desks and a monitor.');
  assert.deepEqual(trace.guard.replaced, [0]);
  assert.ok(out.every((s) => !/man/.test(s.prediction_prompt)));
});

test('occupancy: detector false + a past detector hit (allowPerson) -> recent-person path, still unoccupied for the frame', async (t) => {
  mockPlan(t, () => 'An office with desks.', () => 'The light dims.');
  const trace: any = {};
  await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,dGVzdA==', prompt: 'p', scenarioCount: 3, trace, maxAttempts: 1, allowPerson: true, detector: { person: false, count: 0, elapsedMs: 5 }, sceneDistances: [30, 30, 150] });
  assert.equal(trace.guard.unoccupied, true);
  assert.equal(trace.guard.recentPersonAllowed, true);
});

test('screen-side actor is separate from hand laterality without another translation call',async t=>{
 const bodies:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body));bodies.push(body);
  if(body.images)return Response.json({response:JSON.stringify({clock_visible:false,scene_description:'Two people are seated at a desk.',scenarios:[{prediction_prompt:'The person in the black shirt raises one hand.',scenario_description:'Raises a hand.',label:'A'}]})});
  if(body.prompt.startsWith('Translate the COMPLETE'))return Response.json({response:JSON.stringify({action:'left hand slightly raises, right hand rests on desk'})});
  return Response.json({response:'{}'});
 });
 const trace:any={};const people=[{position:'left front',pose:'seated',clothes:'striped shirt',facing:'away',holding:''},{position:'right background',pose:'seated',clothes:'black shirt',facing:'away',holding:''}];
 const out=await planScenariosLocal({imageDataUrl:'data:image/jpeg;base64,dGVzdA==',prompt:'p',scenarioCount:1,maxAttempts:1,trace,people,detector:{person:true,count:2,elapsedMs:1},sceneExtras:{gen_a:'画面右の人物が、片手を軽く上げる。 / 反対の手は机に置く。'}});
 const prompt=out[0].prediction_prompt;
 assert.match(prompt,/on the right side of the image wearing black shirt/);assert.match(prompt,/one hand/);assert.match(prompt,/the other hand/);assert.doesNotMatch(prompt,/left.hand|right.hand|wearing striped shirt/);
 const translations=bodies.filter(b=>b.prompt.startsWith('Translate the COMPLETE'));assert.equal(translations.length,1);assert.equal(translations[0].images,undefined);assert.equal(translations[0].options.num_predict,64);
 assert.doesNotMatch(translations[0].prompt,/Instruction: "画面右/);assert.match(translations[0].prompt,/never an anatomical hand/);
});

test('caption clean-up: glossary leftovers are fixed mechanically', async () => {
  const {fixJapaneseCaption}=await import('./vlmClient');
  assert.equal(fixJapaneseCaption('30秒後、人物がカメラの背中を向いて座っている。'),'30秒後、人物が背を向けて座っている。');
  assert.equal(fixJapaneseCaption('目がゆっくりと blink し'),'目がゆっくりと まばたき し');
  assert.equal(fixJapaneseCaption('30秒後、両腕を前に伸ばす。'),'30秒後、両腕を前に伸ばす。');
});

test('caption clean-up: a dangling clause at the end is dropped', async () => {
  const {fixJapaneseCaption}=await import('./vlmClient');
  assert.equal(fixJapaneseCaption('30秒前、その人の手はケーブルを握っているが、姿勢はややリラックスしており、頭は。'),'30秒前、人物の手はケーブルを握っているが、姿勢はややリラックスしており。'); // その人 -> 人物 (2026-11-06)
  assert.equal(fixJapaneseCaption('30秒後、両腕を前に伸ばす。'),'30秒後、両腕を前に伸ばす。');
});

test('caption clean-up: Chinese connectors are replaced', async () => {
  const {fixJapaneseCaption}=await import('./vlmClient');
  assert.equal(fixJapaneseCaption('箱を取る的同时、両手で持つ。'),'箱を取ると同時に、両手で持つ。');
});

test('caption setting: the phrase goes after the time span and only once', async () => {
  const {insertCaptionSetting}=await import('./vlmClient');
  assert.equal(insertCaptionSetting('30秒後、人物は机の上のノートパソコンを開く。','カーテンの吊るされた閑散としたワークスペース'),'30秒後、カーテンの吊るされた閑散としたワークスペースで、人物は机の上のノートパソコンを開く。');
  assert.equal(insertCaptionSetting('2分30秒前、人物はカップを置いた。','薄暗い部屋'),'2分30秒前、薄暗い部屋で、人物はカップを置いた。');
  assert.equal(insertCaptionSetting('机の上のカップが動く。','薄暗い部屋'),'机の上のカップが動く。', 'no leading time span: unchanged');
  assert.equal(insertCaptionSetting('30秒後、人物は立つ。',null),'30秒後、人物は立つ。', 'no setting: unchanged');
  assert.equal(insertCaptionSetting('30秒後、薄暗い部屋で人物は立つ。','薄暗い部屋'),'30秒後、薄暗い部屋で人物は立つ。', 'place already named: unchanged');
});

test('caption setting: composed only from the closed lists, and facts beat the model', async () => {
  const {composeCaptionSetting}=await import('./vlmClient');
  assert.equal(composeCaptionSetting({place:'ワークスペース',fixture:'カーテンの吊るされた',crowd:'閑散とした',light:'',look:''},0),'カーテンの吊るされた閑散としたワークスペース');
  assert.equal(composeCaptionSetting({place:'部屋',fixture:'箱の積まれた',crowd:'閑散とした',light:'薄暗い',look:'雑然とした'},0),'箱の積まれた閑散とした薄暗い部屋', 'light wins over look; at most two atmosphere words');
  assert.equal(composeCaptionSetting({place:'オフィス',crowd:'',light:'',look:'無機質な'},0),'閑散とした無機質なオフィス', 'nobody there: the quiet crowd word comes from the head count');
  assert.equal(composeCaptionSetting({place:'謎の場所',fixture:'空飛ぶ',crowd:'静まり返った'},0),'静まり返った部屋', 'unknown place/fixture are dropped, place defaults to 部屋');
  assert.equal(composeCaptionSetting({place:'ロフト',crowd:'にぎやかな'},0),'閑散としたロフト', 'nobody there: a lively word is replaced by a quiet one');
  assert.equal(composeCaptionSetting({place:'オフィス',fixture:'机の並ぶ',crowd:'にぎやかな',light:'明るい'},1),'机の並ぶ明るいオフィス', '1-3 people: no lively word');
  assert.equal(composeCaptionSetting({place:'オフィス',crowd:'人気のない',light:'薄暗い'},2),'薄暗いオフィス', '1-3 people: never 人気のない');
  assert.equal(composeCaptionSetting({place:'ロフト',crowd:'閑散とした',light:'明るい'},5),'明るいロフト', '4+ people: quiet words are dropped');
  assert.equal(composeCaptionSetting({place:'ロフト'},3),null, 'no atmosphere word: no setting');
  assert.equal(composeCaptionSetting({place:'ロフト',crowd:'静かで穏やかな空気'},1),null, 'a word outside the list is ignored');
  assert.equal(composeCaptionSetting(undefined,0),null, 'nothing usable from the model: no setting');
  assert.equal(composeCaptionSetting('x',undefined),null);
});

test('caption setting: an empty-room clause that repeats the setting is dropped; Chinese semicolons become sentence ends', async () => {
  const {insertCaptionSetting,fixJapaneseCaption}=await import('./vlmClient');
  assert.equal(insertCaptionSetting('30秒後、部屋は空で、中にあるものが動いていない。光はわずかに変わるだけ。','閑散とした明るい部屋'),'30秒後、閑散とした明るい部屋で、中にあるものが動いていない。光はわずかに変わるだけ。');
  assert.equal(insertCaptionSetting('30秒後、部屋は空である。','閑散とした部屋'),'30秒後、閑散とした部屋で、部屋は空である。', 'nothing left after the strip: keep the sentence');
  assert.equal(fixJapaneseCaption('部屋は空で、何も動かない；光だけが変わる。'),'部屋は空で、何も動かない。光だけが変わる。');
});

test('caption setting: the fixture comes from the scene text by keyword, in priority order', async () => {
  const {fixtureFromScene}=await import('./vlmClient');
  assert.equal(fixtureFromScene('An office with exposed ceiling pipes, glass partitions, grey curtains hanging and several monitors.'),'カーテンの吊るされた');
  assert.equal(fixtureFromScene('A loft with exposed pipes and glass partitions.'),'配管のむき出しの');
  assert.equal(fixtureFromScene('Several monitors and desks in an open office.'),'モニターの並ぶ');
  assert.equal(fixtureFromScene('A person sits at a desk.'),'机の並ぶ');
  assert.equal(fixtureFromScene('A bare room.'),'', 'no keyword: no fixture');
  assert.equal(fixtureFromScene(undefined as unknown as string),'');
});

// QA 2026-11-06 round 4 (archives generations/2026-11-06/): no-op plans, invented back view, caption register, forced Tone fallback.
import { frontFacingEvidence, withoutBackView, insertCaptionSetting as ics, composeCaptionSetting as ccs, fixJapaneseCaption as fjc } from './vlmClient';
import { actionFamily as qaFamily, familyRepeats as qaRepeats, forceToneWording as qaForce, plainCaption, resetSceneActionHistory as qaReset } from './toneEnforce';

const qaMock = (t: any, scene: string, plans: string[]) => t.mock.method(globalThis, 'fetch', async (_u: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  if (body.images) return Response.json({ response: JSON.stringify({ clock_visible: false, scene_description: scene, scenarios: plans.map((p, i) => ({ prediction_prompt: p, scenario_description: '30 seconds later, x.', label: `T${i + 1}` })) }) });
  return Response.json({ response: '{}' });
});

test('15-38-50 B: "No change needed ..." is a no-op and never survives as an action', async (t) => {
  const noop = 'No change needed. the scene remains identical with all objects. room layout';
  assert.equal(qaFamily(noop), 'static');
  assert.equal(qaFamily('The man makes a small, calm adjustment to his chair, subtly shifting his weight and posture without moving his head or hands.'), 'static');
  assert.deepEqual(qaRepeats(['The person types.', noop, 'The person drinks.'], 'qa-1'), [{ index: 1, family: 'static', why: 'no_op' }]);
  qaReset();
  qaMock(t, 'A man in a black shirt sits at a desk with a keyboard and monitors.', ['The person leans the upper body forward over the desk.', noop, 'The person rubs the back of the neck with one hand, the other arm resting on the desk.']);
  const people: any[] = [{ position: 'center front', pose: 'seated in a chair', clothes: 'black shirt', facing: 'toward', holding: '' }];
  const out = await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,cWEtMQ==', prompt: 'p', scenarioCount: 3, maxAttempts: 1, people, detector: { person: true, count: 1, elapsedMs: 1 }, sceneDistances: [30, 30, -30] });
  assert.doesNotMatch(out[1].prediction_prompt, /no change|identical|unchanged/i);
  assert.match(out[1].prediction_prompt, /^The person /);
  qaReset();
});

test('15-37-50: describe said "away" but the scene shows the front -> no invented back view', async (t) => {
  const scene = 'A bald man in a white t-shirt sits at a desk, looking down with glasses hanging from his shirt collar.';
  assert.equal(frontFacingEvidence(scene), true);
  assert.equal(frontFacingEvidence('A man sits at a desk with his back to the camera.'), false);
  assert.equal(withoutBackView('The person rubs the back of the neck with one hand, the other arm resting on the desk, with their back to the camera.'), 'The person rubs the back of the neck with one hand, the other arm resting on the desk.');
  qaReset();
  qaMock(t, scene, ['The person rubs the back of the neck with one hand, the other arm resting on the desk, with their back to the camera.', 'The person types on the keyboard.', 'The person leans back in the chair and lets both arms hang down at the sides, with their back to the camera.']);
  const people: any[] = [{ position: 'left front', pose: 'seated in a chair', clothes: 'white t-shirt', facing: 'away', holding: '', worn: 'glasses' }];
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,cWEtMg==', prompt: 'p', scenarioCount: 3, maxAttempts: 1, trace, people, detector: { person: true, count: 1, elapsedMs: 1 }, sceneDistances: [30, 30, -30] });
  assert.equal(people[0].facing, 'toward');
  assert.equal(trace.facingCorrected, true);
  for (const s of out) assert.doesNotMatch(s.prediction_prompt, /back to the camera|from behind/i);
  qaReset();
});

test('captions: plain form only, one leading time span, setting phrase without a second span', () => {
  assert.equal(plainCaption('30秒後、男性は椅子に小さな落ち着いた調整を加え、頭や手を動かさず、体重と姿勢を微妙に移動させます。'), '30秒後、男性は椅子に小さな落ち着いた調整を加え、頭や手を動かさず、体重と姿勢を微妙に移動させる。');
  assert.equal(plainCaption('30秒前、男性は顎を手のひらに支えながら座っていた。30秒前、彼は肩を大きく上げて直立して座っていた。'), '30秒前、男性は顎を手のひらに支えながら座っていた。彼は肩を大きく上げて直立して座っていた。');
  assert.equal(plainCaption('30秒後、人物が書類を整理します。'), '30秒後、人物が書類を整理する。');
  assert.equal(plainCaption('30秒後、人物が片手で首の後ろをさする。'), '30秒後、人物が片手で首の後ろをさする。');
  assert.equal(ics('30秒前、男性は座っていた。30秒前、彼は直立していた。', '机の並ぶ閑散とした明るい作業場'), '30秒前、机の並ぶ閑散とした明るい作業場で、男性は座っていた。彼は直立していた。');
  assert.equal(fjc('30秒後、男性はキーボードを打っています。'), '30秒後、男性はキーボードを打っている。');
  assert.equal(ccs({ crowd: '閑散とした', light: '明るい', fixture: '机の並ぶ' }, 1), '机の並ぶ閑散とした明るい作業場');
  assert.equal(ccs({ look: '使い込まれた', crowd: '閑散とした' }, 1), '閑散とした部屋');
});

test('15-42-51 A (Tone 1): the forced fallback REPLACES the whole action with one family, keeps the actor, names the family', () => {
  const weak = 'The man leans back slightly in his chair, relaxing his posture while keeping his chin on his hand and gaze downward.';
  const f = qaForce('too_weak', weak, '30秒後、男性は椅子に少し寄りかかる。', { tone: 1, seconds: 30, index: 0, objectsText: 'chair desk' });
  assert.match(f.prediction_prompt, /^The man /);
  assert.doesNotMatch(f.prediction_prompt, /chin|gaze|clearly|posture unchanged/);
  assert.ok(f.family && f.familyJa, 'family recorded for the scene note');
  assert.notEqual(f.family, 'lean-back'); // the replaced plan's own family is avoided
  assert.match(f.scenario_description, /^30秒後、人物が/);
});

test('captions (QA 2026-11-06): 男子/女子 -> 男性/女性, その人 -> 人物, a verb without its object is detected', async () => {
  const { fixJapaneseCaption: fix, captionMissingObject } = await import('./vlmClient');
  assert.equal(fix('30秒後、男子は椅子にもたれる。'), '30秒後、男性は椅子にもたれる。');
  assert.equal(fix('30秒後、その人の右手がキーボードから離れる。'), '30秒後、人物の右手がキーボードから離れる。');
  assert.equal(captionMissingObject('30秒後、人物が机の上に置く。'), true);
  assert.equal(captionMissingObject('30秒後、人物がボトルを机の上に置く。'), false);
  assert.equal(captionMissingObject('30秒後、人物が片手で首の後ろをさする。'), false);
});

test('15-46-24 A: an action the person is ALREADY doing in NOW is rejected and replaced', async (t) => {
  const { resetSceneActionHistory: reset } = await import('./toneEnforce');
  reset();
  t.mock.method(globalThis, 'fetch', async (_u: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.images) return Response.json({ response: JSON.stringify({ clock_visible: false, scene_description: 'A woman in a blue shirt sits at a desk scratching her head.', scenarios: [
      { prediction_prompt: 'The woman scratches the back of the head with one hand.', scenario_description: '30 seconds later, x.', label: 'A' },
      { prediction_prompt: 'The woman types on the keyboard.', scenario_description: '30 seconds later, x.', label: 'B' },
      { prediction_prompt: 'The woman drinks from the bottle.', scenario_description: '30 seconds before, x.', label: 'C' }] }) });
    return Response.json({ response: '{}' });
  });
  // describe gave only "seated in a chair" (as live); the planner's scene says she is scratching her head.
  const people: any[] = [{ position: 'center', pose: 'seated in a chair', clothes: 'blue shirt', facing: 'toward', holding: '' }];
  const out = await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,cWEtNA==', prompt: 'p', scenarioCount: 3, maxAttempts: 1, people, detector: { person: true, count: 1, elapsedMs: 1 }, sceneDistances: [30, 30, -30] });
  assert.doesNotMatch(out[0].prediction_prompt, /scratch/i);
  reset();
});

test('captions: odd -garu / -geni forms (「かゆがり」) are detected for re-translation', async () => {
  const { captionOddForm } = await import('./vlmClient');
  assert.equal(captionOddForm('30秒後、人物は頭をかゆがり、机に手を置く。'), true);
  assert.equal(captionOddForm('30秒後、人物は片手で頭をかく。'), false);
});

test('15-50-06 B caption: 「目をかゆがり」 -> 「目をこすり」', async () => {
  const { fixJapaneseCaption: fix } = await import('./vlmClient');
  assert.equal(fix('30秒後、人物は目をかゆがり、あくびをする。'), '30秒後、人物は目をこすり、あくびをする。');
});

test('16:01:33 A: back-facing NOW + operator direction "face the camera with a phone" -> the direction is the action (no family / back-view replacement)', async (t) => {
  const { resetSceneActionHistory: reset } = await import('./toneEnforce');
  reset();
  t.mock.method(globalThis, 'fetch', async (_u: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.images) return Response.json({ response: JSON.stringify({ clock_visible: false, scene_description: 'A person in a blue shirt sits at a desk with their back to the camera, a phone on the desk.', scenarios: [
      { prediction_prompt: 'The person leans back in the chair and lets both arms hang down at the sides, with their back to the camera.', scenario_description: '30 seconds later, x.', label: 'A' },
      { prediction_prompt: 'The person types on the keyboard, with their back to the camera.', scenario_description: '30 seconds later, x.', label: 'B' },
      { prediction_prompt: 'The person stretches both arms out to the sides, with their back to the camera.', scenario_description: '30 seconds before, x.', label: 'C' }] }) });
    if (String(body.prompt).startsWith('Translate the COMPLETE')) return Response.json({ response: JSON.stringify({ action: 'turns toward the camera and takes a photo with the smartphone' }) });
    return Response.json({ response: '{}' });
  });
  const people: any[] = [{ position: 'center', pose: 'seated in a chair', clothes: 'blue shirt', facing: 'away', holding: '' }];
  const trace: any = {};
  const out = await planScenariosLocal({ imageDataUrl: 'data:image/jpeg;base64,cWEtNQ==', prompt: 'p', scenarioCount: 3, maxAttempts: 1, trace, people,
    detector: { person: true, count: 1, elapsedMs: 1 }, sceneDistances: [30, 30, -30], sceneExtras: { gen_a: '青い服を着た人がこちらをスマホで撮影している' } });
  assert.equal(trace.guard.extras.gen_a.source, 'server');            // server.ts directionAt(0) -> no Tone / back-view replacement
  assert.match(out[0].prediction_prompt, /camera/i);
  assert.match(out[0].prediction_prompt, /smartphone|phone/i);
  assert.doesNotMatch(out[0].prediction_prompt, /leans back|arms hang down/);
  assert.equal(out[0].scenario_description.includes('スマホ') || out[0].scenario_description.includes('撮影'), true);
  reset();
});

test('QA r5: 16-01-33 front evidence ("looking downward", no back words); 16-02-53 B no-op; 16-04-00 C caption with colon / circular 前の位置', async () => {
  const { frontFacingEvidence: ffe } = await import('./vlmClient');
  const { actionFamily: fam, badJapaneseCaption: bad } = await import('./toneEnforce');
  assert.equal(ffe('A person with short dark hair and a blue shirt sits at a desk, looking downward, in an office with multiple monitors and cluttered surfaces.'), true);
  assert.equal(ffe('A person sits at a desk with their back to the camera, looking down at the keyboard.'), false);
  assert.equal(fam("The person's posture remains still, eyes blink, left hand relaxes."), 'static');
  assert.notEqual(fam('The right hand types while the left hand remains still on the desk.'), 'static');
  assert.equal(bad('30秒前、キーボードは机の端に近づいていた：その前の位置、写真に示された位置に押し出された前の位置。'), true);
});
