import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ImageIcon, FileText } from 'lucide-react'
import { api, fetchBlob } from './api.js'

const pathLeaf = path => path.split('/').at(-1)
const entryUrl = (task, id) => '/tasks/' + task + '/reading/' + id

function imageFor(files, doc, reference) {
  try {
    const value = decodeURIComponent(reference).replace(/[?#].*$/, '')
    if (/^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(value)) return undefined
    const parent = doc.path.split('/').slice(0,-1)
    for (const item of value.split('/')) {
      if (!item || item === '.') continue
      if (item === '..') { if(!parent.length)return undefined; parent.pop() }
      else parent.push(item)
    }
    return files.find(file=>file.kind==='image'&&file.path===parent.join('/'))
  } catch { return undefined }
}

function ArchiveImage({task, file, alt}) {
  const [src,setSrc]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    let url
    fetchBlob(entryUrl(task,file.id),controller.signal).then(blob=>{
      if(controller.signal.aborted)return
      url=URL.createObjectURL(blob)
      setSrc(url)
    }).catch(()=>{})
    return ()=>{controller.abort();if(url)URL.revokeObjectURL(url)}
  },[file.id,task])
  return src ? <img className="archive-image" src={src} alt={alt||pathLeaf(file.path)} /> : <span className="muted">{alt||pathLeaf(file.path)}</span>
}

function ArchiveHtml({task, doc, files, content}) {
  const root=useRef()
  const imageIds=files.filter(file=>file.kind==='image').map(file=>file.id).join(',')
  useEffect(()=>{
    const urls=[]
    const controller=new AbortController()
    const resolved=new Map()
    const observer=new IntersectionObserver(rows=>{
      for(const row of rows){
        if(!row.isIntersecting)continue
        observer.unobserve(row.target)
        const img=row.target,file=resolved.get(img)
        fetchBlob(entryUrl(task,file.id),controller.signal).then(blob=>{
          if(controller.signal.aborted)return
          const url=URL.createObjectURL(blob)
          urls.push(url);img.src=url
          img.classList.remove("archive-image-pending")
        }).catch(()=>{})
      }
    },{rootMargin:"450px"})
    for(const img of root.current.querySelectorAll('img[data-archive-path]')){
      const file=imageFor(files,doc,img.dataset.archivePath)
      if(!file)continue
      resolved.set(img,file)
      img.classList.add('archive-image','archive-image-pending')
      observer.observe(img)
    }
    return ()=>{controller.abort();observer.disconnect();for(const url of urls)URL.revokeObjectURL(url)}
  },[task,doc.id,imageIds,content])
  return <div ref={root} className="prose archive-document" dangerouslySetInnerHTML={{__html:content}} />
}

function Document({task, doc, files}) {
  const [content,setContent]=useState(null)
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    const controller=new AbortController()
    api(entryUrl(task,doc.id),{signal:controller.signal}).then(setContent).catch(error=>{
      if(error.name!=='AbortError')setFailed(true)
    })
    return ()=>controller.abort()
  },[task,doc.id])
  if(failed)return <p className="notice">暂时无法读取这份文件。</p>
  if(!content)return <p className="muted">正在读取文档…</p>
  if(content.kind==='html')return <ArchiveHtml task={task} doc={doc} files={files} content={content.text} />
  if(content.kind==='markdown')return <div className="prose archive-document"><Markdown remarkPlugins={[remarkGfm]}
    components={{
      img:({src,alt})=>{const file=imageFor(files,doc,src||'');return file?<ArchiveImage task={task} file={file} alt={alt} />:<span>{alt}</span>},
      a:({href,children})=>/^https?:\/\//i.test(href||'')?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>
    }}>{content.text}</Markdown></div>
  return <pre className="archive-text">{content.text}</pre>
}

