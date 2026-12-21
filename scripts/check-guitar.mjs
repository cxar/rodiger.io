import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
const file=readFileSync(new URL('../pages/guitar/index.html',import.meta.url),'utf8');
assert(!file.includes('[truncated]'));
const scripts=[...file.matchAll(/<script id="(\w+)">([\s\S]*?)<\/script>/g)].map(m=>m[2]);
assert.equal(scripts.length,2);new Function(scripts.join('\n'));
runInNewContext(scripts[0]+`
assert.equal(groups.length*3,course.length);
assert.equal(new Set(course.map(l=>l[0])).size,course.length);
assert.equal(chartNames.length,Object.keys(charts).length);
for(const l of course){assert.equal(l.length,8);assert(l.every(Boolean));assert(charts[l[1]])}
for(const [len,time] of Object.entries(times))assert.equal(time.reduce((x,y)=>x+y),Number(len));
for(const pat of Object.values(patterns))assert(/^[.xXo~]{16}$/.test(pat));
const stringsMidi=[40,45,50,55,59,64];
let count=0,sets=0,exercises=0;
for(const root of notes)for(const q of Object.keys(types)){
 const tok=root+q,c=chord(tok),choices=shapes(tok);sets++;
 assert(choices.length>=3,tok);assert(choices.some(f=>midi(f).length===c.used.length),tok);
 for(const d of c.all)assert.equal(pc(c.name(d)),mod(c.r+degrees[d]));
 for(const f of choices){
  count++;assert.equal(f.length,6);assert(f.every(x=>Number.isInteger(x)&&x>=-1&&x<=17));
  const positive=f.filter(x=>x>0);assert(Math.max(...positive)-Math.min(...positive)<=3);
  const sounded=f.flatMap((x,i)=>x<0?[]:[x+stringsMidi[i]]);
  assert(sounded.every((n,i)=>!i||sounded[i-1]<n));
  let expected=c.used;if(sounded.length===3&&expected.length===4){assert(c.all.length===4&&c.all.includes('5'));expected=c.all.filter(d=>d!=='5')}
  assert.equal(sounded.map(x=>mod(x)).sort().join(),expected.map(d=>mod(c.r+degrees[d])).sort().join(),tok+' '+f);
 }
 const s={bars:[tok,'Cmaj7']};
 for(const d of c.all)for(const route of approaches)for(const when of placements){
  const a=landing(s,0,d,route,when),finish=a.at(-1);exercises++;
  assert.equal(mod(finish.n-c.r),degrees[d]);assert.equal(finish.step,placements.indexOf(when)*2);
  for(const x of a){assert(x.step>=0&&x.step<32);assert(x.f>=0&&x.f<=17);assert.equal(x.f+stringsMidi[x.s],x.n)}
 }
}
for(const k of Object.keys(charts)){
 const s=preset(k);assert(s.pattern&&s.bars.length<=16);
 s.bars.forEach((t,i)=>{assert(shapes(t).some(x=>tab(x)===tab(s.grips[i])),k+' '+t);
  for(const goal of ['Root','Third','Seventh']){const a=line(s,i,goal);assert(chord(t).degree(a[0].n));assert.equal(a.at(-1).n+1,line(s,(i+1)%s.bars.length,goal)[0].n);
   assert(a.every(p=>p.n===stringsMidi[p.s]+p.f))}
 });
 for(const feel of [0,1,2]){s.feel=feel;const sec=Array.from({length:16},(_,i)=>stepDuration(i,s)).reduce((a,b)=>a+b);assert(Math.abs(sec-240/s.bpm)<1e-9)}
}
assert.equal(chord('F#m7b5').all.map(chord('F#m7b5').name).join(),'F#,A,C,E');
assert.equal(chord('Db7').name('b7'),'Cb');assert.equal(chord('G13').name('13'),'E');
assert.equal(preset('risk').grips.map(tab).join(),'× × 8 8 8 8,× × 7 8 8 8');
assert.equal(landing(preset('risk'),1,'3','Below','On 1').map(x=>[x.s,x.f,x.step].join(':')).join(),'4:8:12,4:9:14,4:10:16');
const a=new DataView(wavData([-1,.5,1],48000));assert.equal(a.byteLength,50);assert.equal(a.getUint32(24,true),48000);assert.equal(a.getUint32(40,true),6);assert.equal(a.getInt16(44,true),-32768);assert.equal(a.getInt16(48,true),32767);
console.log({studies:course.length,sets:groups.length,charts:chartNames.length,chords:sets,grips:count,landings:exercises});
`,{assert,console});
