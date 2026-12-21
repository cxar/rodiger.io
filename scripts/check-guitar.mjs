import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
const file=readFileSync(new URL('../pages/guitar/index.html',import.meta.url),'utf8');
assert(!file.includes('[truncated]'));
const scripts=[...file.matchAll(/<script id="(\w+)">([\s\S]*?)<\/script>/g)].map(m=>m[2]);
assert.equal(scripts.length,2);new Function(scripts.join('\n'));
runInNewContext(scripts[0]+`
assert.equal(groups.length*3,course.length);
assert.equal(guided.length,45);
assert.equal(new Set(routeIds).size,guided.length);
assert.equal(Object.keys(assignments).length,course.length);
const partial={id:'release',passed:[],started:true,block:4,lap:1};
assert.equal(markGuide(partial,true),partial,'elapsed practice is not a pass');
assert.equal(readGuide({id:'accent',block:99,passed:['made-up']},[]).id,'release');
assert.deepEqual(readGuide(null,[{id:'land',pass:true},{id:'cut',pass:false}]).passed,['land']);
assert.equal(Object.keys(work).length,routeIds.length);
for(const retry of [false,true]){
 const saved={pace:2,id:'accent',passed:['release'],retry,reviewDue:'release',reviewAgain:'release',started:true,block:3,lap:2};
 const fresh=rewindLesson(saved);
 assert.deepEqual(fresh,{...saved,block:0,lap:0,started:false});
 assert.deepEqual(readGuide(fresh,[]),fresh);
 assert.equal(markGuide(fresh,true),fresh);
 assert.equal(saved.block,3);
 assert.deepEqual(rewindLesson({...saved,block:practicePlan(saved.id,retry).length}),fresh);
}
const legacy=readGuide({passed:[],id:'release',block:1,lap:21,started:true},[]);
assert.equal(practicePlan('release')[legacy.block].title,'Answer a chord');assert.equal(legacy.lap,0);
assert.equal(legacy.pace,2);assert.deepEqual(readGuide(legacy,[]),legacy);
let learner=readGuide(null,[]),blocks=0;
const sessionLengths=[],repairs=[],learnTime=[];
for(const [id,name,setup,concept,question,...lessons] of guided){
 assert.equal(learner.id,id);assert(name&&setup&&concept&&question.endsWith('?'),id);
 assert.equal(lessons.length,5);assert(lessons.every(l=>l[0]&&l[1]&&!/in Jam|choose Trade|Press Play|in Lines|the deck|until the figure sounds mechanical/i.test(l[1])),id);
 const plans=[practicePlan(id),practicePlan(id,true)];
 for(const [retry,path] of plans.entries()){
  const seconds=path.reduce((s,b)=>s+b.duration,0);
  (retry?repairs:sessionLengths).push(seconds);
  assert(seconds<=(retry?780:1800)&&seconds>=(retry?180:900),id+' '+seconds);
  assert.equal(path.at(-1).visible,false);assert.equal(path.at(-1).step,4);
  assert.equal(path.filter(p=>p.step===4).length,1);
  assert.equal(new Set(path.map(p=>p.text)).size,path.length,id);
  if(!retry){
   assert(path.some(p=>p.mode==='trade'));assert(path.some(p=>p.mode==='solo'));
   if(id!=='release'){
    assert(routeIds.indexOf(path[0].source)<routeIds.indexOf(id));
    for(const kind of ['recall',routeIds.indexOf(id)%3===1?'transcribe':'ear','band','swap','apply','write','listen','edit','test'])assert(path.some(p=>p.kind===kind),id+' '+kind);
    assert(path.some(p=>p.text===work[id][0])&&path.some(p=>p.text===work[id][1]));
   }
  }
  for(const [j,p] of path.entries()){
   blocks++;const s=p.song;assert(p.laps>1&&Number.isInteger(p.laps)&&p.duration>0&&p.text&&p.title);
   const partial={pace:2,id,passed:learner.passed,started:true,block:j,lap:1,retry:!!retry};
   assert.deepEqual(readGuide(partial,[]),partial);assert.equal(markGuide(partial,true),partial);
   if(p.mode==='echo')assert(p.laps%2===0&&(p.ear||p.rows.length||['dance','respond'].includes(id)));
   if(p.mode==='trade')assert.equal(p.laps%(2*(p.tradeSize||1)),0);
   if(p.kind==='learn'||p.jam===0||p.jam===1){
    learnTime.push(p.duration);assert(p.duration<100,id+' '+p.duration);
    if(s.bars.length<=4)assert(p.duration<=60,id+' '+p.duration);
   }
   if(p.ear){
    assert([4,5].includes(p.ear.length));assert.equal(p.laps,6);
    for(const e of p.ear){assert(chord(s.bars[Math.floor(e.at/16)]).degree(e.n));assert.equal(tuning[strings.indexOf(e.tab[0])]+Number(e.tab.slice(1)),e.n)}
   }
   assert.equal(s.grips.length,s.bars.length);
   s.grips.forEach((g,i)=>{const c=chord(s.bars[i]);assert(midi(g).every(n=>c.degree(n)),id+' '+s.bars[i]+' '+tab(g))});
   for(const row of p.rows)for(const [i,f,d] of row){
    assert(i>=0&&i+d<=8);assert(['X','D'].includes(f)||/^[DGBe][0-9]{1,2}$/.test(f));
   }
  }
 }
 const again=markGuide({...learner,block:plans[0].length,started:true},false);
 assert(again.retry&&again.id===id&&!again.started&&again.block===0);
 learner=markGuide({...again,block:plans[1].length,started:true},true);
}
assert(!learner.id&&learner.passed.length===guided.length);
const span=a=>[Math.round(Math.min(...a)),Math.round(Math.max(...a))];
console.log({lessonSec:span(sessionLengths),repairSec:span(repairs),learnSec:span(learnTime)});
const first=practicePlan('release');assert.equal(first[0].laps,6);assert(first[0].duration<40);
assert.equal(first[1].rows[0][0][1],'D');assert(first[1].rows[1].length>2);
assert.equal(first.at(-1).laps,4);assert.equal(first.at(-1).song.bars.join(),'D,C,G,D');
const lesson1=practicePlan('release')[0];assert.equal(lesson1.song.bpm,84);
assert.deepEqual(lesson1.rows.flatMap(r=>r.map(([i,f])=>[i,f])),[[0,'B10'],[2,'B7'],[4,'X'],[0,'G9'],[1,'G9'],[2,'G7'],[4,'X']]);
assert.equal(lesson1.rows.flat().filter(x=>x[1]!=='X').map(x=>tuning[strings.indexOf(x[1][0])]+Number(x[1].slice(1))).join(),'69,66,64,64,62');
const firstSolo=first.find(p=>p.jam===7);assert.equal(job(firstSolo),'solo');
assert.equal(playsGuitar(firstSolo,0,false),true);
assert.equal(job(first[2],0,0),'rhythm');assert.equal(job(first[2],0,1),'solo');
const earlyMemory=readGuide({passed:['release'],id:'accent',started:true,block:0,pace:2},[]);
const recallNext=markGuide({...earlyMemory,block:practicePlan('accent').length,reviewAgain:'release'},true);
assert.equal(readGuide(recallNext,[]).reviewDue,'release');
const sessions=routeIds.flatMap(id=>practicePlan(id));
assert.equal(sessions.filter(p=>p.sight).length,sessionCharts.length);
assert.equal(sessions.filter(p=>p.record).length,records.length);
assert.equal(sessions.filter(p=>p.kind==='sunny').length,sunnyAt.length);
for(const p of sessions){
 for(let lap=0;lap<p.laps;lap++)for(let b=0;b<p.song.bars.length;b++){
  const role=job(p,lap,b);assert(jobs[role],p.id+' '+p.kind+' '+role);
  if(p.mode==='trade')assert.equal(playsGuitar(p,lap,false),['solo','listen'].includes(role));
 }
 if(p.kind==='sunny'){
  assert.equal(partAt(p.song,3,7).t,'F#m7b5');assert.equal(partAt(p.song,3,8).t,'B7');
  for(const [k,v] of Object.entries(p.song.splits)){
   assert(midi(v.f).every(n=>chord(v.t).degree(n)));assert.equal(partAt(p.song,Number(k),15).t,'B7');
  }
  if(p.study===sunnyAt.length-1)assert(!sunnyVisible(p,0)&&!sunnyVisible(p,1));
 }
}
console.log({guided:guided.length,blocks,sunnyVisits:sunnyAt.length,recordStudies:records.length,chartsToRead:sessionCharts.length});

assert.equal(new Set(course.map(l=>l[0])).size,course.length);
assert.equal(chartNames.length,Object.keys(charts).length);
for(const l of course){assert.equal(l.length,8);assert(l.every(Boolean));assert(charts[l[1]])}
assert.deepEqual(sessionMinutes,[15,30,45]);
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
