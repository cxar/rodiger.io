import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
const file=readFileSync(new URL('../pages/guitar/index.html',import.meta.url),'utf8');
assert(!file.includes('[truncated]'));
const scripts=[...file.matchAll(/<script id="(\w+)">([\s\S]*?)<\/script>/g)].map(m=>m[2]);
assert.equal(scripts.length,2);new Function(scripts.join('\n'));
runInNewContext(scripts[0]+`
assert.equal(groups.length*3,course.length);
assert.deepEqual(Object.keys(workshopTask),course.map(l=>l[0]));assert(Object.values(workshopTask).every(Boolean));

// Assigned lessons.
assert.deepEqual(routeIds,['groove','aim','story','form']);
assert.equal(form.length,16);assert.equal(roadHome.join(),'Cmaj7,F9,F#m7b5,B7,Em7,Em7');
for(const [t,[s,f]] of Object.entries(thirds)){assert(['3','b3'].includes(chord(t).degree(tuning[s]+f)),t);assert(f>=4&&f<=8)}
assert.equal(['Em7','G9','Cmaj7','F#m7b5','B7'].map(t=>chord(t).name(chord(t).degree(tuning[thirds[t][0]]+thirds[t][1]))).join(),'G,B,E,A,D#');
for(const [t,f] of Object.entries(grip2)){const d=midi([-1,-1,-1,...f,-1]).map(n=>chord(t).degree(n));assert(d.some(x=>['3','b3'].includes(x))&&d.some(x=>['7','b7'].includes(x)),t)}
assert.equal(['Em7','G9','Cmaj7','F#m7b5','B7'].map(t=>tuning[4]+grip2[t][1]).join(),'67,65,64,64,63');
// "Most of them move two frets or less" is a claim in the lesson.
const moves=['Em7','G9','Cmaj7','F#m7b5','B7'].map(t=>grip2[t]).flatMap((g,i,a)=>i?g.map((f,j)=>Math.abs(f-a[i-1][j])):[]);
assert(moves.filter(m=>m<=2).length>moves.length*.8);
assert.equal(['Cmaj7','F#m7b5','B7'].map(t=>grip4[t].join('')).join(),'5557,4555,4445');
const minutes={};let stepCount=0;
for(const l of guided){
 assert(l.title&&l.aim&&l.why&&l.ask.endsWith('?'),l.id);
 const full=practicePlan(l.id),repair=practicePlan(l.id,true);
 minutes[l.id]=[full,repair].map(a=>Math.round(a.reduce((s,p)=>s+p.duration,0)/6)/10);
 assert(minutes[l.id][0]>=17&&minutes[l.id][0]<=25,l.id+' '+minutes[l.id]);assert(minutes[l.id][1]<=10,l.id);
 assert(repair.length>=3&&repair.length<full.length);assert.equal(repair.at(-1).title,full.at(-1).title);
 assert.equal(new Set(full.map(p=>p.title)).size,full.length);
 for(const kind of ['rhythm','solo'])assert(full.some(p=>p.part===kind||p.roles?.includes(kind)),l.id+' '+kind);
 for(const p of full){
  stepCount++;const s=p.song,n=s.bars.length;
  assert(p.title&&p.text&&p.laps>0&&p.duration>0);
  // No drill outlasts the patience of a person: long steps must be music.
  if(p.mode==='echo')assert(p.laps%2===0&&p.rows.length===n&&p.legend&&p.duration<=96,p.title+' '+p.duration);
  else assert.equal(p.rows.length,0);
  if(p.cues)assert.equal(p.cues.length,p.laps,p.title);
  if(p.roles)assert(p.laps%p.roles.length===0&&p.roles.every(r=>p.say[r]));
  if(p.mode==='off')assert(p.seconds>0&&p.list.length===3);
  for(let lap=0;lap<p.laps;lap++){
   const role=job(p,lap);assert(jobs[role],p.title);
   if(p.mode==='trade')assert.equal(playsGuitar(p,lap),role==='solo');
   if(role==='solo'||role==='line')assert(playsGuitar(p,lap),p.title+' needs harmony under it');
   if(role==='rhythm')assert(!playsGuitar(p,lap),p.title+' would double the player');
  }
  for(let b=0;b<n;b++)for(const i of [0,8]){const {t,f}=partAt(s,b,i);assert(midi(f).every(x=>chord(t).degree(x)),p.title+' '+t+' '+tab(f))}
  p.rows.forEach((row,b)=>{
   let end=0;
   for(const e of row){
    const [at,f,len,vol]=e;assert(at>=end-.001&&at+len<=8,p.title+' bar '+(b+1));end=at+len;
    if(f==='X')continue;assert(vol>0);
    if(f.length===1){assert(hitPart(s,b,e).f);continue}
    const x=fretNote(f);assert(x.s>=3&&x.fret>=0&&x.fret<=17);
    // Accented notes are the harmony. Quiet notes must lead somewhere by step.
    const target=x.to??x.n;
    if(vol>.2)assert(chord(partAt(s,b,at*2).t).degree(target),p.title+' '+f);
   }
  });
  const flat=p.rows.flatMap((row,b)=>row.filter(e=>e[1].length>1).map(e=>({...fretNote(e[1]),vol:e[3]})));
  flat.forEach((x,i)=>{if(x.vol<=.2)assert(Math.abs(flat[(i+1)%flat.length].n-x.n)<=5,p.title)});
 }
}
for(const rows of [lines.landings,lines.walk])for(const [b,at] of [[0,0],[1,0],[2,0],[3,0],[3,4]]){
 const [s,f]=thirds[partAt(tune(opening,80),b,at*2).t];assert.equal(rows[b].find(e=>e[0]===at)[1],strings[s]+f);
}
assert.equal(lines.idea.map(r=>r.find(e=>e[3]>.2)[1]).join(),'B8,e7,B5,B4');
assert.equal(new Set(lines.idea.slice(0,3).map(r=>r.map(e=>e[0]).join())).size,1);
assert.equal(fretNote('B15>17').to,fretNote('B17').n);assert.equal(mod(fretNote('B17').n),4);
assert.equal(hitPart(tune(opening,80),3,early).t,'Em7');assert.equal(hitPart(tune(opening,80),2,early).t,'F#m7b5');
assert.equal(partAt(tune(opening,80),3,7).t,'F#m7b5');assert.equal(partAt(tune(opening,80),3,8).t,'B7');
assert.equal(tune(roadHome,88,{small:true,home:true}).grips.slice(0,5).map(g=>tuning[4]+g[4]).join(),'64,63,64,63,64');
assert.equal(guided[0].steps.at(-1).part,'record');assert.equal(guided[3].steps.at(-1).list,checkIn);

// Progress.
let g=readGuide(null);assert.equal(g.id,'groove');
for(const junk of [{passed:'x'},{id:'release',passed:['release'],block:4,started:true},{id:'form',passed:[],block:2,started:true},{id:'groove',passed:[],block:99,started:true}]){
 const r=readGuide(junk);assert.equal(r.id,'groove');assert(!r.started&&r.block===0&&!r.passed.length);
}
for(const id of routeIds){
 assert.equal(g.id,id);assert(!g.retry);
 const n=practicePlan(id).length;
 for(let block=0;block<n;block++){const mid={...g,block,lap:0,started:true};assert.deepEqual(readGuide(mid),mid);assert.equal(markGuide(mid,true),mid,'practice time is not a pass')}
 const missed=markGuide({...g,block:n,started:true},false);
 assert(missed.retry&&missed.id===id&&!missed.started&&missed.block===0);
 const mid={...missed,block:1,lap:1,started:true};assert.deepEqual(rewindLesson(mid),missed);assert.equal(mid.block,1);
 g=markGuide({...missed,block:practicePlan(id,true).length,started:true},true);
 assert.deepEqual(readGuide(JSON.parse(JSON.stringify(g))),g);
}
assert(!g.id&&g.passed.length===4);
const replay=openLesson(g,'aim');assert.equal(readGuide(replay).id,'aim');assert.equal(replay.passed.length,4);
assert(!markGuide({...replay,block:practicePlan('aim').length,started:true},true).id);
console.log({lessons:guided.length,steps:stepCount,'minutes [lesson, repair]':minutes});

// Workshop.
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
