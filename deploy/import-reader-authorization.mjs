import { readFile, writeFile, rename } from 'node:fs/promises'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { join } from 'node:path'

async function run(){
  const pieces=[]
  for await(const piece of process.stdin)pieces.push(piece)
  const envelope=JSON.parse(Buffer.concat(pieces).toString('utf8'))
  const provider='os-aes256-gcm-v1'
  const sourceKey=Buffer.from(envelope.key,'base64')
  const source=envelope.profile
  if(sourceKey.length!==32||source.version!==3||source.provider!==provider)throw new Error()
  const ciphertext=Buffer.from(source.ciphertext,'base64')
  const decipher=createDecipheriv('aes-256-gcm',sourceKey,ciphertext.subarray(0,12))
  decipher.setAuthTag(ciphertext.subarray(12,28))
  const plain=Buffer.concat([decipher.update(ciphertext.subarray(28)),decipher.final()])
  try{
    const profile=JSON.parse(plain.toString('utf8'))
    const active=profile.profiles?.find(p=>p.id===profile.activeProfileId)
    if(profile.version!==2||active?.status!=='connected'||!active.scopes.includes('chatgpt.tokens.use.direct')||!active.credentials?.refreshToken)throw new Error()
    const machineKey=await readFile('/run/ai-inbox-reader/key')
    const iv=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',machineKey,iv)
    const sealed=Buffer.concat([cipher.update(plain),cipher.final()])
    const output={version:3,provider,ciphertext:Buffer.concat([iv,cipher.getAuthTag(),sealed]).toString('base64')}
    const directory='/app/auth'
    const temporary=join(directory,'reader-import-'+randomBytes(12).toString('hex'))
    await writeFile(temporary,JSON.stringify(output),{mode:0o600,flag:'wx'})
    await rename(temporary,join(directory,'chatgpt-auth.json'))
    console.log('AI Inbox plan authorization imported')
  } finally { sourceKey.fill(0);plain.fill(0) }
}
run().catch(()=>{console.error('AI Inbox authorization import failed');process.exitCode=1})

