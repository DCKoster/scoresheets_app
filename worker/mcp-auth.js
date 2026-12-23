import { authenticateLogin } from './auth.js';
import { bind, digest, first, hex, HttpError, json, readText } from './http.js';

export const MCP_SCOPE = 'scoresheets:read';
const accessSeconds = 3600;
const refreshSeconds = 30 * 24 * 3600;
const codeSeconds = 300;
// Exact HTTPS callbacks of the hosted connectors: ChatGPT and Claude.ai.
const defaultRedirects = ['https://chatgpt.com/connector_platform_oauth_redirect', 'https://claude.ai/api/mcp/auth_callback'];
const encoder = new TextEncoder();
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const tokenFormat = /^[a-f0-9]{64}$/;
const verifierFormat = /^[A-Za-z0-9._~-]{43,128}$/;
const challengeFormat = /^[A-Za-z0-9_-]{43}$/;

export function mcpConfig(env, url) {
  const origin = env.MCP_ORIGIN || url.origin;
  if (origin !== url.origin || !env.DB || !env.MCP_CLIENT_ID || !(env.MCP_CLIENT_SECRET?.length >= 32)) return null;
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
  // MCP_REDIRECT_URI optionally replaces the defaults with a comma-separated list of exact HTTPS callbacks.
  const redirectUris = env.MCP_REDIRECT_URI ? env.MCP_REDIRECT_URI.split(',').map((value) => value.trim()).filter(Boolean) : defaultRedirects;
  if (!redirectUris.length || !redirectUris.every((value) => {
    const redirect = URL.canParse(value) && new URL(value);
    return redirect && redirect.protocol === 'https:' && !redirect.hash && !redirect.username && !redirect.password && redirect.href === value;
  })) return null;
  return { origin, resource: origin + '/mcp', clientId: env.MCP_CLIENT_ID, clientSecret: env.MCP_CLIENT_SECRET, redirectUris };
}

// Exact registered HTTPS callbacks, plus the loopback callback of native clients such as Claude Code
// (http://localhost:<any port>/callback, RFC 8252 section 7.3). Tokens still require the client secret.
export function allowedRedirect(config, value) {
  if (typeof value !== 'string') return false;
  if (config.redirectUris.includes(value)) return true;
  const redirect = URL.canParse(value) && new URL(value);
  return Boolean(redirect) && redirect.href === value && redirect.protocol === 'http:'
    && ['localhost', '127.0.0.1'].includes(redirect.hostname) && redirect.port !== ''
    && redirect.pathname === '/callback' && !redirect.search && !redirect.hash && !redirect.username && !redirect.password;
}

export function protectedResource(config) {
  return json({ resource: config.resource, authorization_servers: [config.origin], scopes_supported: [MCP_SCOPE], bearer_methods_supported: ['header'] });
}

export function authorizationMetadata(config) {
  return json({
    issuer: config.origin,
    authorization_response_iss_parameter_supported: true,
    authorization_endpoint: config.origin + '/api/mcp/authorize',
    token_endpoint: config.origin + '/api/mcp/token',
    revocation_endpoint: config.origin + '/api/mcp/revoke',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
    revocation_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
    scopes_supported: [MCP_SCOPE],
  });
}

export function challenge(config) {
  const response = json({ error: 'invalid_token' }, 401);
  response.headers.set('WWW-Authenticate', `Bearer resource_metadata="${config.origin}/.well-known/oauth-protected-resource/mcp", scope="${MCP_SCOPE}"`);
  return response;
}

export async function mcpUser(request, db, config) {
  const token = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if (!token) return null;
  return first(db, `SELECT u.id FROM mcp_grants g JOIN users u ON u.id = g.user_id
    WHERE g.access_fingerprint = ? AND g.access_expires_at > ? AND g.resource = ?
      AND g.client_id = ? AND g.scope = ? AND u.status = 'active' AND u.role = 'owner'`,
  await digest(token), Date.now(), config.resource, config.clientId, MCP_SCOPE);
}

function oauthError(error, status = 400) {
  return json({ error }, status);
}

