// AI Inbox modification. The Responses client accepts an optional reasoning effort and returns the effective model and effort. See LICENSE.
// openai-siwc-devkit/packages/local/src/index.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join as join2 } from "node:path";

// openai-siwc-devkit/packages/local/src/errors.ts
var ChatGPTError = class extends Error {
  code;
  retryable;
  status;
  requestId;
  param;
  responseShape;
  constructor(code, message, retryable = false, status, diagnostics = {}) {
    super(message);
    this.name = "ChatGPTError";
    this.code = code;
    this.retryable = retryable;
    if (status !== void 0) this.status = status;
    if (diagnostics.requestId !== void 0) this.requestId = diagnostics.requestId;
    if (diagnostics.param !== void 0) this.param = diagnostics.param;
    if (diagnostics.responseShape !== void 0) this.responseShape = diagnostics.responseShape;
  }
  toJSON() {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...this.status !== void 0 ? { status: this.status } : {},
      ...this.requestId !== void 0 ? { requestId: this.requestId } : {},
      ...this.param !== void 0 ? { param: this.param } : {},
      ...this.responseShape !== void 0 ? { responseShape: this.responseShape } : {}
    };
  }
};
var API_ERRORS = {
  subscription_sharing_user_not_eligible: ["Token sharing is not available for this ChatGPT account or workspace.", false],
  subscription_sharing_usage_limit_exceeded: ["A ChatGPT sharing limit has been reached. Check your usage and app limits in ChatGPT Settings.", false],
  subscription_sharing_usage_unavailable: ["ChatGPT usage could not be checked. Try again shortly.", true],
  subscription_sharing_unsupported_capability: ["This request includes a capability that token sharing does not support.", false],
  subscription_sharing_route_not_supported: ["This request uses a route that token sharing does not support.", false],
  subscription_sharing_invalid_user: ["ChatGPT could not validate the selected account's subscription context. Check this connection and its granted permissions.", false],
  subscription_sharing_user_unavailable: ["Your ChatGPT account or workspace is temporarily unavailable. Try again shortly.", true],
  chatpass_v2_scope_not_authorized: ["The granted ChatGPT permissions do not authorize this request. Check the app and grant configuration.", false],
  chatpass_v2_invalid_authorization_context: ["The ChatGPT authorization context does not permit this request. Check the app and grant configuration.", false],
  invalid_client: ["ChatGPT rejected the app's client configuration. Check the saved registration before trying again.", false],
  invalid_grant: ["ChatGPT did not accept this authorization grant. Start sign-in again with the saved connection.", false],
  invalid_refresh_token: ["Your ChatGPT connection can no longer be renewed. Sign in again.", false],
  token_expired: ["Your ChatGPT connection can no longer be renewed. Sign in again.", false],
  refresh_token_expired: ["Your ChatGPT connection can no longer be renewed. Sign in again.", false],
  refresh_token_invalidated: ["Your ChatGPT connection can no longer be renewed. Sign in again.", false],
  refresh_token_reused: ["Your ChatGPT connection can no longer be renewed. Sign in again.", false],
  invalid_token: ["ChatGPT did not accept this credential. Check the selected connection and its granted permissions.", false],
  invalid_api_key: ["ChatGPT did not accept this credential. Check the selected connection and its granted permissions.", false],
  access_denied: ["Sign-in was not completed. You can try again when you are ready.", false],
  model_not_found: ["This model is not available for your ChatGPT connection. Choose a supported model.", false]
};
var LEGACY_CODES = {
  subscription_sharing_v2_user_not_eligible: "subscription_sharing_user_not_eligible",
  subscription_sharing_v2_route_not_supported: "subscription_sharing_route_not_supported",
  subscription_sharing_v2_invalid_user: "subscription_sharing_invalid_user",
  subscription_sharing_v2_user_unavailable: "subscription_sharing_user_unavailable"
};
var REQUEST_FIELDS = {
  input: "input",
  model: "model",
  instructions: "instructions",
  store: "storage setting",
  stream: "streaming setting",
  tools: "tools",
  background: "background setting",
  conversation: "conversation setting"
};
var SHAPE_FIELDS = /* @__PURE__ */ new Set(["error", "detail", "code", "message", "type", "param", "loc", "input", "ctx", "response", "status", "request_id"]);
function shapeOf(value, depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) return depth < 3 ? `[${value.length ? shapeOf(value[0], depth + 1) : ""}]` : "array";
  if (!isObject(value)) return typeof value;
  if (depth >= 3) return "object";
  const fields = Object.entries(value).filter(([key]) => SHAPE_FIELDS.has(key)).slice(0, 12);
  const unknownCount = Object.keys(value).length - fields.length;
  return `{${[
    ...fields.map(([key, child]) => `${key}:${key === "input" || key === "ctx" ? "redacted" : shapeOf(child, depth + 1)}`),
    ...unknownCount ? [`other:${unknownCount}`] : []
  ].join(",")}}`;
}
function safeIdentifier(value, maxLength = 160) {
  return typeof value === "string" && value.length <= maxLength && /^[a-zA-Z0-9_][a-zA-Z0-9_.:[\]-]*$/.test(value) ? value : void 0;
}
function invalidRequest(detail) {
  const issues = Array.isArray(detail.detail) ? detail.detail.filter(isObject) : [detail];
  for (const issue of issues) {
    const locations = Array.isArray(issue.loc) ? issue.loc : [issue.param];
    const field = locations.find((value) => typeof value === "string" && Object.hasOwn(REQUEST_FIELDS, value));
    if (field === "input" && issue.type === "list_type") {
      return "ChatGPT requires input as a list of messages. Update the app's request format.";
    }
    if (field) return `ChatGPT rejected the request's ${REQUEST_FIELDS[field]}. Check its format and supported values.`;
  }
  return "ChatGPT rejected this request. Check its input, model, and supported options.";
}
function apiError(body, status, requestId) {
  let detail = isObject(body) ? body : {};
  for (let depth = 0; depth < 4; depth += 1) {
    if (isObject(detail.error)) detail = detail.error;
    else if (isObject(detail.detail)) detail = detail.detail;
    else break;
  }
  const code = safeIdentifier(typeof detail.error === "string" ? detail.error : detail.code, 100) ?? "api_error";
  const safeRequestId = safeIdentifier(requestId);
  const param = safeIdentifier(detail.param);
  const diagnostics = {
    responseShape: shapeOf(body),
    ...safeRequestId ? { requestId: safeRequestId } : {},
    ...param ? { param } : {}
  };
  const error = (message, retryable = false) => new ChatGPTError(code, message, retryable, status, diagnostics);
  const known = API_ERRORS[code] ?? API_ERRORS[LEGACY_CODES[code] ?? ""];
  if (known) return error(known[0], known[1]);
  if (code === "subscription_sharing_v2_client_not_enabled") return error("This app is not enabled for token sharing. Contact the app developer.");
  if (status === 400 || status === 422 || code === "invalid_request_error" || code === "invalid_request") return error(invalidRequest(detail));
  if (status === 401) return error("ChatGPT did not accept the selected connection's signed identity or direct permission. Check the profile and granted scopes.");
  if (status === 403) return error("A ChatGPT policy or permission restriction prevented this request. Check the app's configuration and permitted serving region.");
  if (status === 429) return error("Too many requests. Wait a moment before trying again.", true);
  if (status && status >= 500) return error("ChatGPT is temporarily unavailable. Try again shortly.", true);
  return error("ChatGPT could not complete this request.");
}
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function asError(error) {
  if (error instanceof ChatGPTError) return error;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return new ChatGPTError("cancelled", "The request was cancelled.");
  }
  return new ChatGPTError("connection_error", "The connection could not be completed. Try again.", true);
}
function requiresReauthentication(error) {
  return ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"].includes(error.code);
}
async function fetchRemote(url, init = {}, timeoutMs = 3e4) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    return await fetch(url, { ...init, signal, redirect: "error" });
  } catch {
    if (init.signal?.aborted) throw new ChatGPTError("cancelled", "The request was cancelled.");
    throw new ChatGPTError("network_error", "Could not reach ChatGPT. Check your connection and try again.", true);
  }
}
async function jsonResponse(response) {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
      throw asError(error);
    }
    if (!response.ok) throw apiError(void 0, response.status, response.headers.get("x-request-id"));
    throw new ChatGPTError("invalid_response", "ChatGPT returned an unexpected response. Try again.", true, response.status);
  }
}

