/**
 * Family Cookbook — API gateway, cache, and sync
 * ==============================================
 *
 * Why this exists: the cookbook is a static page, so it can't keep secrets and
 * can't store shared data. This Worker does both.
 *
 *   1. API proxy   — holds the Spoonacular / Edamam keys server-side. If those
 *                    keys sat in the published HTML, anyone could read them and
 *                    burn the daily quota.
 *   2. Cache       — every recipe fetched is stored permanently in KV, so a given
 *                    recipe costs quota once, ever, for the whole family.
 *   3. Quota guard — tracks the day's Spoonacular spend and silently falls back
 *                    to the free source when the budget is gone.
 *   4. Sync        — one shared family document (recipes, per-person profiles,
 *                    taste feedback), merged per record so two devices saving at
 *                    once don't clobber each other.
 *   5. Relay       — fetches a recipe web page for the importer (the original job).
 *
 * ---------------------------------------------------------------------------
 * SETUP  (about 5 minutes, all in the Cloudflare dashboard)
 * ---------------------------------------------------------------------------
 * 1. dash.cloudflare.com → Workers & Pages → Create → Start from Hello World → Deploy.
 * 2. Edit code → paste this whole file over the template → Deploy.
 * 3. Storage: Workers & Pages → KV → Create namespace, name it "COOKBOOK".
 *    Then your Worker → Settings → Bindings → Add → KV namespace:
 *       Variable name: COOKBOOK      Namespace: COOKBOOK
 * 4. Same Settings → Variables and Secrets. Add as type "Secret":
 *       FAMILY_PASSWORD   something you'll share with family (required)
 *       SPOONACULAR_KEY   from spoonacular.com/food-api (free, no card)   [optional]
 *       EDAMAM_APP_ID     from developer.edamam.com                        [optional]
 *       EDAMAM_APP_KEY    from developer.edamam.com                        [optional]
 *    Leave any source out and the Worker just skips it.
 * 5. Deploy, copy your https://<name>.<subdomain>.workers.dev address, and paste it
 *    into the cookbook: Preferences → Recipe fetch relay → Test it.
 *
 * Every endpoint except /health requires the family password, sent as an
 * "X-Family-Key" header. Without it the Worker refuses — otherwise anyone who
 * viewed the published page could spend your quota.
 *
 * Free tiers: Workers 100k req/day, KV 100k reads + 1k writes/day, Spoonacular
 * 50 points/day. A family will not come close on Workers or KV.
 *
 * Note on sync: KV has no transactions, so if two people save in the same second
 * one write can be lost. For a handful of people saving a few recipes a day that
 * is a non-issue; if it ever bites, this moves to a Durable Object.
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Family-Key',
  'Access-Control-Max-Age': '86400'
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' }
  });
const text = (body, status = 200) =>
  new Response(body, {
    status, headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' }
  });

/* Keep the Worker from being pointed at internal addresses. */
const BLOCKED_HOST = /^(localhost$|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|.*\.internal$|.*\.local$)/i;

/* Spoonacular bills per call. Stop short of 50 so a stray loop can't lock us out for the day. */
const SPOON_DAILY_BUDGET = 44;

/* ───────────────────────── shared vocabulary ─────────────────────────
   The three sources name things differently. The app speaks canonical
   terms; these tables translate per source. A blank means "this source
   can't filter on that", and we skip it rather than return wrong results. */

