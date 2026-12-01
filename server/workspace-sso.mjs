import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { readCookie } from './security.mjs'

const FLOW_COOKIE = '__Host-ai_inbox_workspace_flow'
const FLOW_OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' }
const FLOW_MS = 5 * 60000
const WORKSPACE_SESSION_MS = 8 * 3600000
const FLOW_VALUE = /^[a-zA-Z0-9_-]{43}$/
const FAILURE_TEXT = '统一登录未完成，请从华为云工作台重新打开待办事项应用。'

export function registerWorkspaceLogin(app, { settings, origin, pathPrefix, accept }) {
  const { issuer, clientId, clientSecret, subject } = settings
  const issuerUrl = new URL(issuer)
  if (issuerUrl.protocol !== 'https:' || issuerUrl.username || issuerUrl.password ||
      issuerUrl.search || issuerUrl.hash || issuerUrl.href !== issuer || issuer.endsWith('/') ||
      !origin.startsWith('https://') || typeof clientId !== 'string' || !clientId ||
      typeof clientSecret !== 'string' || clientSecret.length < 32 || typeof subject !== 'string' || !subject) {
    throw new Error('Invalid workspace OIDC settings')
  }

  const callback = origin + pathPrefix + '/api/sso/callback'
  const keys = createRemoteJWKSet(new URL(issuer + '/jwks'), { timeoutDuration: 7000 })

  app.get('/api/sso/start', (_req, res) => {
    const [state, verifier, nonce] = Array.from({ length: 3 }, () => randomBytes(32).toString('base64url'))
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const location = new URL(issuer + '/auth')
    location.search = new URLSearchParams({
      client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'openid',
      state, nonce, code_challenge: challenge, code_challenge_method: 'S256'
    }).toString()
    res.cookie(FLOW_COOKIE, [state, verifier, nonce].join('.'), { ...FLOW_OPTIONS, maxAge: FLOW_MS })
    res.redirect(303, location.href)
  })

  app.get('/api/sso/callback', async (req, res) => {
    const flow = readCookie(req, FLOW_COOKIE).split('.')
    const { state, code, iss } = req.query
    if (flow.length !== 3 || !flow.every(value => FLOW_VALUE.test(value)) ||
        typeof state !== 'string' || !FLOW_VALUE.test(state) ||
        !timingSafeEqual(Buffer.from(state), Buffer.from(flow[0]))) {
      return res.status(403).type('text').send(FAILURE_TEXT)
    }
    res.clearCookie(FLOW_COOKIE, FLOW_OPTIONS)
    if (typeof code !== 'string' || !code || code.length > 4096 || (iss !== undefined && iss !== issuer)) {
      return res.status(403).type('text').send(FAILURE_TEXT)
    }

    try {
      const exchange = await fetch(issuer + '/token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
          redirect_uri: callback, code, code_verifier: flow[1]
        })
      })
      if (!exchange.ok) return res.status(403).type('text').send(FAILURE_TEXT)
      const { id_token: idToken } = await exchange.json()
      if (typeof idToken !== 'string') return res.status(403).type('text').send(FAILURE_TEXT)
      const { payload } = await jwtVerify(idToken, keys, {
        algorithms: ['RS256'], issuer, audience: clientId, subject,
        requiredClaims: ['exp', 'iat', 'sub', 'nonce'], maxTokenAge: '5 minutes', clockTolerance: 5
      })
      if (payload.nonce !== flow[2]) return res.status(403).type('text').send(FAILURE_TEXT)
    } catch (error) {
      console.warn('Workspace SSO verification failed:', error.code || error.name)
      return res.status(503).type('text').send(FAILURE_TEXT)
    }

    accept(req, res, WORKSPACE_SESSION_MS)
    res.redirect(303, pathPrefix + '/')
  })
}