async function form(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'invalid_request');
  }
  const fields = new URLSearchParams(await readText(request, 16384));
  if (new Set(fields.keys()).size !== [...fields.keys()].length) throw new HttpError(400, 'invalid_request');
  return fields;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function consentPage(parameters, config, error = '', status = 200) {
  const fields = Object.entries(parameters).map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`).join('');
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect Scoresheets</title>
<style>body{font:16px system-ui,sans-serif;background:#f4f6f8;color:#18212b;margin:0;padding:24px}main{max-width:440px;margin:8vh auto;background:white;padding:28px;border-radius:12px;border:1px solid #d5dce3}h1{font-size:24px;margin-top:0}label{display:block;margin:16px 0 6px;font-weight:600}input:not([type=hidden]),button{box-sizing:border-box;width:100%;padding:12px;border:1px solid #9aa8b5;border-radius:6px;font:inherit}button{margin-top:20px;background:#1f5c48;color:white;border:0;cursor:pointer}button[name=deny]{margin-top:8px;background:white;color:#18212b;border:1px solid #9aa8b5}.error{color:#a12727}</style></head>
<body><main><h1>Connect Scoresheets</h1><p>Allow read-only access to the private groups, scores, players and statistics synced to your Scoresheets account.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<form action="/api/mcp/authorize" method="post">${fields}<label for="username">Username</label><input id="username" name="username" autocomplete="username" required maxlength="80"><label for="code">Login code</label><input id="code" name="code" type="password" autocomplete="current-password" required maxlength="32"><button type="submit">Connect</button><button type="submit" name="deny" value="1" formnovalidate>Cancel</button></form></main></body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(parameters.redirect_uri).origin}; frame-ancestors 'none'; base-uri 'none'`,
      'Referrer-Policy': 'same-origin',
    },
  });
}

function authorizationRedirect(parameters, config, result) {
  const callback = new URL(parameters.redirect_uri);
  for (const [name, value] of Object.entries({ ...result, iss: config.origin })) callback.searchParams.set(name, value);
  if (parameters.state !== undefined) callback.searchParams.set('state', parameters.state);
  return new Response(null, { status: 303, headers: { Location: callback.href, 'Referrer-Policy': 'no-referrer' } });
}

async function authorize(request, db, config, url) {
  if (request.method !== 'GET' && request.method !== 'POST') return oauthError('invalid_request', 405);
  if (request.method === 'POST' && request.headers.get('Origin') !== config.origin) return oauthError('invalid_request', 403);
  const input = request.method === 'GET' ? url.searchParams : await form(request);
  if (new Set(input.keys()).size !== [...input.keys()].length) return oauthError('invalid_request');
  if (input.get('client_id') !== config.clientId || !allowedRedirect(config, input.get('redirect_uri'))) return oauthError('invalid_request');
  const state = input.get('state');
  if (state !== null && state.length > 1024) return oauthError('invalid_request');
  const parameters = {
    client_id: config.clientId, redirect_uri: input.get('redirect_uri'), response_type: 'code',
    resource: config.resource, scope: MCP_SCOPE, code_challenge_method: 'S256',
    code_challenge: input.get('code_challenge') ?? '', ...(state === null ? {} : { state }),
  };
  const redirect = (result) => authorizationRedirect(parameters, config, result);
  if (input.get('response_type') !== 'code') return redirect({ error: 'unsupported_response_type' });
  if (input.has('scope') && input.get('scope') !== MCP_SCOPE) return redirect({ error: 'invalid_scope' });
  if (input.has('resource') && input.get('resource') !== config.resource) return redirect({ error: 'invalid_target' });
  if (input.get('code_challenge_method') !== 'S256' || !challengeFormat.test(parameters.code_challenge)) return redirect({ error: 'invalid_request' });
  if (request.method === 'GET') return consentPage(parameters, config);
  if (input.get('deny') === '1') return redirect({ error: 'access_denied' });

  let authenticated;
  try {
    authenticated = await authenticateLogin(request, db, { username: input.get('username'), code: input.get('code') });
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return consentPage(parameters, config, error.status === 429 ? 'Too many attempts. Try again later.' : 'Invalid username or login code.', error.status);
  }
  const code = randomToken();
  const time = Date.now();
  const [created] = await db.batch([
    bind(db, `INSERT INTO mcp_grants (id, user_id, client_id, resource, scope, redirect_uri, code_challenge,
      code_fingerprint, code_expires_at, refresh_expires_at)
      SELECT ?, u.id, ?, ?, ?, ?, ?, ?, ?, ? FROM login_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.fingerprint = ? AND s.expires_at > ? AND u.role = 'owner' AND u.status = 'active'`,
    crypto.randomUUID(), config.clientId, config.resource, MCP_SCOPE, parameters.redirect_uri, parameters.code_challenge,
    await digest(code), time + codeSeconds * 1000, time + refreshSeconds * 1000, authenticated.fingerprint, time),
    bind(db, 'DELETE FROM login_sessions WHERE fingerprint = ?', authenticated.fingerprint),
    bind(db, 'DELETE FROM mcp_grants WHERE refresh_expires_at <= ? OR (code_fingerprint IS NOT NULL AND code_expires_at <= ?)', time, time),
  ]);
  if (!created.meta.changes) return consentPage(parameters, config, 'This connection requires the Scoresheets owner account.', 403);
  return redirect({ code });
}

