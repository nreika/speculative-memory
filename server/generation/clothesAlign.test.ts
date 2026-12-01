import test from 'node:test';import assert from 'node:assert/strict';
import {alignClothes,withoutClothes} from './toneEnforce';
test('plans name only the clothes seen in this photo (an earlier visitor\'s maroon sweater must not re-dress the person)',()=>{
 const one=['dark blue ribbed sweater'],two=['black t-shirt','pink cardigan'];
 assert.equal(alignClothes('The person in the maroon sweater reaches to the side and pulls the black keyboard away.',one),'The person in the dark blue ribbed sweater reaches to the side and pulls the black keyboard away.');
 assert.equal(alignClothes('The person in the dark blue ribbed sweater stands up from the chair.',one),'The person in the dark blue ribbed sweater stands up from the chair.');
 assert.equal(alignClothes('A woman wearing a dark green turtleneck bends down.',one),'A woman wearing the dark blue ribbed sweater bends down.');
 assert.equal(alignClothes('The person in the maroon sweater waves.',two),'The person waves.');
 assert.equal(alignClothes('The person in the pink cardigan waves.',two),'The person in the pink cardigan waves.');
 assert.equal(alignClothes('The person lifts the cup.',one),'The person lifts the cup.');
 assert.equal(alignClothes('The person in the maroon sweater waves.',[]),'The person in the maroon sweater waves.');
 assert.equal(withoutClothes('The person in the maroon sweater lifts the clear plastic cup.'),'The person lifts the clear plastic cup.');
});
