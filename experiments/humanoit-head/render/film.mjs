// node film.mjs <film.json> <framesdir>
// Keyframed face performance rendered frame by frame through humanoit_set_controls + humanoit_capture.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
const pw=await import(process.env.HUMANOIT_DIR+'/node_modules/playwright-core/index.mjs')
const spec=JSON.parse(readFileSync(process.argv[2],'utf8')),out=process.argv[3]
const look=JSON.parse(readFileSync(new URL(spec.look,new URL('file://'+process.cwd()+'/'+process.argv[2])),'utf8'))
mkdirSync(out,{recursive:true})
const browser=await pw.chromium.launch({channel:'chrome',args:['--enable-gpu','--ignore-gpu-blocklist','--use-angle=vulkan']})
const page=await browser.newPage({viewport:{width:1400,height:1000}})
page.on('pageerror',e=>console.log('pageerror',e.message))
await page.goto('http://127.0.0.1:5848/editor.html?qa=1&motion=off'+(look.url||''),{waitUntil:'domcontentloaded'})
await page.locator('html[data-ready=true]').waitFor({state:'attached',timeout:180000})
for(const step of look.ui||[]){
  if(step.click)await page.getByText(step.click,{exact:true}).first().click()
  if(step.button)await page.getByRole('button',{name:step.button,exact:true}).first().click()
  if(step.label)await page.getByLabel(step.label,{exact:true}).first().click()
  await page.waitForTimeout(step.wait??1500)
  await page.locator('#app:not([inert])').waitFor({timeout:120000})
}
const run=(name,args)=>page.evaluate(async([name,args])=>{
  const {runEditorCommand}=await import('/src/automation/editor.js')
  for(let i=0;i<60;i++){try{return await runEditorCommand(window.humanoit,'control',name,args,{capture:true})}
    catch(e){if(!/Wait|Finish/.test(e.message))throw e;await new Promise(r=>setTimeout(r,300))}}
},[name,args])
const setup=look.setup||{}
if(setup.dye)for(const g of (await run('humanoit_inspect',{})).garments)await run('humanoit_set_garment_color',{garment:g.id,color:setup.dye})
if(setup.preview)await run('humanoit_set_preview',setup.preview)
await page.waitForTimeout(4000)
// expand keys: [t, {id:value}] ; viseme runs: {from,to,step,cycle:[{...},...]}
let keys=spec.keys.slice()
for(const v of spec.visemes||[])for(let t=v.from,i=0;t<v.to-1e-6;t+=v.step,i++)keys.push([+t.toFixed(3),{...v.base,...v.cycle[i%v.cycle.length]}])
keys.sort((a,b)=>a[0]-b[0])
const ids=[...new Set(keys.flatMap(k=>Object.keys(k[1])))]
const ease=x=>x*x*(3-2*x)
const valueAt=(id,t)=>{
  let a=keys[0],b=keys.at(-1)
  for(let i=0;i<keys.length-1;i++)if(keys[i][0]<=t&&t<=keys[i+1][0]){a=keys[i];b=keys[i+1];break}
  const va=a[1][id]??0,vb=b[1][id]??0,span=b[0]-a[0]
  return span>0?va+(vb-va)*ease(Math.min(1,Math.max(0,(t-a[0])/span))):vb
}
const blinkAt=t=>Math.max(0,...(spec.blinks||[]).map(b=>{const d=Math.abs(t-b)/0.09;return d<1?1-d*d:0}))
const n=Math.round(spec.duration*spec.fps)
for(let f=0;f<n;f++){
  const t=f/spec.fps
  const changes=ids.map(id=>({id,value:+valueAt(id,t).toFixed(3)}))
  const bl=blinkAt(t);if(bl)changes.push({id:'expression.blink',value:+bl.toFixed(3)})
  else changes.push({id:'expression.blink',value:0})
  await run('humanoit_set_controls',{changes})
  await page.waitForTimeout(spec.settle??200)
  const r=await run('humanoit_capture',{angle:'front',focus:'head',width:spec.width,height:spec.height})
  writeFileSync(out+'/f'+String(f).padStart(4,'0')+'.png',Buffer.from(r.image.data,'base64'))
  if(f%10===0)console.log('frame',f,'/',n,new Date().toISOString())
}
await browser.close()