// openai-siwc-devkit/packages/local/src/models.ts
async function listModels(accessToken, signal) {
  const response = await fetchRemote("https://api.openai.com/v1/models", {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal
  });
  const body = await jsonResponse(response);
  if (!response.ok) throw apiError(body, response.status, response.headers.get("x-request-id"));
  if (!isObject(body) || !Array.isArray(body.models)) {
    throw new ChatGPTError("invalid_model_catalog", "ChatGPT returned an unexpected model catalog. Try again.", true, response.status);
  }
  const result = [];
  for (const model of body.models) {
    if (!isObject(model) || model.visibility !== "list") continue;
    if (typeof model.slug !== "string" || !model.slug.trim() || model.slug.length > 200 || typeof model.display_name !== "string" || !model.display_name.trim() || model.display_name.length > 200) {
      throw new ChatGPTError("invalid_model_catalog", "ChatGPT returned an incomplete model listing. Try again.", true, response.status);
    }
    result.push({ slug: model.slug, displayName: model.display_name });
  }
  return result;
}

// openai-siwc-devkit/packages/local/src/oauth.ts
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
var ISSUER = "https://auth.openai.com";
var RESOURCE = "https://api.openai.com/v1";
var SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
var CALLBACK_PATH = "/auth/callback";
var randomValue = () => randomBytes(32).toString("base64url");
var discoveryPromise;
var keySets = /* @__PURE__ */ new Map();
async function discovery() {
  discoveryPromise ??= (async () => {
    const response = await fetchRemote(`${ISSUER}/.well-known/openid-configuration`);
    const data = await jsonResponse(response);
    if (!response.ok || !isObject(data) || data.issuer !== ISSUER) {
      throw new ChatGPTError("discovery_failed", "ChatGPT sign-in configuration could not be verified.", true);
    }
    for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri", "revocation_endpoint"]) {
      const value = data[key];
      if (key === "revocation_endpoint" && value === void 0) continue;
      if (typeof value !== "string" || new URL(value).origin !== ISSUER) {
        throw new ChatGPTError("discovery_failed", "ChatGPT sign-in configuration could not be verified.", true);
      }
    }
    return data;
  })().catch((error) => {
    discoveryPromise = void 0;
    throw error;
  });
  return discoveryPromise;
}
var identityVerificationUnavailable = () => new ChatGPTError("identity_verification_unavailable", "ChatGPT identity verification is temporarily unavailable. Your connection has been preserved. Try again shortly.", true);
async function verifyIdentity(idToken, clientId, nonce, receivedAt) {
  const config = await discovery().catch(() => {
    throw identityVerificationUnavailable();
  });
  let keys = keySets.get(config.jwks_uri);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(config.jwks_uri), {
      timeoutDuration: 15e3,
      // Classify failures at the retrieval boundary, before JOSE verifies the
      // token. An unavailable key service does not establish an invalid identity.
      [customFetch]: async (url, options) => {
        try {
          const response = await fetchRemote(url, options, 15e3);
          if (response.status !== 200) throw identityVerificationUnavailable();
          const body = await jsonResponse(response);
          if (!isObject(body) || !Array.isArray(body.keys)) throw identityVerificationUnavailable();
          return Response.json(body);
        } catch {
          throw identityVerificationUnavailable();
        }
      }
    });
    keySets.set(config.jwks_uri, keys);
  }
  try {
    const resolver = keys;
    const { payload } = await jwtVerify(idToken, async (header, token) => {
      try {
        return await resolver(header, token);
      } catch {
        if (keySets.get(config.jwks_uri) === resolver) keySets.delete(config.jwks_uri);
        throw identityVerificationUnavailable();
      }
    }, {
      issuer: config.issuer,
      audience: clientId,
      algorithms: ["RS256"],
      clockTolerance: 5,
      requiredClaims: ["iss", "aud", "exp", "iat", "sub"],
      // The encrypted checkpoint records when this response was received. An
      // outage may outlast its ID token, without invalidating its refresh token.
      ...receivedAt === void 0 ? {} : { currentDate: new Date(receivedAt) }
    });
    if (typeof payload.sub !== "string" || !payload.sub || nonce !== void 0 && payload.nonce !== nonce || payload.azp !== void 0 && payload.azp !== clientId || Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId) {
      throw new Error("invalid identity");
    }
    return {
      subject: payload.sub,
      identity: {
        ...typeof payload.name === "string" ? { name: payload.name } : {},
        ...typeof payload.email === "string" ? { email: payload.email } : {}
      }
    };
  } catch (error) {
    if (error instanceof ChatGPTError && error.code === "identity_verification_unavailable") throw error;
    throw new ChatGPTError("invalid_id_token", "The ChatGPT identity could not be verified. Please sign in again.");
  }
}
async function tokenRequest(body, signal) {
  const config = await discovery();
  signal.throwIfAborted();
  const response = await fetchRemote(config.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    signal
  });
  const data = await jsonResponse(response);
  if (!response.ok) throw apiError(data, response.status, response.headers.get("x-request-id"));
  if (!isObject(data)) throw new ChatGPTError("invalid_token_response", "ChatGPT returned an invalid token response. Please sign in again.");
  return data;
}
function tokenFields(data, requireRefresh = false) {
  if (typeof data.scope !== "string") {
    throw new ChatGPTError("invalid_token_response", "ChatGPT did not confirm the granted permissions. Please sign in again.");
  }
  const scopes = data.scope.split(/\s+/).filter(Boolean);
  let credentials;
  if (typeof data.access_token === "string" && data.access_token) {
    if (typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer" || typeof data.expires_in !== "number" || !Number.isFinite(Date.now() + data.expires_in * 1e3) || data.expires_in <= 0 || (requireRefresh || scopes.includes("offline_access")) && (typeof data.refresh_token !== "string" || !data.refresh_token)) {
      throw new ChatGPTError("invalid_token_response", "ChatGPT returned incomplete credentials. Please sign in again.");
    }
    credentials = {
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1e3,
      ...typeof data.refresh_token === "string" && data.refresh_token ? { refreshToken: data.refresh_token } : {},
      ...typeof data.earliest_refresh_at === "string" || typeof data.earliest_refresh_at === "number" ? { earliestRefreshAt: data.earliest_refresh_at } : {}
    };
  } else if (requireRefresh || scopes.includes("offline_access") || scopes.includes("chatgpt.tokens.use.direct")) {
    throw new ChatGPTError("invalid_token_response", "ChatGPT did not return the requested credentials. Please sign in again.");
  }
  return { scopes, ...credentials ? { credentials } : {} };
}
async function defaultOpenBrowser(url) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32" : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", shell: false });
    child.once("error", () => reject(new ChatGPTError("browser_unavailable", "The browser could not be opened. Check your default browser and try again.")));
    child.once("exit", (code) => code === 0 ? resolve() : reject(new ChatGPTError("browser_unavailable", "The browser could not be opened. Check your default browser and try again.")));
  });
}
async function listenForCallback(port, state, savedClientId, signal) {
  let complete;
  let fail;
  let settled = false;
  const result = new Promise((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  void result.catch(() => void 0);
  let selectedPort = port;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    if (value instanceof ChatGPTError) fail(value);
    else complete(value);
  };
  const script = 'history.replaceState(null, "", "/auth/complete");';
  const scriptHash = createHash("sha256").update(script).digest("base64");
  const handler = (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`);
    let url;
    try {
      url = new URL(request.url ?? "/", `http://127.0.0.1:${selectedPort}`);
    } catch {
      response.writeHead(400).end("Invalid request");
      return;
    }
    if (request.method !== "GET" || request.headers.host !== `127.0.0.1:${selectedPort}` || url.origin !== `http://127.0.0.1:${selectedPort}` || url.pathname !== CALLBACK_PATH || settled) {
      response.writeHead(404).end("Not found");
      return;
    }
    const returnedState = Buffer.from(url.searchParams.get("state") ?? "");
    const expectedState = Buffer.from(state);
    if (url.searchParams.getAll("state").length !== 1 || returnedState.length !== expectedState.length || !timingSafeEqual(returnedState, expectedState)) {
      response.writeHead(400).end("Invalid sign-in state. Return to the browser tab that started sign-in.");
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Return to your app</title><style>body{font:17px system-ui;max-width:32rem;margin:18vh auto;padding:24px;color:#202123}h1{font-size:26px}</style><h1>Return to your app</h1><p>The app will finish checking your ChatGPT connection. You can close this tab.</p><script>${script}</script></html>`);
    if (url.searchParams.has("error")) {
      finish(apiError({ error: url.searchParams.get("error") }));
      return;
    }
    const code = url.searchParams.get("code");
    const returnedClientId = url.searchParams.get("client_id");
    const clientId = returnedClientId ?? savedClientId;
    if (!code || url.searchParams.getAll("code").length !== 1 || url.searchParams.getAll("client_id").length > 1 || !clientId || !/^[a-zA-Z0-9_-]{1,200}$/.test(clientId) || clientId === "dynamic_agent_client" || savedClientId !== void 0 && returnedClientId !== null && savedClientId !== returnedClientId) {
      finish(new ChatGPTError("registration_incomplete", "ChatGPT did not complete app registration. Please try signing in again."));
      return;
    }
    finish({ code, clientId });
  };
  const server = createServer(handler);
  server.requestTimeout = 15e3;
  server.headersTimeout = 1e4;
  const close = () => {
    signal.removeEventListener("abort", abort);
    server.close();
    server.closeAllConnections();
  };
  const abort = () => {
    finish(new ChatGPTError("cancelled", "Sign-in was cancelled."));
    close();
  };
  try {
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen({ port: selectedPort, host: "127.0.0.1" }, () => {
          server.removeListener("error", reject);
          server.on("error", () => finish(new ChatGPTError("callback_failed", "The local sign-in listener stopped. Please try again.")));
          const address = server.address();
          if (address && typeof address !== "string") selectedPort = address.port;
          resolve();
        });
      });
    } catch {
      throw new ChatGPTError("callback_port_unavailable", "The sign-in port is unavailable. Close another copy of the app or choose a different redirect port.");
    }
    signal.addEventListener("abort", abort, { once: true });
    signal.throwIfAborted();
    return { result, close, redirectUri: `http://127.0.0.1:${selectedPort}${CALLBACK_PATH}` };
  } catch (error) {
    close();
    throw error;
  }
}
async function authorize(config, previous, hostId, signal, options = {}) {
  const state = randomValue();
  const nonce = randomValue();
  const verifier = randomValue();
  const provider = await discovery();
  signal.throwIfAborted();
  const listener = await listenForCallback(config.redirectPort, state, previous?.clientId, signal);
  try {
    const authorization = new URL(provider.authorization_endpoint);
    authorization.search = new URLSearchParams({
      client_id: previous?.clientId ?? "dynamic_agent_client",
      response_type: "code",
      redirect_uri: listener.redirectUri,
      scope: SCOPES,
      resource: RESOURCE,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url")
    }).toString();
    if (config.sendHostId) authorization.searchParams.set("ext_agent_host_id", hostId);
    if (!previous?.clientId) authorization.searchParams.set("agent_name_hint", config.appName);
    if (previous?.identity?.email) authorization.searchParams.set("login_hint", previous.identity.email);
    if (options.reconsent) authorization.searchParams.set("prompt", "consent");
    await (config.openBrowser ?? defaultOpenBrowser)(authorization.toString());
    const callback = await listener.result;
    await options.onRegistration?.(callback.clientId);
    const data = await tokenRequest(new URLSearchParams({
      grant_type: "authorization_code",
      client_id: callback.clientId,
      code: callback.code,
      code_verifier: verifier,
      redirect_uri: listener.redirectUri,
      resource: RESOURCE
    }), signal);
    if (typeof data.id_token !== "string") throw new ChatGPTError("invalid_id_token", "ChatGPT did not return a verifiable identity. Please try signing in again.");
    const identity = await verifyIdentity(data.id_token, callback.clientId, nonce);
    if (previous?.subject && identity.subject !== previous.subject) {
      throw new ChatGPTError("account_mismatch", "This sign-in returned a different ChatGPT account. Choose the original account or add a separate profile.");
    }
    signal.throwIfAborted();
    return {
      version: 1,
      clientId: callback.clientId,
      status: "connected",
      savedAt: (/* @__PURE__ */ new Date()).toISOString(),
      profileIdToken: data.id_token,
      ...identity,
      ...tokenFields(data)
    };
  } finally {
    listener.close();
  }
}
async function refreshConnection(previous, signal, persistRotation) {
  let rotation = previous.pendingRefresh;
  let fields;
  if (rotation) {
    fields = { scopes: rotation.scopes, credentials: rotation.credentials };
  } else {
    if (!previous.credentials?.refreshToken) throw new ChatGPTError("invalid_grant", "Your ChatGPT connection has expired. Sign in again.");
    const data = await tokenRequest(new URLSearchParams({
      grant_type: "refresh_token",
      client_id: previous.clientId,
      refresh_token: previous.credentials.refreshToken,
      resource: RESOURCE
    }), signal);
    fields = tokenFields({ ...data, scope: data.scope ?? previous.scopes.join(" ") }, true);
    if (data.id_token !== void 0 && (typeof data.id_token !== "string" || !data.id_token)) {
      throw new ChatGPTError("invalid_id_token", "ChatGPT returned an invalid refreshed identity. Please sign in again.");
    }
    if (typeof data.id_token === "string" && fields.credentials) {
      rotation = { credentials: fields.credentials, scopes: fields.scopes, idToken: data.id_token, receivedAt: Date.now() };
      await persistRotation(rotation);
    }
  }
  let verifiedIdentity;
  if (rotation) {
    verifiedIdentity = await verifyIdentity(rotation.idToken, previous.clientId, void 0, rotation.receivedAt);
    if (verifiedIdentity.subject !== previous.subject) throw new ChatGPTError("account_mismatch", "The refreshed ChatGPT identity does not match this profile. Sign in to the original account again.");
  }
  const { pendingRefresh: _pendingRefresh, ...verified } = previous;
  return {
    ...verified,
    ...fields,
    ...verifiedIdentity && rotation ? { ...verifiedIdentity, profileIdToken: rotation.idToken } : {},
    status: "connected",
    savedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function revokeConnection(connection) {
  if (!connection.credentials && !connection.pendingRefresh) return;
  const revocationFailed = () => new ChatGPTError("revocation_failed", "Local credentials were removed, but remote disconnection could not be confirmed. Disconnect the app in ChatGPT Settings.", true);
  const token = connection.pendingRefresh?.credentials.refreshToken ?? connection.credentials?.refreshToken;
  if (!token) throw revocationFailed();
  const provider = await discovery().catch(() => {
    throw revocationFailed();
  });
  if (!provider.revocation_endpoint) throw revocationFailed();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let retryable = false;
    try {
      const response = await fetchRemote(provider.revocation_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token, token_type_hint: "refresh_token", client_id: connection.clientId })
      }, 1e4);
      await response.body?.cancel().catch(() => void 0);
      if (response.status === 200) return;
      retryable = response.status >= 500;
    } catch (error) {
      retryable = error instanceof ChatGPTError && error.code === "network_error";
    }
    if (!retryable || attempt === 1) break;
    await delay(300);
  }
  throw revocationFailed();
}