function ArchiveGroup({task, archive, files, section, focus}) {
  const [picked,setPicked]=useState(null)
  const [pictures,setPictures]=useState(false)
  const [limit,setLimit]=useState(12)
  const docs=files.filter(file=>file.kind!=='image')
  const images=files.filter(file=>file.kind==='image')
  const preferred=docs.find(doc=>doc.id===focus)||docs.find(doc=>doc.kind==='html'||doc.kind==='markdown')||docs[0]
  const active=docs.find(doc=>doc.id===picked)||preferred
  return <section className="archive-group">
    <h4>{section?.heading||archive.name}</h4>
    {section?.heading&&section.heading!==archive.name&&<p className="muted archive-name">{archive.name}</p>}
    {section?.note&&<p className="archive-note">{section.note}</p>}
    {archive.error&&<p className="notice">{archive.error}。可以下载原始 ZIP。</p>}
    {docs.length>1&&<div className="archive-tabs" aria-label="选择文档">
      {docs.map(doc=><button type="button" key={doc.id} onClick={()=>setPicked(doc.id)} aria-pressed={active?.id===doc.id}><FileText size={14} />{pathLeaf(doc.path)}</button>)}
    </div>}
    {active&&<Document key={active.id} task={task} doc={active} files={files} />}
    {images.length>0&&<details onToggle={event=>setPictures(event.currentTarget.open)}>
      <summary><ImageIcon size={15} />配图（{images.length} 张）</summary>
      {pictures&&<><div className="archive-gallery">{images.slice(0,limit).map(file=><figure key={file.id}><ArchiveImage task={task} file={file} /><figcaption>{pathLeaf(file.path)}</figcaption></figure>)}</div>
        {images.length>limit&&<button type="button" className="archive-more" onClick={()=>setLimit(limit+12)}>查看更多配图</button>}</>}
    </details>}
    {archive.ignored>0&&<p className="muted">{archive.ignored} 项可从原 ZIP 查看。</p>}
  </section>
}

export default function ArchiveReading({task,onUpdate}) {
  const [data,setData]=useState(null)
  useEffect(()=>{
    const controller=new AbortController()
    let timer, previous
    async function load(){
      try {
        const next=await api('/tasks/'+task+'/reading',{signal:controller.signal})
        if(controller.signal.aborted)return
        const fingerprint=JSON.stringify(next)
        if(fingerprint!==previous){
          const changed=previous!==undefined
          previous=fingerprint
          setData(next)
          if(changed)onUpdate()
        }
        if(next)timer=setTimeout(load,next.ai==='ready'&&!next.processing&&!next.waiting?12000:5500)
      }catch(error){
        if(!controller.signal.aborted&&error.status!==401&&error.status!==404)timer=setTimeout(load,8000)
      }
    }
    void load()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[task,onUpdate])
  if(!data || (!data.processing&&!data.waiting&&!data.archives.length&&!data.plan?.intro))return null
  const layout=data.plan?.mode==='reader'?data.plan:null
  const preferred=layout?.sections||[]
  const order=preferred.map(row=>row.archiveId)
  const ordered=[...data.archives].sort((left,right)=>{
    const rank=id=>order.includes(id)?order.indexOf(id):order.length+id
    return rank(left.id)-rank(right.id)
  })
  if(!ordered.length&&!data.waiting&&!layout?.intro)return null
  return <section className="archive-reader">
    <h3>{layout?.intro?'阅读版':'解包阅读'}</h3>
    {layout?.intro&&<p className="archive-note">{layout.intro}</p>}
    {data.waiting>0&&<p className="notice">正在同步 {data.waiting} 个 ZIP，完成后可直接阅读。</p>}
    {data.processing&&!data.waiting&&<p className="muted">正在准备附件阅读内容…</p>}
    {ordered.map(archive=><ArchiveGroup key={archive.id} task={task} archive={archive}
      files={data.files.filter(row=>row.archiveId===archive.id)} section={preferred.find(row=>row.archiveId===archive.id)} focus={layout?.focus} />)}
  </section>
}