const CUISINES = {
  african:        { mdb: 'Kenyan',     spoon: 'african',        edamam: 'African' },
  american:       { mdb: 'American',   spoon: 'american',       edamam: 'American' },
  british:        { mdb: 'British',    spoon: 'british',        edamam: 'British' },
  caribbean:      { mdb: 'Jamaican',   spoon: 'caribbean',      edamam: 'Caribbean' },
  chinese:        { mdb: 'Chinese',    spoon: 'chinese',        edamam: 'Chinese' },
  'eastern european': { mdb: 'Polish', spoon: 'eastern european', edamam: 'Eastern Europe' },
  french:         { mdb: 'French',     spoon: 'french',         edamam: 'French' },
  greek:          { mdb: 'Greek',      spoon: 'greek',          edamam: 'Greek' },
  indian:         { mdb: 'Indian',     spoon: 'indian',         edamam: 'Indian' },
  irish:          { mdb: 'Irish',      spoon: 'irish',          edamam: '' },
  italian:        { mdb: 'Italian',    spoon: 'italian',        edamam: 'Italian' },
  japanese:       { mdb: 'Japanese',   spoon: 'japanese',       edamam: 'Japanese' },
  korean:         { mdb: '',           spoon: 'korean',         edamam: 'Korean' },
  mediterranean:  { mdb: 'Greek',      spoon: 'mediterranean',  edamam: 'Mediterranean' },
  mexican:        { mdb: 'Mexican',    spoon: 'mexican',        edamam: 'Mexican' },
  'middle eastern': { mdb: 'Turkish',  spoon: 'middle eastern', edamam: 'Middle Eastern' },
  nordic:         { mdb: 'Dutch',      spoon: 'nordic',         edamam: 'Nordic' },
  'south american': { mdb: '',         spoon: 'latin american', edamam: 'South American' },
  southern:       { mdb: 'American',   spoon: 'southern',       edamam: 'South American' },
  spanish:        { mdb: 'Spanish',    spoon: 'spanish',        edamam: '' },
  thai:           { mdb: 'Thai',       spoon: 'thai',           edamam: '' },
  vietnamese:     { mdb: 'Vietnamese', spoon: 'vietnamese',     edamam: '' }
};

const DISH_TYPES = {
  'main course': { mdb: '',          spoon: 'main course', edamam: 'Main course' },
  starter:       { mdb: 'Starter',   spoon: 'appetizer',   edamam: 'Starter' },
  side:          { mdb: 'Side',      spoon: 'side dish',   edamam: 'Side dish' },
  salad:         { mdb: '',          spoon: 'salad',       edamam: 'Salad' },
  soup:          { mdb: '',          spoon: 'soup',        edamam: 'Soups' },
  bread:         { mdb: '',          spoon: 'bread',       edamam: 'Bread' },
  breakfast:     { mdb: 'Breakfast', spoon: 'breakfast',   edamam: '' },
  dessert:       { mdb: 'Dessert',   spoon: 'dessert',     edamam: 'Desserts' },
  snack:         { mdb: '',          spoon: 'snack',       edamam: 'Sandwiches' },
  drink:         { mdb: '',          spoon: 'drink',       edamam: 'Drinks' }
};

const DIETS = {
  vegetarian:  { spoon: 'vegetarian',  edamam: 'vegetarian' },
  vegan:       { spoon: 'vegan',       edamam: 'vegan' },
  'gluten free': { spoon: 'gluten free', edamam: 'gluten-free' },
  'dairy free':  { spoon: '',            edamam: 'dairy-free' },
  pescatarian: { spoon: '',            edamam: 'pescatarian' }
};

/* ───────────────────────── derived fields ─────────────────────────
   No source publishes a difficulty rating, and TheMealDB has no cook
   time either. Both get estimated, and flagged as estimates so the app
   can label them honestly. */

/* Techniques that genuinely raise the difficulty — the ones where a first
   attempt can fail outright. Counted distinctly: one fussy step is a wrinkle,
   four is a project. */
const HARD_TECHNIQUES = [
  /\btemper/i, /\blaminat/i, /\bproof/i, /\bferment/i, /\bcaramelis|caramelize/i,
  /\bdeglaz/i, /\bemulsif/i, /\bconfit\b/i, /\bsous vide\b/i, /\bclarif/i, /\brender/i,
  /\btruss/i, /\bfillet|debone|butterfly\b/i, /\bjulienne|brunoise\b/i, /\breduce by\b/i,
  /\bflambé|flambe\b/i, /\bknead/i, /\bblind bake\b/i, /\bdouble boiler|bain.?marie|water bath\b/i,
  /\bstiff peaks?\b/i, /\broux\b/i, /\bpipe|piping\b/i, /\broll (out|into)\b/i, /\bbrais/i
];
/* Ordinary cooking moves. Mildly indicative, so they earn much less — otherwise
   any recipe that says "sear the beef" gets treated as advanced. */