async function validClient(request, input, config) {
  let clientId = input.get('client_id');
  let secret = input.get('client_secret');
  const authorization = request.headers.get('Authorization');
  if (authorization) {
    if (clientId !== null || secret !== null) return false;
    const basic = authorization.match(/^Basic ([A-Za-z0-9+/=]+)$/i);
    if (!basic) return false;
    try {
      const decoded = atob(basic[1]);
      const colon = decoded.indexOf(':');
      if (colon < 0) return false;
      clientId = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, ' '));
      secret = decodeURIComponent(decoded.slice(colon + 1).replace(/\+/g, ' '));
    } catch { return false; }
  }
  return clientId === config.clientId && typeof secret === 'string' && crypto.subtle.timingSafeEqual(
    encoder.encode(await digest(secret)), encoder.encode(await digest(config.clientSecret)),
  );
}

async function pkceChallenge(verifier) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function exchange(db, config, input) {
  if (input.has('resource') && input.get('resource') !== config.resource) return oauthError('invalid_target');
  if (input.has('scope') && input.get('scope') !== MCP_SCOPE) return oauthError('invalid_scope');
  const grantType = input.get('grant_type');
  const time = Date.now();
  let predicate, values;
  if (grantType === 'authorization_code') {
    const code = input.get('code');
    const verifier = input.get('code_verifier');
    if (!tokenFormat.test(code ?? '') || !verifierFormat.test(verifier ?? '') || !allowedRedirect(config, input.get('redirect_uri'))) return oauthError('invalid_grant');
    predicate = 'code_fingerprint = ? AND code_expires_at > ? AND code_challenge = ? AND redirect_uri = ?';
    values = [await digest(code), time, await pkceChallenge(verifier), input.get('redirect_uri')];
  } else if (grantType === 'refresh_token') {
    const refresh = input.get('refresh_token');
    if (!tokenFormat.test(refresh ?? '')) return oauthError('invalid_grant');
    predicate = 'refresh_fingerprint = ?';
    values = [await digest(refresh)];
  } else return oauthError('unsupported_grant_type');

  const accessToken = randomToken();
  const refreshToken = randomToken();
  // The same UPDATE both consumes the old credential and issues its replacement.
  // A concurrent exchange or code rotation cannot mint a second valid token.
  const grant = await first(db, `UPDATE mcp_grants SET code_fingerprint = NULL, access_fingerprint = ?,
    access_expires_at = MIN(?, refresh_expires_at), refresh_fingerprint = ?
    WHERE ${predicate} AND client_id = ? AND resource = ? AND scope = ? AND refresh_expires_at > ?
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = mcp_grants.user_id AND u.status = 'active' AND u.role = 'owner')
    RETURNING access_expires_at`,
  await digest(accessToken), time + accessSeconds * 1000, await digest(refreshToken), ...values,
  config.clientId, config.resource, MCP_SCOPE, time);
  if (!grant) return oauthError('invalid_grant');
  return json({ access_token: accessToken, token_type: 'Bearer', expires_in: Math.floor((grant.access_expires_at - time) / 1000), refresh_token: refreshToken, scope: MCP_SCOPE });
}

export async function oauthRoute(request, db, config, url) {
  if (url.pathname === '/api/mcp/authorize') return authorize(request, db, config, url);
  if (request.method !== 'POST') return oauthError('invalid_request', 405);
  const input = await form(request);
  if (!await validClient(request, input, config)) {
    const response = oauthError('invalid_client', 401);
    response.headers.set('WWW-Authenticate', 'Basic realm="Scoresheets MCP"');
    return response;
  }
  if (url.pathname === '/api/mcp/token') return exchange(db, config, input);
  const token = input.get('token');
  if (!token) return oauthError('invalid_request');
  if (!tokenFormat.test(token)) return new Response(null, { status: 200 });
  const fingerprint = await digest(token);
  await bind(db, `DELETE FROM mcp_grants WHERE client_id = ? AND resource = ?
    AND (access_fingerprint = ? OR refresh_fingerprint = ?)`, config.clientId, config.resource, fingerprint, fingerprint).run();
  return new Response(null, { status: 200 });
}
