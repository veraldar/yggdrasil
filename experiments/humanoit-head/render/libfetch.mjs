// node libfetch.mjs <humanoit-src> <PrivateAssets/Library> — fetch the Lexi, Sora 05, Shadow Blonde and
// Soft Porcelain library objects by sha256 from humanoit.dev/library and keep only verified bytes.
const root=process.argv[2]
const {libraryItems,manifestRecord}=await import(root+'/services/content-catalog.mjs')
const files=(await import(root+'/services/pack-files.json',{with:{type:'json'}})).default
const {createHash}=await import('node:crypto'),{writeFileSync,existsSync}=await import('node:fs')
const dest=process.argv[3]
for(const item of libraryItems.filter(i=>['lexi','sora-05','shadow-blonde','porcelain'].includes(i.id))){
  const recs=[manifestRecord(item.revision),...item.keys.map(k=>files[k]),...(item.preview?[item.preview]:[])]
  for(const r of recs){
    const p=dest+'/'+r.sha256; if(existsSync(p)){continue}
    const res=await fetch('https://humanoit.dev/library/'+r.sha256)
    const b=Buffer.from(await res.arrayBuffer())
    const ok=res.ok&&b.length===r.bytes&&createHash('sha256').update(b).digest('hex')===r.sha256
    console.log(item.id,r.sha256.slice(0,8),res.status,b.length,ok?'OK':'BAD')
    if(ok)writeFileSync(p,b)
  }
}
