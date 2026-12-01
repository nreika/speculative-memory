import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveReferenceNames,referenceNameList} from './referenceNames';

const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',C='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
test('names match the saved caption without .png, case-insensitive; the newest upload with a name wins',()=>{
 const uploads=[{id:A,caption:'窓際のカップ.png'},{id:B,caption:'Tanaka.PNG'},{id:C,caption:'窓際のカップ.png'}];
 assert.deepEqual(resolveReferenceNames(uploads,['窓際のカップ','tanaka.png']),{ids:[C,B],missing:[]});
});
test('unknown names are reported, duplicates collapse to one id',()=>{
 assert.deepEqual(resolveReferenceNames([{id:A,caption:'cup.png'}],['cup','Cup','plant']),{ids:[A],missing:['plant']});
 assert.deepEqual(resolveReferenceNames([],['x']),{ids:[],missing:['x']});
});
test('the list is newest first, one row per name, the same upload the CSV lookup picks; names a CSV cannot spell are left out',()=>{
 const uploads=[{id:A,caption:'椅子.png',imageUrl:'/captures/browser-output-assets/a.png'},{id:B,caption:'x'.repeat(61)+'.jpg'},{id:C,caption:'椅子.png',imageUrl:'/captures/browser-output-assets/c.png'},{id:B,caption:'photo.jpg'}];
 assert.deepEqual(referenceNameList(uploads),[{name:'photo',id:B,imageUrl:null,versions:1},{name:'椅子',id:C,imageUrl:'/captures/browser-output-assets/c.png',versions:2}]);
 assert.deepEqual(resolveReferenceNames(uploads,['椅子']).ids,[C]);
});
test('composed and decomposed Japanese spell the same name',()=>{
 assert.deepEqual(resolveReferenceNames([{id:A,caption:'ガラス.png'}],['ガラス'.normalize('NFD')]).ids,[A]);
});