// openai-siwc-devkit/packages/local/src/responses.ts
import OpenAI from "openai";
async function streamResponse(accessToken, options, signal) {
  const input = typeof options.input === "string" ? [{ role: "user", content: options.input }] : options.input;
  if (!Array.isArray(input) || input.some(
    (message) => !isObject(message) || !["user", "assistant", "developer"].includes(String(message.role)) || typeof message.content !== "string"
  )) {
    throw new ChatGPTError("invalid_request", "Use text messages with user, assistant, or developer roles. Put system guidance in instructions.");
  }
  const client = new OpenAI({
    apiKey: accessToken,
    baseURL: "https://api.openai.com/v1",
    organization: null,
    project: null,
    // Keep the SDK's default without inheriting OPENAI_LOG=debug, which can log clipboard text.
    logLevel: "warn",
    // Report ChatGPT sharing-limit errors immediately instead of retrying HTTP 429s.
    maxRetries: 0,
    // A redirect can forward the clipboard body to another origin.
    fetchOptions: { redirect: "error" },
    // Also prevent OPENAI_CUSTOM_HEADERS from replacing this account's credentials or tenant.
    defaultHeaders: {
      authorization: `Bearer ${accessToken}`,
      "openai-organization": null,
      "openai-project": null
    }
  });
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(18e4)]);
  let response;
  try {
    const result = await client.responses.create({
      model: options.model,
      input: input.map((message) => ({ role: message.role, content: message.content })),
      ...options.instructions !== void 0 ? { instructions: options.instructions } : {},
      // AI Inbox requests a fixed effort for on-demand task analysis.
      ...options.reasoningEffort !== void 0 ? { reasoning: { effort: options.reasoningEffort } } : {},
      store: false,
      stream: true
    }, { signal: requestSignal, headers: { accept: "text/event-stream" } }).withResponse();
    response = result.response;
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!response.body || contentType && contentType !== "text/event-stream") {
      await response.body?.cancel();
      throw new ChatGPTError("invalid_stream", "ChatGPT did not return the expected response stream.", true, response.status);
    }
    let completion;
    let text = "";
    for await (const event of result.data) {
      requestSignal.throwIfAborted();
      if (!isObject(event)) continue;
      if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
        text += event.delta;
        if (text.length > 16 * 1024 * 1024) throw new ChatGPTError("response_too_large", "The response was too large. Try a smaller request.");
        options.onDelta?.(event.delta);
      } else if (event.type === "response.failed" || event.type === "error") {
        const detail = event.type === "response.failed" ? event.response : event;
        throw apiError(detail, response.status, result.request_id);
      } else if (event.type === "response.incomplete") {
        throw new ChatGPTError("response_incomplete", "ChatGPT stopped before completing the response. You can keep the partial text or try again.", true);
      } else if (event.type === "response.completed") {
        completion = event.response ?? {};
        break;
      }
    }
    requestSignal.throwIfAborted();
    if (!completion) throw new ChatGPTError("stream_interrupted", "The response ended before completion. You can keep the partial text or try again.", true);
    return { text, model: completion.model, effort: completion.reasoning?.effort };
  } catch (error) {
    if (signal.aborted) throw new ChatGPTError("cancelled", "The response was cancelled.");
    if (error instanceof ChatGPTError) throw error;
    if (error instanceof OpenAI.APIError && !(error instanceof OpenAI.APIConnectionError) && !(error instanceof OpenAI.APIUserAbortError)) {
      const detail = typeof error.error === "string" ? { error: error.error } : error.error;
      throw apiError(detail, error.status ?? response?.status, error.requestID ?? response?.headers.get("x-request-id"));
    }
    if (!response) throw new ChatGPTError("network_error", "Could not reach ChatGPT. Check your connection and try again.", true);
    if (error instanceof SyntaxError) throw new ChatGPTError("invalid_stream", "The response stream contained an invalid event. Try again.", true);
    throw new ChatGPTError("stream_interrupted", "The connection was interrupted. You can keep the partial text or try again.", true);
  }
}

