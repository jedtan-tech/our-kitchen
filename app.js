const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = p => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const PEOPLE = ['Jed', 'Linds'];
const UNITS = ['g', 'ml', 'pc', 'clove', 'slice', 'tbsp', 'tsp', 'cup'];
const ls = { get: k => { try { return localStorage.getItem(k) } catch { return null } }, set: (k, v) => { try { localStorage.setItem(k, v) } catch {} } };
let ITEMS = [], me = ls.get('me') || 'Jed', view = { tab: 'home' }, filter = { q: '', cat: '' }, ideas = { mode: 'surprise' };

/* ---------- data ---------- */
const live = k => ITEMS.filter(i => i.kind === k && !i.deleted);
const state = (id, def) => { const i = ITEMS.find(x => x.id === id && !x.deleted); return i ? structuredClone(i.data) : def; };
function save(kind, id, data, deleted) {
  const item = { id, kind, data, deleted: !!deleted };
  const n = ITEMS.findIndex(i => i.id === id), old = ITEMS[n];
  n < 0 ? ITEMS.push(item) : ITEMS[n] = item;
  const undo = () => { const m = ITEMS.indexOf(item); if (m >= 0) old ? ITEMS[m] = old : ITEMS.splice(m, 1); };
  const job = Store.put(item).catch(e => { undo(); throw e; });
  if (kind !== 'state') return job;
  job.catch(e => { fail(e); render(); });
  return Promise.resolve();
}
const getPlan = () => state('plan', { dishes: [], date: '', time: '19:00', cooks: 1, ticks: {}, done: {} });
const savePlan = p => save('state', 'plan', p);
const getGoals = () => state('goals', { Jed: 2200, Linds: 1800 });
const getFridge = () => state('fridge', { have: [] }).have;
function recipes() {
  const own = live('recipe').map(i => ({ ...i.data, id: i.id }));
  const hidden = new Set(ITEMS.filter(i => i.kind === 'recipe').map(i => i.id)); // edited or removed starters
  return [...own, ...STARTERS.filter(s => !hidden.has(s.id))].sort((a, b) => a.name.localeCompare(b.name));
}
const recipe = id => recipes().find(r => r.id === id);

/* ---------- nutrition ---------- */
function grams(i) {
  if (i.u === 'g' || i.u === 'ml') return i.q;
  const f = FOODS[i.n.toLowerCase()]; return f && f[2] && f[2][i.u] ? i.q * f[2][i.u] : null;
}
function nutrition(r) {
  let kcal = 0, protein = 0, carbs = 0, fat = 0; const unknown = [];
  for (const i of r.ing) {
    const n = i.n.toLowerCase(), f = FOODS[n], g = grams(i);
    if (i.kcal100 != null && g != null) kcal += g * i.kcal100 / 100;
    else if (f && g != null) { kcal += g * f[0] / 100; protein += g * f[1] / 100; carbs += g * (MACROS[n]?.[0] || 0) / 100; fat += g * (MACROS[n]?.[1] || 0) / 100; }
    else unknown.push(i.n);
  }
  const per = x => Math.round(x / r.serves);
  return { kcal: per(kcal), protein: per(protein), carbs: per(carbs), fat: per(fat), unknown };
}

/* ---------- feedback ---------- */
const remarksFor = rid => live('remark').map(i => ({ id: i.id, ...i.data })).filter(x => x.rid === rid).sort((a, b) => b.at.localeCompare(a.at));
const avg = rid => { const v = remarksFor(rid).map(x => x.rating).filter(Boolean); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };
const stars = n => n ? '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n)) : '';

