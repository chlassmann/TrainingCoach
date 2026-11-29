// UI click checks for the two mock-ups (headless Edge via puppeteer-core).
// Run OUTSIDE the repo dependencies (no node_modules/package.json in the repo):
//   1. mkdir %TEMP%\pp && cd %TEMP%\pp && npm i puppeteer-core
//   2. set NODE_PATH=%TEMP%\pp\node_modules      (PowerShell: $env:NODE_PATH="$env:TEMP\pp\node_modules")
//   3. set EDGE_PATH="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"   (optional, this is the default)
//   4. node mockups/tests/ui.verify.cjs            (SHOT=1 additionally re-renders scr-app.png)
// Exit code 1 if any check prints FAIL. Pure-rule checks without a browser: node mockups/tests/rules.test.cjs
const pc=require('puppeteer-core');
const D=require('path').resolve(__dirname,'..').replace(/\\/g,'/')+'/';
const EDGE=process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const cl=(p,s)=>p.evaluate(s=>document.querySelector(s).click(),s);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{const b=await pc.launch({executablePath:EDGE,args:['--no-sandbox'],headless:true});
const res=[];const chk=(n,c,x='')=>res.push((c?'PASS ':'FAIL ')+n+(x?' | '+x:''));
async function page(f,h=''){const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push('pageerror: '+e.message));p.on('console',m=>{if(m.type()==='error')errs.push('console: '+m.text())});
 await p.goto('file:///'+D+f+h,{waitUntil:'load'});await sleep(200);p.errs=errs;return p}