// openai-siwc-devkit/packages/local/src/storage.ts
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay2 } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { AsyncLocalStorage } from "node:async_hooks";
var MAX_FILE_BYTES = 2 * 1024 * 1024;
function hasCode(error, code) {
  return error instanceof Error && "code" in error && error.code === code;
}
function validateRecord(value) {
  if (!isObject(value) || value.version !== 1 || typeof value.clientId !== "string" || !value.clientId || value.clientId === "dynamic_agent_client" || !["connected", "disconnected", "reauth_required"].includes(String(value.status)) || !Array.isArray(value.scopes) || !value.scopes.every((scope) => typeof scope === "string") || typeof value.savedAt !== "string") {
    throw new ChatGPTError("storage_invalid", "Saved ChatGPT credentials could not be read. Restore the credential file before signing in.");
  }
  if (value.subject !== void 0 && typeof value.subject !== "string") throw new ChatGPTError("storage_invalid", "Saved ChatGPT identity is invalid. Restore the credential file before signing in.");
  if (value.identity !== void 0 && (!isObject(value.identity) || value.identity.name !== void 0 && typeof value.identity.name !== "string" || value.identity.email !== void 0 && typeof value.identity.email !== "string")) {
    throw new ChatGPTError("storage_invalid", "Saved ChatGPT identity is invalid. Restore the credential file before signing in.");
  }
  if (value.credentials !== void 0 && (!isObject(value.credentials) || typeof value.credentials.accessToken !== "string" || !value.credentials.accessToken || typeof value.credentials.expiresAt !== "number" || !Number.isFinite(value.credentials.expiresAt) || value.credentials.refreshToken !== void 0 && typeof value.credentials.refreshToken !== "string")) {
    throw new ChatGPTError("storage_invalid", "Saved ChatGPT credentials are invalid. Restore the credential file before signing in.");
  }
  if (value.profileIdToken !== void 0 && (typeof value.profileIdToken !== "string" || !value.profileIdToken)) {
    throw new ChatGPTError("storage_invalid", "Saved ChatGPT identity is invalid. Restore the credential file before signing in.");
  }
  if (value.pendingRefresh !== void 0) {
    const pending = value.pendingRefresh;
    if (!isObject(pending) || value.status !== "connected" || !value.credentials || typeof pending.idToken !== "string" || !pending.idToken || typeof pending.receivedAt !== "number" || !Number.isSafeInteger(pending.receivedAt) || pending.receivedAt <= 0 || pending.receivedAt > Date.now() + 5e3 || !Array.isArray(pending.scopes) || !pending.scopes.every((scope) => typeof scope === "string") || !isObject(pending.credentials) || typeof pending.credentials.accessToken !== "string" || !pending.credentials.accessToken || typeof pending.credentials.refreshToken !== "string" || !pending.credentials.refreshToken || typeof pending.credentials.expiresAt !== "number" || !Number.isFinite(pending.credentials.expiresAt) || pending.credentials.earliestRefreshAt !== void 0 && typeof pending.credentials.earliestRefreshAt !== "string" && typeof pending.credentials.earliestRefreshAt !== "number") {
      throw new ChatGPTError("storage_invalid", "The pending ChatGPT connection is invalid. Restore the credential file before signing in.");
    }
  }
  return value;
}
function validateState(value) {
  const invalid = () => new ChatGPTError("storage_invalid", "Saved ChatGPT profiles could not be read. Restore the credential file before signing in.");
  if (!isObject(value) || value.version !== 2 || !Array.isArray(value.profiles) || !Array.isArray(value.pendingRegistrations)) throw invalid();
  const entries = [...value.profiles, ...value.pendingRegistrations];
  const ids = /* @__PURE__ */ new Set();
  const labels = /* @__PURE__ */ new Set();
  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.id !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(entry.id) || typeof entry.label !== "string" || !entry.label.trim() || entry.label.length > 120 || /[\u0000-\u001f]/.test(entry.label) || typeof entry.clientId !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(entry.clientId) || entry.clientId === "dynamic_agent_client" || typeof entry.savedAt !== "string" || ids.has(entry.id) || labels.has(entry.label)) throw invalid();
    ids.add(entry.id);
    labels.add(entry.label);
  }
  for (const profile of value.profiles) {
    validateRecord(profile);
    if (profile.requiresNewRegistration !== void 0 && typeof profile.requiresNewRegistration !== "boolean") throw invalid();
  }
  if (value.activeProfileId !== void 0 && (typeof value.activeProfileId !== "string" || !value.profiles.some((profile) => profile.id === value.activeProfileId))) throw invalid();
  return value;
}
var ConnectionStore = class {
  directory;
  #filename;
  #lock;
  #hostFilename;
  #encryption;
  #context = new AsyncLocalStorage();
  constructor(directory, encryption) {
    if (!encryption || typeof encryption.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(encryption.id) || typeof encryption.isAvailable !== "function" || typeof encryption.encrypt !== "function" || typeof encryption.decrypt !== "function") {
      throw new ChatGPTError("invalid_config", "Provide an OS-backed credential encryption provider in the local process.");
    }
    this.directory = directory;
    this.#encryption = encryption;
    this.#filename = join(directory, "chatgpt-auth.json");
    this.#lock = join(directory, ".chatgpt-auth.lock");
    this.#hostFilename = join(directory, "chatgpt-host.json");
  }
  async #prepare() {
    await mkdir(this.directory, { recursive: true, mode: 448 });
    const info = await lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new ChatGPTError("storage_unsafe", "ChatGPT storage must be a private directory, not a symbolic link.");
    }
    if (process.platform !== "win32") {
      if (process.getuid && info.uid !== process.getuid()) throw new ChatGPTError("storage_unsafe", "ChatGPT storage must belong to the current user.");
      await chmod(this.directory, 448);
    }
  }
  async withLock(operation, signal) {
    const context = { compromised: false };
    let release;
    try {
      await this.#prepare();
      const started = Date.now();
      for (; ; ) {
        signal?.throwIfAborted();
        try {
          release = await lockfile.lock(this.directory, {
            lockfilePath: this.#lock,
            stale: 12e4,
            update: 2e4,
            retries: 0,
            onCompromised: () => {
              context.compromised = true;
            }
          });
          break;
        } catch (error) {
          if (!hasCode(error, "ELOCKED")) throw error;
          if (Date.now() - started > 45e3) {
            throw new ChatGPTError("storage_busy", "Another app process is updating this ChatGPT connection. Try again shortly.", true);
          }
          await delay2(100, void 0, signal ? { signal } : {});
        }
      }
      signal?.throwIfAborted();
      const value = await this.#context.run(context, operation);
      if (context.compromised) throw new ChatGPTError("storage_lock_lost", "The credential storage lock was interrupted. Close other copies of the app and reconnect.");
      return value;
    } catch (error) {
      if (error instanceof ChatGPTError) throw error;
      if (signal?.aborted) throw new ChatGPTError("cancelled", "The request was cancelled.");
      throw new ChatGPTError("storage_error", "ChatGPT credentials could not be saved securely. Check the app's storage permissions.");
    } finally {
      if (release && !context.compromised) {
        try {
          await release();
        } catch {
          throw new ChatGPTError("storage_lock_lost", "The credential storage lock was interrupted. Close other copies of the app and reconnect.");
        }
      }
    }
  }
  #assertLocked() {
    const context = this.#context.getStore();
    if (!context || context.compromised) throw new ChatGPTError("storage_lock_lost", "The credential storage lock was interrupted. Close other copies of the app and reconnect.");
  }
  async #requireEncryption() {
    let available = false;
    try {
      available = await this.#encryption.isAvailable() === true;
    } catch {
    }
    if (!available) throw new ChatGPTError("storage_encryption_unavailable", "Secure credential storage is unavailable. Unlock your OS credential store and try again. Saved credentials have been preserved.", true);
  }
  async #readFile(filename) {
    this.#assertLocked();
    try {
      const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
      const file = await open(filename, constants.O_RDONLY | noFollow);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_FILE_BYTES || process.platform !== "win32" && ((info.mode & 63) !== 0 || process.getuid && info.uid !== process.getuid())) {
          throw new ChatGPTError("storage_unsafe", "Saved ChatGPT credentials must be a private, owner-only file.");
        }
        return JSON.parse(await file.readFile("utf8"));
      } finally {
        await file.close();
      }
    } catch (error) {
      if (hasCode(error, "ENOENT")) return void 0;
      if (error instanceof ChatGPTError) throw error;
      throw new ChatGPTError("storage_invalid", "Saved ChatGPT credentials could not be read. Check the app's storage permissions.");
    }
  }
  async read() {
    this.#assertLocked();
    await this.#requireEncryption();
    const value = await this.#readFile(this.#filename);
    if (value === void 0) return void 0;
    if (isObject(value) && value.version === 3) {
      if (typeof value.provider !== "string" || typeof value.ciphertext !== "string" || !value.ciphertext || Buffer.from(value.ciphertext, "base64").toString("base64") !== value.ciphertext) {
        throw new ChatGPTError("storage_encrypted_invalid", "The encrypted credential file is damaged. Restore the file before signing in. Saved credentials have been preserved.");
      }
      if (value.provider !== this.#encryption.id) {
        throw new ChatGPTError("storage_provider_mismatch", "Use the credential encryption provider that created this file. Saved credentials have been preserved.");
      }
      try {
        const plaintext = await this.#encryption.decrypt(Buffer.from(value.ciphertext, "base64"));
        if (typeof plaintext !== "string") throw new Error("Invalid decryption result");
        return validateState(JSON.parse(plaintext));
      } catch {
        throw new ChatGPTError("storage_decryption_failed", "Saved credentials could not be decrypted. Restore access to your OS credential store or restore the credential file. Saved credentials have been preserved.");
      }
    }
    if (isObject(value) && value.version === 1) {
      const connection = validateRecord(value);
      const id = randomUUID();
      const migrated2 = {
        version: 2,
        activeProfileId: id,
        profiles: [{ ...connection, id, label: "Connection 1", requiresNewRegistration: true }],
        pendingRegistrations: []
      };
      await this.write(migrated2);
      return migrated2;
    }
    if (!isObject(value) || value.version !== 2) {
      throw new ChatGPTError("storage_encrypted_invalid", "The saved credential format is not supported. Restore the file or use the app version that created it. Saved credentials have been preserved.");
    }
    const migrated = validateState(value);
    await this.write(migrated);
    return migrated;
  }
  /** This file belongs to the runtime, independently of login/profile files. */
  async getHostId() {
    this.#assertLocked();
    await this.#requireEncryption();
    let value;
    try {
      value = await this.#readFile(this.#hostFilename);
    } catch (error) {
      if (error instanceof ChatGPTError && error.code === "storage_invalid") {
        throw new ChatGPTError("host_identity_invalid", "The saved runtime identity could not be read. Restore chatgpt-host.json before signing in.");
      }
      throw error;
    }
    if (value === void 0) {
      const id = `urn:uuid:${randomUUID()}`;
      await this.#writeFile(this.#hostFilename, { version: 1, id });
      return id;
    }
    if (!isObject(value) || value.version !== 1 || typeof value.id !== "string" || !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.id)) {
      throw new ChatGPTError("host_identity_invalid", "The saved runtime identity is invalid. Restore chatgpt-host.json before signing in.");
    }
    return value.id;
  }
  async write(record) {
    this.#assertLocked();
    await this.#requireEncryption();
    validateState(record);
    let ciphertext;
    try {
      ciphertext = await this.#encryption.encrypt(JSON.stringify(record));
      if (!(ciphertext instanceof Uint8Array) || ciphertext.byteLength === 0) throw new Error("Invalid encryption result");
    } catch {
      throw new ChatGPTError("storage_encryption_failed", "ChatGPT credentials could not be encrypted. Check your OS credential store and try again. Saved credentials have been preserved.", true);
    }
    await this.#writeFile(this.#filename, { version: 3, provider: this.#encryption.id, ciphertext: Buffer.from(ciphertext).toString("base64") });
  }
  async #writeFile(filename, value) {
    this.#assertLocked();
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized, "utf8") > MAX_FILE_BYTES) {
      throw new ChatGPTError("storage_too_large", "The encrypted credential file exceeds the supported size. Saved credentials have been preserved.");
    }
    const temporary = join(this.directory, `.chatgpt-auth.${randomUUID()}.tmp`);
    try {
      const file = await open(temporary, "wx", 384);
      try {
        await file.writeFile(serialized);
        await file.sync();
      } finally {
        await file.close();
      }
      this.#assertLocked();
      await rename(temporary, filename);
      if (process.platform !== "win32") {
        const directory = await open(this.directory, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } finally {
      await rm(temporary, { force: true });
    }
  }
};

