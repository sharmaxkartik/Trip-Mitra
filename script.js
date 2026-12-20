/* TripMitra front end. All AI/search calls go through the local proxy (server.js); no keys here. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const inr = n => '₹' + Math.round(+n || 0).toLocaleString('en-IN');
const num = v => (isFinite(+v) ? +v : 0);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const STORE = 'tripmitra.v1';
const TRIPS_STORE = 'tripmitra.trips.v1';
const today = () => new Date().toISOString().slice(0, 10);

const emptyTripState = () => ({ destination: null, days: null, groupSize: null, budgetInr: null, vibe: null });

let S = {
  tripId: null,
  chat: [],
  tripState: emptyTripState(),
  quickReplies: [],
  readyToPlan: false,
  details: {},
  plan: null,
  live: [],
  sel: { t: 0, h: 0 },
  tab: 'overview',
  cost: null,
  checklist: [],
  hlDay: null,
  hlSlot: null
};

let busy = false;
let map = null;
let mapLayer = null;
let plotId = 0;
let editChkIdx = -1;
let foodFilter = 'all';
let foodSort = 'value';
let retailFilter = 'all';
let dayMarkers = {};
let slotMarkers = {};

const TABS = [
  ['overview', 'Overview'],
  ['itinerary', 'Itinerary'],
  ['hotels', 'Hotels'],
  ['restaurants', 'Cafes & Food'],
  ['retailers', 'Local Retailers'],
  ['transport', 'Transport'],
  ['budget', 'Budget'],
  ['checklist', 'Checklist'],
  ['currency', 'Currency']
];
const PROMPTS = ['Kasol from Delhi', 'Goa from Indore', 'Manali from Mumbai'];

/* ---------- API layer ---------- */
const API_BASE = (
  location.protocol === 'file:' ||
  ((location.hostname === 'localhost' || location.hostname === '127.0.0.1') && location.port !== '3000')
) ? 'http://localhost:3000' : '';

async function ai(messages, extra = {}) {
  let r;
  try {
    r = await fetch(API_BASE + '/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, ...extra })
    });
  } catch {
    throw new Error('Cannot reach TripMitra server. Run "node server.js" and open http://localhost:3000.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 405) {
      throw new Error('Static server detected (405). Run "node server.js" and open http://localhost:3000.');
    }
    if (r.status === 429) {
      throw new Error(j.error || 'Rate limit reached (429). Wait a few seconds and try again.');
    }
    throw new Error(j.error || 'AI request failed (' + r.status + ')');
  }
  try {
    return JSON.parse(j.content);
  } catch {
    throw new Error('The AI returned malformed JSON. Please try sending again.');
  }
}

async function fetchHotels(d) {
  try {
    const q = new URLSearchParams({
      q: 'hotels in ' + d.destination,
      in: d.startDate,
      out: d.endDate,
      adults: Math.min(2, d.travellers || 2)
    });
    const r = await fetch(API_BASE + '/api/hotels?' + q);
    if (!r.ok) return [];
    return (await r.json()).hotels || [];
  } catch {
    return [];
  }
}



async function geo(q) {
  const c = JSON.parse(localStorage.getItem('tm.geo') || '{}');
  if (q in c) return c[q];
  await sleep(1100);
  try {
    const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q);
    const j = await (await fetch(url)).json();
    const v = j[0] ? [+j[0].lat, +j[0].lon] : null;
    c[q] = v;
    localStorage.setItem('tm.geo', JSON.stringify(c));
    return v;
  } catch {
    return null;
  }
}

async function weather(place) {
  try {
    const gUrl = 'https://geocoding-api.open-meteo.com/v1/search?count=1&name=' + encodeURIComponent(place);
    const g = (await (await fetch(gUrl)).json()).results?.[0];
    if (!g) return null;
    const wUrl = `https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=7`;
    const w = await (await fetch(wUrl)).json();
    return w.daily;
  } catch {
    return null;
  }
}

