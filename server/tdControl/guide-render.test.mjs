import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {guidePage} from './guide-render.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const cellCounts=html=>[...html.matchAll(/<table>([\s\S]*?)<\/table>/g)].map(t=>[...t[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(r=>(r[1].match(/<t[hd]>/g)||[]).length));

test('an escaped \\| stays inside its cell as a plain |',()=>{
  const html=guidePage('| a | b |\n|---|---|\n| `NOW\\|A` | x \\| y |\n',{version:'1',date:'d'});
  assert.deepEqual(cellCounts(html),[[2,2]]);
  assert.match(html,/<code>NOW\|A<\/code>/);assert.match(html,/<td>x \| y<\/td>/);
});
test('every row of every table in the real guide has as many cells as its header',()=>{
  const md=fs.readFileSync(path.join(here,'..','..','scripts','operator-scenario','SCENARIO-AUTHORING-GUIDE.md'),'utf8');
  const tables=cellCounts(guidePage(md,{version:'1',date:'d'}));
  assert.ok(tables.length>0);
  for(const rows of tables)assert.deepEqual([...new Set(rows)],[rows[0]]);
});