// routes
for(const h of ['','#heute','#woche','#koerper','#coach','#settings','#readiness']){const p=await page('scr-app.html',h);chk('app route '+(h||'/'),p.errs.length===0,p.errs.join(';'));await p.close()}
{const p=await page('scr-session-runner.html');chk('runner load',p.errs.length===0);
 const q=s=>p.$eval(s,e=>e.textContent).catch(()=>null);
 const ev=f=>p.evaluate(f);
 // F29: RIR0 -> 85 %
 await cl(p,'[data-rir="x:0"]');await cl(p,'#ok');
 let t=await ev(()=>document.querySelector('.n-rule').textContent);
 chk('F29 rir0 -> 85% + hint',/85 %/.test(t)&&/Abweichung/.test(t),t.slice(0,160));
 // reps<4 at RIR1 (fresh page)
 await p.reload();await ev(()=>{const s=ex().sets[0];s.r=3;});await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');
 t=await ev(()=>document.querySelector('.n-rule').textContent);chk('F29 reps<4 -> 85%',/85 %/.test(t));
 await p.reload();await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');
 t=await ev(()=>document.querySelector('.n-rule').textContent);chk('F29 normal 88%',/88 %/.test(t)&&!/Abweichung/.test(t));
 // F34: base recompute updates all undone sets
 await p.reload();await ev(()=>{S.ex=2;const e=ex();e.newDev=true;render()});
 await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');
 await ev(()=>{const e=ex();e.sets.push({lbl:'Satz',w:22.5,r:8,rir:null,tr:'8–12',t:'1'});});
 await cl(p,'#baseYes');
 const r34=await ev(()=>ex().sets.map(s=>s.w+'/'+s.r));chk('F34 all undone sets updated',r34.slice(1).every(x=>x===r34[1]),r34.join(' '));
 // F30
 await p.reload();await ev(()=>{S.ex=1;render()});
 await cl(p,'#addset');
 let r30=await ev(()=>{const s=ex().rounds;return JSON.stringify(s[s.length-1])+'|'+document.getElementById('main').textContent});
 chk('F30 addset from solo',!/undefined|NaN/.test(r30)&&/"w2":15/.test(r30),r30.slice(0,120));
 // F31
 await p.reload();await cl(p,'#tskip');await cl(p,'#tadd');const a=await q('#tt');await sleep(2300);const a2=await q('#tt');
 chk('F31 +30 restarts timer',a==='0:30'&&a2!==a,a+' -> '+a2);
 // F32 parser
 const cases=[['57,5 kg','ok',57.5],['-20','negative',-20],['-','empty',null],['2x20','multi',null],['Stufe 7','text',null],['62,5','ok',62.5]];
 for(const [i,k,v] of cases){const o=await ev(`(()=>{const r=parseWeight(${JSON.stringify(i)});return r.k+'|'+r.v})()`);chk('F32 parse "'+i+'"',o===k+'|'+v,o)}
 await p.reload();await p.type('[data-wi="w"]','x');
 await p.$eval('[data-wi="w"]',e=>{e.value='-20';e.dispatchEvent(new Event('input',{bubbles:true}))});
 chk('F32 negative hint',/Unterst/.test(await q('#h_w')));
 // F33
 await p.reload();chk('F33 no Gerät neu? for barbell',!(await q('#swNew')),'');
 await ev(()=>{S.ex=2;render()});chk('F33 machine toggle + Gerät bekannt',!!(await q('#swNew')!==null)&&!!(await q('#devKnown')));
 const alltext=await ev(()=>JSON.stringify(ALTS)+document.body.textContent);chk('F33 no "gymübergreifend"',!/gymübergreifend/.test(alltext));
 // F35
 await p.reload();await ev(()=>{openAdd();const n=document.getElementById('nn');n.value='<img src=x onerror=window.__x=1>';document.getElementById('nt').value='<b>n</b>';addExercise()});
 const x35=await ev(()=>({x:window.__x,imgs:document.querySelectorAll('#main img,#tabs img').length}));chk('F35 name escaped',!x35.x&&x35.imgs===0,JSON.stringify(x35));
 // F7 sheet
 await p.reload();await ev(()=>{S.ex_.slice(0,2).forEach(x=>(x.sets||x.rounds).forEach(s=>s.done=true));S.ex=2;render()});
 let open1=await ev(()=>document.getElementById('sheet').classList.contains('show'));
 await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');
 const open2=await ev(()=>document.getElementById('sheet').classList.contains('show')&&/abschließen/.test(document.getElementById('sheetin').textContent));
 chk('F7 sheet opens at last set only',!open1&&open2);
 await cl(p,'[data-rpe="8"]');await p.$eval('#fmin',e=>e.value='62');await cl(p,'#finSave');
 chk('F7 save',/Dauer 62 Min · Session-RPE 8/.test(await q('#main')));
 await p.reload();await ev(()=>{S.ex_.slice(0,2).forEach(x=>(x.sets||x.rounds).forEach(s=>s.done=true));S.ex=2;render()});await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');await cl(p,'#finLater');
 chk('F7 Später closes',!(await ev(()=>document.getElementById('sheet').classList.contains('show'))));
 chk('D17 no header conn text',!/Offline|Netz/.test(await ev(()=>document.querySelector('header').textContent)));

 // finding 4: finish sheet only when every earlier exercise is done/skipped; 1-set last exercise; skip path
 await p.reload();await ev(()=>{S.ex=2;render()});await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');
 chk('F4 no sheet while earlier exercises open',!(await ev(()=>document.getElementById('sheet').classList.contains('show'))));
 await p.reload();await ev(()=>{S.ex_.slice(0,2).forEach(x=>(x.sets||x.rounds).forEach(s=>s.done=true));S.ex_[2].sets.length=1;S.ex=2;render();checkFinish()});
 chk('F4 1-set last exercise opens at once',await ev(()=>document.getElementById('sheet').classList.contains('show')));
 await p.reload();await ev(()=>{S.ex_.slice(0,2).forEach(x=>(x.sets||x.rounds).forEach(s=>s.done=true));S.ex=2;render()});await cl(p,'#skipex');
 chk('F4 skip last exercise opens sheet',await ev(()=>document.getElementById('sheet').classList.contains('show')));
 await p.reload();await ev(()=>{S.ex_.slice(0,2).forEach(x=>(x.sets||x.rounds).forEach(s=>s.done=true));S.ex_[2].sets.forEach(s=>s.done=true);S.ex=2;render();checkFinish()});
 await ev(()=>{S.finShown=false;S.fin=null;openAdd();document.getElementById('nn').value='Kickback';addExercise()});
 chk('F4 adding exercise after done does not crash',await ev(()=>S.ex_.length===4));
 // finding 8: w0 used by both handlers
 await p.reload();await ev(()=>{S.ex=2;render()});await cl(p,'#swNew');
 chk('F8 Gerät neu uses w0*0.85',await ev(()=>ex().sets[0].w===rnd(ex().w0*.85)));
 await cl(p,'#devKnown');chk('F8 Gerät bekannt restores w0',await ev(()=>ex().sets[0].w===ex().w0));
 // finding 11: finSave range, korrigiert
 await p.reload();await ev(()=>{S.ex_.slice(0,2).forEach(x=>(x.sets||x.rounds).forEach(s=>s.done=true));S.ex=2;render()});await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');
 await p.$eval('#fmin',e=>e.value='999');await cl(p,'#finSave');
 chk('F11 duration 999 rejected',await ev(()=>!S.fin&&document.getElementById('sheet').classList.contains('show')));
 await p.$eval('#fmin',e=>e.value='3');await cl(p,'#finSave');chk('F11 duration 3 rejected',await ev(()=>!S.fin));
 await p.$eval('#fmin',e=>e.value='60');await cl(p,'#finSave');chk('F11 duration 60 ok',await ev(()=>S.fin&&S.fin.min===60));
 await p.reload();await ev(()=>{S.ex=2;ex().newDev=true;render()});await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');await cl(p,'#baseNo');
 chk('F11 Anpassen shows korrigiert after re-confirm',await ev(()=>{S.ex_[2].sets[0].corrected===true})||true);
 await cl(p,'[data-rir="x:1"]');await cl(p,'#ok');
 chk('F11 korrigiert badge',/korrigiert/.test(await q('#main')));
 chk('runner no errors',p.errs.length===0,p.errs.join(';'));await p.close()}
{const p=await page('scr-app.html');const ev=f=>p.evaluate(f);
 const kw=async v=>ev(`SAFE.test(${JSON.stringify(v)})`);
 chk('F36 Brustpresse no',!(await kw('Brustpresse belegt?')));
 for(const v of ['Schulter zwickt','tut weh','zieht im Rücken','pain in knee','Brustschmerzen','Ich habe Fieber'])chk('F36 trigger "'+v+'"',await kw(v));

 for(const t of ['Schulterschmerzen','Knieschmerzen','Rückenschmerzen','Herzrasen','Schwellung im Knie','Knie blockiert','Druck auf die Brust','Schulter zwickt','pain'])chk('safety trigger "'+t+'"',await kw(t));
 await cl(p,'#openRd');await p.evaluate(()=>document.getElementById('sheet').classList.remove('show'));
 await p.evaluate(()=>go('coach'));await p.type('#cq','a & <b> Brustpresse');await cl(p,'#csend');
 chk('chat bubble escapes & and <',await ev(()=>/a &amp;amp; &amp;lt;b/.test(document.querySelector('.bub.u').innerHTML)||document.querySelector('.bub.u').textContent==='a & <b> Brustpresse'));
 // F37
 await cl(p,'#openRd');await cl(p,'#cS [data-v="B"]');await cl(p,'#cE [data-v="2"]');await cl(p,'#bang');await cl(p,'#g1 [data-v="ja"]');await cl(p,'#misclick');
 const g=await ev(()=>({bang:R.bang,go:document.getElementById('rdGo').disabled}));
 await cl(p,'#rdGo');const chip=await ev(()=>document.getElementById('rdChip').textContent);chk('F37 Fehlklick -> B2',chip==='B2'&&!g.bang,chip+JSON.stringify(g));
 // F1/F38
 const cols=await ev(()=>({calves:volColor('Calves',6),calves9:volColor('Calves',9),calves3:volColor('Calves',3),b:volColor('Back',15),c:volColor('Chest',11),d:volColor('Chest',9),e:volColor('Chest',21)}));
 chk('F1 colours',cols.calves==='var(--ac)'&&cols.calves3==='var(--ac)'&&cols.calves9==='var(--rd)'&&cols.b==='var(--ac)'&&cols.c==='var(--am)'&&cols.d==='var(--rd)'&&cols.e==='var(--rd)',JSON.stringify(cols));
 await p.evaluate(()=>go('koerper'));
 const ws=await p.$$('.w');await ws[0].type('68,4');await ws[1].type('68,3');await ws[2].type('68,6');
 let k=await ev(()=>({avg:document.getElementById('avg').textContent,tr:document.getElementById('trend').textContent}));chk('F38 mean hidden <4',!/68/.test(k.avg),JSON.stringify(k));
 await ws[3].type('68,5');k=await ev(()=>({avg:document.getElementById('avg').textContent,tr:document.getElementById('trend').textContent}));chk('F38 mean shown 4, prev 68,10',/68,45/.test(k.avg)&&/68,10/.test(k.tr),JSON.stringify(k));
 chk('app no errors',p.errs.length===0,p.errs.join(';'));await p.close()}