const MILD_TECHNIQUES = [
  /\bblanch/i, /\bfold (in|the|gently)/i, /\bwhip|whisk until\b/i,
  /\bseparate the eggs?|egg whites?\b/i, /\bbrine\b/i, /\bstuff|fill the\b/i,
  /\blayer\b/i, /\bstrain\b/i, /\bsear\b/i, /\bmarinate\b/i, /\bskim\b/i, /\bgrind\b/i
];
const APPLIANCES = /\b(stand mixer|food processor|thermometer|mandoline|piping bag|deep fryer|mortar|ramekin|springform)\b/i;
const OVERNIGHT = /\b(overnight|next day|8 hours|12 hours|24 hours|at least (4|5|6|8|12) hours)\b/i;
/* Hands-off cooking. A crock pot recipe running 6 hours is slow, not hard. */
const PASSIVE = /\b(slow cooker|crock ?pot|pressure cooker|instant pot|set it and|unattended)\b/i;

/**
 * Break instructions into believable steps.
 * Sources are wildly inconsistent — some give 20 numbered steps, others one
 * wall of text. Without this, step count says more about the source's
 * formatting than about the recipe, which would poison the complexity score.
 */
function splitSteps(raw) {
  const chunks = String(raw || '').split(/\r?\n+/)
    .map(s => s.replace(/^\s*(step\s*)?\d+[.):]?\s*/i, '').trim())
    .filter(s => s.length > 3);
  const out = [];
  for (const chunk of chunks) {
    if (chunk.length <= 180) { out.push(chunk); continue; }
    // One long paragraph: regroup into ~2-sentence steps.
    const sentences = chunk.match(/[^.!?]+[.!?]*/g) || [chunk];
    let buf = '';
    for (const s of sentences) {
      buf += s;
      if (buf.length >= 110) { out.push(buf.trim()); buf = ''; }
    }
    if (buf.trim().length > 3) out.push(buf.trim());
  }
  return out;
}

/** 1 (weeknight easy) … 5 (weekend project). */
function estimateComplexity(ingredients, steps, minutes) {
  const ing = ingredients.length, st = steps.length;
  const body = steps.join(' ');
  let score = 0;
  score += ing <= 5 ? 0 : ing <= 8 ? 0.8 : ing <= 11 ? 1.5 : ing <= 15 ? 2.1 : 2.6;
  score += st <= 3 ? 0 : st <= 5 ? 0.7 : st <= 8 ? 1.4 : st <= 12 ? 2.1 : 2.6;

  const hard = HARD_TECHNIQUES.reduce((n, rx) => n + (rx.test(body) ? 1 : 0), 0);
  const mild = MILD_TECHNIQUES.reduce((n, rx) => n + (rx.test(body) ? 1 : 0), 0);
  score += Math.min(2.2, hard * 0.5 + mild * 0.22);
  if (APPLIANCES.test(body)) score += 0.5;

  // Long only counts against you when you have to be standing there.
  if (PASSIVE.test(body)) score += 0.25;
  else if (OVERNIGHT.test(body)) score += 1.4;
  else if (minutes >= 180) score += 1.1;
  else if (minutes >= 90) score += 0.6;
  else if (minutes >= 45) score += 0.25;

  return score <= 1.5 ? 1 : score <= 3 ? 2 : score <= 4.4 ? 3 : score <= 5.8 ? 4 : 5;
}

/** Last-resort time estimate: read the clock out of the instructions. */
function estimateMinutes(steps, ingredients) {
  const body = steps.join(' ');
  let total = 0, longest = 0;
  const re = /(\d+)\s*(?:to|-|–|or)?\s*(\d+)?\s*(hours?|hrs?|minutes?|mins?)/gi;
  let m;
  while ((m = re.exec(body))) {
    const n = Math.max(+m[1] || 0, +m[2] || 0);
    const mins = /h/i.test(m[3]) ? n * 60 : n;
    if (mins > 0 && mins <= 720) { total += mins; longest = Math.max(longest, mins); }
  }
  // Timed steps usually overlap with prep, so the sum overstates. Blend it with
  // the single longest wait and add a little prep time per ingredient.
  const cooking = total ? Math.round((total + longest) / 2) : 0;
  const prep = Math.min(30, Math.round(ingredients.length * 1.5));
  const guess = cooking + prep;
  return guess > 0 ? Math.min(600, guess) : null;
}

const clean = s => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const dishKey = t => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, '')
  .replace(/\b(the|a|an|with|and|of|style|easy|best|homemade|recipe)\b/g, '')
  .replace(/([a-z])\1+/g, '$1').replace(/\s+/g, '');

