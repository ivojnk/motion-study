import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createAnalytics } from './analytics.mjs';
import { NOTICE_VERSION } from '../shared/legal.mjs';
import { MAX_PROGRESS_BYTES, mergeProgressSnapshots, validateProgressSnapshot } from '../shared/progress.mjs';

// Earlier server copies kept per account, so a bad save can always be undone.
const PROGRESS_HISTORY = 20;

// A year, renewed on every visit (at most daily), so phones stay logged in.
const SESSION_SECONDS = 365 * 24 * 60 * 60;
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;
const USERNAME = /^[a-z0-9][a-z0-9._-]{1,23}$/;
const digest = token => createHash('sha256').update(token).digest('hex');

// Shared synchronous account logic for Node SQLite and Cloudflare Durable Objects.
export function createAccountService({ db, origin, now = Date.now, sessionSeconds = SESSION_SECONDS, transaction }) {
  const appOrigin = new URL(origin).origin;
  const secure = appOrigin.startsWith('https:');
  const cookieName = secure ? '__Host-motionstudy.session' : 'motionstudy.session';
  // Remembers the last username (and which notice it accepted) after the session ends.
  const nameCookieName = secure ? '__Host-motionstudy.name' : 'motionstudy.name';
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS account_progress (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS account_progress_history (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, revision));
  `);
  const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all().map(row => row.name);
  for (const [name, definition] of [['notice_version', "TEXT NOT NULL DEFAULT ''"], ['analytics_allowed', 'INTEGER NOT NULL DEFAULT 0'], ['preferences_updated_at', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!sessionColumns.includes(name)) db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${definition}`);
  }
  const analytics = createAnalytics({ db, now, transaction });
  const attempts = new Map();
  const cookieValue = (request, name) => (request.headers.get('cookie') || '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  const tokenFrom = request => {
    const value = cookieValue(request, cookieName);
    return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
  };
  const rememberedFrom = request => {
    const [username, noticeVersion] = (cookieValue(request, nameCookieName) || '').split(':');
    return USERNAME.test(username || '') ? { username, acknowledged: noticeVersion === NOTICE_VERSION } : null;
  };
  const setCookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const cookie = (token, maxAge) => setCookie(cookieName, token, maxAge);
  const loginCookies = (token, username) => [cookie(token, sessionSeconds), setCookie(nameCookieName, username + ':' + NOTICE_VERSION, sessionSeconds)];
  const json = (body, status = 200, extra = {}, cookies = []) => {
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
    for (const value of cookies) headers.append('Set-Cookie', value);
    return new Response(JSON.stringify(body), { status, headers });
  };
  // Slide the session forward, so someone who keeps using the app never has to log in again.
  function renewedCookies(request, user) {
    const token = tokenFrom(request);
    const session = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(digest(token));
    const expiresAt = now() + sessionSeconds * 1000;
    if (!session || expiresAt - session.expires_at < RENEW_AFTER_MS) return [];
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(expiresAt, digest(token));
    return loginCookies(token, user.username);
  }
  function userFor(request) {
    const token = tokenFrom(request);
    if (!token) return null;
    const user = db.prepare('SELECT users.id, users.username FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ? AND expires_at > ? AND notice_version = ?').get(digest(token), now(), NOTICE_VERSION);
    return user ? { id: user.id, username: user.username } : null;
  }
  function preferencesFor(request) {
    const token = tokenFrom(request);
    const session = token && db.prepare('SELECT analytics_allowed FROM sessions WHERE token_hash = ? AND expires_at > ? AND notice_version = ?').get(digest(token), now(), NOTICE_VERSION);
    return { analytics: Boolean(session?.analytics_allowed) };
  }
  function allowed(ip) {
    const time = now();
    for (const [key, value] of attempts) if (value.until <= time) attempts.delete(key);
    const value = attempts.get(ip) || { count: 0, until: time + 60_000 };
    if (value.count >= 20 || (!attempts.has(ip) && attempts.size >= 10_000)) return false;
    attempts.set(ip, { ...value, count: value.count + 1 });
    return true;
  }
  async function handle(request, ip = 'local') {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/usage/')) {
      if (request.method !== 'POST') return json({ error: 'Gebruik POST.' }, 405, { Allow: 'POST' });
      if (request.headers.get('origin') !== appOrigin || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Ongeldig verzoek.' }, 403);
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'Ongeldig verzoek.' }, 415);
      const user = userFor(request);
      if (!user) return json({ error: 'Log opnieuw in.' }, 401);
      let input;
      try { const text = await request.text(); if (Buffer.byteLength(text) > 4096) return json({ error: 'Dit verzoek is te groot.' }, 413); input = JSON.parse(text); }
      catch { return json({ error: 'Ongeldig verzoek.' }, 400); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ error: 'Ongeldig verzoek.' }, 400);
      if (!preferencesFor(request).analytics) return json({ recorded: false, disabled: true });
      const result = analytics.record(user, path.slice('/api/usage/'.length), input);
      return json(result, result.status || 200);
    }
    if (path === '/api/account/progress') {
      if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Gebruik GET of POST.' }, 405, { Allow: 'GET, POST' });
      if (request.headers.get('sec-fetch-site') === 'cross-site' || (request.method === 'POST' && request.headers.get('origin') !== appOrigin)) return json({ error: 'Ongeldig verzoek.' }, 403);
      const user = userFor(request);
      if (!user) return json({ error: 'Log opnieuw in.' }, 401);
      const expectedAccount = request.headers.get('x-motionstudy-account');
      if (expectedAccount && expectedAccount !== user.id) return json({ error: 'Je account is gewijzigd. Log opnieuw in.' }, 401);
      const read = () => {
        const row = db.prepare('SELECT revision, snapshot, updated_at FROM account_progress WHERE user_id = ?').get(user.id);
        return row ? { revision: row.revision, snapshot: JSON.parse(row.snapshot), updatedAt: row.updated_at } : { revision: 0, snapshot: null, updatedAt: null };
      };
      if (request.method === 'GET') return json(read());
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'Ongeldig verzoek.' }, 415);
      let input, snapshot;
      try {
        const text = await request.text();
        if (Buffer.byteLength(text) > MAX_PROGRESS_BYTES + 4096) return json({ error: 'Dit verzoek is te groot.' }, 413);
        input = JSON.parse(text);
        if (!Number.isSafeInteger(input?.revision) || input.revision < 0) throw new Error('Ongeldige versie.');
        snapshot = validateProgressSnapshot(input.snapshot);
      } catch { return json({ error: 'Ongeldige voortgang.' }, 400); }
      const write = () => {
        const current = read();
        if (input.revision !== current.revision && JSON.stringify(snapshot) === JSON.stringify(current.snapshot)) return json({ revision: current.revision, updatedAt: current.updatedAt });
        // Another device saved in between: combine both instead of choosing one.
        let merged = null;
        if (input.revision !== current.revision) {
          try { merged = mergeProgressSnapshots(current.snapshot, snapshot); }
          catch { return json({ ...current, error: 'Voortgang is op een ander apparaat gewijzigd.' }, 409); }
        }
        const revision = current.revision + 1;
        const updatedAt = now();
        if (current.snapshot) {
          db.prepare('INSERT OR REPLACE INTO account_progress_history (user_id, revision, snapshot, updated_at) VALUES (?, ?, ?, ?)').run(user.id, current.revision, JSON.stringify(current.snapshot), current.updatedAt);
          db.prepare('DELETE FROM account_progress_history WHERE user_id = ? AND revision <= ?').run(user.id, current.revision - PROGRESS_HISTORY);
        }
        db.prepare('INSERT INTO account_progress (user_id, revision, snapshot, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, snapshot = excluded.snapshot, updated_at = excluded.updated_at').run(user.id, revision, JSON.stringify(merged || snapshot), updatedAt);
        return json(merged ? { revision, updatedAt, snapshot: merged, merged: true } : { revision, updatedAt });
      };
      // No await inside this transaction: read/version-check/write are indivisible.
      return transaction ? transaction(write) : write();
    }
    if (path === '/api/account/session' && request.method === 'GET') {
      const user = userFor(request);
      if (!user) return json({ user: null, preferences: preferencesFor(request), remembered: rememberedFrom(request) });
      return json({ user, preferences: preferencesFor(request) }, 200, {}, renewedCookies(request, user));
    }
    if (!['/api/account/enter', '/api/account/logout', '/api/account/preferences'].includes(path)) return json({ error: 'Deze pagina bestaat niet.' }, 404);
    if (request.method !== 'POST') return json({ error: 'Gebruik POST.' }, 405, { Allow: 'POST' });
    if (request.headers.get('origin') !== appOrigin || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Open MotionStudy opnieuw.' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'Ongeldig verzoek.' }, 415);
    if (path === '/api/account/logout') {
      const token = tokenFrom(request);
      if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token));
      return json({ user: null }, 200, { 'Set-Cookie': cookie('', 0) });
    }
    if (!allowed(ip)) return json({ error: 'Probeer over een minuut opnieuw.' }, 429, { 'Retry-After': '60' });
    let body;
    try {
      const text = await request.text();
      if (Buffer.byteLength(text) > 4096) return json({ error: 'Dit verzoek is te groot.' }, 413);
      body = JSON.parse(text);
    } catch { return json({ error: 'Ongeldig verzoek.' }, 400); }
    if (path === '/api/account/preferences') {
      if (!userFor(request)) return json({ error: 'Log opnieuw in.' }, 401);
      if (typeof body?.analytics !== 'boolean') return json({ error: 'Kies of je gebruiksstatistieken wilt delen.' }, 400);
      db.prepare('UPDATE sessions SET analytics_allowed = ?, preferences_updated_at = ? WHERE token_hash = ?').run(Number(body.analytics), now(), digest(tokenFrom(request)));
      return json({ preferences: preferencesFor(request) });
    }
    const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!USERNAME.test(username)) return json({ error: 'Gebruik 2 tot 24 letters, cijfers, punten, streepjes of underscores. Begin met een letter of cijfer.' }, 400);
    if (body.acknowledged !== true || body.noticeVersion !== NOTICE_VERSION) return json({ error: 'Vink aan dat je de informatie over inloggen en opslag hebt gelezen.' }, 400);
    if (body.analytics !== undefined && typeof body.analytics !== 'boolean') return json({ error: 'Ongeldige keuze voor gebruiksstatistieken.' }, 400);
    if (body.create !== undefined && typeof body.create !== 'boolean') return json({ error: 'Ongeldig verzoek.' }, 400);
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
    const created = !db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    // A typo must never silently open a new, empty account.
    if (created && body.create !== true) return json({ error: 'Deze gebruikersnaam bestaat nog niet. Controleer de spelling, of vernieuw de app om een nieuw account te maken.', unknownUsername: true, username }, 404);
    db.prepare('INSERT OR IGNORE INTO users (id, username, created_at) VALUES (?, ?, ?)').run(randomUUID(), username, now());
    const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username);
    const previous = tokenFrom(request);
    if (previous) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(previous));
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at, notice_version, analytics_allowed, preferences_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(digest(token), user.id, now() + sessionSeconds * 1000, now(), NOTICE_VERSION, Number(body.analytics === true), now());
    return json({ user: { id: user.id, username: user.username }, created, preferences: { analytics: body.analytics === true } }, 200, {}, loginCookies(token, user.username));
  }
  return { handle, userFor, analytics, close: () => db.close?.() };
}
