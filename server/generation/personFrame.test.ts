import test from 'node:test';
import assert from 'node:assert/strict';
import {personFrameShift} from './personFrame';

test('a person that grows, shrinks or moves far from where they are in NOW is flagged', () => {
  const d={width:1280,height:720};
  const far=[200,500,230,560];           // tiny far person
  assert.equal(personFrameShift(far,d,[205,505,238,566],d),null);
  assert.match(personFrameShift(far,d,[600,100,900,700],d)!,/taller/);
  assert.match(personFrameShift([500,100,700,600],d,[520,300,560,340],d)!,/only/);
  assert.match(personFrameShift([100,100,300,600],d,[900,100,1100,600],d)!,/sideways/);
  assert.equal(personFrameShift([100,100,200,300],{width:640,height:360},[110,110,210,305],{width:640,height:360}),null);
  assert.equal(personFrameShift([],d,[1,2,3,4],d),null);
});

// Boxes measured on the 2026-11-06 archive (light-detector.py persons, YuNet face boxes as frame fractions; 1280x720).
test('person_resized: QA pull-backs (background unchanged, person redrawn smaller) are rejected on short spans', async () => {
  const {personResize,PERSON_RESIZED_FIX}=await import('./personFrame');
  const d={width:1280,height:720};
  // 15-37-50 (back view, no faces, body cut by the bottom edge): only the shrinking width shows it.
  const now3750=[44.6,143.1,720.1,708.1];
  for(const out of [[147.5,141.1,704.1,719.2],[109.9,166,679.7,718]]){
    const r=personResize(now3750,d,out,d,30,{source:[],output:[]});
    assert.equal(r?.defect,'person_resized');assert.match(r!.why,/body width/);
  }
  // 15-40-21 A/B: body boxes alike (cut by the bottom edge), faces 0.74x / 0.80x of NOW.
  const now4021=[36.5,149.3,720.9,712.8],nowFace4021=[{x:.2148,y:.3025,width:.1831,height:.4367}];
  const a4021=personResize(now4021,d,[76.9,141.5,712.7,719.4],d,30,{source:nowFace4021,output:[{x:.2577,y:.2602,width:.1336,height:.3244}]});
  assert.equal(a4021?.defect,'person_resized');assert.match(a4021!.why,/face height is 0\.74x/);
  assert.equal(personResize(now4021,d,[49.9,144.4,678.2,716.9],d,30,{source:nowFace4021,output:[{x:.2327,y:.2872,width:.1419,height:.3516}]})?.defect,'person_resized');
  // Without face evidence the box alone cannot see 15-40-21 (documented limit).
  assert.equal(personResize(now4021,d,[76.9,141.5,712.7,719.4],d,30),null);
  // 15-36-23 A: the body box is unchanged (accepted on the box); NOTE its face is 0.74x of NOW (visibly pulled back too).
  const now3623=[67.3,231.8,741.9,715.7];
  assert.equal(personResize(now3623,d,[9,219.9,687.9,718.9],d,30),null);
  assert.equal(personResize(now3623,d,[9,219.9,687.9,718.9],d,30,{source:[{x:.2098,y:.3902,width:.1893,height:.4629}],output:[{x:.2498,y:.3542,width:.1404,height:.3408}]})?.defect,'person_resized');
  // An unchanged frame (15-36-23 B = NOW) passes; arms extended (wider box) is not a resize.
  assert.equal(personResize(now3623,d,now3623,d,30,{source:[{x:.2098,y:.3902,width:.1893,height:.4629}],output:[{x:.2098,y:.3902,width:.1893,height:.4629}]}),null);
  assert.equal(personResize(now4021,d,[6.6,149.2,1218.5,712.6],d,30,{source:nowFace4021,output:[{x:.287,y:.2806,width:.1508,height:.3799}]})?.defect,'person_resized');// 15-40-21 C: face 0.87x; limit deliberately tightened to 0.9-1.1 (2026-11-06 16:06), so now rejected (was accepted)
  // Long spans keep the old loose rule (person_moved, 0.55-1.6): the same pull-back passes after 10 minutes.
  assert.equal(personResize(now4021,d,[76.9,141.5,712.7,719.4],d,600,{source:nowFace4021,output:[{x:.2577,y:.2602,width:.1336,height:.3244}]}),null);
  assert.equal(personResize([500,100,700,600],d,[520,300,560,340],d,600)?.defect,'person_moved');
  assert.match(PERSON_RESIZED_FIX,/do not pull back/);
});