/** Every source is squeezed into this one shape before the app sees it. */
function normalize(o) {
  const ingredients = (o.ingredients || []).map(clean).filter(Boolean);
  const steps = (o.steps || []).map(clean).filter(s => s.length > 3);
  let minutes = o.minutes || null, timeEstimated = false;
  if (!minutes) { minutes = estimateMinutes(steps, ingredients); timeEstimated = !!minutes; }
  return {
    id: o.id,
    source: o.source,
    title: clean(o.title),
    image: o.image || '',
    url: o.url || '',
    cuisines: (o.cuisines || []).map(c => String(c).toLowerCase()).filter(Boolean),
    dishTypes: (o.dishTypes || []).map(c => String(c).toLowerCase()).filter(Boolean),
    diets: (o.diets || []).map(c => String(c).toLowerCase()).filter(Boolean),
    tags: (o.tags || []).map(c => String(c).toLowerCase()).filter(Boolean),
    minutes, timeEstimated,
    servings: o.servings || null,
    ingredients, steps,
    hasSteps: steps.length > 0,
    complexity: estimateComplexity(ingredients, steps, minutes),
    complexityEstimated: true,
    attribution: o.attribution || null
  };
}

/* ───────────────────────── quota accounting ───────────────────────── */

const today = () => new Date().toISOString().slice(0, 10);

async function spend(env, source, points) {
  if (!env.COOKBOOK) return true;
  const key = `quota:${source}:${today()}`;
  const used = +(await env.COOKBOOK.get(key)) || 0;
  if (source === 'spoonacular' && used + points > SPOON_DAILY_BUDGET) return false;
  // 36h TTL so yesterday's counter ages out on its own.
  await env.COOKBOOK.put(key, String(used + points), { expirationTtl: 129600 });
  return true;
}
async function quotaUsed(env, source) {
  if (!env.COOKBOOK) return null;
  return +(await env.COOKBOOK.get(`quota:${source}:${today()}`)) || 0;
}

/* ───────────────────────── cache ─────────────────────────
   Recipes never expire — a lasagna recipe doesn't change, and a cache hit
   is a quota point we don't spend. Search results expire quickly so new
   recipes still surface. */

async function cached(env, key, ttl, produce) {
  if (!env.COOKBOOK) return produce();
  const hit = await env.COOKBOOK.get(key, 'json');
  if (hit) return hit;
  const fresh = await produce();
  if (fresh) {
    const opts = ttl ? { expirationTtl: ttl } : {};
    await env.COOKBOOK.put(key, JSON.stringify(fresh), opts);
  }
  return fresh;
}

const fetchJson = async (url, headers) => {
  const res = await fetch(url, { headers: headers || {}, cf: { cacheTtl: 300 } });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return res.json();
};

/* ───────────────────────── source: TheMealDB ─────────────────────────
   Free, keyless, unlimited — but only ~470 recipes, and no time,
   servings or difficulty. It is the floor we can always fall back to. */

const MDB = 'https://www.themealdb.com/api/json/v1/1/';

function mdbNormalize(m) {
  const ingredients = [];
  for (let i = 1; i <= 20; i++) {
    const n = (m['strIngredient' + i] || '').trim();
    const q = (m['strMeasure' + i] || '').trim();
    if (n) ingredients.push((q ? q + ' ' : '') + n);
  }
  const steps = splitSteps(m.strInstructions);
  return normalize({
    id: 'mdb:' + m.idMeal, source: 'themealdb', title: m.strMeal, image: m.strMealThumb,
    url: m.strSource || m.strYoutube || `https://www.themealdb.com/meal/${m.idMeal}`,
    cuisines: m.strArea ? [m.strArea] : [],
    dishTypes: m.strCategory ? [m.strCategory] : [],
    tags: (m.strTags || '').split(',').filter(Boolean),
    ingredients, steps,
    attribution: { name: 'TheMealDB', url: 'https://www.themealdb.com' }
  });
}

