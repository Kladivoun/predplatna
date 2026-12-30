// (c) 2026 KeCl v2.19
// Ověří Google účet a teprve pak vydá nebo uloží data o předplatných.
// Po přihlášení dostane prohlížeč vlastní relaci (30 dní), která umí jen číst a zapisovat tato data.

const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const MAX_BODY = 900_000;
const SKEW = 60; // tolerance hodin v sekundách
const SESSION_DAYS = 30;
const MAX_SESSIONS = 20;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const jsonPart = s => JSON.parse(new TextDecoder().decode(fromB64url(s)));
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

/* ─── Ověření Google přihlášení (stejný postup jako kefa-summary-auth) ─── */
let certs = { keys: [], expires: 0, fetched: 0 };

async function googleKey(kid) {
  const now = Date.now();
  let jwk = certs.keys.find(k => k.kid === kid);
  // Neznámý klíč obnoví seznam nejvýš jednou za minutu.
  if (now >= certs.expires || (!jwk && now - certs.fetched > 60_000)) {
    const r = await fetch(CERTS_URL);
    if (!r.ok) throw new HttpError(502, 'Google klíče se nepodařilo načíst.');
    const maxAge = Number((r.headers.get('Cache-Control') || '').match(/max-age=(\d+)/)?.[1] || 300);
    certs = { keys: (await r.json()).keys, expires: now + maxAge * 1000, fetched: now };
    jwk = certs.keys.find(k => k.kid === kid);
  }
  if (!jwk) throw new HttpError(401, 'Neplatné přihlášení.');
  return crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
}

async function requireOwner(token, env) {
  let head, claims, signature;
  const parts = String(token || '').split('.');
  try {
    if (parts.length !== 3) throw new Error();
    head = jsonPart(parts[0]); claims = jsonPart(parts[1]); signature = fromB64url(parts[2]);
  } catch { throw new HttpError(401, 'Neplatné přihlášení.'); }
  if (head?.alg !== 'RS256' || !claims) throw new HttpError(401, 'Neplatné přihlášení.');

  const key = await googleKey(head.kid);
  const signed = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signed)) throw new HttpError(401, 'Neplatné přihlášení.');

  const now = Date.now() / 1000;
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) || claims.aud !== env.GOOGLE_CLIENT_ID.trim())
    throw new HttpError(401, 'Neplatné přihlášení.');
  if (typeof claims.exp !== 'number' || claims.exp + SKEW < now) throw new HttpError(401, 'Přihlášení vypršelo.');
  if (claims.email_verified !== true || String(claims.email).toLowerCase() !== env.ALLOWED_EMAIL.trim().toLowerCase())
    throw new HttpError(403, 'Tento Google účet nemá k aplikaci přístup.');
}

/* ─── Úložiště: relace (jen otisky) a data s číslem revize ─── */
export class Store {
  constructor(state) { this.db = state.storage; }

  async fetch(request) {
    const { op, hash, data, rev } = await request.json();
    const now = Date.now();
    const all = (await this.db.get('sessions')) || {};
    const sessions = Object.fromEntries(Object.entries(all).filter(([, exp]) => exp > now));

    if (op === 'login') {
      const expires = now + SESSION_DAYS * 86_400_000;
      const kept = Object.entries(sessions).sort((a, b) => b[1] - a[1]).slice(0, MAX_SESSIONS - 1);
      await this.db.put('sessions', { ...Object.fromEntries(kept), [hash]: expires });
      return Response.json({ expires });
    }
    if (!sessions[hash]) return Response.json({ error: 'Přihlášení vypršelo.' }, { status: 401 });
    if (op === 'logout') {
      delete sessions[hash];
      await this.db.put('sessions', sessions);
      return Response.json({ ok: true });
    }
    if (op === 'logout-all') {
      await this.db.put('sessions', {});
      return Response.json({ ok: true });
    }
    const current = (await this.db.get('data')) || { rev: 0, data: null };
    if (op === 'read') return Response.json(current);
    // Zápis projde jen nad poslední známou verzí, aby se zařízení nepřepisovala navzájem.
    if (rev !== current.rev) return Response.json({ error: 'Data mezitím změnilo jiné zařízení.' }, { status: 409 });
    await this.db.put('data', { rev: rev + 1, data });
    return Response.json({ rev: rev + 1 });
  }
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'Příliš velký požadavek.');
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object') return body;
  } catch { /* níže */ }
  throw new HttpError(400, 'Neplatný požadavek.');
}

const validData = d => !!d && typeof d === 'object' && Number.isFinite(d.updatedAt)
  && [d.subs, d.todos].every(a => Array.isArray(a) && a.every(x => x && typeof x === 'object'));

async function handle(request, env) {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  const ops = { 'POST /login': 'login', 'GET /data': 'read', 'PUT /data': 'write', 'POST /logout': 'logout', 'POST /logout-all': 'logout-all' };
  const op = ops[route];
  if (!op) throw new HttpError(404, 'Neznámá adresa.');
  if (!env.ALLOWED_EMAIL?.trim()) throw new HttpError(500, 'Ve službě chybí hodnota ALLOWED_EMAIL.');
  const store = async msg => {
    const r = await env.STORE.get(env.STORE.idFromName('main')).fetch('https://store/', { method: 'POST', body: JSON.stringify(msg) });
    const out = await r.json();
    if (!r.ok) throw new HttpError(r.status, out.error);
    return out;
  };

  if (op === 'login') {
    await requireOwner((await readBody(request)).credential, env);
    const session = hex(crypto.getRandomValues(new Uint8Array(32)));
    return { session, ...await store({ op, hash: await sha256(session) }) };
  }
  const session = (request.headers.get('Authorization') || '').match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  if (!session) throw new HttpError(401, 'Chybí přihlášení.');
  const msg = { op, hash: await sha256(session) };
  if (op === 'write') {
    const body = await readBody(request);
    if (!validData(body.data) || !Number.isInteger(body.rev)) throw new HttpError(400, 'Neplatná data.');
    Object.assign(msg, { data: body.data, rev: body.rev });
  }
  return store(msg);
}

export default {
  async fetch(request, env) {
    const headers = { 'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN, 'Vary': 'Origin', 'Cache-Control': 'no-store' };
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...headers,
        'Access-Control-Allow-Methods': 'GET, PUT, POST',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400' } });
    }
    try {
      return Response.json(await handle(request, env), { headers });
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error(e);
      return Response.json({ error: known ? e.message : 'Neočekávaná chyba služby.' }, { status: known ? e.status : 500, headers });
    }
  },
};
