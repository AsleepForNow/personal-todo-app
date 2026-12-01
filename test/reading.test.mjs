import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { createApp } from '../server/app.mjs'
import { openDatabase } from '../server/database.mjs'
import { CHUNK_BYTES, archiveChunk, extractZip } from '../server/archives.mjs'
import { startReading, validateReadingPlan } from '../server/reading.mjs'
import { hashPassword, sign, token } from '../server/security.mjs'

function zip(entries) {
  const blocks=[], parts=[]
  let offset=0, directorySize=0
  for (const [path, content] of entries) {
    const name=Buffer.from(path), bytes=Buffer.from(content), checksum=crc32(bytes)
    const local=Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50,0)
    local.writeUInt16LE(20,4)
    local.writeUInt16LE(0x800,6)
    local.writeUInt32LE(checksum,14)
    local.writeUInt32LE(bytes.length,18)
    local.writeUInt32LE(bytes.length,22)
    local.writeUInt16LE(name.length,26)
    const index=Buffer.alloc(46)
    index.writeUInt32LE(0x02014b50,0)
    index.writeUInt16LE(0x314,4)
    index.writeUInt16LE(20,6)
    index.writeUInt16LE(0x800,8)
    index.writeUInt32LE(checksum,16)
    index.writeUInt32LE(bytes.length,20)
    index.writeUInt32LE(bytes.length,24)
    index.writeUInt16LE(name.length,28)
    index.writeUInt32LE(offset,42)
    blocks.push(local,name,bytes)
    parts.push(index,name)
    offset+=local.length+name.length+bytes.length
    directorySize+=index.length+name.length
  }
  const end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50,0)
  end.writeUInt16LE(entries.length,8)
  end.writeUInt16LE(entries.length,10)
  end.writeUInt32LE(directorySize,12)
  end.writeUInt32LE(offset,16)
  return Buffer.concat([...blocks,...parts,end])
}

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tRBUAAAAASUVORK5CYII=','base64')
const example='<h1>合成作者资料</h1><script>malicious</script><img src="./assets/配图.png"><img src="https://example.invalid/x"><table><tr><td>资料记录</td></tr></table>'
const overview=zip([['资料/索引.html',example],['资料/assets/配图.png',png],['../越界.txt','discard']])
const large=zip([['正文.md','# 另一组资料\n\n表格和原文。'],['配图.png',png],['binary.bin',Buffer.alloc(20578000,0x36)]])

test('解包限制和净化保留图文引用',async()=>{
  const files=[]
  assert.equal(await extractZip(overview,file=>files.push(file)),1)
  assert.deepEqual(files.map(f=>f.kind),['html','image'])
  assert.match(files[0].text,/data-archive-path="\.\/assets\/配图\.png"/)
  assert.match(files[0].text,/<table>/)
  assert.doesNotMatch(files[0].text,/script|example\.invalid|src=/)
  assert.deepEqual(files[1].content,png)
})

test('校验末尾分块与模型阅读分组',()=>{
  assert.equal(archiveChunk.safeParse({gmailId:'934db',key:'0',index:1,data:'AA'}).success,true)
  assert.equal(archiveChunk.safeParse({gmailId:'934db',key:'0',index:1,data:'AAA'}).success,true)
  const data=validateReadingPlan(JSON.stringify({mode:'reader',title:'标题',intro:'一段说明',focus:97,
    sections:[{archiveId:100,heading:'错误资料',note:''},{archiveId:1,heading:'可用资料',note:''}]}),[{id:1}],[{id:2}])
  assert.equal(data.focus,null)
  assert.deepEqual(data.sections.map(row=>row.archiveId),[1])
})