async function mdbSearch(env, f) {
  let list = [];
  if (f.q) {
    const j = await fetchJson(MDB + 'search.php?s=' + encodeURIComponent(f.q));
    list = j.meals || [];
    return list.map(mdbNormalize);                     // search.php returns full records
  }
  const cuisine = f.cuisine && CUISINES[f.cuisine]?.mdb;
  const dish = f.dishType && DISH_TYPES[f.dishType]?.mdb;
  const path = cuisine ? 'filter.php?a=' + encodeURIComponent(cuisine)
             : dish    ? 'filter.php?c=' + encodeURIComponent(dish)
             : 'search.php?s=';
  const j = await fetchJson(MDB + path);
  list = (j.meals || []).slice(0, f.number || 20);
  // filter.php gives stubs only; fetch details (cached, and free).
  const full = await Promise.all(list.map(s =>
    cached(env, 'r:mdb:' + s.idMeal, 0, async () => {
      const d = await fetchJson(MDB + 'lookup.php?i=' + s.idMeal);
      return d.meals ? mdbNormalize(d.meals[0]) : null;
    }).catch(() => null)
  ));
  return full.filter(Boolean);
}

/* ───────────────────────── source: Spoonacular ─────────────────────────
   The only source with real cook times AND full instructions. Also the
   only one we have to ration: 50 points/day on the free plan. */

async function spoonSearch(env, f) {
  if (!env.SPOONACULAR_KEY) return [];
  const n = Math.min(f.number || 12, 20);
  const p = new URLSearchParams({
    apiKey: env.SPOONACULAR_KEY, number: String(n),
    addRecipeInformation: 'true', fillIngredients: 'true', instructionsRequired: 'true',
    sort: f.q ? 'popularity' : 'random'
  });
  if (f.q) p.set('query', f.q);
  if (f.cuisine && CUISINES[f.cuisine]?.spoon) p.set('cuisine', CUISINES[f.cuisine].spoon);
  if (f.dishType && DISH_TYPES[f.dishType]?.spoon) p.set('type', DISH_TYPES[f.dishType].spoon);
  if (f.diet && DIETS[f.diet]?.spoon) p.set('diet', DIETS[f.diet].spoon);
  if (f.maxTime) p.set('maxReadyTime', String(f.maxTime));
  if (f.exclude) p.set('excludeIngredients', f.exclude);

  // 1 point per call + 0.01 per result; round up so we never under-count.
  if (!await spend(env, 'spoonacular', Math.ceil(1 + n * 0.02))) return [];

  const j = await fetchJson('https://api.spoonacular.com/recipes/complexSearch?' + p);
  return (j.results || []).map(r => normalize({
    id: 'sp:' + r.id, source: 'spoonacular', title: r.title, image: r.image,
    url: r.sourceUrl || r.spoonacularSourceUrl,
    cuisines: r.cuisines, dishTypes: r.dishTypes,
    diets: [...(r.diets || []), r.vegetarian && 'vegetarian', r.vegan && 'vegan',
            r.glutenFree && 'gluten free', r.dairyFree && 'dairy free'].filter(Boolean),
    minutes: r.readyInMinutes, servings: r.servings,
    ingredients: (r.extendedIngredients || []).map(i => i.original),
    steps: (r.analyzedInstructions || []).flatMap(b => (b.steps || []).map(s => s.step)),
    attribution: { name: 'spoonacular', url: 'https://spoonacular.com/food-api' }
  }));
}

/* ───────────────────────── source: Edamam ─────────────────────────
   ~2.3M recipes with real times and cuisine tags, but it does NOT license
   cooking instructions — ingredients plus a link to the original only.
   Good for discovery, so these come back with hasSteps:false and the app
   sends you to the source to cook. */

async function edamamSearch(env, f) {
  if (!env.EDAMAM_APP_ID || !env.EDAMAM_APP_KEY) return [];
  const p = new URLSearchParams({
    type: 'public', app_id: env.EDAMAM_APP_ID, app_key: env.EDAMAM_APP_KEY,
    q: f.q || f.cuisine || 'dinner'
  });
  if (f.cuisine && CUISINES[f.cuisine]?.edamam) p.append('cuisineType', CUISINES[f.cuisine].edamam);
  if (f.dishType && DISH_TYPES[f.dishType]?.edamam) p.append('dishType', DISH_TYPES[f.dishType].edamam);
  if (f.diet && DIETS[f.diet]?.edamam) p.append('health', DIETS[f.diet].edamam);
  if (f.maxTime) p.append('time', '1-' + f.maxTime);

  await spend(env, 'edamam', 1);
  const j = await fetchJson('https://api.edamam.com/api/recipes/v2?' + p,
    { 'Edamam-Account-User': 'family-cookbook' });
  return (j.hits || []).slice(0, f.number || 12).map(h => {
    const r = h.recipe;
    return normalize({
      id: 'ed:' + (r.uri || '').split('#recipe_')[1],
      source: 'edamam', title: r.label, image: r.image, url: r.url,
      cuisines: r.cuisineType, dishTypes: r.dishType,
      diets: [...(r.dietLabels || []), ...(r.healthLabels || [])].slice(0, 8),
      minutes: r.totalTime > 0 ? Math.round(r.totalTime) : null,
      servings: r.yield ? Math.round(r.yield) : null,
      ingredients: r.ingredientLines || [],
      steps: [],                                  // not licensed — link out to cook
      attribution: { name: r.source || 'Edamam', url: r.url }
    });
  });
}