/* ---------- timeline: schedule every step backwards from serving time ---------- */
function schedule(dishes, cooks) {
  const busy = Array.from({ length: cooks }, () => []); // [start,end] in minutes before serving, as negatives
  const q = dishes.map(d => ({ d, i: d.r.steps.length - 1, bound: 0 })), out = [];
  const slot = (cook, bound, len) => { let end = bound; for (;;) { const hit = busy[cook].find(([s, e]) => s < end && e > end - len); if (!hit) return end; end = hit[0]; } };
  while (q.some(x => x.i >= 0)) {
    let best = null;
    for (const x of q) {
      if (x.i < 0) continue;
      const s = x.d.r.steps[x.i]; let end = x.bound, cook = null;
      if (!s.off) { end = -Infinity; busy.forEach((_, c) => { const e = slot(c, x.bound, s.min); if (e > end) { end = e; cook = c; } }); }
      const left = x.d.r.steps.slice(0, x.i + 1).reduce((a, t) => a + t.min, 0);
      if (!best || end > best.end || (end === best.end && left > best.left)) best = { x, s, end, cook, left };
    }
    const { x, s, end, cook } = best, start = end - s.min;
    if (cook != null) busy[cook].push([start, end]);
    out.push({ key: x.d.r.id + ':' + x.i, dish: x.d.r.name, text: s.text, min: s.min, off: s.off, start, end, cook });
    x.bound = start; x.i--;
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/* ---------- shopping list ---------- */
function shopping(plan) {
  const m = new Map();
  for (const d of plan.dishes) {
    const r = recipe(d.rid); if (!r) continue;
    for (const i of r.ing) {
      if (i.n === 'water') continue;
      const q = i.q * d.servings / r.serves, k = i.n.toLowerCase() + '|' + i.u;
      const e = m.get(k) || { n: i.n, u: i.u, q: 0, key: k, for: new Set() }; e.q += q; e.for.add(r.name); m.set(k, e);
    }
  }
  return [...m.values()].sort((a, b) => a.n.localeCompare(b.n));
}
const num = q => +(q >= 20 ? Math.round(q) : Math.round(q * 4) / 4 || 0.25);
const have = n => getFridge().includes(n.toLowerCase());
const staple = n => !!(FOODS[n.toLowerCase()] || [])[3];

/* ---------- views ---------- */
const SVG = d => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const HEART = on => SVG(`<path ${on ? 'fill="currentColor"' : ''} d="M12 20s-8-4.8-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 9c0 6.2-8 11-8 11z"/>`);
const PREV = SVG('<path d="M18 6l-8 6 8 6zM7 6v12"/>'), NEXT = SVG('<path d="M6 6l8 6-8 6zM17 6v12"/>'), PLAY = SVG('<path fill="currentColor" d="M8 5l11 7-11 7z"/>'), PAUSE = SVG('<path d="M9 5v14M15 5v14"/>'), SOUND = SVG('<path d="M4 9v6h4l5 4V5L8 9zM17 9a4 4 0 0 1 0 6"/>');
const favs = () => state('favs', { ids: [] }).ids;
const covers = () => state('covers', {});
const total = r => r.steps.reduce((a, s) => a + s.min, 0);
const level = r => r.steps.length <= 3 && r.ing.length <= 8 ? 'Easy' : total(r) > 45 ? 'Slow cook' : 'Medium';
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
function art(r, size = 330) {
  const c = covers()[r.id], s = PHOTOS[r.id];
  if (c) return `<img class="art" data-photo="${esc(c)}" alt="">`;
  if (s) return `<img class="art" src="${esc(s[0].replace('/960px-', `/${size}px-`))}" alt="" loading="lazy">`;
  return `<div class="art none">${esc(r.name.charAt(0))}</div>`;
}
const meta = r => { const a = avg(r.id); return `${total(r)} min · ${nutrition(r).kcal} kcal${a ? ` · <span class="star">★ ${a.toFixed(1)}</span>` : ''}`; };
function tile(r, note = '') {
  const fav = favs().includes(r.id);
  return `<article class="tile" data-act="open" data-id="${esc(r.id)}"><div class="pic">${art(r)}<button class="heart ${fav ? 'fav' : ''}" data-act="fav" data-id="${esc(r.id)}" aria-label="Favourite">${HEART(fav)}</button></div><h3>${esc(r.name)}</h3><p class="muted">${meta(r)}</p>${note ? `<p class="muted">${note}</p>` : ''}</article>`;
}
const tabs = (items, cur, act) => `<div class="tabs">${items.map(([k, t]) => `<button class="${cur === k ? 'on' : ''}" data-act="${act}" data-v="${esc(k)}">${esc(t)}</button>`).join('')}</div>`;
const grid = (l, empty) => l.length ? `<div class="grid">${l.join('')}</div>` : `<p class="muted">${empty}</p>`;
function matches() {
  let l = recipes();
  if (filter.set === 'fav') l = l.filter(r => favs().includes(r.id));
  if (filter.set === 'own') l = l.filter(r => !r.builtin);
  const q = filter.q.toLowerCase();
  return l.filter(r => (!filter.cat || r.cats.includes(filter.cat)) && (!q || (r.name + ' ' + r.ing.map(i => i.n).join(' ')).toLowerCase().includes(q)));
}
const dishList = () => grid(matches().map(r => tile(r)), 'Nothing here yet.');
function vDishes() {
  return `<div class="head"><h1>Recipes</h1><button class="link" data-act="new">Add ours</button></div><input id="q" class="search" placeholder="Search dish or ingredient" value="${esc(filter.q)}">
  <div class="chips">${['', ...CATS].map(c => `<button class="chip ${filter.cat === c ? 'on' : ''}" data-act="cat" data-v="${esc(c)}">${esc(c || 'All')}</button>`).join('')}</div>
  ${tabs([['', 'All'], ['fav', 'Favourites'], ['own', 'Our family']], filter.set || '', 'set')}
  <div id="list">${dishList()}</div>`;
}
function eaten(date, p, key = 'kcal') {
  return live('meal').filter(m => m.data.date === date).flatMap(m => m.data.dishes).reduce((a, d) => a + (d[key] || 0) * (d.ate?.[p] || 0), 0);
}
function ring(p) {
  const goal = getGoals()[p], e = Math.round(eaten(today(), p)), pct = goal ? Math.min(100, e / goal * 100) : 0;
  return `<div class="card stat"><div class="ring" style="--p:${pct}"><div><b>${goal - e}</b><small>${goal - e < 0 ? 'over' : 'left'}</small></div></div><b>${p}</b><div class="muted">${e} / ${goal} kcal</div>
  <div class="macros">${[['protein', 'Protein'], ['carbs', 'Carbs'], ['fat', 'Fat']].map(([k, t]) => `<span><b>${Math.round(eaten(today(), p, k))}g</b>${t}</span>`).join('')}</div></div>`;
}
function vHome() {
  let body = '';
  if (ideas.mode === 'fridge') {
    const f = getFridge();
    const names = [...new Set([...Object.keys(FOODS), ...recipes().flatMap(r => r.ing.map(i => i.n.toLowerCase()))])].filter(n => !staple(n)).sort();
    const ranked = recipes().map(r => { const need = r.ing.filter(i => !staple(i.n)); const miss = need.filter(i => !f.includes(i.n.toLowerCase())); return { r, miss, score: need.length ? 1 - miss.length / need.length : 0 }; }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.miss.length - b.miss.length).slice(0, 12);
    body = `<p class="muted">Basics like oil, soy sauce, garlic, eggs and rice are assumed.</p><form id="fridgeform" class="row"><input id="fadd" list="foods" placeholder="Add an ingredient"><button class="link">Add</button></form><datalist id="foods">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <div class="chips wrap">${f.map(n => `<button class="chip on" data-act="unfridge" data-v="${esc(n)}">${esc(n)} ✕</button>`).join('')}</div>
    ${grid(ranked.map(x => tile(x.r, x.miss.length ? `Need: ${x.miss.map(i => esc(i.n)).join(', ')}` : 'You have everything')), 'Add what you have to see matches.')}`;
  } else if (ideas.mode === 'kcal') {
    const g = getGoals(), who = ideas.who || me, left = Math.round(g[who] - eaten(today(), who)), target = ideas.target ?? Math.max(0, Math.min(left, Math.round(g[who] * 0.4)));
    const fits = recipes().filter(r => nutrition(r).kcal <= target && !r.cats.includes('Rice')).sort((a, b) => nutrition(b).protein - nutrition(a).protein);
    const rice = nutrition(recipe('s-rice') || STARTERS[0]).kcal;
    body = `<div class="chips">${PEOPLE.map(p => `<button class="chip ${who === p ? 'on' : ''}" data-act="who" data-v="${p}">${p}</button>`).join('')}</div>
    <p>${who} has <b>${left}</b> kcal left today.</p><label>Budget for this meal (kcal)<input id="target" type="number" inputmode="numeric" value="${target}"></label>
    <p class="muted">Highest protein first. A serving of rice adds about ${rice} kcal.</p>${grid(fits.slice(0, 12).map(r => tile(r, `${nutrition(r).protein}g protein`)), 'Nothing fits this budget.')}`;
  } else {
    const recent = new Set(live('meal').filter(m => (Date.now() - new Date(m.data.date)) < 7 * 864e5).flatMap(m => m.data.dishes.map(d => d.rid)));
    if (!ideas.picks) {
      const pool = recipes().filter(r => !recent.has(r.id) && !(avg(r.id) && avg(r.id) < 3));
      const pick = test => { const l = pool.filter(test); if (!l.length) return null; const w = l.map(r => 1 + avg(r.id) + (favs().includes(r.id) ? 3 : 0)); let x = Math.random() * w.reduce((a, b) => a + b, 0); return l.find((_, i) => (x -= w[i]) <= 0) || l[0]; };
      const main = pick(r => r.cats.some(c => ['Chicken', 'Pork', 'Beef', 'Fish', 'Seafood', 'Egg & Tofu'].includes(c)) && !r.cats.some(c => ['Rice', 'Noodles', 'Soup'].includes(c)));
      const veg = pick(r => r.cats.includes('Veg') && r.id !== main?.id);
      const soup = pick(r => r.cats.includes('Soup') && !r.cats.includes('Noodles'));
      ideas.picks = [main, veg, soup, recipe('s-rice')].filter(Boolean).map(r => r.id);
    }
    const [main, ...rest] = ideas.picks.map(recipe).filter(Boolean);
    body = `${main ? `<article class="feature" data-act="open" data-id="${esc(main.id)}">${art(main, 960)}<div><h2>${esc(main.name)}</h2><p>${total(main)} min · ${nutrition(main).kcal} kcal</p></div></article>` : ''}${grid(rest.map(r => tile(r)), '')}<button class="cta" data-act="addall">Plan this dinner</button><button class="link center" data-act="reshuffle">Show me something else</button>`;
  }
  const day = new Date().toLocaleDateString('en-SG', { weekday: 'long' });
  return `<p class="kicker">${day} · ${esc(me)}</p><h1>What shall we cook?</h1>${tabs([['surprise', 'For you'], ['fridge', 'Fridge'], ['kcal', 'Calories']], ideas.mode, 'mode')}${body}`;
}
function chart(r, k) {
  const uses = r.builtin && USES[r.id] ? USES[r.id].split('|').map(s => s.split(',').filter(Boolean)) : null;
  const at = r.ing.map(i => {
    const n = i.n.toLowerCase(), t = r.steps.map(s => s.text.toLowerCase());
    let x = uses ? uses.findIndex(u => u.some(p => n === p)) : -1;
    if (x < 0 && uses) x = uses.findIndex(u => u.some(p => n.startsWith(p)));
    if (x < 0) x = t.findIndex(s => s.includes(n) || s.includes(n.split(' ').pop()));
    return Math.max(0, x);
  });
  return `<ol class="flowchart">${r.steps.map((s, c) => { const add = r.ing.filter((_, n) => at[n] === c); return `<li>${add.length ? `<div class="adds">${add.map(i => `<span>${num(i.q * k)} ${i.u} ${esc(i.n)}</span>`).join('')}</div>` : ''}<p>${esc(s.text)}</p><small>${s.min} min${s.off ? ' · hands-off' : ''}</small></li>`; }).join('')}</ol>`;
}
function vRecipe() {
  const r = recipe(view.id); if (!r) return '<p>Recipe not found.</p>';
  const n = view.servings || r.serves, k = n / r.serves, nu = nutrition(r), mode = view.mode || 'list', fav = favs().includes(r.id), p = PHOTOS[r.id];
  const body = mode === 'chart' ? chart(r, k) : mode === 'method' ? `<ol class="method">${r.steps.map(s => `<li>${esc(s.text)}<small>${s.min} min${s.off ? ' · hands-off' : ''}</small></li>`).join('')}</ol>` : `<div class="rows">${r.ing.map(i => `<div class="ln"><span>${esc(i.n)}</span><b>${num(i.q * k)} ${i.u}</b></div>`).join('')}</div>`;
  return `<div class="top">${art(r, 960)}<button class="over left" data-act="tab" data-v="dishes" aria-label="Back to recipes">${SVG('<path d="M15 5l-7 7 7 7"/>')}</button><button class="over right ${fav ? 'fav' : ''}" data-act="fav" data-id="${esc(r.id)}" aria-label="Favourite">${HEART(fav)}</button></div>
  <div class="sheet"><h1>${esc(r.name)}</h1><p class="muted">${total(r)} min · ${level(r)} · ${nu.kcal} kcal per serving</p><p class="muted">Protein ${nu.protein}g · Carbs ${nu.carbs}g · Fat ${nu.fat}g</p>
  ${nu.unknown.length ? `<p class="warn">Not counted in calories: ${nu.unknown.map(esc).join(', ')}</p>` : ''}
  <div class="ln"><span>Servings</span><div class="stepper"><button data-act="serv" data-v="-1" aria-label="Fewer">−</button><b>${n}</b><button data-act="serv" data-v="1" aria-label="More">+</button></div></div>
  ${tabs([['list', 'Ingredients'], ['method', 'Method'], ['chart', 'Chart']], mode, 'rmode')}${body}
  <button class="cta" data-act="cookone" data-id="${esc(r.id)}">Start cooking</button><button class="cta alt" data-act="add" data-id="${esc(r.id)}">Add to plan</button>
  <div class="links"><button class="link" data-act="edit" data-id="${esc(r.id)}">Edit</button><label class="link">${covers()[r.id] ? 'Change photo' : 'Use our photo'}<input type="file" id="cover" accept="image/*"></label><button class="link del" data-act="delrecipe" data-id="${esc(r.id)}">Delete</button></div>
  <h2>Our feedback</h2>${remarksFor(r.id).map(x => `<div class="card"><span class="star">${stars(x.rating)}</span> <b>${esc(x.by)}</b> <span class="muted">${esc(x.date)}</span><div>${esc(x.text)}</div></div>`).join('') || '<p class="muted">No remarks yet.</p>'}
  ${p && !covers()[r.id] ? `<p class="credit">Stock photo: ${esc(p[1])}, ${esc(p[2])}, via <a href="https://commons.wikimedia.org/wiki/File:${esc(p[3])}" target="_blank" rel="noopener">Wikimedia Commons</a></p>` : ''}</div>`;
}
function ingRow(i = { q: '', u: 'g', n: '' }) {
  return `<div class="ing"><input class="iq" type="number" step="any" min="0" placeholder="Qty" value="${esc(i.q)}"><select class="iu">${UNITS.map(u => `<option ${u === i.u ? 'selected' : ''}>${u}</option>`).join('')}</select><input class="in" list="allfoods" placeholder="Ingredient" value="${esc(i.n)}"><input class="ik" type="number" placeholder="kcal/100g" title="Only for ingredients not in the list" value="${esc(i.kcal100 ?? '')}"></div>`;
}
function stepRow(s = { min: '', off: false, text: '' }) {
  return `<div class="step"><textarea class="st" rows="2" placeholder="What to do">${esc(s.text)}</textarea><div class="row"><input class="sm" type="number" min="1" placeholder="Minutes" value="${esc(s.min)}"><label class="inline"><input type="checkbox" class="so" ${s.off ? 'checked' : ''}> Hands-off (simmer, bake, marinate)</label></div></div>`;
}
function vEdit() {
  const r = view.id ? recipe(view.id) : { name: '', cats: [], serves: 2, ing: [{ q: '', u: 'g', n: '' }], steps: [{ min: '', off: false, text: '' }] };
  return `<button class="link" data-act="tab" data-v="dishes">Cancel</button><h1>${view.id ? 'Edit recipe' : 'New recipe'}</h1><form id="rform">
  <label>Name<input id="rname" required value="${esc(r.name)}"></label><label>Serves<input id="rserves" type="number" min="1" required value="${r.serves}"></label>
  <div class="chips wrap">${CATS.map(c => `<label class="chip"><input type="checkbox" name="cat" value="${esc(c)}" ${r.cats.includes(c) ? 'checked' : ''}> ${esc(c)}</label>`).join('')}</div>
  <h3>Ingredients</h3><p class="muted">Fill kcal/100g only if the ingredient isn't in the suggestions (check the packet).</p><datalist id="allfoods">${Object.keys(FOODS).map(n => `<option value="${esc(n)}">`).join('')}</datalist><div id="ings">${r.ing.map(ingRow).join('')}</div><button type="button" class="link" data-act="ingrow">Add ingredient</button>
  <h3>Steps, in order</h3><div id="steps">${r.steps.map(stepRow).join('')}</div><button type="button" class="link" data-act="steprow">Add step</button>
  <button class="cta">Save recipe</button></form>`;
}
const planDishes = p => p.dishes.map(d => ({ ...d, r: recipe(d.rid) })).filter(d => d.r);
function vPlan() {
  const p = getPlan(), ds = planDishes(p);
  if (!ds.length) return '<h1>Plan</h1><p class="muted">Add dishes from Tonight or Recipes and your timeline appears here.</p><button class="cta" data-act="tab" data-v="dishes">Browse recipes</button>';
  const date = p.date && p.date >= today() ? p.date : today(), serve = new Date(`${date}T${p.time}`);
  const steps = schedule(ds, p.cooks), at = m => new Date(+serve + m * 6e4).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
  const first = steps[0].start, late = new Date(+serve + first * 6e4) < Date.now();
  return `<h1>Plan</h1><div class="group">${ds.map(d => `<div class="ln dish"><div class="thumb">${art(d.r)}</div><div class="grow" data-act="open" data-id="${esc(d.rid)}"><b>${esc(d.r.name)}</b><button class="link del" data-act="premove" data-id="${esc(d.rid)}">Remove</button></div><div class="stepper"><button data-act="pserv" data-id="${esc(d.rid)}" data-v="-1" aria-label="Fewer">−</button><b>${d.servings}</b><button data-act="pserv" data-id="${esc(d.rid)}" data-v="1" aria-label="More">+</button></div></div>`).join('')}</div>
  <div class="group"><label class="ln">Date<input type="date" id="pdate" value="${date}"></label><label class="ln">Eat at<input type="time" id="ptime" value="${p.time}"></label><label class="ln">Cooks<select id="pcooks">${[1, 2].map(n => `<option ${p.cooks === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
  <p class="${late ? 'warn' : 'muted'}">Start at <b>${at(first)}</b>, ${-first} min before eating.${late ? ' That time has passed, so eat later or use 2 cooks.' : ''} Check you have enough burners.</p>
  <button class="cta" data-act="cookplan">Start cooking</button><button class="cta alt" data-act="tab" data-v="shop">Shopping list</button>
  <h2>Working backwards</h2><div class="group">${steps.map(s => `<div class="line"><b>${at(s.start)}</b><div><strong>${esc(s.dish)}</strong><br><span class="muted">${esc(s.text)} · ${s.min} min${s.off ? ' hands-off' : p.cooks === 2 ? ' · ' + PEOPLE[s.cook] : ''}</span></div></div>`).join('')}<div class="line"><b>${at(0)}</b><div><strong>Eat</strong></div></div></div>
  <div class="links"><button class="link" data-act="logplan">Log as eaten</button><button class="link del" data-act="clearplan">Clear plan</button></div>`;
}
function vShop() {
  const p = getPlan(), list = shopping(p);
  return `<h1>Shopping</h1>${list.length ? `<p class="muted">For ${planDishes(p).map(d => esc(d.r.name)).join(', ')}. Tick what you've bought or have.</p><div class="group pad">${list.map(i => `<label class="check ${p.ticks[i.key] ? 'done' : ''}"><input type="checkbox" data-tick="${esc(i.key)}" ${p.ticks[i.key] ? 'checked' : ''}><span><b>${num(i.q)} ${i.u}</b> ${esc(i.n)}${have(i.n) ? ' <span class="tag">in fridge</span>' : staple(i.n) ? ' <span class="tag">basic</span>' : ''}<br><span class="muted">${[...i.for].map(esc).join(', ')}</span></span></label>`).join('')}</div><button class="cta alt" data-act="copylist">Copy list</button>` : '<p class="muted">Plan a meal and its ingredients appear here.</p>'}`;
}

/* ---------- cook mode: live timeline ---------- */
const getCook = () => { try { return JSON.parse(ls.get('cook')) } catch { return null } };
const setCook = c => ls.set('cook', JSON.stringify(c));
const elapsed = c => c.el + (c.since ? (Date.now() - c.since) / 1000 : 0);
let timer, lastNow = '', lock;
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function cookData() {
  const c = getCook(); if (!c) return null;
  const ds = c.dishes.map(d => ({ ...d, r: recipe(d.rid) })).filter(d => d.r); if (!ds.length) return null;
  const steps = schedule(ds, c.cooks), first = steps[0].start;
  steps.forEach(s => { s.a = (s.start - first) * 60; s.b = (s.end - first) * 60; });
  return { c, ds, steps, len: -first * 60 };
}
function startCook(dishes, cooks) { setCook({ dishes, cooks, el: 0, since: Date.now() }); lastNow = ''; go('cook'); }
function vCook() {
  const d = cookData(); if (!d) return '<h2>Cook</h2><p class="muted">Press "Start cooking" on a recipe or plan.</p>';
  const { c, ds, steps, len } = d, t = Math.min(elapsed(c), len), one = ds.length === 1;
  const lanes = one ? steps.map((s, i) => ({ name: s.text.split(/[,;.]/)[0], steps: [s] })) : ds.map(x => ({ name: x.r.name, steps: steps.filter(s => s.dish === x.r.name) }));
  const now = steps.filter(s => s.a <= t && t < s.b), next = steps.find(s => s.a > t);
  return `<div class="row"><button class="link" data-act="tab" data-v="plan">‹ Plan</button><div class="clock"><span>COOK STAGE</span><b>${mmss(t)} / ${mmss(len)}</b></div><button class="link" data-act="speak" aria-label="Read aloud">${SOUND}</button></div>
  <div class="gantt">${lanes.map(l => `<div class="lane"><div class="name">${esc(l.name)}</div><div class="track">${l.steps.map(s => `<div class="bar ${s.b <= t ? 'past' : s.a <= t ? 'now' : ''}" style="left:${s.a / len * 100}%;width:${(s.b - s.a) / len * 100}%">${s.min}′${s.b <= t ? ' ✓' : ''}</div>`).join('')}<i style="left:${t / len * 100}%"></i></div></div>`).join('')}</div>
  ${t >= len ? '<div class="nowcard"><small>DONE</small>Time to eat!</div>' : now.map(s => `<div class="nowcard"><small>CURRENT STEP · ${esc(s.dish)}${c.cooks === 2 && !s.off ? ' · ' + PEOPLE[s.cook] : ''} · ${mmss(s.b - t)} left</small>${esc(s.text)}</div>`).join('') || '<div class="nowcard"><small>WAIT</small>Nothing to do right now.</div>'}
  ${next ? `<p class="muted">Next in ${mmss(next.a - t)}: ${esc(next.dish)}, ${esc(next.text)}</p>` : ''}
  <div class="player"><button class="round" data-act="jump" data-v="-1" aria-label="Previous step">${PREV}</button><button class="round big" data-act="play" aria-label="Play or pause">${c.since ? PAUSE : PLAY}</button><button class="round" data-act="jump" data-v="1" aria-label="Next step">${NEXT}</button></div>
  <button class="cta alt" data-act="logcook">Log this meal</button><button class="link del center" data-act="stopcook">Stop cooking</button>`;
}
function tick() {
  if (view.tab !== 'cook') return;
  const d = cookData(); if (!d || !d.c.since) return;
  const t = elapsed(d.c), key = d.steps.filter(s => s.a <= t && t < s.b).map(s => s.key).join() + (t >= d.len);
  if (lastNow && key !== lastNow) navigator.vibrate?.(300);
  lastNow = key;
  if (t >= d.len) setCook({ ...d.c, el: d.len, since: 0 });
  render();
}

/* ---------- journal ---------- */
function vJournal() {
  const meals = live('meal').sort((a, b) => (b.data.date + b.data.time).localeCompare(a.data.date + a.data.time));
  return `<h1>Journal</h1><div class="grid two">${PEOPLE.map(ring).join('')}</div>
  <p class="muted">Today, from logged meals. 7-day average per logged day: ${PEOPLE.map(p => { const days = [...new Set(meals.filter(m => (Date.now() - new Date(m.data.date)) < 7 * 864e5).map(m => m.data.date))]; return `${p} ${days.length ? Math.round(days.reduce((a, d) => a + eaten(d, p), 0) / days.length) : '–'}`; }).join(' · ')} kcal.</p>
  <button class="cta" data-act="newlog">Log a meal</button>
  ${grid(meals.map(m => { const first = recipe(m.data.dishes[0]?.rid); return `<article class="tile" data-act="meal" data-id="${esc(m.id)}"><div class="pic">${m.data.photos[0] ? `<img class="art" data-photo="${esc(m.data.photos[0])}" alt="">` : first ? art(first) : '<div class="art none">M</div>'}</div><h3>${esc(m.data.title)} · ${esc(m.data.date.slice(5).split('-').reverse().join('/'))}</h3><p class="muted">${m.data.dishes.map(d => esc(d.name)).join(', ')}</p></article>`; }), 'Nothing logged yet.')}`;
}
function vLog() {
  const chosen = view.rids || [];
  return `<button class="link" data-act="tab" data-v="journal">Cancel</button><h1>Log a meal</h1><form id="lform">
  <div class="row"><label>Date<input type="date" id="ldate" value="${today()}" required></label><label>Meal<select id="ltitle">${['Dinner', 'Lunch', 'Breakfast', 'Snack'].map(t => `<option>${t}</option>`).join('')}</select></label></div>
  <label>Add a dish<select id="ladd"><option value="">Choose…</option>${recipes().map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}</select></label>
  ${chosen.map(id => recipe(id)).filter(Boolean).map(r => `<div class="card ldish" data-id="${esc(r.id)}"><b>${esc(r.name)}</b><div class="row">${PEOPLE.map(p => `<label>${p}'s servings<input type="number" min="0" step="0.25" data-p="${p}" value="1"></label>`).join('')}</div></div>`).join('')}
  <label>Photos<input type="file" id="lphotos" accept="image/*" multiple></label><button class="cta">Save to journal</button></form>`;
}
function vMeal() {
  const m = ITEMS.find(i => i.id === view.id && !i.deleted); if (!m) return '<p>Meal not found.</p>';
  return `<button class="link" data-act="tab" data-v="journal">‹ Back</button><h1>${esc(m.data.title)} · ${esc(m.data.date)}</h1>
  <div class="photos big">${m.data.photos.map(p => `<img data-photo="${esc(p)}" alt="Meal photo">`).join('')}</div><label>Add photos<input type="file" id="morephotos" accept="image/*" multiple></label>
  ${m.data.dishes.map(d => `<div class="card"><b>${esc(d.name)}</b><div class="muted">≈${d.kcal} kcal/serving · ${PEOPLE.map(p => `${p} ${d.ate[p] || 0}`).join(', ')} servings</div>
  ${remarksFor(d.rid).filter(x => x.meal === m.id).map(x => `<p><span class="star">${stars(x.rating)}</span> <b>${esc(x.by)}:</b> ${esc(x.text)}</p>`).join('')}
  <form class="remark" data-rid="${esc(d.rid)}"><div class="row"><select name="rating"><option value="0">Rating…</option>${[5, 4, 3, 2, 1].map(n => `<option value="${n}">${'★'.repeat(n)}</option>`).join('')}</select><span class="muted">as ${me}</span></div><textarea name="text" rows="2" placeholder="e.g. less soy next time, cook 2 min longer"></textarea><button class="link">Save remark</button></form></div>`).join('')}
  ${m.data.photos[0] ? `<p class="muted">Use the first photo as the cover for:</p><div class="chips wrap">${m.data.dishes.map(d => `<button class="chip" data-act="setcover" data-id="${esc(d.rid)}">${esc(d.name)}</button>`).join('')}</div>` : ''}<button class="link del center" data-act="delmeal">Delete this meal</button>`;
}
function vSettings() {
  const g = getGoals();
  return `<h1>Settings</h1><h4>THIS PHONE</h4><div class="group"><label class="ln">Belongs to<select id="me">${PEOPLE.map(p => `<option ${me === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label></div>
  <h4>DAILY CALORIE GOALS</h4><form id="gform"><div class="group">${PEOPLE.map(p => `<label class="ln">${p}<input type="number" inputmode="numeric" name="${p}" min="0" required value="${g[p]}"></label>`).join('')}</div><button class="cta">Save goals</button></form>
  <p class="note">Calories are estimates from raw ingredient weights and assume you eat all the sauce and oil.</p>
  <h4>BACKUP</h4><div class="group"><button class="ln act" data-act="export">Save backup<span>›</span></button><label class="ln act">Restore backup<span>›</span><input type="file" id="restore" accept="application/json,.json"></label></div>
  <p class="note">${Store.cloud ? 'Shared through your Google Sheet and Drive.' : 'Saved on this device only.'} A backup includes photos.</p>
  <div class="group"><button class="ln act" data-act="tab" data-v="credits">Photo credits<span>›</span></button></div>
  ${Store.cloud ? '<div class="group"><button class="ln del center" data-act="signout">Disconnect this phone</button></div>' : ''}`;
}
function vCredits() {
  return `<button class="link" data-act="tab" data-v="settings">‹ Settings</button><h1>Photo credits</h1><p class="note">Stock photos from Wikimedia Commons, shown cropped. Some are close matches and not the exact dish.</p><div class="group">${recipes().filter(r => PHOTOS[r.id]).map(r => { const p = PHOTOS[r.id]; return `<a class="ln credits" href="https://commons.wikimedia.org/wiki/File:${esc(p[3])}" target="_blank" rel="noopener"><span>${esc(r.name)}<small>${esc(p[1])} · ${esc(p[2])}</small></span><b>›</b></a>`; }).join('')}</div>`;
}


/* ---------- render & events ---------- */
const VIEWS = { home: vHome, dishes: vDishes, shop: vShop, cook: vCook, plan: vPlan, journal: vJournal, settings: vSettings, recipe: vRecipe, edit: vEdit, log: vLog, meal: vMeal, credits: vCredits };
function render(top) {
  document.body.classList.toggle('full', view.tab === 'recipe');
  $('#main').innerHTML = VIEWS[view.tab]();
  const sec = { recipe: 'dishes', edit: 'dishes', log: 'journal', meal: 'journal', cook: 'plan', credits: 'settings' }[view.tab] || view.tab;
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.v === sec));
  document.querySelectorAll('img[data-photo]').forEach(async i => { const id = i.dataset.photo; i.src = await Store.photoURL(i.closest('.big, .hero') ? id : thumbId(id)); });
  if (top) scrollTo(0, 0);
  if (view.tab === 'cook') navigator.wakeLock?.request('screen').then(l => lock = l).catch(() => {}); else { lock?.release(); lock = null; }
}
const go = (tab, o = {}) => { view = { tab, ...o }; render(true); };
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(e.t); e.t = setTimeout(() => e.classList.remove('show'), 2500); }
const fail = e => { console.error(e); toast('Could not save: ' + (e.message || e)); };
async function addToPlan(ids) {
  const p = getPlan(); let n = 0;
  for (const id of ids) if (!p.dishes.some(d => d.rid === id)) { p.dishes.push({ rid: id, servings: 2 }); n++; }
  await savePlan(p); toast(n ? 'Added to plan' : 'Already in plan');
}
async function shrink(file, max) {
  const img = await createImageBitmap(file), k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.82));
}
const thumbId = id => 't-' + id;
async function upload(files) {
  const ids = [];
  for (const f of files) { const id = uid('ph') + '.jpg'; await Store.putPhoto(id, await shrink(f, 1400)); await Store.putPhoto(thumbId(id), await shrink(f, 480)); ids.push(id); }
  return ids;
}

const photoIds = items => [...new Set(items.filter(i => !i.deleted).flatMap(i => i.kind === 'meal' ? i.data.photos : i.id === 'covers' ? Object.values(i.data) : []))].flatMap(id => [id, thumbId(id)]);
async function backup() {
  toast('Preparing backup…');
  if (Store.cloud) ITEMS = await Store.all();
  const photos = {};
  for (const id of photoIds(ITEMS)) { const b = await Store.photoBlob(id); if (!b) throw new Error('A photo could not be read, so no backup was made'); photos[id] = await Store.toB64(b); }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'our-kitchen', items: ITEMS, photos })], { type: 'application/json' })); a.download = `kitchen-backup-${today()}.json`; a.click();
}
async function restore(file) {
  const d = JSON.parse(await file.text());
  if (d.app !== 'our-kitchen' || !Array.isArray(d.items)) throw new Error('Not a kitchen backup file');
  if (!confirm(`Restore ${d.items.length} entries? Entries with the same ID are overwritten.`)) return;
  toast('Restoring… keep the app open');
  for (const [id, b] of Object.entries(d.photos || {})) await Store.putPhoto(id, Store.fromB64(b));
  for (const i of d.items) await Store.put(i);
  ITEMS = await Store.all(); render(); toast('Backup restored');
}