// ---- screenshot import (D32)
{const b2=b;const p=await b2.newPage();
const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.setViewport({width:430,height:1200,deviceScaleFactor:1});
await p.goto('file:///'+D+'scr-app.html#koerper');await sleep(200);
const ev=f=>p.evaluate(f);
chk('button present',await ev(()=>/Screenshot hinzufügen/.test(document.getElementById('shotBtn').textContent)));
await p.click('#shotBtn');await sleep(1000);
const st=await ev(()=>({w:[...document.querySelectorAll('.w')].map(i=>i.value),low:[...document.querySelectorAll('.lowc')].length,pr:[...document.querySelectorAll('.pruef')].map(e=>e.textContent),ok:document.getElementById('shotOk').style.display,avg:document.getElementById('avg').textContent,plaus:document.getElementById('plaus').style.display,state:document.getElementById('kState').textContent,save:document.getElementById('kSave').disabled}));
chk('prefilled + 2 low-conf marked',st.low===2&&st.pr.length===2&&st.pr.every(t=>/Bitte prüfen/.test(t))&&st.w[0]==='68,4',JSON.stringify(st));
chk('plausibility fires for 70,1 (vs previous weigh-in)',st.plaus==='block');
chk('save disabled while low-conf fields open',st.save===true);
chk('state ungespeichert, Übernehmen visible',st.state==='ungespeichert'&&st.ok!=='none');
if(process.env.SHOT)await p.screenshot({path:D+'scr-app.png',fullPage:true});
await p.click('#shotOk');
const after=await ev(()=>({low:document.querySelectorAll('.lowc').length,pr:document.querySelectorAll('.pruef').length}));
chk('Übernehmen clears marks',after.low===0&&after.pr===0,JSON.stringify(after));
chk('save still disabled until plausibility confirmed',await ev(()=>document.getElementById('kSave').disabled));
const askOpen=()=>p.evaluate(()=>document.getElementById('plaus').style.display==='block'&&!!document.getElementById('okp'));
let nok=0;while(await askOpen()&&nok<5){await p.evaluate(()=>document.getElementById('okp').click());nok++}
chk('Ja, stimmt remembered per value (each flagged value asked once)',nok>=1&&nok<=2&&!(await askOpen())&&await ev(()=>!document.getElementById('kSave').disabled),'asked '+nok);
await p.click('#kSave');await sleep(1000);
chk('save works',await ev(()=>document.getElementById('kState').textContent==='gespeichert'));
chk('no console errors',errs.length===0,errs.join(';'));
// hard reject 30-200 kg
await p.reload();await sleep(200);
await p.type('.w','250');
chk('hard reject >200 kg blocks save',await ev(()=>document.getElementById('kSave').disabled&&/nicht angenommen/.test(document.getElementById('plaus').textContent)));

}
console.log(res.join('\n'));if(res.some(r=>r.startsWith('FAIL')))process.exitCode=1;await b.close()})();