// openai-siwc-devkit/packages/local/src/index.ts
var CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
var SHARING_SCOPE = "chatgpt.tokens.use.direct";
var emptyState = () => ({ version: 2, profiles: [], pendingRegistrations: [] });
var selectedProfile = (saved) => saved.profiles.find((profile) => profile.id === saved.activeProfileId);
function safeSession(saved) {
  const profile = selectedProfile(saved);
  if (!profile) return { status: "disconnected", sharing: false };
  return {
    status: profile.status,
    sharing: profile.status === "connected" && Boolean(profile.credentials) && profile.scopes.includes(SHARING_SCOPE),
    profileId: profile.id,
    profileLabel: profile.label,
    ...profile.identity ? { identity: { ...profile.identity } } : {},
    ...profile.pendingRefresh ? { error: identityVerificationUnavailable().toJSON() } : {}
  };
}
function safeProfiles(saved) {
  return [
    ...saved.profiles.map((profile) => ({
      id: profile.id,
      label: profile.label,
      status: profile.status,
      sharing: profile.status === "connected" && Boolean(profile.credentials) && profile.scopes.includes(SHARING_SCOPE),
      ...profile.identity ? { identity: { ...profile.identity } } : {},
      ...profile.requiresNewRegistration ? { requiresNewRegistration: true } : {}
    })),
    ...saved.pendingRegistrations.map((entry) => ({ id: entry.id, label: entry.label, status: "disconnected", sharing: false, pending: true }))
  ];
}
function withoutCredentials(profile, status) {
  const { credentials: _credentials, profileIdToken: _idToken, pendingRefresh: _pendingRefresh, ...metadata } = profile;
  return { ...metadata, status, scopes: [], savedAt: (/* @__PURE__ */ new Date()).toISOString() };
}
function pendingConnection(pending) {
  return { version: 1, clientId: pending.clientId, status: "disconnected", scopes: [], savedAt: pending.savedAt };
}
function connectionLabel(saved, requested) {
  const used = new Set([...saved.profiles, ...saved.pendingRegistrations].map((entry) => entry.label));
  if (requested !== void 0) {
    const label = requested.trim();
    if (!label || label.length > 100 || /[\u0000-\u001f]/.test(label)) throw new ChatGPTError("invalid_config", "Use a connection label between 1 and 100 characters.");
    if (!used.has(label)) return label;
    for (let number = 2; ; number++) if (!used.has(`${label} (${number})`)) return `${label} (${number})`;
  }
  for (let number = 1; ; number++) if (!used.has(`Connection ${number}`)) return `Connection ${number}`;
}
function createChatGPT(config) {
  if (!config.appName.trim() || config.appName.length > 120 || /[\u0000-\u001f]/.test(config.appName)) throw new ChatGPTError("invalid_config", "Provide a short, human-readable app name.");
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(config.appId)) throw new ChatGPTError("invalid_config", "Use a stable app ID containing lowercase letters, digits, dots, underscores, or hyphens.");
  if (!Number.isInteger(config.redirectPort) || config.redirectPort < 0 || config.redirectPort > 65535) throw new ChatGPTError("invalid_config", "Provide a valid loopback redirect port, or 0 to select an available port.");
  if (config.storageDir && !isAbsolute(config.storageDir)) throw new ChatGPTError("invalid_config", "ChatGPT storageDir must be an absolute path.");
  if (config.sendHostId !== void 0 && typeof config.sendHostId !== "boolean") throw new ChatGPTError("invalid_config", "sendHostId must be a boolean enabled only for a compatible authorization deployment.");
  const store = new ConnectionStore(config.storageDir ?? join2(homedir(), ".config", config.appId), config.credentialEncryption);
  const subscribers = /* @__PURE__ */ new Set();
  const requests = /* @__PURE__ */ new Set();
  let state = { status: "disconnected", sharing: false };
  let pendingSignIn;
  let changingProfile = false;
  let epoch = 0;
  const snapshot = () => structuredClone(state);
  const publish = (value) => {
    state = value;
    for (const listener of subscribers) {
      try {
        listener(snapshot());
      } catch {
      }
    }
    return snapshot();
  };
  const read = () => store.withLock(async () => await store.read() ?? emptyState());
  const cancelRequests = () => {
    epoch++;
    for (const request of requests) request.abort();
  };
  const assertIdle = () => {
    if (pendingSignIn || changingProfile) throw new ChatGPTError("connection_busy", "Finish the connection change before continuing.");
  };
  const credentialsForRequest = async (signal) => store.withLock(async () => {
    const saved = await store.read() ?? emptyState();
    let profile = selectedProfile(saved);
    if (!profile || profile.status !== "connected") throw new ChatGPTError("sign_in_required", "Sign in with ChatGPT to continue.");
    if (!profile.scopes.includes(SHARING_SCOPE)) throw new ChatGPTError("sharing_not_enabled", "You are signed in, but token sharing is disabled. Enable token sharing in your account settings to continue.");
    if (!profile.credentials) throw new ChatGPTError("sign_in_required", "Your ChatGPT connection has no usable credentials. Sign in again.");
    if (profile.pendingRefresh || profile.credentials.expiresAt <= Date.now() + 6e4) {
      const earliest = profile.credentials.earliestRefreshAt;
      const earliestMs = typeof earliest === "number" ? earliest * 1e3 : typeof earliest === "string" ? Date.parse(earliest) : 0;
      if (profile.pendingRefresh || earliestMs <= Date.now() || !Number.isFinite(earliestMs)) {
        try {
          signal.throwIfAborted();
          const refreshed = await refreshConnection(profile, AbortSignal.timeout(6e4), async (rotation) => {
            profile = { ...profile, pendingRefresh: rotation, savedAt: (/* @__PURE__ */ new Date()).toISOString() };
            saved.profiles = saved.profiles.map((entry) => entry.id === profile.id ? profile : entry);
            await store.write(saved);
          });
          profile = { ...refreshed, id: profile.id, label: profile.label, ...profile.requiresNewRegistration ? { requiresNewRegistration: true } : {} };
          saved.profiles = saved.profiles.map((entry) => entry.id === profile.id ? profile : entry);
          await store.write(saved);
        } catch (error) {
          const typed = asError(error);
          if (requiresReauthentication(typed) || ["invalid_id_token", "invalid_token_response", "account_mismatch"].includes(typed.code)) {
            const invalid = withoutCredentials(profile, "reauth_required");
            saved.profiles = saved.profiles.map((entry) => entry.id === invalid.id ? invalid : entry);
            await store.write(saved);
          }
          throw typed;
        }
      } else if (profile.credentials.expiresAt <= Date.now()) {
        throw new ChatGPTError("refresh_not_ready", "Your ChatGPT connection cannot refresh yet. Try again shortly.", true);
      }
    }
    if (profile.credentials && profile.credentials.expiresAt <= Date.now()) {
      throw new ChatGPTError("refresh_not_ready", "Your ChatGPT connection was recovered. Try the request again to renew it.", true);
    }
    if (!profile.scopes.includes(SHARING_SCOPE)) throw new ChatGPTError("sharing_not_enabled", "You are signed in, but token sharing is disabled. Enable token sharing in your account settings to continue.");
    if (!profile.credentials) throw new ChatGPTError("sign_in_required", "Your ChatGPT connection has no usable credentials. Sign in again.");
    return { accessToken: profile.credentials.accessToken, session: safeSession(saved) };
  }, signal);
  async function authenticated(operation, callerSignal) {
    assertIdle();
    const controller = new AbortController();
    requests.add(controller);
    const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    const currentEpoch = epoch;
    try {
      const connection = await credentialsForRequest(signal);
      signal.throwIfAborted();
      if (currentEpoch !== epoch) throw new ChatGPTError("cancelled", "The request was cancelled.");
      publish(connection.session);
      const result = await operation(connection.accessToken, signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      const typed = asError(error);
      if (typed.code !== "cancelled" && currentEpoch === epoch) {
        const saved = await read().catch(() => void 0);
        publish({ ...saved ? safeSession(saved) : state, error: typed.toJSON() });
      }
      throw typed;
    } finally {
      requests.delete(controller);
    }
  }
  return {
    async signIn(options = {}) {
      assertIdle();
      if (options.newProfile && options.profileId) throw new ChatGPTError("invalid_config", "Choose either a new profile or a saved profile.");
      const controller = new AbortController();
      pendingSignIn = controller;
      cancelRequests();
      const operation = epoch;
      const signals = [controller.signal, AbortSignal.timeout(10 * 6e4)];
      if (options.signal) signals.push(options.signal);
      const signal = AbortSignal.any(signals);
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (operation !== epoch) throw new ChatGPTError("cancelled", "Sign-in was cancelled.");
      };
      publish({ ...state, status: "connecting", error: void 0 });
      try {
        const prepared = await store.withLock(async () => {
          const saved2 = await store.read() ?? emptyState();
          const id = (!options.newProfile ? options.profileId ?? saved2.activeProfileId : void 0) ?? randomUUID2();
          const profile = saved2.profiles.find((entry) => entry.id === id);
          const pending = saved2.pendingRegistrations.find((entry) => entry.id === id);
          if (options.profileId && !profile && !pending) throw new ChatGPTError("profile_not_found", "The saved ChatGPT profile could not be found.");
          if (profile?.requiresNewRegistration) throw new ChatGPTError("registration_upgrade_required", "This connection was registered with the older localhost callback. Add an account to register the new 127.0.0.1 callback. Your existing connection is preserved.");
          const label = profile?.label ?? pending?.label ?? connectionLabel(saved2, options.label);
          const hostId = await store.getHostId();
          return { id, label, profile, previous: profile ?? (pending ? pendingConnection(pending) : void 0), hostId, activeProfileId: saved2.activeProfileId };
        }, signal);
        let previous = prepared.previous;
        let issuedClientId = previous?.clientId;
        let record;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            record = await authorize(config, previous, prepared.hostId, signal, {
              reconsent: options.reconsent,
              onRegistration: async (clientId) => {
                issuedClientId = clientId;
                await store.withLock(async () => {
                  assertCurrent();
                  const saved2 = await store.read() ?? emptyState();
                  const existing = saved2.profiles.find((entry) => entry.id === prepared.id);
                  if (existing) {
                    if (!prepared.profile || existing.clientId !== clientId || existing.savedAt !== prepared.profile.savedAt || existing.credentials?.accessToken !== prepared.profile.credentials?.accessToken) {
                      throw new ChatGPTError("connection_changed", "The selected ChatGPT connection changed during sign-in. Try again.");
                    }
                    return;
                  }
                  if (prepared.profile) throw new ChatGPTError("connection_changed", "The selected ChatGPT connection changed during sign-in. Try again.");
                  const pending = saved2.pendingRegistrations.find((entry) => entry.id === prepared.id);
                  if (pending && pending.clientId !== clientId) throw new ChatGPTError("connection_changed", "The pending registration changed. Select the profile and try again.");
                  if (!pending) {
                    saved2.pendingRegistrations.push({ id: prepared.id, label: connectionLabel(saved2, prepared.label), clientId, savedAt: (/* @__PURE__ */ new Date()).toISOString() });
                    await store.write(saved2);
                  }
                }, signal);
              }
            });
            break;
          } catch (error) {
            const typed = asError(error);
            if (typed.code !== "invalid_grant" || attempt !== 0 || !issuedClientId) throw typed;
            previous ??= pendingConnection({ id: prepared.id, label: prepared.label, clientId: issuedClientId, savedAt: (/* @__PURE__ */ new Date()).toISOString() });
          }
        }
        if (!record) throw new ChatGPTError("sign_in_failed", "ChatGPT sign-in could not be completed.");
        const result = record;
        const saved = await store.withLock(async () => {
          assertCurrent();
          const latest = await store.read() ?? emptyState();
          const current = latest.profiles.find((entry) => entry.id === prepared.id);
          if (latest.activeProfileId !== prepared.activeProfileId || prepared.profile && (!current || current.savedAt !== prepared.profile.savedAt || current.credentials?.accessToken !== prepared.profile.credentials?.accessToken)) {
            throw new ChatGPTError("connection_changed", "The selected ChatGPT connection changed during sign-in. Try again.");
          }
          const pending = latest.pendingRegistrations.find((entry) => entry.id === prepared.id);
          if (pending && pending.clientId !== result.clientId) throw new ChatGPTError("connection_changed", "The pending ChatGPT registration changed. Try again.");
          const profile = { ...result, id: prepared.id, label: current?.label ?? pending?.label ?? prepared.label };
          latest.profiles = [...latest.profiles.filter((entry) => entry.id !== profile.id), profile];
          latest.pendingRegistrations = latest.pendingRegistrations.filter((entry) => entry.id !== profile.id);
          latest.activeProfileId = profile.id;
          await store.write(latest);
          return latest;
        }, signal);
        return publish(safeSession(saved));
      } catch (error) {
        const typed = asError(error);
        if (operation === epoch) {
          const saved = await read().catch(() => emptyState());
          publish({ ...safeSession(saved), ...typed.code !== "cancelled" ? { error: typed.toJSON() } : {} });
        }
        throw typed;
      } finally {
        if (pendingSignIn === controller) pendingSignIn = void 0;
      }
    },
    cancelSignIn() {
      pendingSignIn?.abort();
    },
    async getSession() {
      if (pendingSignIn || changingProfile) return snapshot();
      try {
        const next = safeSession(await read());
        return publish({ ...next, ...state.profileId === next.profileId && state.error ? { error: state.error } : {} });
      } catch (error) {
        return publish({ status: "reauth_required", sharing: false, error: asError(error).toJSON() });
      }
    },
    async listProfiles() {
      return safeProfiles(await read());
    },
    async selectProfile(id) {
      assertIdle();
      changingProfile = true;
      cancelRequests();
      try {
        const saved = await store.withLock(async () => {
          const latest = await store.read() ?? emptyState();
          if (!latest.profiles.some((entry) => entry.id === id)) throw new ChatGPTError("profile_not_found", "The saved ChatGPT profile could not be found.");
          latest.activeProfileId = id;
          await store.write(latest);
          return latest;
        });
        return publish(safeSession(saved));
      } finally {
        changingProfile = false;
      }
    },
    subscribe(listener) {
      subscribers.add(listener);
      listener(snapshot());
      return () => {
        subscribers.delete(listener);
      };
    },
    async disconnect() {
      if (changingProfile) throw new ChatGPTError("connection_busy", "A connection change is already in progress.");
      changingProfile = true;
      cancelRequests();
      pendingSignIn?.abort();
      let revocationFailed = false;
      try {
        const saved = await store.withLock(async () => {
          const latest = await store.read() ?? emptyState();
          const profile = selectedProfile(latest);
          if (profile) {
            if (profile.credentials) {
              try {
                await revokeConnection(profile);
              } catch {
                revocationFailed = true;
              }
            }
            latest.profiles = latest.profiles.map((entry) => entry.id === profile.id ? withoutCredentials(profile, "disconnected") : entry);
            await store.write(latest);
          }
          return latest;
        });
        const error = revocationFailed ? new ChatGPTError("revocation_failed", "Local credentials were removed, but remote disconnection could not be confirmed. Disconnect the app in ChatGPT Settings.", true) : void 0;
        publish({ ...safeSession(saved), ...error ? { error: error.toJSON() } : {} });
        if (error) throw error;
      } finally {
        changingProfile = false;
      }
    },
    async listModels(options = {}) {
      return authenticated(listModels, options.signal);
    },
    async streamResponse(options) {
      if (!options.model.trim()) throw new ChatGPTError("invalid_request", "Choose a model before starting a request.");
      return authenticated((accessToken, signal) => streamResponse(accessToken, options, signal), options.signal);
    }
  };
}
export {
  CHATGPT_USAGE_URL,
  ChatGPTError,
  createChatGPT
};