/* ───────────────────────── unified search ───────────────────────── */

async function search(env, f) {
  const wanted = f.sources || ['spoonacular', 'themealdb', 'edamam'];
  const jobs = [];
  if (wanted.includes('spoonacular')) jobs.push(['spoonacular', spoonSearch(env, f)]);
  if (wanted.includes('themealdb'))   jobs.push(['themealdb',   mdbSearch(env, f)]);
  if (wanted.includes('edamam'))      jobs.push(['edamam',      edamamSearch(env, f)]);

  const settled = await Promise.allSettled(jobs.map(j => j[1]));
  const notes = {}, all = [];
  settled.forEach((s, i) => {
    const name = jobs[i][0];
    if (s.status === 'fulfilled') { notes[name] = s.value.length; all.push(...s.value); }
    else notes[name] = 'error: ' + s.reason.message;
  });

  // Same dish from two sources: keep the one with real instructions, then the
  // one with a real (not estimated) time.
  const best = new Map();
  for (const r of all) {
    const k = dishKey(r.title);
    const prev = best.get(k);
    if (!prev) { best.set(k, r); continue; }
    const score = x => (x.hasSteps ? 2 : 0) + (x.minutes && !x.timeEstimated ? 1 : 0);
    if (score(r) > score(prev)) best.set(k, r);
  }
  let results = [...best.values()];

  // Filters no source could apply for us, applied here.
  if (f.maxTime) results = results.filter(r => !r.minutes || r.minutes <= f.maxTime);
  if (f.maxComplexity) results = results.filter(r => r.complexity <= f.maxComplexity);
  if (f.needSteps) results = results.filter(r => r.hasSteps);

  // Cache recipes individually so /recipe is free afterwards.
  if (env.COOKBOOK) {
    await Promise.all(results.slice(0, 30).map(r =>
      env.COOKBOOK.put('r:' + r.id, JSON.stringify(r)).catch(() => {})));
  }
  return { results, sources: notes };
}

/* ───────────────────────── family sync ─────────────────────────
   One document per family. Records carry updatedAt, and merging keeps the
   newer side per record, so two devices editing different things both win.
   Deletions leave a tombstone ({id, deleted:true, updatedAt}) — without one,
   a delete on this phone gets undone by the next device that syncs. */

const DOC_KEY = 'family:doc';
const EMPTY_DOC = { recipes: [], feedback: [], people: [], prefs: {}, updatedAt: 0 };

function mergeLists(mine, theirs) {
  const by = new Map();
  for (const rec of [...(mine || []), ...(theirs || [])]) {
    if (!rec || !rec.id) continue;
    const prev = by.get(rec.id);
    if (!prev || (rec.updatedAt || 0) >= (prev.updatedAt || 0)) by.set(rec.id, rec);
  }
  return [...by.values()];
}

async function loadDoc(env) {
  return (env.COOKBOOK && await env.COOKBOOK.get(DOC_KEY, 'json')) || { ...EMPTY_DOC };
}

async function syncDoc(env, incoming) {
  const doc = await loadDoc(env);
  const now = Date.now();
  const merged = {
    recipes:  mergeLists(doc.recipes,  incoming.recipes),
    feedback: mergeLists(doc.feedback, incoming.feedback),
    people:   mergeLists(doc.people,   incoming.people),
    prefs: (incoming.prefs && (incoming.prefs.updatedAt || 0) > (doc.prefs?.updatedAt || 0))
      ? incoming.prefs : (doc.prefs || {}),
    updatedAt: now
  };
  if (env.COOKBOOK) await env.COOKBOOK.put(DOC_KEY, JSON.stringify(merged));
  return merged;
}

/* ───────────────────────── relay (the original job) ───────────────────────── */

