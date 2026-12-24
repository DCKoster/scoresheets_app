import { randomUUID } from 'node:crypto';
import { createTranslator } from '../../web_app/src/i18n.js';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const REQUEST_TIMEOUT_MS = 20_000;
const { t } = createTranslator('en');

export class ScoresheetsError extends Error {
  constructor(key, status = 0) {
    super(t(key));
    this.key = key;
    this.status = status;
  }
}

export class ScoresheetsClient {
  #credentials;
  #session = null;

  constructor({ url, username, code }) {
    const { origin, protocol, hostname } = new URL(url);
    if (protocol !== 'https:' && !LOCAL_HOSTS.includes(hostname)) throw new Error('SCORESHEETS_URL must use HTTPS outside local development.');
    this.origin = origin;
    this.#credentials = { username, code };
  }

  async #fetch(path, { method = 'GET', body, session } = {}) {
    let response;
    try {
      response = await fetch(`${this.origin}/api/${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Origin: this.origin,
          ...(body && { 'Content-Type': 'application/json' }),
          ...(session && { Cookie: session.cookie, 'X-Scoresheets-Account': session.user.id }),
        },
        body: body && JSON.stringify(body),
      });
    } catch (cause) {
      throw Object.assign(new Error(`Could not reach ${this.origin}.`), { cause, network: true });
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new ScoresheetsError(result?.error ?? 'cloud.authUnavailable', response.status);
    return { result, response };
  }

  async #signIn() {
    const { username, code } = this.#credentials;
    if (!username || !code) throw new Error('Set SCORESHEETS_USERNAME and SCORESHEETS_CODE in the MCP server environment.');
    const { result, response } = await this.#fetch('auth/sign-in', { method: 'POST', body: { username, code } });
    const cookie = response.headers.getSetCookie().find((value) => value.includes('scoresheets_session='));
    return { user: result.user, cookie: cookie.split(';')[0] };
  }

  // Concurrent tool calls share one sign-in because the API rate-limits attempts.
  #currentSession() {
    this.#session ??= this.#signIn().catch((error) => {
      this.#session = null;
      throw error;
    });
    return this.#session;
  }

  async request(path, options) {
    const pending = this.#currentSession();
    const session = await pending;
    try {
      return (await this.#fetch(path, { ...options, session })).result;
    } catch (error) {
      if (error.status !== 401) throw error;
      if (this.#session === pending) this.#session = null;
      return (await this.#fetch(path, { ...options, session: await this.#currentSession() })).result;
    }
  }

  groups() { return this.request('groups'); }

  data(groupId) { return this.request(`groups/${groupId}/data`); }

  async sessions(groupId) {
    const sessions = [];
    let query = '';
    do {
      const page = await this.request(`groups/${groupId}/matches${query}`);
      sessions.push(...page.sessions);
      query = page.next ? `?${new URLSearchParams(page.next)}` : '';
    } while (query);
    return sessions;
  }

  async sync(groupId, change) {
    const options = { method: 'POST', body: { operationId: randomUUID(), ...change } };
    const send = () => this.request(`groups/${groupId}/sync`, options);
    // The operation ID makes a resend safe when the first response was lost.
    return send().catch((error) => {
      if (!error.network) throw error;
      return send();
    });
  }
}