test('两份 ZIP 断点续传、权限校验、原文配图和模型阅读版',async(t)=>{
  const directory=mkdtempSync(join(tmpdir(),'inbox-reading-tests-'))
  const path=join(directory,'inbox.sqlite'), origin='https://inbox.example.invalid', secret=token(), password=token()
  let db, server, stop, base, session
  const passwordHash=await hashPassword(password)
  async function launch(){
    db=openDatabase(path)
    server=createApp({db,origin,secret,passwordHash}).listen(0,'127.0.0.1')
    await once(server,'listening')
    base='http://127.0.0.1:'+server.address().port
  }
  async function shutdown(){
    await stop?.(); stop=undefined
    if(server)await new Promise(resolve=>server.close(resolve))
    db?.close();db=undefined;server=undefined
  }
  t.after(async()=>{await shutdown();rmSync(directory,{recursive:true,force:true})})
  async function gmail(endpoint,input){
    const url='/api/gas/'+endpoint
    const raw=JSON.stringify(input), timestamp=String(Math.floor(Date.now()/1000)), nonce=token(16)
    return fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json','X-Inbox-Timestamp':timestamp,
      'X-Inbox-Nonce':nonce,'X-Inbox-Signature':'v1='+sign(secret,timestamp,nonce,url,raw)},body:raw})
  }
  const gmailId='934db'
  const email={gmailId,subject:'待办事项',title:'待办事项',body:'合成邮件内容',receivedAt:Date.now(),skippedAttachments:0,
    archiveParts:[{key:'0',name:'摘要.zip',size:overview.length},{key:'1',name:'逐条.zip',size:large.length}]}
  const chunk=(key,index,content)=>gmail('archive-part',{gmailId,key,index,data:content.toString('base64url')})
  await launch()
  const legacy={...email,archiveParts:undefined,skippedAttachments:1,attachments:[{name:'摘要.zip',contentBase64:overview.toString('base64')}]}
  assert.equal((await gmail('message',legacy)).status,201)
  assert.deepEqual((await (await gmail('check',{})).json()).repairs,[gmailId])
  const repaired=await gmail('message',email)
  assert.equal(repaired.status,200)
  assert.deepEqual((await repaired.json()).pendingArchives,[{key:'1',received:[]}])
  const first=large.subarray(0,CHUNK_BYTES)
  assert.deepEqual(await (await chunk('1',0,first)).json(),{complete:false})
  assert.equal((await (await gmail('known',{ids:[gmailId]})).json()).ids.length,0)
  await shutdown()
  await launch()
  const resume=await gmail('message',email)
  assert.equal(resume.status,200)
  assert.deepEqual((await resume.json()).pendingArchives,[{key:'1',received:[0]}])
  for(let offset=CHUNK_BYTES;offset<large.length;offset+=CHUNK_BYTES){
    const answer=await chunk('1',offset/CHUNK_BYTES,large.subarray(offset,offset+CHUNK_BYTES))
    assert.equal(answer.status,200)
  }
  assert.deepEqual(await (await chunk('1',0,first)).json(),{complete:true})
  assert.deepEqual((await (await gmail('known',{ids:[gmailId]})).json()).ids,[gmailId])
  const auth=await fetch(base+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({password})})
  session=auth.headers.get('set-cookie').split(';')[0]
  const own=url=>fetch(base+url,{headers:{Cookie:session}})
  let testModelInputs=0
  const mock={
    async getSession(){return {status:'connected',sharing:true}},
    async listModels(){return [{slug:'fixture'}]},
    async streamResponse({input}){
      testModelInputs++
      const bundle=JSON.parse(input)
      assert.equal(bundle.archives.length,2)
      assert.equal(bundle.documents.length,2)
      return {text:JSON.stringify({mode:'reader',title:'两组作者资料的原文与配图',intro:'先看索引，再按资料组阅读。',
        focus:bundle.documents[0].id,sections:[{archiveId:bundle.archives[0].id,heading:'作者资料',note:'原文可在下方打开。'}]})}
    }
  }
  stop=startReading(db,{client:mock,interval:40})
  let all
  for(let n=0;n<100;n++){
    all=await (await own('/api/tasks/1/reading')).json()
    if(all.ai==='ready')break
    await new Promise(resolve=>setTimeout(resolve,40))
  }
  assert.equal(testModelInputs,1)
  assert.equal(all.archives.length,2)
  assert.equal(all.files.filter(x=>x.kind==='image').length,2)
  assert.equal(all.plan.mode,'reader')
  const todo=await (await own('/api/tasks/1')).json()
  assert.equal(todo.title,'两组作者资料的原文与配图')
  assert.equal(todo.originalSubject,'待办事项')
  assert.equal(todo.body,'合成邮件内容')
  const image=all.files.find(f=>f.kind==='image')
  const route='/api/tasks/1/reading/'+image.id
  assert.equal((await fetch(base+route)).status,401)
  assert.equal((await own('/api/tasks/999/reading/'+image.id)).status,404)
  const rendered=await own(route)
  assert.match(rendered.headers.get('content-type'),/^image\/png/)
  assert.deepEqual(Buffer.from(await rendered.arrayBuffer()),png)
})

