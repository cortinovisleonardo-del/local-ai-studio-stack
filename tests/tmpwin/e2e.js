const {chromium}=require('playwright'),fs=require('fs'),assert=require('assert');const ws=process.argv[2];
const A=()=>fs.readFileSync(ws+'/a.txt','utf8'),B=()=>fs.existsSync(ws+'/b.txt');
(async()=>{const br=await chromium.launch();const p=await br.newPage({viewport:{width:1500,height:950}});const dlg=[];
p.on('dialog',d=>{dlg.push(d.message());d.accept()});p.on('pageerror',e=>console.log('PAGEERR',e.message));
await p.goto('http://127.0.0.1:8080/');await p.waitForTimeout(2500);
await p.evaluate(()=>{document.querySelectorAll('dialog[open]').forEach(d=>d.close());(document.querySelector('[data-view="coding"]')||{}).click?.()});await p.waitForTimeout(1500);
const send=async t=>{await p.evaluate(t=>{document.getElementById('cd-ai-input').value=t;document.getElementById('cd-ai-form').requestSubmit()},t)};
const idle=()=>p.waitForFunction(()=>!document.querySelector('[data-agent-yes]')&&/All done|TOLD/.test(document.getElementById('cd-ai-log').textContent)&&document.querySelector('#cd-map [data-rewind]'),null,{timeout:40000});
try{await send('change it');
for(let i=0;i<2;i++){await p.waitForSelector('[data-agent-yes]',{timeout:60000,state:'attached'});await p.evaluate(()=>document.querySelector('[data-agent-yes]').click());await p.waitForTimeout(800)}
await idle();const orig=A().replace('agent 5','line 5');assert(A().includes('agent 5')&&B());
assert.equal(await p.locator('#cd-map [data-rewind]').count(),2);await p.screenshot({path:'1.png'});
fs.writeFileSync(ws+'/a.txt',A().replace('line 15','MINE 15'));
const click=i=>p.evaluate(i=>document.querySelectorAll('#cd-map [data-rewind]')[i].click(),i);
await click(0);await p.waitForTimeout(1500);console.log(dlg);
assert(!B());assert.equal(A(),orig.replace('line 15','MINE 15'));await p.screenshot({path:'2.png'});
const undo=await p.evaluate(()=>{const b=[...document.querySelectorAll('button')].filter(b=>b.textContent.trim()==='Undo'&&b.offsetParent);b.at(-1)?.click();return b.length});assert(undo);await p.waitForTimeout(1500);
assert(B()&&A().includes('agent 5')&&A().includes('MINE 15'));assert.equal(await p.locator('#cd-map [data-rewind]').count(),2);
await click(1);await p.waitForTimeout(1500);assert(!B()&&A().includes('agent 5'));
await send('again please');await p.waitForFunction(()=>/TOLD/.test(document.getElementById('cd-ai-log').textContent),null,{timeout:30000});
assert(/TOLD:true/.test(await p.textContent('#cd-ai-log')));
assert.equal(await p.locator('#cd-map [data-rewind]').count(),1);
await click(0);await p.waitForTimeout(1200);assert.equal(A(),orig.replace('line 15','MINE 15'));
console.log('MAP',await p.textContent('#cd-map'));console.log('E2E OK')}
catch(e){console.log(e.message,await p.textContent('#cd-ai-log'));await p.screenshot({path:'fail.png'})}
await br.close()})();