async function relay(target) {
  let dest;
  try { dest = new URL(target); } catch { return text('That is not a valid web address.', 400); }
  if (dest.protocol !== 'http:' && dest.protocol !== 'https:')
    return text('Only http and https addresses are allowed.', 400);
  if (BLOCKED_HOST.test(dest.hostname)) return text('That address is not allowed.', 403);
  try {
    const res = await fetch(dest.toString(), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
                      '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      redirect: 'follow',
      cf: { cacheTtl: 300, cacheEverything: true }
    });
    return text(await res.text(), res.ok ? 200 : res.status);
  } catch (err) {
    return text('Could not reach that site: ' + err.message, 502);
  }
}

/* ───────────────────────── router ───────────────────────── */

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const q = url.searchParams;

    // Open endpoint so the app can verify setup before a password is entered.
    if (path === '/health') {
      return json({
        ok: true,
        storage: !!env.COOKBOOK,
        passwordSet: !!env.FAMILY_PASSWORD,
        sources: {
          themealdb: true,
          spoonacular: !!env.SPOONACULAR_KEY,
          edamam: !!(env.EDAMAM_APP_ID && env.EDAMAM_APP_KEY)
        },
        quota: {
          spoonacular: await quotaUsed(env, 'spoonacular'),
          spoonacularBudget: SPOON_DAILY_BUDGET
        }
      });
    }

    if (!env.FAMILY_PASSWORD)
      return json({ error: 'This Worker has no FAMILY_PASSWORD set yet. Add it as a secret.' }, 503);
    const given = request.headers.get('X-Family-Key') || q.get('key') || '';
    if (given !== env.FAMILY_PASSWORD)
      return json({ error: 'Wrong or missing family password.' }, 401);

    try {
      if (path === '/search') {
        const f = {
          q: q.get('q') || '',
          cuisine: (q.get('cuisine') || '').toLowerCase() || null,
          dishType: (q.get('dishType') || '').toLowerCase() || null,
          diet: (q.get('diet') || '').toLowerCase() || null,
          maxTime: +q.get('maxTime') || null,
          maxComplexity: +q.get('maxComplexity') || null,
          exclude: q.get('exclude') || '',
          needSteps: q.get('needSteps') === '1',
          number: +q.get('number') || 12,
          sources: q.get('sources') ? q.get('sources').split(',') : null
        };
        // Identical searches inside 10 minutes shouldn't cost quota twice.
        const ck = 's:' + JSON.stringify(f);
        return json(await cached(env, ck, 600, () => search(env, f)));
      }

      if (path === '/recipe') {
        const id = q.get('id');
        if (!id) return json({ error: 'Pass ?id=' }, 400);
        const hit = env.COOKBOOK && await env.COOKBOOK.get('r:' + id, 'json');
        if (hit) return json(hit);
        if (id.startsWith('mdb:')) {
          const d = await fetchJson(MDB + 'lookup.php?i=' + id.slice(4));
          if (!d.meals) return json({ error: 'Not found' }, 404);
          const r = mdbNormalize(d.meals[0]);
          if (env.COOKBOOK) await env.COOKBOOK.put('r:' + r.id, JSON.stringify(r));
          return json(r);
        }
        return json({ error: 'Not cached, and only TheMealDB can be re-fetched by id.' }, 404);
      }

      if (path === '/vocab')
        return json({
          cuisines: Object.keys(CUISINES), dishTypes: Object.keys(DISH_TYPES),
          diets: Object.keys(DIETS), complexity: [1, 2, 3, 4, 5]
        });

      if (path === '/data' && request.method === 'GET') return json(await loadDoc(env));

      if (path === '/sync' && (request.method === 'POST' || request.method === 'PUT')) {
        const body = await request.json().catch(() => null);
        if (!body) return json({ error: 'Expected a JSON body.' }, 400);
        return json(await syncDoc(env, body));
      }

      if (path === '/relay' || (path === '/' && q.get('url'))) {
        const target = q.get('url');
        if (!target) return text('Add ?url=<recipe page address>', 400);
        return relay(target);
      }

      if (path === '/')
        return text('Family Cookbook worker is running. Endpoints: /health /search /recipe ' +
                    '/vocab /data /sync /relay');

      return json({ error: 'Unknown endpoint: ' + path }, 404);
    } catch (err) {
      return json({ error: err.message }, 502);
    }
  }
};
