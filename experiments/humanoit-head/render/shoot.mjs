// node shoot.mjs <states.json> <outdir> [urlExtra]
// Drives a local Humanoit dev editor (vite --mode petite, ?qa=1) and captures one PNG per state
// through the editor's own automation dispatcher (humanoit_set_controls + humanoit_capture).
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
const pw=await import(process.env.HUMANOIT_DIR+'/node_modules/playwright-core/index.mjs')
const spec=JSON.parse(readFileSync(process.argv[2],'utf8')),out=process.argv[3]
mkdirSync(out,{recursive:true})
const browser=await pw.chromium.launch({channel:'chrome',args:['--enable-gpu','--ignore-gpu-blocklist','--use-angle=vulkan']})
const page=await browser.newPage({viewport:{width:1400,height:1000}})
page.on('pageerror',e=>console.log('pageerror',e.message))
const url=(process.env.HUMANOIT_URL||'http://127.0.0.1:5848/editor.html')+'?qa=1&motion=off'+(spec.url||'')
await page.goto(url,{waitUntil:'domcontentloaded'})
await page.locator('html[data-ready=true]').waitFor({state:'attached',timeout:180000})
for(const step of spec.ui||[]){
  if(step.click)await page.getByText(step.click,{exact:true}).first().click()
  if(step.button)await page.getByRole('button',{name:step.button,exact:true}).first().click()
  if(step.label)await page.getByLabel(step.label,{exact:true}).first().click()
  await page.waitForTimeout(step.wait??1500)
  await page.locator('#app:not([inert])').waitFor({timeout:120000})
  if(step.dump)console.log((await page.locator('body').innerText()).replace(/\n+/g,' | ').slice(0,1500))
  if(step.shot)await page.screenshot({path:step.shot})
}
await page.evaluate(async setup=>{
  const ctx=window.humanoit
  if(setup.look)ctx.edit(s=>Object.assign(s.look,setup.look),'commit',{panel:true})
  if(setup.dye){const {runEditorCommand}=await import('/src/automation/editor.js')
    const i=await runEditorCommand(ctx,'control','humanoit_inspect',{},{capture:true})
    for(const g of i.garments)await runEditorCommand(ctx,'control','humanoit_set_garment_color',{garment:g.id,color:setup.dye},{capture:true})}
  if(setup.preview){const {runEditorCommand}=await import('/src/automation/editor.js');await runEditorCommand(ctx,'control','humanoit_set_preview',setup.preview,{capture:true})}
},spec.setup||{})
await page.waitForTimeout(4000)
const run=(name,args)=>page.evaluate(async([name,args])=>{
  const {runEditorCommand}=await import('/src/automation/editor.js')
  for(let i=0;i<60;i++){try{return await runEditorCommand(window.humanoit,'control',name,args,{capture:true})}
    catch(e){if(!/Wait|Finish/.test(e.message))throw e;await new Promise(r=>setTimeout(r,500))}}
},[name,args])
const all=spec.base||{}
const ids=[...new Set(spec.states.flatMap(s=>Object.keys(s.values)).concat(Object.keys(all)))]
for(const st of spec.states){
  const changes=ids.map(id=>({id,value:st.values[id]??all[id]??0}))
  await run('humanoit_set_controls',{changes})
  await page.waitForTimeout(st.settle??2500)
  for(const shot of st.shots||spec.shots||[{}]){
    const {suffix,...cap}=shot
    const r=await run('humanoit_capture',{angle:'front',focus:'head',width:768,height:960,...cap})
    const f=out+'/'+st.name+(shot.suffix||'')+'.png'
    writeFileSync(f,Buffer.from(r.image.data,'base64'));console.log('wrote',f)
  }
}
await browser.close()