async function photo(place) {
  try {
    const j = await (await fetch('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(place))).json();
    return j.originalimage?.source || j.thumbnail?.source || '';
  } catch {
    return '';
  }
}

async function commonsPhoto(query) {
  try {
    const url = 'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=3&gsrsearch='
      + encodeURIComponent(query) + '&prop=imageinfo&iiprop=url&iiurlwidth=500&format=json&origin=*';
    const j = await (await fetch(url)).json();
    const pages = Object.values(j?.query?.pages || {});
    for (const p of pages) {
      const src = p.imageinfo?.[0]?.thumburl || p.imageinfo?.[0]?.url;
      if (src && /\.(jpe?g|png|webp)$/i.test(src)) return src;
    }
    return '';
  } catch {
    return '';
  }
}

/* ---------- Prompts ---------- */

const planSystem = `You are a travel planner for India-based travellers. Return ONLY JSON, all money in INR, realistic current prices:
{"destination":string,"summary":string,"bestFor":string,
"days":[{"day":1,"title":string,"slots":[{"period":"Morning|Afternoon|Evening","time":"09:00-12:00","title":string,"desc":string,"place":string,"cost":number(entry fee per person, 0 if free),"restaurant":string|null}]}],
"transport":[{"mode":"Flight|Train|Bus|Car","route":string,"duration":string,"departure":string,"arrival":string,"priceRoundTripPerPerson":number,"notes":string}],
"hotels":[{"name":string,"area":string,"pricePerNight":number(per room),"rating":number|null,"amenities":[string],"place":string}],
"restaurants":[{"name":string,"type":"Cafe|Restaurant|Street Food|Dhaba","area":string,"cuisine":string,"rating":number,"avgCostForTwo":number,"costTier":"Budget|Value Pick|Mid-range","mustTry":string,"whyValue":string}],
"retailers":[{"name":string,"category":"Souvenirs|Local Market|Handicrafts|Apparel|Specialty Store","area":string,"specialty":string,"priceRange":"Budget|Mid-range|Premium","mustBuy":string,"tip":string}],
"budgetInsights":{"perPersonDaily":number,"perPersonTotal":number,"bufferRecommended":number,"summary":string,"tips":[string],"hiddenCosts":[string]},
"checklist":[string],
"foodPerPersonPerDay":number,"localTransportPerDayGroup":number}
Rules: one entry per day, 3 slots per day, "place" must be a real searchable place near the destination. Give 3 transport options (cheapest first among realistic modes), 3 hotels (budget, mid, comfort), 6-8 cost-effective well-rated restaurants & cafes in "restaurants", 6-8 real local markets, handicraft shops, or souvenir stores at the destination in "retailers", realistic per-person AI budget insights in "budgetInsights", and 8-12 concise destination-specific packing & prep items in "checklist". Prices are estimates.`;

/* ---------- Budget (computed here, never trusted from the AI) ---------- */
const budgetOf = d => num(d.budgetTotal) || num(d.budgetPerPerson) * num(d.travellers);

const hotelList = () => [
  ...S.live.map(h => ({ ...h, live: true })),
  ...(S.plan?.hotels || []).map(h => ({
    name: h.name,
    area: h.area,
    price: num(h.pricePerNight),
    rating: h.rating,
    amenities: h.amenities || [],
    place: h.place,
    live: false
  }))
];

function calc() {
  const p = S.plan, d = S.details;
  const n = Math.max(1, num(d.travellers));
  const days = p.days.length;
  const nights = Math.max(1, days - 1);
  const t = p.transport[S.sel.t] || p.transport[0] || {};
  const h = hotelList()[S.sel.h] || hotelList()[0] || { price: 0 };
  const rooms = Math.ceil(n / 2);

  const c = {
    Transportation: num(t.priceRoundTripPerPerson) * n,
    Accommodation: num(h.price) * nights * rooms,
    Food: num(p.foodPerPersonPerDay) * n * days,
    Activities: p.days.reduce((a, x) => a + x.slots.reduce((b, s) => b + num(s.cost), 0), 0) * n,
    'Local transport': num(p.localTransportPerDayGroup) * days
  };
  c.Miscellaneous = Math.round(Object.values(c).reduce((a, b) => a + b, 0) * 0.05);

  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const budget = budgetOf(d);
  return { items: c, total, budget, left: budget - total, n, days, nights, rooms };
}

const cheapest = (arr, f) => arr.reduce((bi, x, i) => (f(x) < f(arr[bi]) ? i : bi), 0);
const pickCheapest = () => {
  S.sel.t = cheapest(S.plan.transport, t => num(t.priceRoundTripPerPerson));
  S.sel.h = cheapest(hotelList(), h => num(h.price));
};

function validate(p) {
  if (!p || !Array.isArray(p.days) || !p.days.length) {
    throw new Error('The plan had no itinerary days. Please regenerate.');
  }
  p.days.forEach((d, i) => {
    d.day = d.day || i + 1;
    d.slots = (Array.isArray(d.slots) ? d.slots : []).filter(s => s && s.title);
  });
  p.transport = (Array.isArray(p.transport) ? p.transport : []).filter(t => t && num(t.priceRoundTripPerPerson) > 0);
  p.hotels = (Array.isArray(p.hotels) ? p.hotels : []).filter(h => h && h.name && num(h.pricePerNight) > 0);
  p.restaurants = (Array.isArray(p.restaurants) ? p.restaurants : []).filter(r => r && r.name && num(r.avgCostForTwo) > 0);
  p.retailers = (Array.isArray(p.retailers) ? p.retailers : []).filter(r => r && r.name);
  p.budgetInsights = p.budgetInsights && typeof p.budgetInsights === 'object' ? p.budgetInsights : null;
  p.checklist = Array.isArray(p.checklist) ? p.checklist.filter(Boolean).map(String) : [];
  if (!p.transport.length) {
    throw new Error('The plan had no transport options. Please regenerate.');
  }
  return p;
}

const dayCount = d => Math.round((new Date(d.endDate) - new Date(d.startDate)) / 864e5) + 1;
const missing = d => ['origin', 'destination', 'startDate', 'endDate', 'travellers']
  .filter(k => !d[k])
  .concat(budgetOf(d) ? [] : ['budget']);

const parseTravellers = gs => {
  if (!gs) return S.details.travellers || 2;
  const s = String(gs).toLowerCase();
  if (s.includes('solo') || s.includes('just me')) return 1;
  if (s.includes('couple') || s.includes('two')) return 2;
  const m = s.match(/\d+/);
  return m ? Math.max(1, Number(m[0])) : (S.details.travellers || 2);
};

const addDaysISO = (iso, days) => {
  const dt = new Date(iso + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
};

function syncDetailsFromTripState() {
  const ts = S.tripState || emptyTripState();
  if (ts.destination) S.details.destination = ts.destination;
  if (!S.details.origin) S.details.origin = 'India';
  if (ts.groupSize) S.details.travellers = parseTravellers(ts.groupSize);
  else if (!S.details.travellers) S.details.travellers = 2;
  if (num(ts.budgetInr) > 0) {
    S.details.budgetTotal = num(ts.budgetInr);
    S.details.budgetPerPerson = null;
  }
  if (ts.vibe) S.details.tripType = ts.vibe;
  const days = Math.max(1, num(ts.days) || (S.details.startDate && S.details.endDate ? dayCount(S.details) : 3));
  if (!S.details.startDate) S.details.startDate = addDaysISO(today(), 7);
  if (!S.details.endDate || num(ts.days) > 0) S.details.endDate = addDaysISO(S.details.startDate, days - 1);
}

/* ---------- Planning flow ---------- */
async function requestPlan(extra = '') {
  syncDetailsFromTripState();
  const d = S.details, n = dayCount(d);
  const prompt = `Plan a ${n}-day (${n - 1} nights) trip.\nTrip state: ${JSON.stringify(S.tripState)}\nDetails: ${JSON.stringify(d)}\nTotal budget: ${inr(budgetOf(d))} for ${d.travellers} travellers. Include morning/afternoon/evening slots, rough ₹ budget split, and travel buffers. Keep total under budget. Label costs as rough estimates.${extra}`;
  const plan = await ai([{ role: 'system', content: planSystem }, { role: 'user', content: prompt }]);
  return validate(plan);
}

async function planTrip() {
  if (busy) return;
  syncDetailsFromTripState();
  const d = S.details, m = missing(d);
  if (m.length) return botSay(`I still need: ${m.join(', ')}. Tell me and I'll build the plan.`);
  if (new Date(d.endDate) < new Date(d.startDate)) {
    return botSay('The return date is before the departure date. Could you fix the dates?');
  }

  setBusy(true);
  showSkeleton();
  try {
    S.plan = await requestPlan();
    S.sel = { t: 0, h: 0 };
    S.hlDay = null;
    S.hlSlot = null;
    if (!S.tripId) S.tripId = 't_' + Date.now();
    S.checklist = (S.plan.checklist || []).map(text => ({ text, done: false }));
    S.live = await fetchHotels(d);

    let note = '';
    for (let i = 0; i < 3 && calc().total > calc().budget; i++) {
      if (i === 0) {
        pickCheapest();
        note = 'I switched to the cheapest transport and hotel. ';
      } else {
        const c = calc();
        S.plan = await requestPlan(`\nThe previous plan cost ${inr(c.total)}, which is ${inr(-c.left)} over budget. Regenerate with cheaper hotels, cheaper transport, cheaper or free attractions, and fewer paid activities.`);
        pickCheapest();
        note = 'I regenerated the plan with cheaper options. ';
      }
    }

    const c = calc();
    S.cost = { note: note.trim() };
    botSay(
      c.total <= c.budget
        ? `Your trip is ready. Estimated cost ${inr(c.total)} against a budget of ${inr(c.budget)}. ${note}`
        : `Your trip is ready, but even the cheapest options come to ${inr(c.total)}, which is ${inr(-c.left)} over your ${inr(c.budget)} budget. You could raise the budget, shorten the trip or drop a traveller from the plan.`
    );
    S.tab = 'overview';
    S.readyToPlan = false;
    S.quickReplies = [];
    renderChips([]);
    render();
    save();
    enrich();
  } catch (e) {
    botSay('I could not build the plan: ' + e.message);
    if (!S.plan) setLayoutMode('chat-stage');
  }
  setBusy(false);
}

/* ---------- Chat ---------- */
const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function addMsg(role, text, at = time(), persist = true) {
  const el = document.createElement('div');
  el.className = 'm ' + role;
  el.innerHTML = `<div class="b">${esc(text)}</div><time>${esc(at)}</time>`;
  $('#msgs').append(el);
  $('#msgs').scrollTop = 1e9;
  if (persist) {
    S.chat.push({ role, text, at });
    save();
  }
}

const botSay = t => addMsg('ai', t);

function typing(on) {
  $('#typing')?.remove();
  if (!on) return;
  const el = document.createElement('div');
  el.id = 'typing';
  el.className = 'm ai typing';
  el.innerHTML = '<div class="b"><i></i><i></i><i></i></div>';
  $('#msgs').append(el);
  $('#msgs').scrollTop = 1e9;
}

const isPlanBtnMode = () => Boolean(S.readyToPlan && !$('#input')?.value.trim());

function renderChips(list = []) {
  $('#chips').innerHTML = (Array.isArray(list) ? list : [])
    .slice(0, 3)
    .map(p => `<button type="button">${esc(p)}</button>`)
    .join('');
}

function updateActionBtn() {
  const btn = $('#send');
  if (!btn) return;
  const planMode = isPlanBtnMode();
  btn.classList.toggle('plan-ready', planMode);
  btn.disabled = busy;
  if (busy) {
    btn.textContent = planMode ? 'Working…' : '…';
  } else {
    btn.textContent = planMode ? 'Plan my trip' : '➤';
  }
  btn.setAttribute('aria-label', planMode ? 'Plan my trip' : 'Send');
}

function setBusy(b) {
  busy = b;
  updateActionBtn();
}

async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  $('#input').value = '';
  renderChips([]);
  addMsg('me', text);
  setBusy(true);
  typing(true);
  try {
    const hist = S.chat.slice(-14).map(m => ({ role: m.role === 'me' ? 'user' : 'assistant', content: m.text }));
    const r = await ai(hist, { mode: 'chat', tripState: S.tripState });
    if (r.extracted && typeof r.extracted === 'object') {
      for (const [k, v] of Object.entries(r.extracted)) {
        if (v !== null && v !== '' && v !== undefined) S.tripState[k] = v;
      }
      syncDetailsFromTripState();
      renderTripPills();
    }
    S.readyToPlan = Boolean(r.readyToPlan);
    S.quickReplies = Array.isArray(r.quickReplies) ? r.quickReplies.slice(0, 3) : [];
    renderChips(S.quickReplies);
    typing(false);
    botSay(String(r.reply || 'Tell me a little more about what you have in mind for this trip!'));
    setBusy(false);
  } catch (e) {
    typing(false);
    botSay('Something went wrong: ' + e.message);
    setBusy(false);
  }
}

/* ---------- Layout Mode & FLIP Transition ---------- */
const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function updateChatFocusBtn() {
  const btn = $('#chatFocusBtn');
  if (!btn) return;
  const hasPlan = Boolean(S.plan);
  btn.hidden = !hasPlan;
  if (!hasPlan) return;
  const mode = $('#appLayout')?.dataset.mode || 'chat-stage';
  btn.textContent = mode === 'itinerary-workspace' ? 'Expand chat' : 'View itinerary';
}

function setLayoutMode(mode, { animate = true } = {}) {
  const layout = $('#appLayout');
  const chat = $('#chatStagePanel');
  const ws = $('#itineraryWorkspace');
  if (!layout || !chat || !ws) return;

  const prevMode = layout.dataset.mode;
  if (prevMode === mode) {
    ws.setAttribute('aria-hidden', String(mode !== 'itinerary-workspace'));
    ws.inert = mode !== 'itinerary-workspace';
    updateChatFocusBtn();
    return;
  }

  const shouldFlip = animate && !prefersReducedMotion();
  const first = shouldFlip ? chat.getBoundingClientRect() : null;

  layout.dataset.mode = mode;
  ws.setAttribute('aria-hidden', String(mode !== 'itinerary-workspace'));
  ws.inert = mode !== 'itinerary-workspace';
  updateChatFocusBtn();

  if (shouldFlip && first) {
    const last = chat.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    const sx = last.width ? first.width / last.width : 1;
    const sy = last.height ? first.height / last.height : 1;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01) {
      chat.style.transition = 'none';
      chat.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
      chat.getBoundingClientRect();
      chat.style.transition = 'transform 520ms cubic-bezier(0.22, 1, 0.36, 1)';
      chat.style.transform = 'none';
      chat.addEventListener('transitionend', function cleanup(ev) {
        if (ev.target === chat && ev.propertyName === 'transform') {
          chat.style.transition = '';
          chat.style.transform = '';
          chat.removeEventListener('transitionend', cleanup);
        }
      });
    }
  }
}

function renderTripPills() {
  const box = $('#tripStatePills');
  if (!box) return;
  const ts = S.tripState || emptyTripState();
  const pills = [
    ts.destination ? `📍 ${ts.destination}` : null,
    num(ts.days) > 0 ? `🗓️ ${num(ts.days)} days` : null,
    ts.groupSize ? `👥 ${ts.groupSize}` : null,
    num(ts.budgetInr) > 0 ? `₹ ${Math.round(num(ts.budgetInr)).toLocaleString('en-IN')}` : null,
    ts.vibe ? `✨ ${ts.vibe}` : null
  ].filter(Boolean);
  box.innerHTML = pills.map(p => `<span class="trip-pill">${esc(p)}</span>`).join('');
}

/* ---------- Rendering ---------- */
function showSkeleton() {
  setLayoutMode('itinerary-workspace');
  $('#hero').innerHTML = '';
  $('#banner').innerHTML = '';
  $('#panes').innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  $('#tabs').innerHTML = '';
}

function render() {
  if (!S.plan) {
    setLayoutMode('chat-stage');
    return;
  }
  setLayoutMode('itinerary-workspace');

  const c = calc(), d = S.details;
  $('#hero').innerHTML = `<div><h2>${esc(S.plan.destination || d.destination)}</h2><p>${esc(S.plan.summary || '')}</p></div>`;
  if (S.heroImg) $('#hero').style.backgroundImage = `url("${S.heroImg}")`;

  $('#banner').innerHTML = c.total <= c.budget
    ? `<div class="banner ok">Within budget: ${inr(c.total)} of ${inr(c.budget)}. ${inr(c.left)} left.</div>`
    : `<div class="banner bad">Over budget by ${inr(-c.left)} (${inr(c.total)} vs ${inr(c.budget)}). Try a cheaper hotel or transport option, or edit the trip.</div>`;

  if (!TABS.some(([k]) => k === S.tab)) S.tab = 'overview';
  $('#tabs').innerHTML = TABS.map(([k, l]) => `<button role="tab" data-t="${k}" aria-selected="${S.tab === k}">${l}</button>`).join('');

  const views = {
    overview: vOverview,
    itinerary: vItinerary,
    hotels: vHotels,
    restaurants: vRestaurants,
    retailers: vRetailers,
    transport: vTransport,
    budget: vBudget,
    checklist: vChecklist,
    currency: vCurrency
  };
  $('#panes').innerHTML = views[S.tab](c);

  if (S.tab === 'overview') fillWeather();
  if (S.tab === 'itinerary') initMap();
  if (S.tab === 'restaurants') {
    if (!(S.plan.restaurants || []).length) fetchRestaurants();
    else fillFoodPhotos();
  }
  if (S.tab === 'retailers' && !(S.plan.retailers || []).length) fetchRetailers();
  if (S.tab === 'transport') fillRouteInfo(++plotId);
  if (S.tab === 'budget' && !S.plan.budgetInsights) fetchAIBudget(c);
  if (S.tab === 'currency') initCurrency(c);
}

const stat = (l, v) => `<div class="card stat"><small>${l}</small><b>${esc(v)}</b></div>`;
const fmtD = s => new Date(s + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const gmaps = q => 'https://www.google.com/maps/search/' + encodeURIComponent(q);

const vOverview = c => {
  const d = S.details;
  return `<div class="grid">
    ${stat('Destination', S.plan.destination || d.destination)}
    ${stat('Dates', fmtD(d.startDate) + ' to ' + fmtD(d.endDate))}
    ${stat('Duration', `${c.days} days, ${c.nights} nights`)}
    ${stat('Travellers', c.n)}
    ${stat('Estimated total', inr(c.total))}
    ${stat('Per person', inr(c.total / c.n))}
  </div>
  <div class="card" style="margin-top:12px"><h3 style="margin:0 0 6px">Weather</h3><div id="wx" class="wx">Loading forecast…</div></div>
  <div class="card" style="margin-top:12px"><h3 style="margin:0 0 6px">Best for</h3>${esc(S.plan.bestFor || d.tripType || 'Travellers who want a balanced trip')}</div>`;
};

const vItinerary = () => {
  const mapCard = `<div class="card" style="margin-bottom:14px">
    <div class="row" style="margin-bottom:8px;flex-wrap:wrap">
      <b>Interactive Trip Map</b>
      <small style="color:var(--mut)">Click a pin to highlight the day, or click any day/location below to focus the map</small>
    </div>
    <div id="map" class="itin-map" style="margin-bottom:0"></div>
  </div>`;

  const dayCards = S.plan.days.map(d => {
    const slots = d.slots.map((s, i) => {
      const slotKey = `${d.day}-${i}`;
      const isHl = S.hlSlot === slotKey;
      return `<div class="slot clickable${isHl ? ' hl' : ''}" data-focus-slot="${esc(slotKey)}" title="Click to focus on map">
        <div class="p">${esc(s.period)}<small>${esc(s.time)}</small></div>
        <div>
          <b>${esc(s.title)}</b>
          <p>${esc(s.desc)}</p>
          ${s.restaurant ? `<p>Eat at ${esc(s.restaurant)}</p>` : ''}
        </div>
        <div class="cost">${num(s.cost) ? inr(s.cost) + ' pp' : 'Free'}<br><small style="color:var(--teal);font-weight:500">📍 Map</small></div>
      </div>`;
    }).join('');

    return `<div class="card day${S.hlDay === d.day ? ' hl' : ''}" id="day-${esc(d.day)}" data-day="${esc(d.day)}">
      <div class="row day-head-click" data-focus-day="${esc(d.day)}" style="margin-bottom:8px" title="Click to highlight this day on the map">
        <h3>Day ${esc(d.day)}: ${esc(d.title)}</h3>
        <span class="day-badge">Selected on map</span>
      </div>
      ${slots}
    </div>`;
  }).join('');

  return mapCard + dayCards + '<p class="est tag">Entry fees and timings are AI estimates. Check before you go.</p>';
};

const vHotels = () => {
  const L = hotelList();
  const nights = calc().nights;
  const rooms = calc().rooms;
  return `<div class="grid">${L.map((h, i) => `
    <div class="card opt ${S.sel.h === i ? 'sel' : ''}">
      ${h.img ? `<img src="${esc(h.img)}" alt="${esc(h.name)}" loading="lazy">` : '<img alt="" style="visibility:hidden">'}
      <div class="row"><b>${esc(h.name)}</b><span>${h.rating ? '★ ' + esc(h.rating) : ''}</span></div>
      <div>${inr(h.price)} per night <span class="tag ${h.live ? 'live' : 'est'}">${h.live ? 'Live price' : 'Estimate'}</span></div>
      <small>${esc(h.area || '')} · ${inr(h.price * nights * rooms)} for ${nights} nights</small>
      <small>${esc((h.amenities || []).join(', '))}</small>
      <div class="row">
        <a href="${esc(h.link || gmaps(h.name + ' ' + S.details.destination))}" target="_blank" rel="noopener">${h.link ? 'Book' : 'View on Maps'}</a>
        <button class="ghost" data-h="${i}">${S.sel.h === i ? 'Selected' : 'Select'}</button>
      </div>
    </div>`).join('')}
  </div>`;
};

const vRestaurants = () => {
  const all = S.plan.restaurants || [];
  const fCache = JSON.parse(localStorage.getItem('tm.fimg') || '{}');
  let list = all.map((r, idx) => ({ r, idx })).filter(({ r }) => {
    if (foodFilter === 'all') return true;
    if (foodFilter === 'cafe') return (r.type || '').toLowerCase().includes('cafe');
    return (r.costTier || '').toLowerCase() === foodFilter;
  });

  list.sort((a, b) => {
    if (foodSort === 'rating') return num(b.r.rating) - num(a.r.rating);
    if (foodSort === 'cost') return num(a.r.avgCostForTwo) - num(b.r.avgCostForTwo);
    const valA = num(a.r.rating) / Math.max(1, num(a.r.avgCostForTwo) / 500);
    const valB = num(b.r.rating) / Math.max(1, num(b.r.avgCostForTwo) / 500);
    return valB - valA;
  });

  const filters = [['all', 'All'], ['budget', 'Budget'], ['value pick', 'Value Pick'], ['mid-range', 'Mid-range'], ['cafe', 'Cafes']];
  const header = `<div class="card" style="margin-bottom:13px">
    <div class="row" style="flex-wrap:wrap">
      <div>
        <h3 style="margin:0">Cost-Effective Restaurants &amp; Cafes</h3>
        <small style="color:var(--mut)">Rated local spots in ${esc(S.plan.destination || S.details.destination)} sorted for value</small>
      </div>
      <div class="row">
        <select id="foodSort" style="padding:7px 10px;border:1px solid var(--line);border-radius:10px;background:#fff;font:inherit;font-size:12px">
          <option value="value" ${foodSort === 'value' ? 'selected' : ''}>Sort: Best Value</option>
          <option value="rating" ${foodSort === 'rating' ? 'selected' : ''}>Sort: Highest Rating</option>
          <option value="cost" ${foodSort === 'cost' ? 'selected' : ''}>Sort: Lowest Cost</option>
        </select>
        <button type="button" class="ghost" id="foodRegen">↻ Refresh AI picks</button>
      </div>
    </div>
    <div class="chips" style="margin:10px 0 0">
      ${filters.map(([k, l]) => `<button type="button" data-food-f="${k}" style="${foodFilter === k ? 'border-color:var(--teal);color:var(--teal);font-weight:700' : ''}">${l}</button>`).join('')}
    </div>
  </div>`;

  if (!all.length) {
    return header + '<div class="card" id="foodStatus">Loading AI restaurant &amp; cafe recommendations…</div>';
  }

  return header + `<div class="grid">${list.map(({ r, idx }) => {
    const cached = fCache[r.name + '|' + (S.plan.destination || S.details.destination)];
    const icon = (r.type || '').toLowerCase().includes('cafe') ? '☕' : '🍽️';
    return `<div class="card opt">
      <div class="food-img-wrap" data-food-img="${idx}">${cached ? `<img src="${esc(cached)}" alt="${esc(r.name)}" loading="lazy">` : icon}</div>
      <div class="row"><b>${esc(r.name)}</b><span>${r.rating ? '★ ' + esc(r.rating) : ''}</span></div>
      <div class="row"><span class="tag live">${esc(r.type || 'Restaurant')}</span><span class="tag est">${esc(r.costTier || 'Value Pick')}</span></div>
      <div><b>${inr(r.avgCostForTwo)}</b> for two <small style="color:var(--mut)">(~${inr(num(r.avgCostForTwo) / 2)} pp)</small></div>
      <small>${esc(r.area || '')}${r.cuisine ? ' · ' + esc(r.cuisine) : ''}</small>
      ${r.mustTry ? `<small><b>Must try:</b> ${esc(r.mustTry)}</small>` : ''}
      ${r.whyValue ? `<small style="color:var(--ok)">${esc(r.whyValue)}</small>` : ''}
      <div class="row"><a href="${esc(gmaps(r.name + ' ' + S.details.destination))}" target="_blank" rel="noopener">View on Maps</a></div>
    </div>`;
  }).join('')}</div>`;
};

const retailIcon = cat => {
  const c = (cat || '').toLowerCase();
  if (c.includes('market')) return '🛍️';
  if (c.includes('handicraft')) return '🏺';
  if (c.includes('apparel')) return '🧣';
  if (c.includes('specialty')) return '✨';
  return '🎁';
};

const vRetailers = () => {
  const all = S.plan.retailers || [];
  const dest = S.plan.destination || S.details.destination;
  const list = all.filter(r => retailFilter === 'all' || (r.category || '').toLowerCase() === retailFilter);

  const filters = [
    ['all', 'All'],
    ['souvenirs', 'Souvenirs'],
    ['local market', 'Local Market'],
    ['handicrafts', 'Handicrafts'],
    ['apparel', 'Apparel'],
    ['specialty store', 'Specialty Store']
  ];

  const header = `<div class="card" style="margin-bottom:13px">
    <div class="row" style="flex-wrap:wrap">
      <div>
        <h3 style="margin:0">Local Retailers, Markets &amp; Souvenirs</h3>
        <small style="color:var(--mut)">Authentic shopping spots, handicrafts &amp; keepsakes in ${esc(dest)}</small>
      </div>
      <button type="button" class="ghost" id="retailRegen">↻ Refresh AI picks</button>
    </div>
    <div class="chips" style="margin:10px 0 0">
      ${filters.map(([k, l]) => `<button type="button" data-retail-f="${k}" style="${retailFilter === k ? 'border-color:var(--teal);color:var(--teal);font-weight:700' : ''}">${l}</button>`).join('')}
    </div>
  </div>`;

  if (!all.length) {
    return header + '<div class="card" id="retailStatus">Loading local shopping &amp; souvenir recommendations…</div>';
  }
  if (!list.length) {
    return header + '<div class="card" style="color:var(--mut)">No retailers match this category. Try selecting "All".</div>';
  }

  return header + `<div class="grid">${list.map(r => `<div class="card opt">
    <div class="row"><b>${retailIcon(r.category)} ${esc(r.name)}</b><span class="tag est">${esc(r.priceRange || 'Mid-range')}</span></div>
    <div class="row"><span class="tag live">${esc(r.category || 'Souvenirs')}</span><small style="color:var(--mut)">${esc(r.area || '')}</small></div>
    ${r.specialty ? `<small>${esc(r.specialty)}</small>` : ''}
    ${r.mustBuy ? `<small><b>What to buy:</b> ${esc(r.mustBuy)}</small>` : ''}
    ${r.tip ? `<small style="color:var(--ok)"><b>Tip:</b> ${esc(r.tip)}</small>` : ''}
    <div class="row"><a href="${esc(gmaps(r.name + ' ' + dest))}" target="_blank" rel="noopener">View on Maps</a></div>
  </div>`).join('')}</div>`;
};

const bookLink = (t, d) => {
  const m = (t.mode || '').toLowerCase();
  const o = encodeURIComponent(d.origin), e = encodeURIComponent(d.destination);
  if (m.includes('flight')) return ['https://www.google.com/travel/flights?q=' + encodeURIComponent(`Flights from ${d.origin} to ${d.destination} on ${d.startDate}`), 'Search flights'];
  if (m.includes('train')) return ['https://www.irctc.co.in/nget/train-search', 'Open IRCTC'];
  if (m.includes('bus')) return ['https://www.redbus.in/', 'Open redBus'];
  return [`https://www.google.com/maps/dir/${o}/${e}`, 'View route'];
};

const modeIcon = mode => {
  const m = (mode || '').toLowerCase();
  if (m.includes('flight')) return '✈️';
  if (m.includes('train')) return '🚆';
  if (m.includes('bus')) return '🚌';
  return '🚗';
};

const vTransport = c => {
  const d = S.details;
  return `<div class="grid">${S.plan.transport.map((t, i) => {
    const [href, lbl] = bookLink(t, d);
    const groupCost = num(t.priceRoundTripPerPerson) * c.n;
    return `<div class="card opt ${S.sel.t === i ? 'sel' : ''}">
      <div class="row"><b>${modeIcon(t.mode)} ${esc(t.mode)}</b><span class="tag est">Estimate</span></div>
      <div class="t-timeline">
        <div class="t-ep"><b>${esc(d.origin || 'Origin')}</b><small>${esc(t.departure || '—')}</small></div>
        <div class="t-line">${esc(t.duration || '—')}</div>
        <div class="t-ep" style="text-align:right"><b>${esc(d.destination || 'Dest')}</b><small>${esc(t.arrival || '—')}</small></div>
      </div>
      <small>${esc(t.route)}</small>
      <div><b>${inr(t.priceRoundTripPerPerson)}</b> <small style="color:var(--mut)">/ person · ${inr(groupCost)} total (${c.n} pax)</small></div>
      <small>${esc(t.notes)}</small>
      <div class="row">
        <a href="${esc(href)}" target="_blank" rel="noopener">${lbl}</a>
        <button class="ghost" data-t="${i}" data-sel>${S.sel.t === i ? 'Selected' : 'Select'}</button>
      </div>
    </div>`;
  }).join('')}</div>
  <p><span class="tag est">Estimate</span> Transport prices are AI estimates. Use the links to see live fares.</p>
  <div id="routeInfo" class="card" style="margin-top:12px">Calculating distance &amp; travel times…</div>`;
};

const renderAIBudget = (bi, c) => {
  if (!bi) return '<small style="color:var(--mut)">Loading AI per-person budget estimate &amp; tips…</small>';
  return `<div class="grid" style="margin-top:10px">
    ${stat('AI est. per person', inr(bi.perPersonTotal || c.total / c.n))}
    ${stat('AI daily spend / person', inr(bi.perPersonDaily || c.total / c.n / c.days))}
    ${stat('Recommended buffer', inr(bi.bufferRecommended || Math.round((c.total / c.n) * 0.1)))}
  </div>`
  + (bi.summary ? `<p style="margin:12px 0 8px">${esc(bi.summary)}</p>` : '')
  + (Array.isArray(bi.tips) && bi.tips.length ? `<div style="margin-top:8px"><b>Money-saving tips</b><ul style="margin:6px 0 0;padding-left:18px">${bi.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>` : '')
  + (Array.isArray(bi.hiddenCosts) && bi.hiddenCosts.length ? `<div style="margin-top:8px"><b>Extra / hidden costs to watch</b><ul style="margin:6px 0 0;padding-left:18px">${bi.hiddenCosts.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>` : '');
};

const vBudget = c => {
  const pct = Math.min(100, c.total / c.budget * 100);
  const pp = c.total / c.n;
  const ppBudget = c.budget / c.n;
  return `<div class="card">
    <div class="row"><b>${inr(c.total)} of ${inr(c.budget)}</b><span>${c.total <= c.budget ? inr(c.left) + ' remaining' : inr(-c.left) + ' over'}</span></div>
    <div class="bar"><i style="width:${pct}%;background:${c.total <= c.budget ? '' : 'var(--warn)'}"></i></div>
    <table>
      ${Object.entries(c.items).map(([k, v]) => `<tr><td>${k}</td><td>${inr(v)}</td></tr>`).join('')}
      <tr class="tot"><td>Total estimated (${c.n} pax)</td><td>${inr(c.total)}</td></tr>
      <tr><td>Remaining budget</td><td style="color:${c.left < 0 ? 'var(--warn)' : 'var(--ok)'}">${inr(c.left)}</td></tr>
    </table>
    <small>Hotel rooms assume ${c.rooms} room(s) for ${c.n} travellers. Miscellaneous is 5% of the subtotal.</small>
  </div>
  <div class="card" style="margin-top:12px">
    <div class="row" style="flex-wrap:wrap"><h3 style="margin:0">Per-Person Breakdown</h3><small style="color:var(--mut)">Budget per person: <b>${inr(ppBudget)}</b> · Est. per day: <b>${inr(pp / c.days)}</b></small></div>
    <table style="margin-top:8px">
      ${Object.entries(c.items).map(([k, v]) => `<tr><td>${k} (per person)</td><td>${inr(v / c.n)}</td></tr>`).join('')}
      <tr class="tot"><td>Total per person</td><td>${inr(pp)}</td></tr>
    </table>
  </div>
  <div class="card" style="margin-top:12px">
    <div class="row" style="flex-wrap:wrap">
      <div><h3 style="margin:0">AI Per-Person Budget Estimate &amp; Details</h3><small style="color:var(--mut)">Tailored for ${esc(S.plan.destination || S.details.destination)} (${c.days} days, ${c.n} travellers)</small></div>
      <button type="button" class="ghost" id="aiBudgetBtn">↻ Refresh AI estimate</button>
    </div>
    <div id="aiBudgetBody">${renderAIBudget(S.plan.budgetInsights, c)}</div>
  </div>`;
};

const vChecklist = () => {
  const list = S.checklist || [];
  const done = list.filter(x => x.done).length;
  return `<div class="card">
    <div class="row" style="flex-wrap:wrap">
      <div><h3 style="margin:0">AI Trip Checklist</h3><small style="color:var(--mut)">${done} of ${list.length} completed</small></div>
      <button class="ghost" id="chkRegen">↻ Regenerate AI checklist</button>
    </div>
    <form class="chk-add" id="chkForm">
      <input id="chkNew" placeholder="Add a custom item (e.g. Power bank, Sunscreen)…" autocomplete="off">
      <button class="primary" type="submit">＋ Add</button>
    </form>
    <div class="chk-list">${list.length ? list.map((item, i) => `
      <div class="chk-item ${item.done ? 'done' : ''}">
        <input type="checkbox" data-chk-toggle="${i}" ${item.done ? 'checked' : ''}>
        ${editChkIdx === i ? `<input class="chk-edit" data-chk-input="${i}" value="${esc(item.text)}">` : `<span class="chk-txt">${esc(item.text)}</span>`}
        <div class="chk-actions">
          <button type="button" class="ghost" data-chk-edit="${i}">${editChkIdx === i ? 'Save' : '✎ Edit'}</button>
          <button type="button" class="ghost" data-chk-del="${i}">✕</button>
        </div>
      </div>`).join('') : '<small style="color:var(--mut)">No checklist items yet. Add one above or click Regenerate AI checklist.</small>'}
    </div>
  </div>`;
};

const CURRENCIES = [
  ['INR', '🇮🇳 INR (₹)'], ['USD', '🇺🇸 USD ($)'], ['EUR', '🇪🇺 EUR (€)'],
  ['GBP', '🇬🇧 GBP (£)'], ['AED', '🇦🇪 AED'], ['SGD', '🇸🇬 SGD'],
  ['THB', '🇹🇭 THB (฿)'], ['JPY', '🇯🇵 JPY (¥)'], ['AUD', '🇦🇺 AUD'], ['CAD', '🇨🇦 CAD']
];
const FALLBACK_FX = { INR: 1, USD: 0.0118, EUR: 0.0109, GBP: 0.0093, AED: 0.0433, SGD: 0.0158, THB: 0.405, JPY: 1.78, AUD: 0.0181, CAD: 0.0163 };

const vCurrency = c => `<div class="card">
  <div class="row" style="flex-wrap:wrap">
    <div><h3 style="margin:0">Currency Converter</h3><small id="fxNote" style="color:var(--mut)">Loading live exchange rates…</small></div>
    <div class="row">
      <button type="button" class="ghost" data-fx-amt="${Math.round(c.total)}">Trip total (${inr(c.total)})</button>
      <button type="button" class="ghost" data-fx-amt="${Math.round(c.total / c.n)}">Per person (${inr(c.total / c.n)})</button>
    </div>
  </div>
  <div class="curr-form">
    <label>Amount<input type="number" id="fxAmt" value="${Math.round(c.total)}" min="0" step="any"></label>
    <label>From<select id="fxFrom">${CURRENCIES.map(([k, l]) => `<option value="${k}" ${k === 'INR' ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <button type="button" class="ghost" id="fxSwap" title="Swap currencies" style="height:40px">⇄</button>
    <label>To<select id="fxTo">${CURRENCIES.map(([k, l]) => `<option value="${k}" ${k === 'USD' ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
  </div>
  <div class="curr-res"><small style="color:var(--mut)">Converted amount</small><br><b id="fxOut">—</b></div>
  <h4 style="margin:16px 0 6px">Trip total in popular currencies</h4>
  <table><tbody id="fxTable"></tbody></table>
</div>`;

async function fillWeather() {
  const el = $('#wx');
  if (!el) return;
  const w = await weather(S.details.destination);
  if (!$('#wx')) return;
  $('#wx').innerHTML = w
    ? w.time.map((t, i) => `<div><small>${new Date(t).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}</small><br><b>${Math.round(w.temperature_2m_max[i])}°</b> / ${Math.round(w.temperature_2m_min[i])}°<br><small>${w.precipitation_probability_max[i] ?? 0}% rain</small></div>`).join('')
    : 'Forecast unavailable.';
}

async function enrich() {
  S.heroImg = await photo(S.plan.destination || S.details.destination);
  if (S.heroImg) $('#hero').style.backgroundImage = `url("${S.heroImg}")`;
}

async function fillFoodPhotos() {
  const dest = S.plan.destination || S.details.destination || '';
  const cache = JSON.parse(localStorage.getItem('tm.fimg') || '{}');
  const list = S.plan.restaurants || [];
  for (const [idx, r] of list.entries()) {
    if (S.tab !== 'restaurants') return;
    const box = document.querySelector(`[data-food-img="${idx}"]`);
    if (!box) continue;
    const key = r.name + '|' + dest;
    let src = cache[key];
    if (!src) {
      src = await photo(r.name + ' ' + dest) || await commonsPhoto(`${r.mustTry || r.cuisine || r.type} food`) || '';
      if (src) {
        cache[key] = src;
        try { localStorage.setItem('tm.fimg', JSON.stringify(cache)); } catch {}
      }
    }
    if (src && S.tab === 'restaurants') {
      const target = document.querySelector(`[data-food-img="${idx}"]`);
      if (target) target.innerHTML = `<img src="${esc(src)}" alt="${esc(r.name)}" loading="lazy">`;
    }
  }
}

/* ---------- PDF export ---------- */
function exportPDF() {
  if (!S.plan) return;
  const c = calc(), d = S.details, report = $('#printReport'), safe = esc;
  const days = S.plan.days.map(day => `<div class="print-card"><h3>Day ${safe(day.day)} · ${safe(day.title)}</h3><ul>${day.slots.map(slot => `<li><b>${safe(slot.period)} · ${safe(slot.time)} — ${safe(slot.title)}</b><br>${safe(slot.desc)} · ${num(slot.cost) ? inr(slot.cost) + ' per person' : 'Free'}${slot.restaurant ? '<br>Food: ' + safe(slot.restaurant) : ''}</li>`).join('')}</ul></div>`).join('');
  const hotels = hotelList().map((h, i) => `<tr><td>${safe(h.name)}${S.sel.h === i ? ' (Selected)' : ''}</td><td>${safe(h.area || '')}</td><td>${inr(h.price)} / night</td><td>${h.live ? 'Live result' : 'AI estimate'}</td></tr>`).join('');
  const transport = S.plan.transport.map((t, i) => `<tr><td>${safe(t.mode)}${S.sel.t === i ? ' (Selected)' : ''}</td><td>${safe(t.route)}</td><td>${inr(t.priceRoundTripPerPerson)} / person</td><td>Estimate</td></tr>`).join('');

  report.innerHTML = `<div class="print-report">
    <h1>TripMitra · ${safe(S.plan.destination || d.destination)}</h1>
    <p class="print-meta">${safe(d.origin)} → ${safe(d.destination)} · ${fmtD(d.startDate)} to ${fmtD(d.endDate)} · ${d.travellers} traveller(s)</p>
    <p>${safe(S.plan.summary || '')}</p>
    <div class="print-card"><b>Estimated trip total: ${inr(c.total)}</b><br>Budget: ${inr(c.budget)} · ${c.left >= 0 ? inr(c.left) + ' remaining' : inr(-c.left) + ' over budget'}<br>Per person: ${inr(c.total / c.n)} · ${c.nights} nights · ${c.rooms} room(s)</div>
    <h2>Day-by-day itinerary</h2>${days}
    <h2>Hotel comparison</h2><table><thead><tr><td>Hotel</td><td>Area</td><td>Price</td><td>Price type</td></tr></thead><tbody>${hotels || '<tr><td>No hotel results</td></tr>'}</tbody></table>
    <h2>Transport comparison</h2><table><thead><tr><td>Mode</td><td>Route</td><td>Fare</td><td>Price type</td></tr></thead><tbody>${transport}</tbody></table>
    <h2>Budget breakdown</h2><table>${Object.entries(c.items).map(([k, v]) => `<tr><td>${safe(k)}</td><td>${inr(v)}</td></tr>`).join('')}<tr class="tot"><td>Total estimated</td><td>${inr(c.total)}</td></tr></table>
    <p class="print-meta">Note: AI-generated travel and transport prices are estimates unless explicitly marked as live hotel prices. Confirm availability, fares, opening hours and booking terms before payment. Generated by TripMitra.</p>
  </div>`;

  report.hidden = false;
  const cleanup = () => { report.hidden = true; window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
  setTimeout(cleanup, 1500);
}

/* ---------- Map & Route Distance ---------- */
function initMap() {
  if (map) { map.remove(); map = null; }
  dayMarkers = {};
  slotMarkers = {};
  map = L.map('map').setView([22.5, 79], 5);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors', maxZoom: 19 }).addTo(map);
  mapLayer = L.layerGroup().addTo(map);
  plot(++plotId);
}

const haversineKm = (a, b) => {
  const R = 6371, rad = d => d * Math.PI / 180;
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
};

const fmtDur = hrs => {
  const m = Math.max(1, Math.round(hrs * 60)), h = Math.floor(m / 60), r = m % 60;
  return h ? `${h}h ${r}m` : `${r}m`;
};

async function roadRoute(a, b) {
  try {
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=false`);
    const j = await r.json();
    const rt = j.routes?.[0];
    return rt ? { km: Math.round(rt.distance / 1000), hours: rt.duration / 3600 } : null;
  } catch {
    return null;
  }
}

async function fillRouteInfo(id) {
  const el = $('#routeInfo'), { origin, destination } = S.details;
  if (!el) return;
  if (!origin || !destination) { el.innerHTML = 'Origin or destination missing.'; return; }

  const oLL = await geo(origin), dLL = await geo(destination);
  if (id !== plotId || !$('#routeInfo')) return;
  if (!oLL || !dLL) {
    el.innerHTML = `Could not calculate distance between <b>${esc(origin)}</b> and <b>${esc(destination)}</b>.`;
    return;
  }

  const airKm = Math.max(1, Math.round(haversineKm(oLL, dLL)));
  const road = await roadRoute(oLL, dLL);
  if (id !== plotId || !$('#routeInfo')) return;

  const roadKm = road ? road.km : Math.round(airKm * 1.25);
  const railKm = Math.round(roadKm * 1.05);
  const carHrs = road ? road.hours : roadKm / 55;
  const modes = [
    ['🚗 Car', roadKm, carHrs, road ? 'Road route' : 'Est. road'],
    ['✈️ Flight', airKm, airKm / 750 + 0.5, 'Air distance'],
    ['🚆 Train', railKm, railKm / 60, 'Est. rail'],
    ['🚌 Bus', roadKm, roadKm / 45, 'Est. highway'],
    ['🏍️ Bike', roadKm, roadKm / 50, 'Est. highway']
  ];
  const maxHrs = Math.max(...modes.map(m => m[2]));
  const dirUrl = `https://www.google.com/maps/dir/${encodeURIComponent(origin)}/${encodeURIComponent(destination)}`;

  el.innerHTML = `<div class="route-banner">
      <div class="route-track">
        <span>📍 ${esc(origin)}</span>
        <span class="dots">${roadKm.toLocaleString('en-IN')} km road · ${airKm.toLocaleString('en-IN')} km air</span>
        <span>🏁 ${esc(destination)}</span>
      </div>
      <a class="link" href="${esc(dirUrl)}" target="_blank" rel="noopener">View route on Google Maps ↗</a>
    </div>
    <div class="grid">${modes.map(([name, km, hrs, note]) => `
      <div class="card stat">
        <div class="row"><small>${name}</small><span class="tag ${road && name === '🚗 Car' ? 'live' : 'est'}">${note}</span></div>
        <b>${fmtDur(hrs)}</b>
        <small>${km.toLocaleString('en-IN')} km</small>
        <div class="mode-bar"><i style="width:${Math.max(12, Math.round(hrs / maxHrs * 100))}%"></i></div>
      </div>`).join('')}
    </div>
    <small style="display:block;margin-top:8px;color:var(--mut)">Travel times are estimates; flight time excludes airport check-in and security.</small>`;
}

function highlightDay(dayNum, slotIdx = null, scroll = true) {
  S.hlDay = dayNum;
  S.hlSlot = slotIdx !== null ? `${dayNum}-${slotIdx}` : null;
  document.querySelectorAll('.day.hl, .slot.hl').forEach(el => el.classList.remove('hl'));
  const card = $(`#day-${CSS.escape(String(dayNum))}`);
  if (card) {
    card.classList.add('hl');
    if (scroll) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  if (S.hlSlot) {
    const slotEl = document.querySelector(`[data-focus-slot="${CSS.escape(S.hlSlot)}"]`);
    if (slotEl) slotEl.classList.add('hl');
  }
}

function focusDayOnMap(dayNum) {
  highlightDay(dayNum, null, false);
  const markers = dayMarkers[dayNum] || [];
  if (!map || !markers.length) return;
  if (markers.length === 1) {
    map.setView(markers[0].getLatLng(), 14, { animate: true });
  } else {
    map.fitBounds(markers.map(m => m.getLatLng()), { padding: [40, 40], maxZoom: 14 });
  }
  markers[0].openPopup();
}

function focusSlotOnMap(dayNum, slotIdx) {
  highlightDay(dayNum, slotIdx, false);
  const m = slotMarkers[`${dayNum}-${slotIdx}`];
  if (!map || !m) return;
  map.setView(m.getLatLng(), 15, { animate: true });
  m.openPopup();
}

const pin = (ll, label, color, hotel) => L.marker(ll, {
  icon: L.divIcon({
    className: '',
    iconSize: [28, 28],
    html: `<div class="pin ${hotel ? 'h' : ''}" style="width:28px;height:28px;background:${color}">${label}</div>`
  })
});

async function plot(id) {
  const dest = S.details.destination;
  const colors = ['#0d9488', '#2563eb', '#9333ea', '#db2777', '#ea580c', '#65a30d', '#0891b2'];
  const all = [];
  const h = hotelList()[S.sel.h];
  const place = async (q, fallback) => (fallback && isFinite(fallback[0]) ? fallback : await geo(q + ', ' + dest));

  if (h) {
    const ll = await place(h.place || h.name, h.lat != null ? [h.lat, h.lng] : null);
    if (id !== plotId) return;
    if (ll) {
      pin(ll, '🏨', '#f59e0b', true).bindPopup('Hotel: ' + esc(h.name)).addTo(mapLayer);
      all.push(ll);
      map.fitBounds(all, { maxZoom: 12 });
    }
  }

  for (const d of S.plan.days) {
    const pts = [], col = colors[(d.day - 1) % colors.length];
    dayMarkers[d.day] = [];
    for (const [i, s] of d.slots.entries()) {
      const ll = await geo((s.place || s.title) + ', ' + dest);
      if (id !== plotId) return;
      if (!ll) continue;
      pts.push(ll);
      all.push(ll);
      const m = pin(ll, `${d.day}.${i + 1}`, col)
        .bindPopup(`<b>Day ${esc(d.day)} ${esc(s.period)}</b><br>${esc(s.title)}`)
        .addTo(mapLayer);
      m.on('click', () => highlightDay(d.day, i, true));
      dayMarkers[d.day].push(m);
      slotMarkers[`${d.day}-${i}`] = m;
    }
    if (pts.length > 1) L.polyline(pts, { color: col, weight: 3, opacity: .75 }).addTo(mapLayer);
    if (all.length) map.fitBounds(all, { padding: [30, 30], maxZoom: 13 });
  }
}


/* ---------- Checklist, Restaurants, Budget AI & Currency ---------- */
async function fetchAIBudget(c) {
  const btn = $('#aiBudgetBtn'), body = $('#aiBudgetBody');
  if (btn) { btn.disabled = true; btn.textContent = 'Estimating…'; }
  try {
    const res = await ai([
      { role: 'system', content: 'Return ONLY JSON, all money in INR: {"perPersonDaily":number,"perPersonTotal":number,"bufferRecommended":number,"summary":string,"tips":[string],"hiddenCosts":[string]}. Give realistic per-person travel budget insights, 3-4 money-saving tips, and 3-4 hidden/extra costs to watch out for.' },
      { role: 'user', content: `Trip: ${JSON.stringify(S.details)}. Computed group total: ${inr(c.total)} (${inr(c.total / c.n)} per person) for ${c.days} days and ${c.n} travellers.` }
    ]);
    S.plan.budgetInsights = res;
    save();
    if ($('#aiBudgetBody')) $('#aiBudgetBody').innerHTML = renderAIBudget(res, c);
  } catch (e) {
    if (body) body.innerHTML = `<small style="color:var(--warn)">Could not load AI budget estimate: ${esc(e.message)}</small>`;
  }
  if ($('#aiBudgetBtn')) { $('#aiBudgetBtn').disabled = false; $('#aiBudgetBtn').textContent = '↻ Refresh AI estimate'; }
}

async function fetchRestaurants() {
  const btn = $('#foodRegen');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
  try {
    const res = await ai([
      { role: 'system', content: 'Return ONLY JSON, all money in INR: {"restaurants":[{"name":string,"type":"Cafe|Restaurant|Street Food|Dhaba","area":string,"cuisine":string,"rating":number,"avgCostForTwo":number,"costTier":"Budget|Value Pick|Mid-range","mustTry":string,"whyValue":string}]}. Give 6-8 real, well-rated, cost-effective restaurants and cafes at the destination.' },
      { role: 'user', content: `Destination: ${S.plan.destination || S.details.destination}, trip type: ${S.details.tripType || 'leisure'}, budget: ${inr(budgetOf(S.details))}.` }
    ]);
    if (Array.isArray(res.restaurants) && res.restaurants.length) {
      S.plan.restaurants = res.restaurants.filter(r => r && r.name && num(r.avgCostForTwo) > 0);
      save();
      render();
    }
  } catch (e) {
    if ($('#foodStatus')) $('#foodStatus').textContent = 'Could not load restaurant picks: ' + e.message;
  }
  if ($('#foodRegen')) { $('#foodRegen').disabled = false; $('#foodRegen').textContent = '↻ Refresh AI picks'; }
}

async function fetchRetailers() {
  const btn = $('#retailRegen');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
  try {
    const res = await ai([
      { role: 'system', content: 'Return ONLY JSON: {"retailers":[{"name":string,"category":"Souvenirs|Local Market|Handicrafts|Apparel|Specialty Store","area":string,"specialty":string,"priceRange":"Budget|Mid-range|Premium","mustBuy":string,"tip":string}]}. Give 6-8 real local markets, handicraft shops, or souvenir stores at the destination.' },
      { role: 'user', content: `Destination: ${S.plan.destination || S.details.destination}, trip type: ${S.details.tripType || 'leisure'}, budget: ${inr(budgetOf(S.details))}.` }
    ]);
    if (Array.isArray(res.retailers) && res.retailers.length) {
      S.plan.retailers = res.retailers.filter(r => r && r.name);
      save();
      render();
    }
  } catch (e) {
    if ($('#retailStatus')) $('#retailStatus').textContent = 'Could not load local retailers: ' + e.message;
  }
  if ($('#retailRegen')) { $('#retailRegen').disabled = false; $('#retailRegen').textContent = '↻ Refresh AI picks'; }
}

async function regenChecklist() {
  const btn = $('#chkRegen');
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    const res = await ai([
      { role: 'system', content: 'Return ONLY JSON: {"checklist":[string]}. Give 10 practical, destination-specific packing & prep items.' },
      { role: 'user', content: `Trip details: ${JSON.stringify(S.details)}` }
    ]);
    if (Array.isArray(res.checklist) && res.checklist.length) {
      S.checklist = res.checklist.filter(Boolean).map(text => ({ text: String(text), done: false }));
      editChkIdx = -1;
      render();
      save();
    }
  } catch (e) {
    botSay('Could not regenerate checklist: ' + e.message);
  }
  if ($('#chkRegen')) { $('#chkRegen').disabled = false; $('#chkRegen').textContent = '↻ Regenerate AI checklist'; }
}

async function getRates() {
  try {
    const c = JSON.parse(localStorage.getItem('tm.fx') || 'null');
    if (c && Date.now() - c.at < 6 * 3600e3 && c.rates) return { rates: c.rates, live: true };
  } catch {}
  try {
    const j = await (await fetch('https://open.er-api.com/v6/latest/INR')).json();
    if (j?.rates?.USD) {
      localStorage.setItem('tm.fx', JSON.stringify({ at: Date.now(), rates: j.rates }));
      return { rates: j.rates, live: true };
    }
  } catch {}
  return { rates: FALLBACK_FX, live: false };
}

async function initCurrency(c) {
  const { rates, live } = await getRates();
  if (!$('#fxOut')) return;
  $('#fxNote').textContent = live ? 'Live exchange rates (base INR)' : 'Approximate exchange rates (offline fallback)';

  const fmtCurr = (val, code) => {
    try {
      return new Intl.NumberFormat('en-IN', { style: 'currency', currency: code, maximumFractionDigits: code === 'JPY' ? 0 : 2 }).format(val);
    } catch {
      return `${val.toFixed(2)} ${code}`;
    }
  };

  const update = () => {
    const amt = Math.max(0, num($('#fxAmt')?.value));
    const from = $('#fxFrom')?.value || 'INR';
    const to = $('#fxTo')?.value || 'USD';
    const converted = amt * ((rates[to] || 1) / (rates[from] || 1));
    $('#fxOut').textContent = `${fmtCurr(amt, from)} = ${fmtCurr(converted, to)}`;
  };

  $('#fxAmt').oninput = update;
  $('#fxFrom').onchange = update;
  $('#fxTo').onchange = update;
  $('#fxSwap').onclick = () => {
    const a = $('#fxFrom').value;
    $('#fxFrom').value = $('#fxTo').value;
    $('#fxTo').value = a;
    update();
  };
  $('#fxTable').innerHTML = CURRENCIES
    .filter(([k]) => k !== 'INR')
    .map(([k, l]) => `<tr><td>${l}</td><td>${fmtCurr(c.total * (rates[k] || 0), k)}</td></tr>`)
    .join('');
  update();
}

/* ---------- Trip history (My Trips) ---------- */
const loadTrips = () => { try { return JSON.parse(localStorage.getItem(TRIPS_STORE) || '[]'); } catch { return []; } };
const writeTrips = arr => {
  const list = arr.slice(0, 20);
  for (let n = list.length; n >= 0; n--) {
    try {
      localStorage.setItem(TRIPS_STORE, JSON.stringify(list.slice(0, n)));
      break;
    } catch {}
  }
  updateTripsBtn();
};

function updateTripsBtn() {
  const n = loadTrips().length;
  if ($('#tripsBtn')) $('#tripsBtn').textContent = n ? `🗂 My trips (${n})` : '🗂 My trips';
}

function saveTripToHistory() {
  if (!S.plan) return;
  if (!S.tripId) S.tripId = 't_' + Date.now();
  const { tripId, chat, details, plan, live, sel, checklist, heroImg } = S;
  const entry = {
    id: tripId,
    origin: details.origin,
    destination: plan.destination || details.destination,
    startDate: details.startDate,
    endDate: details.endDate,
    travellers: details.travellers,
    savedAt: Date.now(),
    state: { tripId, chat, details, plan, live, sel, checklist, heroImg }
  };
  const list = loadTrips().filter(x => x.id !== tripId);
  list.unshift(entry);
  writeTrips(list);
}

function openTripsDlg() {
  const list = loadTrips(), box = $('#tripsList');
  box.innerHTML = list.length ? list.map(t => `
    <div class="trip-card ${t.id === S.tripId ? 'active' : ''}">
      <div>
        <b>${esc(t.destination || 'Trip')}</b>
        <small>${esc(t.origin || '')} → ${esc(t.destination || '')} · ${t.startDate ? fmtD(t.startDate) : ''} (${t.travellers || 1} pax)</small>
        <small>Saved ${new Date(t.savedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
      </div>
      <div class="row">
        <button type="button" class="primary" data-trip-open="${esc(t.id)}">Open</button>
        <button type="button" class="ghost" data-trip-del="${esc(t.id)}">✕</button>
      </div>
    </div>`).join('')
    : '<p style="color:var(--mut);margin:8px 0">No saved trips yet. Plan a trip and it will appear here automatically.</p>';
  $('#tripsDlg').showModal();
}

/* ---------- Persistence + events ---------- */
const save = () => {
  try {
    const { tripId, chat, tripState, quickReplies, readyToPlan, details, plan, live, sel, tab, heroImg, checklist } = S;
    localStorage.setItem(STORE, JSON.stringify({ tripId, chat, tripState, quickReplies, readyToPlan, details, plan, live, sel, tab, heroImg, checklist }));
  } catch {}
  if (S.plan) saveTripToHistory();
};

function reset() {
  localStorage.removeItem(STORE);
  S = { tripId: null, chat: [], tripState: emptyTripState(), quickReplies: [], readyToPlan: false, details: {}, plan: null, live: [], sel: { t: 0, h: 0 }, tab: 'overview', checklist: [], hlDay: null, hlSlot: null };
  editChkIdx = -1;
  foodFilter = 'all';
  retailFilter = 'all';
  $('#msgs').innerHTML = '';
  renderTripPills();
  setLayoutMode('chat-stage');
  updateActionBtn();
  start();
}

function start() {
  addMsg('ai', 'Hey there! Where are we heading, and how many days do you have in mind?', time(), false);
  S.quickReplies = PROMPTS;
  renderChips(PROMPTS);
}

const handleComposerAction = () => {
  if (isPlanBtnMode()) planTrip();
  else send($('#input').value);
};

$('#send').onclick = handleComposerAction;
$('#input').addEventListener('input', updateActionBtn);
$('#input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleComposerAction(); }
});
$('#chips').onclick = e => e.target.tagName === 'BUTTON' && send(e.target.textContent);
$('#regenBtn').onclick = planTrip;
$('#newTrip').onclick = reset;
$('#exportBtn').onclick = exportPDF;
$('#tripsBtn').onclick = openTripsDlg;
$('#tripsClose').onclick = () => $('#tripsDlg').close();
$('#chatFocusBtn').onclick = () => {
  const mode = $('#appLayout')?.dataset.mode || 'chat-stage';
  setLayoutMode(mode === 'itinerary-workspace' ? 'chat-stage' : 'itinerary-workspace');
};

$('#tripsList').onclick = e => {
  const openId = e.target.closest('[data-trip-open]')?.dataset.tripOpen;
  const delId = e.target.closest('[data-trip-del]')?.dataset.tripDel;
  if (openId) {
    const found = loadTrips().find(x => x.id === openId);
    if (found?.state) {
      S = {
        tripId: found.id,
        chat: [],
        tripState: emptyTripState(),
        quickReplies: [],
        readyToPlan: false,
        details: {},
        plan: null,
        live: [],
        sel: { t: 0, h: 0 },
        checklist: [],
        ...found.state,
        tab: 'overview',
        hlDay: null,
        hlSlot: null
      };
      S.tripId = found.id;
      editChkIdx = -1;
      foodFilter = 'all';
      retailFilter = 'all';
      $('#msgs').innerHTML = '';
      S.chat.forEach(m => addMsg(m.role, m.text, m.at, false));
      renderTripPills();
      renderChips([]);
      updateActionBtn();
      render();
      save();
      $('#tripsDlg').close();
    }
  } else if (delId) {
    writeTrips(loadTrips().filter(x => x.id !== delId));
    if (delId === S.tripId) reset();
    openTripsDlg();
  }
};

$('#tabs').onclick = e => {
  const t = e.target.closest('[data-t]')?.dataset.t;
  if (t) { S.tab = t; editChkIdx = -1; render(); save(); }
};

$('#panes').onclick = e => {
  const b = e.target.closest('button[data-h],button[data-t]');
  if (b) {
    if (b.dataset.h !== undefined) S.sel.h = +b.dataset.h;
    else S.sel.t = +b.dataset.t;
    render(); save(); return;
  }

  const slotEl = e.target.closest('[data-focus-slot]');
  if (slotEl) {
    const [d, s] = slotEl.dataset.focusSlot.split('-').map(Number);
    focusSlotOnMap(d, s);
    return;
  }

  const dayEl = e.target.closest('[data-focus-day]');
  if (dayEl) {
    focusDayOnMap(Number(dayEl.dataset.focusDay));
    return;
  }

  const fxBtn = e.target.closest('[data-fx-amt]');
  if (fxBtn && $('#fxAmt')) {
    $('#fxAmt').value = fxBtn.dataset.fxAmt;
    $('#fxFrom').value = 'INR';
    $('#fxAmt').dispatchEvent(new Event('input'));
    return;
  }

  if (e.target.closest('#aiBudgetBtn')) { fetchAIBudget(calc()); return; }
  if (e.target.closest('#foodRegen')) { fetchRestaurants(); return; }

  const ff = e.target.closest('[data-food-f]');
  if (ff) { foodFilter = ff.dataset.foodF; render(); return; }

  if (e.target.closest('#retailRegen')) { fetchRetailers(); return; }

  const rf = e.target.closest('[data-retail-f]');
  if (rf) { retailFilter = rf.dataset.retailF; render(); return; }

  if (e.target.closest('#chkRegen')) { regenChecklist(); return; }

  const editBtn = e.target.closest('[data-chk-edit]');
  if (editBtn) {
    const i = +editBtn.dataset.chkEdit;
    if (editChkIdx === i) {
      const v = $(`[data-chk-input="${i}"]`)?.value.trim();
      if (v) S.checklist[i].text = v;
      editChkIdx = -1;
    } else {
      editChkIdx = i;
    }
    render(); save();
    if (editChkIdx !== -1) $(`[data-chk-input="${editChkIdx}"]`)?.focus();
    return;
  }

  const delBtn = e.target.closest('[data-chk-del]');
  if (delBtn) {
    S.checklist.splice(+delBtn.dataset.chkDel, 1);
    editChkIdx = -1;
    render(); save();
  }
};

$('#panes').onchange = e => {
  if (e.target.id === 'foodSort') { foodSort = e.target.value; render(); return; }
  const chk = e.target.closest('[data-chk-toggle]');
  if (chk) { S.checklist[+chk.dataset.chkToggle].done = chk.checked; render(); save(); }
};

$('#panes').onsubmit = e => {
  if (e.target.id !== 'chkForm') return;
  e.preventDefault();
  const v = $('#chkNew')?.value.trim();
  if (!v) return;
  S.checklist.push({ text: v, done: false });
  render(); save();
  $('#chkNew')?.focus();
};

$('#panes').onkeydown = e => {
  if (e.target.matches('[data-chk-input]') && e.key === 'Enter') {
    e.preventDefault();
    const i = +e.target.dataset.chkInput, v = e.target.value.trim();
    if (v) S.checklist[i].text = v;
    editChkIdx = -1;
    render(); save();
  }
};

$('#editBtn').onclick = () => {
  const f = $('#editForm').elements, d = S.details;
  f.startDate.value = d.startDate;
  f.endDate.value = d.endDate;
  f.travellers.value = d.travellers;
  f.budgetTotal.value = budgetOf(d);
  $('#editDlg').showModal();
};
$('#editCancel').onclick = () => $('#editDlg').close();
$('#editForm').onsubmit = () => {
  const f = $('#editForm').elements;
  Object.assign(S.details, {
    startDate: f.startDate.value,
    endDate: f.endDate.value,
    travellers: +f.travellers.value,
    budgetTotal: +f.budgetTotal.value,
    budgetPerPerson: null
  });
  save();
  botSay(`Updated: ${fmtD(f.startDate.value)} to ${fmtD(f.endDate.value)}, ${f.travellers.value} travellers, budget ${inr(f.budgetTotal.value)}. Rebuilding the plan.`);
  setTimeout(planTrip, 50);
};

(function init() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (s) Object.assign(S, s);
  } catch {}
  S.tripState = { ...emptyTripState(), ...(S.tripState || {}) };
  if (!Array.isArray(S.checklist)) S.checklist = [];
  if (!Array.isArray(S.quickReplies)) S.quickReplies = [];
  updateTripsBtn();
  renderTripPills();
  if (S.chat.length) {
    S.chat.forEach(m => addMsg(m.role, m.text, m.at, false));
    renderChips(S.quickReplies);
  } else {
    start();
  }
  updateActionBtn();
  if (S.plan) render();
  else setLayoutMode('chat-stage', { animate: false });
})();

