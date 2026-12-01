import test from 'node:test';
import assert from 'node:assert/strict';
import {hairJa,referencePersonJa,replaceReferenceWords,hasReferenceWord,referencePersonLabel,NO_REFERENCE_LABEL} from './referencePersonText';

// The reference person of 2026-11-06 16:56 B (scene-person-reference-observations): black shirt, long brown hair.
const ref={clothes:'black shirt',hair:'long brown hair'};

test('referencePersonJa: clothes and hair from the reference observation, in Japanese', () => {
 assert.equal(hairJa('long brown hair'),'長い茶色の髪');
 assert.equal(hairJa('short dark hair'),'短い黒っぽい髪');
 assert.equal(hairJa('bald'),null);
 assert.equal(referencePersonJa(ref),'長い茶色の髪で黒いシャツを着た人');
 assert.equal(referencePersonJa({clothes:'white t-shirt'}),'白いTシャツを着た人');
 assert.equal(referencePersonJa({hair:'short black hair'}),'短い黒い髪の人');
 assert.equal(referencePersonJa({clothes:'sequined kimono'}),null);
 assert.equal(referencePersonJa(null),null);
 assert.equal(referencePersonJa({clothes:'dark grey t-shirt'}),'濃いグレーのTシャツを着た人');
 assert.equal(referencePersonJa({clothes:'light blue shirt'}),'薄い青のシャツを着た人');
 assert.equal(referencePersonJa({clothes:'dark jacket'}),'暗い色のジャケットを着た人');
});

test('replaceReferenceWords: every reference-image wording is replaced; other text untouched', () => {
 const label='長い茶色の髪で黒いシャツを着た人';
 assert.equal(replaceReferenceWords('参照画像の人に後ろからのぞき込まれる',label),`${label}に後ろからのぞき込まれる`);
 assert.equal(replaceReferenceWords('参照画像の人が右側にいる',label),`${label}が右側にいる`);
 assert.equal(replaceReferenceWords('参照画像に写っている女性と話す',label),`${label}と話す`);
 assert.equal(replaceReferenceWords('参照写真の人物が立ち上がる',label),`${label}が立ち上がる`);
 assert.equal(replaceReferenceWords('片手を振ってる。',label),'片手を振ってる。');
 assert.equal(hasReferenceWord('参照画像の人が右側にいる'),true);
 assert.equal(hasReferenceWord('参照画像の人が右側にいる'),true);// no lastIndex carry-over between calls
 assert.equal(hasReferenceWord('ワインを飲む'),false);
 assert.equal(hasReferenceWord(undefined),false);
});

test('referencePersonLabel: dictionary first, then a short translation, else a neutral label (never the reference wording)', async () => {
 let calls=0;
 const tr=async(en:string)=>{calls++;assert.match(en,/sequined kimono/);return '金色の着物を着た人';};
 assert.equal(await referencePersonLabel(ref,{translate:tr}),'長い茶色の髪で黒いシャツを着た人');
 assert.equal(calls,0);
 assert.equal(await referencePersonLabel({clothes:'sequined kimono'},{translate:tr}),'金色の着物を着た人');
 assert.equal(await referencePersonLabel({clothes:'sequined kimono'},{translate:async()=>'a person in a kimono'}),NO_REFERENCE_LABEL);
 assert.equal(await referencePersonLabel({clothes:'sequined kimono'},{translate:async()=>'参照画像の人'}),NO_REFERENCE_LABEL);
 assert.equal(await referencePersonLabel({clothes:'sequined kimono'},{translate:async()=>{throw new Error('down');}}),NO_REFERENCE_LABEL);
 assert.equal(await referencePersonLabel(undefined,{translate:tr}),NO_REFERENCE_LABEL);
});
