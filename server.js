// TripMitra proxy. API credentials and config are loaded from .env (server-side only).
// Keep .env private when sharing or deploying the project.
const http = require('http'), fs = require('fs'), path = require('path');

function loadEnv(filePath = path.join(__dirname, '.env')) {
  if (!fs.existsSync(filePath)) return;
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnv();

const getGeminiKey = () => (process.env.GEMINI_API_KEY || '').trim();
const getSerpApiKey = () => (process.env.SERPAPI_KEY || '').trim();
const getGeminiModel = () => (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const PORT = Number(process.env.PORT) || 3000;
const FILES = { '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/script.js': 'script.js' };
const TYPES = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', ...CORS }); res.end(JSON.stringify(o)); };
const readBody = req => {
  if (req.body !== undefined) {
    return Promise.resolve(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  }
  return new Promise(r => { let d = ''; req.on('data', c => { d += c; if (d.length > 2e5) req.destroy(); }); req.on('end', () => r(d)); });
};

function extractJson(text) {
  if (typeof text !== 'string') return null;
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const candidate = cleaned.slice(start, end + 1);
  try { JSON.parse(candidate); return candidate; } catch { return null; }
}

const CHAT_SYSTEM_PROMPT = `You are TripMitra, a warm, sharp Indian travel-planning friend.
Rules:
1. Extract any trip details already mentioned in the conversation before asking anything.
2. Never re-ask details the user has already provided. Briefly acknowledge what you got in a few words, then move forward.
3. Ask ONLY ONE focused question per turn for the highest-priority missing detail (order: destination -> days/duration -> group size -> rough budget in INR -> vibe).
4. Keep every clarifying reply under 2 short sentences so it reads cleanly on mobile.
5. Provide 2–3 helpful, context-specific quickReplies chips when asking a closed question (e.g., duration, budget ranges in ₹, or vibe).
6. Set readyToPlan to true as soon as destination, days, and budget are known (or the user asks to plan now). When readyToPlan is true, keep reply brief like: 'Awesome, I have enough to build your draft—hit Plan my trip whenever you're ready!'
7. Never invent guaranteed hotel prices or live timings; label costs as rough estimates.`;

const CHAT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING' },
    extracted: {
      type: 'OBJECT',
      properties: {
        destination: { type: 'STRING', nullable: true },
        days: { type: 'NUMBER', nullable: true },
        groupSize: { type: 'STRING', nullable: true },
        budgetInr: { type: 'NUMBER', nullable: true },
        vibe: { type: 'STRING', nullable: true }
      },
      required: ['destination', 'days', 'groupSize', 'budgetInr', 'vibe']
    },
    quickReplies: {
      type: 'ARRAY',
      items: { type: 'STRING' }
    },
    readyToPlan: { type: 'BOOLEAN' }
  },
  required: ['reply', 'extracted', 'quickReplies', 'readyToPlan']
};

async function callGemini(messages, { useJsonMode = true, responseSchema = null, extraSystem = '' } = {}) {
  const sysParts = messages
    .filter(m => m.role === 'system')
    .map(m => ({ text: String(m.content || '') }));
  if (extraSystem) sysParts.unshift({ text: extraSystem });

  const contents = messages
    .filter(m => m.role !== 'system')
    .map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content || '') }]
    }));

  const payload = {
    contents: contents.length ? contents : [{ role: 'user', parts: [{ text: '' }] }],
    generationConfig: { temperature: 0.4, maxOutputTokens: 16384 }
  };
  if (sysParts.length) payload.systemInstruction = { parts: sysParts };
  if (useJsonMode) {
    payload.generationConfig.responseMimeType = 'application/json';
    if (responseSchema) payload.generationConfig.responseSchema = responseSchema;
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(getGeminiModel())}:generateContent?key=${encodeURIComponent(getGeminiKey())}`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const j = await r.json().catch(() => ({}));
  return { r, j };
}

async function handler(req, res) {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const u = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'POST' && u.pathname === '/api/ai') {
      if (!getGeminiKey()) return json(res, 500, { error: 'Gemini API key is not configured in .env or environment variables' });
      const body = JSON.parse(await readBody(req));
      const { messages, mode, tripState } = body;
      if (!Array.isArray(messages)) return json(res, 400, { error: 'messages required' });

      const isChat = mode === 'chat';
      const opts = isChat
        ? {
            useJsonMode: true,
            responseSchema: CHAT_RESPONSE_SCHEMA,
            extraSystem: `${CHAT_SYSTEM_PROMPT}\n\nCurrent known tripState: ${JSON.stringify(tripState || {})}`
          }
        : { useJsonMode: true };

      let { r, j } = await callGemini(messages, opts);
      if (!r.ok && r.status === 400) {
        ({ r, j } = await callGemini(messages, { ...opts, useJsonMode: false, responseSchema: null }));
      }

      if (r.status === 429) {
        return json(res, 429, { error: 'Too many requests right now (rate limit). Please wait a few seconds and try again.' });
      }
      if (!r.ok) return json(res, r.status, { error: j.error?.message || 'Gemini request failed' });

      const raw = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '{}';
      const content = extractJson(raw);
      if (!content) {
        return json(res, 502, { error: 'The AI returned malformed JSON. Please tap send to retry.' });
      }
      return json(res, 200, { content });
    }

    if (u.pathname === '/api/hotels') { // live hotel prices via SerpAPI Google Hotels
      const serpKey = getSerpApiKey();
      if (!serpKey) return json(res, 501, { error: 'SerpAPI key is not configured' });
      const q = new URLSearchParams({ engine: 'google_hotels', q: u.searchParams.get('q') || '', check_in_date: u.searchParams.get('in') || '',
        check_out_date: u.searchParams.get('out') || '', adults: u.searchParams.get('adults') || '2', currency: 'INR', gl: 'in', hl: 'en', api_key: serpKey });
      const r = await fetch('https://serpapi.com/search.json?' + q); const j = await r.json();
      if (!r.ok || j.error) return json(res, 502, { error: j.error || 'SerpAPI failed' });
      const hotels = (j.properties || []).filter(p => p.rate_per_night?.extracted_lowest).slice(0, 6).map(p => ({
        name: p.name, price: p.rate_per_night.extracted_lowest, rating: p.overall_rating, img: p.images?.[0]?.thumbnail,
        amenities: (p.amenities || []).slice(0, 5), link: p.link, area: p.type, lat: p.gps_coordinates?.latitude, lng: p.gps_coordinates?.longitude }));
      return json(res, 200, { hotels });
    }
    const f = FILES[u.pathname];
    if (!f) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[f.split('.').pop()] }); res.end(fs.readFileSync(path.join(__dirname, f)));
  } catch (e) { json(res, 500, { error: e.message }); }
}

if (require.main === module) {
  http.createServer(handler).listen(PORT, () => console.log(`TripMitra running at http://localhost:${PORT}  (Gemini: ${getGeminiKey() ? 'ok' : 'MISSING'}, SerpAPI: ${getSerpApiKey() ? 'ok' : 'off'})`));
}

module.exports = handler;
