import { createInboxChatGPT } from './siwc.mjs'
process.umask(0o077)
async function run(){
const client = createInboxChatGPT({openBrowser(url) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'auth.openai.com') throw new Error('unexpected_oauth_host')
  console.log('AUTHORIZE ' + url)
}})
if(!client) throw new Error('missing_siwc_storage')
try {
  const session=await client.signIn()
  if (!session.sharing) throw new Error('plan_sharing_not_enabled')
  const models=await client.listModels({signal:AbortSignal.timeout(20000)})
  console.log(JSON.stringify({authorization:'connected',modelCount:models.length}))
} catch (error) {
  console.error(JSON.stringify({authorization:'failed',code:error.code || 'authorization_interrupted'}))
  process.exitCode=1
}


}
run().catch(()=>{ console.error("Authorization setup failed"); process.exitCode=1 })