document.addEventListener('click', async ev => {
  const el = ev.target.closest('[data-act]'); if (!el) return;
  const { act, id, v } = el.dataset;
  try {
    if (act === 'tab') go(v);
    else if (act === 'fav') { ev.stopPropagation(); const f = favs(); await save('state', 'favs', { ids: f.includes(id) ? f.filter(x => x !== id) : [...f, id] }); render(); }
    else if (act === 'set') { filter.set = v; render(); }
    else if (act === 'rmode') { view.mode = v; render(); }
    else if (act === 'cookone') startCook([{ rid: id, servings: view.servings || 2 }], 1);
    else if (act === 'cookplan') { const p = getPlan(); startCook(p.dishes, p.cooks); }
    else if (act === 'play') { const c = getCook(), len = cookData().len, t = elapsed(c); setCook(c.since ? { ...c, el: t, since: 0 } : { ...c, el: t >= len ? 0 : t, since: Date.now() }); render(); }
    else if (act === 'jump') { const d = cookData(), t = elapsed(d.c), starts = [...new Set([...d.steps.map(s => s.a), d.len])].sort((a, b) => a - b); const to = +v > 0 ? starts.find(a => a > t + 1) ?? d.len : [...starts].reverse().find(a => a < t - 3) ?? 0; setCook({ ...d.c, el: to, since: d.c.since ? Date.now() : 0 }); render(); }
    else if (act === 'speak') { const d = cookData(), t = elapsed(d.c); speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(d.steps.filter(s => s.a <= t && t < s.b).map(s => s.text).join('. ') || 'Nothing to do right now')); }
    else if (act === 'stopcook') { ls.set('cook', 'null'); go('plan'); }
    else if (act === 'logcook') go('log', { rids: getCook().dishes.map(d => d.rid) });
    else if (act === 'setcover') { const m = ITEMS.find(i => i.id === view.id); await save('state', 'covers', { ...covers(), [id]: m.data.photos[0] }); toast('Cover set'); }
    else if (act === 'open') go('recipe', { id });
    else if (act === 'add') await addToPlan([id]);
    else if (act === 'addall') { await addToPlan(ideas.picks); go('plan'); }
    else if (act === 'cat') { filter.cat = v; render(); }
    else if (act === 'mode') { ideas = { mode: v, picks: ideas.picks }; render(); }
    else if (act === 'who') { ideas = { mode: 'kcal', who: v }; render(); }
    else if (act === 'reshuffle') { delete ideas.picks; render(); }
    else if (act === 'serv') { view.servings = Math.max(1, (view.servings || recipe(view.id).serves) + +v); render(); }
    else if (act === 'new') go('edit');
    else if (act === 'edit') go('edit', { id });
    else if (act === 'ingrow') $('#ings').insertAdjacentHTML('beforeend', ingRow());
    else if (act === 'steprow') $('#steps').insertAdjacentHTML('beforeend', stepRow());
    else if (act === 'delrecipe' && confirm('Delete this recipe for both of you?')) { await save('recipe', id, recipe(id), true); go('dishes'); }
    else if (act === 'unfridge') { await save('state', 'fridge', { have: getFridge().filter(n => n !== v) }); render(); }
    else if (act === 'pserv' || act === 'premove') { const p = getPlan(); if (act === 'premove') p.dishes = p.dishes.filter(d => d.rid !== id); else { const d = p.dishes.find(d => d.rid === id); d.servings = Math.max(1, d.servings + +v); } await savePlan(p); render(); }
    else if (act === 'clearplan' && confirm('Clear the whole plan?')) { await savePlan({ ...getPlan(), dishes: [], ticks: {}, done: {} }); render(); }
    else if (act === 'copylist') { const p = getPlan(); await navigator.clipboard.writeText(shopping(p).filter(i => !p.ticks[i.key]).map(i => `${num(i.q)} ${i.u} ${i.n}`).join('\n')); toast('Copied'); }
    else if (act === 'logplan') go('log', { rids: getPlan().dishes.map(d => d.rid) });
    else if (act === 'newlog') go('log', { rids: [] });
    else if (act === 'meal') go('meal', { id });
    else if (act === 'delmeal' && confirm('Delete this meal and its remarks?')) { const m = ITEMS.find(i => i.id === view.id); for (const r of live('remark').filter(r => r.data.meal === m.id)) await save('remark', r.id, r.data, true); await save('meal', m.id, m.data, true); go('journal'); }
    else if (act === 'export') await backup();
    else if (act === 'signout' && confirm('Remove the key and cached data from this phone?')) { Store.disconnect(); location.reload(); }
  } catch (e) { fail(e); }
});
document.addEventListener('input', ev => {
  if (ev.target.id === 'q') { filter.q = ev.target.value; $('#list').innerHTML = dishList(); }
});
document.addEventListener('change', async ev => {
  const t = ev.target;
  try {
    if (t.dataset.tick || t.dataset.done) { const p = getPlan(), m = t.dataset.tick ? p.ticks : p.done; m[t.dataset.tick || t.dataset.done] = t.checked; await savePlan(p); render(); }
    else if (['pdate', 'ptime', 'pcooks'].includes(t.id)) { const p = getPlan(); p.date = $('#pdate').value; p.time = $('#ptime').value || p.time; p.cooks = +$('#pcooks').value; await savePlan(p); render(); }
    else if (t.id === 'target') { ideas.target = +t.value; render(); }
    else if (t.id === 'me') { me = t.value; ls.set('me', me); }
    else if (t.id === 'ladd' && t.value) { if (!view.rids.includes(t.value)) { $('#ladd').closest('form').querySelector('.wide').insertAdjacentHTML('beforebegin', ''); const keep = { date: $('#ldate').value, title: $('#ltitle').value, serv: [...document.querySelectorAll('.ldish input')].map(i => i.value), files: $('#lphotos') }; view.rids.push(t.value); render(); $('#ldate').value = keep.date; $('#ltitle').value = keep.title; document.querySelectorAll('.ldish input').forEach((i, n) => { if (keep.serv[n] != null) i.value = keep.serv[n]; }); $('#lphotos').replaceWith(keep.files); } }
    else if (t.id === 'cover' && t.files[0]) { toast('Uploading…'); const [p] = await upload([t.files[0]]); await save('state', 'covers', { ...covers(), [view.id]: p }); render(); }
    else if (t.id === 'restore' && t.files[0]) await restore(t.files[0]);
    else if (t.id === 'morephotos') { const m = ITEMS.find(i => i.id === view.id); toast('Uploading…'); const ids = await upload(t.files); await save('meal', m.id, { ...m.data, photos: [...m.data.photos, ...ids] }); render(); }
  } catch (e) { fail(e); }
});
document.addEventListener('submit', async ev => {
  ev.preventDefault(); const f = ev.target, btn = f.querySelector('button:not([type=button])'); if (btn.disabled) return; btn.disabled = true;
  try {
    if (f.id === 'login') { await Store.connect($('#key').value); location.reload(); }
    else if (f.id === 'fridgeform') { const n = $('#fadd').value.trim().toLowerCase(); if (n) await save('state', 'fridge', { have: [...new Set([...getFridge(), n])] }); render(); $('#fadd').focus(); }
    else if (f.id === 'gform') { await save('state', 'goals', Object.fromEntries(PEOPLE.map(p => [p, +f.elements[p].value]))); toast('Saved'); }
    else if (f.id === 'rform') {
      const ing = [...f.querySelectorAll('.ing')].map(d => { const o = { q: +d.querySelector('.iq').value, u: d.querySelector('.iu').value, n: d.querySelector('.in').value.trim() }, k = d.querySelector('.ik').value; if (k !== '') o.kcal100 = +k; return o; }).filter(i => i.n && i.q > 0);
      const steps = [...f.querySelectorAll('.step')].map(d => ({ text: d.querySelector('.st').value.trim(), min: Math.max(1, +d.querySelector('.sm').value || 5), off: d.querySelector('.so').checked })).filter(s => s.text);
      const cats = [...f.querySelectorAll('[name=cat]:checked')].map(c => c.value);
      if (!ing.length || !steps.length) return toast('Add at least one ingredient (with a quantity) and one step');
      const id = view.id || uid('r');
      await save('recipe', id, { name: $('#rname').value.trim(), serves: +$('#rserves').value, cats, ing, steps }); go('recipe', { id });
    }
    else if (f.id === 'lform') {
      const dishes = [...f.querySelectorAll('.ldish')].map(d => { const r = recipe(d.dataset.id), n = nutrition(r); return { rid: r.id, name: r.name, kcal: n.kcal, protein: n.protein, carbs: n.carbs, fat: n.fat, ate: Object.fromEntries([...d.querySelectorAll('input')].map(i => [i.dataset.p, +i.value || 0])) }; });
      if (!dishes.length) return toast('Choose at least one dish');
      toast('Saving…'); const id = uid('m'), now = new Date();
      await save('meal', id, { date: $('#ldate').value, time: now.toTimeString().slice(0, 5), title: $('#ltitle').value, dishes, photos: await upload($('#lphotos').files) });
      go('meal', { id });
    }
    else if (f.classList.contains('remark')) {
      const rating = +f.elements.rating.value, text = f.elements.text.value.trim();
      if (!rating && !text) return toast('Add a rating or a remark');
      const m = ITEMS.find(i => i.id === view.id);
      await save('remark', uid('k'), { meal: view.id, rid: f.dataset.rid, by: me, rating, text, date: m.data.date, at: new Date().toISOString() }); render(); toast('Saved');
    }
  } catch (e) { f.id === 'login' ? toast(e.message) : fail(e); } finally { btn.disabled = false; }
});
// Pick up the other phone's changes when the app comes back to the front.
document.addEventListener('visibilitychange', async () => {
  if (!Store.cloud || document.hidden || ['edit', 'log', 'meal', 'settings'].includes(view.tab) || !ITEMS) return;
  try { ITEMS = await Store.all(); render(); } catch {}
});
(async () => {
  try {
    if (!await Store.init()) { document.querySelector('nav').hidden = true; document.querySelector('header button').hidden = true; $('#main').innerHTML = '<h2>Connect this phone</h2><p class="muted">Paste your kitchen key once.</p><form id="login"><input id="key" type="password" autocomplete="off" required placeholder="Kitchen key"><button class="cta">Connect</button></form>'; return; }
    const last = await Store.cached();
    if (last) { ITEMS = last; render(); }
    try { ITEMS = await Store.all(); } catch (e) { if (!last) throw e; toast('Offline: showing the last saved copy'); }
    if (!['edit', 'log', 'meal'].includes(view.tab)) render();
    timer = setInterval(tick, 1000);
  } catch (e) {
    $('#main').innerHTML = `<p class="warn">Could not start: ${esc(e.message)}</p>${Store.cloud ? '<button data-act="signout">Enter the key again</button>' : ''}`;
  }
})();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
