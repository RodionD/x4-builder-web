/*
  X4 Builder Web - wares (the original's page_WareList / page_WareProperties): the list with kind, group and transport
  filters, and a ware's card: prices, volume, owners, production methods (output and inputs per hour of one module,
  without and with the full workforce bonus), the modules that make it, the wares that use it. The player's own
  blueprint / inventory marks of the original come from a savegame and are not here.
*/
'use strict';

const Wares = (() => {
  const esc = I18n.esc;
  const fmt = (v, d = 0) => I18n.fmt(v, d);
  const T = (k, v) => I18n.t(k, v);
  const trName = t => (t ? (I18n.STR['tr.' + t] ? T('tr.' + t) : t) : '');
  // kinds by tags, as CheckWareTags of the original (equipment / ship / module = blueprints)
  const KINDS = [
    ['economy', w => w.tags.includes('economy')],
    ['module', w => w.tags.includes('module')],
    ['equipment', w => w.tags.includes('equipment')],
    ['ship', w => w.tags.includes('ship')],
    ['inventory', w => w.tags.includes('inventory')],
    ['research', w => w.tags.includes('research')],
    ['all', () => true],
  ];
  const F = { q: '', kind: 'economy', group: '', transport: '', sel: null, sort: 'name' };

  function list() {
    const kind = KINDS.find(k => k[0] === F.kind) || KINDS[0];
    const q = F.q.toLowerCase();
    const out = [];
    for (const w of Game.D.wares.values()) {
      if (!kind[1](w)) continue;
      if (F.group && w.group !== F.group) continue;
      if (F.transport && w.transport !== F.transport) continue;
      const name = Game.text(w.name) || w.id;
      if (q && !name.toLowerCase().includes(q) && !w.id.toLowerCase().includes(q)) continue;
      out.push({ w, name });
    }
    const loc = I18n.locale();
    const by = {
      name: (a, b) => a.name.localeCompare(b.name, loc),
      group: (a, b) => Game.groupName(a.w.group).localeCompare(Game.groupName(b.w.group), loc) || a.name.localeCompare(b.name, loc),
      price: (a, b) => b.w.price.avg - a.w.price.avg,
      volume: (a, b) => b.w.volume - a.w.volume,
    };
    return out.sort(by[F.sort] || by.name);
  }

  const link = id => `<a href="#" data-ware="${esc(id)}">${esc(Game.wareName(id))}</a>`;

  // output of one module per hour (trunc(amount * efficiency) per cycle), efficiency without / with the full workforce
  function perHour(p, withWork, qAmt = 1, sumTime = p.time, amt = p.amount) {
    let eff = 1;
    if (withWork) for (const e of p.effects) if (e.type === 'work') eff = 1 + e.product;
    return sumTime ? Math.trunc(Math.round(amt * eff * 1e9) / 1e9) * 3600 / sumTime * qAmt : 0;
  }

  function card(w) {
    const name = Game.text(w.name) || w.id;
    const prods = w.productions.map(p => {
      const fac = [...Game.D.modules.values()].filter(m => m.isProduction && m.queue.some(q => q.ware === w.id && (Game.production(q.ware, q.method) || {}).method === p.method));
      const mainMod = fac.slice().sort((a, b) => (a.queue.length !== 1) - (b.queue.length !== 1) || !!a.ext - !!b.ext)[0];
      let qAmt = 1, sumTime = p.time, amt = p.amount;
      if (mainMod && (mainMod.queue.length === 1 || fac.length === 1)) {
        const qProds = mainMod.queue.map(q => ({ q, p: Game.production(q.ware, q.method) })).filter(x => x.p);
        sumTime = qProds.reduce((s, x) => s + x.p.time, 0) || p.time;
        const own = qProds.find(x => x.q.ware === w.id && x.p.method === p.method);
        if (own && own.q.amount != null) amt = own.q.amount;
        qAmt = mainMod.queueAmount || 1;
      }
      const cycles = sumTime ? 3600 / sumTime * qAmt : 0;
      const effects = p.effects.map(e => `${e.type === 'work' ? T('w.effWork') : e.type === 'sunlight' ? T('w.effSun') : esc(e.type)} +${fmt(e.product * 100)}%`).join(', ');
      const res = [...p.primary, ...p.secondary].map(r => {
        const rw = Game.D.wares.get(r.ware);
        return `<tr><td>${link(r.ware)}</td><td>${fmt(r.amount * qAmt)}</td><td>${fmt(Math.ceil(Math.round(r.amount * cycles * 1e9) / 1e9))}</td><td>${fmt(r.amount * qAmt * (rw ? rw.price.avg : 0))}</td></tr>`;
      }).join('');
      const inCost = [...p.primary, ...p.secondary].reduce((s, r) => s + r.amount * qAmt * ((Game.D.wares.get(r.ware) || { price: { avg: 0 } }).price.avg), 0);
      return `<div class="method">
        <h4>${esc(Game.text(p.name) || p.method)} <small>(${esc(p.method)})</small></h4>
        <p class="small">${T('w.cycleInfo', { sec: fmt(sumTime), out: fmt(amt * qAmt), eff: effects ? T('w.bonuses', { list: effects }) : '' })}</p>
        <p>${T('w.perHour', { base: fmt(perHour(p, false, qAmt, sumTime, amt)), full: fmt(perHour(p, true, qAmt, sumTime, amt)) })}
          ${w.price.avg && amt ? T('w.cycleCost', { inCost: fmt(inCost), outCost: fmt(amt * qAmt * w.price.avg) }) : ''}</p>
        ${res ? `<table class="grid"><thead><tr><th>${T('st.costRes')}</th><th>${T('w.colCycle')}</th><th>${T('w.colHour')}</th><th>${T('w.colCrCycle')}</th></tr></thead><tbody>${res}</tbody></table>` : `<p class="small">${T('w.noRes')}</p>`}
        ${fac.length ? `<p class="small">${T('w.modules')} ${fac.map(m => `<span class="fac">${esc(Game.text(m.name) || m.macro)} <button data-addfac="${esc(m.macro)}" title="${esc(T('w.addToStTitle'))}">${T('w.addToSt')}</button></span>`).join(' ')}</p>` : ''}
      </div>`;
    }).join('');
    const users = (Game.D.users.get(w.id) || []).filter(u => !u.ware.startsWith('workunit'));
    const food = (Game.D.users.get(w.id) || []).filter(u => u.ware.startsWith('workunit'));
    // production of other wares, and building (modules, ships, equipment: their build costs) apart
    // a trade ware (tag economy) is production; anything else that takes it is built from it
    const buildKind = id => {
      const x = Game.D.wares.get(id); const t = x ? x.tags : [];
      if (t.includes('economy')) return null;
      return t.includes('module') ? T('w.bkModules') : (t.includes('ship') || (x && x.transport === 'ship')) ? T('w.bkShips') : T('w.bkEquip');
    };
    const prodUsers = users.filter(u => !buildKind(u.ware));
    const buildUsers = users.filter(u => buildKind(u.ware));
    let usersHtml = prodUsers.length ? `<table class="grid"><thead><tr><th>${T('st.balWare')}</th><th>${T('w.colMethod')}</th><th>${T('w.colCycle')}</th><th>${T('w.colHourMod')}</th></tr></thead><tbody>${
      prodUsers.sort((a, b) => Game.wareName(a.ware).localeCompare(Game.wareName(b.ware), I18n.locale())).map(u => `<tr><td>${link(u.ware)}</td><td>${esc(u.method)}</td><td>${fmt(u.amount)}</td><td>${fmt(Math.ceil(Math.round(u.amount * 3600 / (u.time || 1) * 1e9) / 1e9))}</td></tr>`).join('')}</tbody></table>` : `<p class="hint">${T('w.noProdUsers')}</p>`;
    const byKind = new Map();
    for (const u of buildUsers) { const k = buildKind(u.ware); if (!byKind.has(k)) byKind.set(k, []); byKind.get(k).push(u); }
    for (const [k, list] of byKind) {
      usersHtml += `<details><summary>${T('w.buildGroup', { kind: esc(k), n: list.length })}</summary><table class="grid"><tbody>${
        list.sort((a, b) => b.amount - a.amount).map(u => `<tr><td>${link(u.ware)}</td><td>${fmt(u.amount)}</td></tr>`).join('')}</tbody></table></details>`;
    }
    const foodHtml = food.length ? `<p class="small">${T('w.foodNeed')} ${food.map(u => `${esc(u.ware === 'workunit_busy' ? T('w.wfBusy') : T('w.wfFree'))} (${esc(Game.raceName(Game.D.methodRace.get(u.method)) || u.method)}) ${T('w.foodPer', { amt: fmt(u.amount) })}`).join('; ')}</p>` : '';
    const mod = [...Game.D.modules.values()].find(m => m.ware === w.id);
    return `<h2>${esc(name)}</h2>
      <table class="grid facts"><tbody>
        <tr><td>${T('common.id')}</td><td><code>${esc(w.id)}</code>${w.ext ? ` <span class="tag">${esc(w.ext)}</span>` : ''}</td></tr>
        <tr><td>${T('common.group')}</td><td>${esc(Game.groupName(w.group))}</td></tr>
        <tr><td>${T('w.cargo')}</td><td>${esc(trName(w.transport))}, ${fmt(w.volume)} ${T('unit.m3')}</td></tr>
        <tr><td>${T('common.price')}</td><td>${fmt(w.price.min)} / <b>${fmt(w.price.avg)}</b> / ${fmt(w.price.max)} ${T('unit.cr')}</td></tr>
        ${w.owners.length ? `<tr><td>${T('common.soldBy')}</td><td>${w.owners.map(o => esc(Game.factionName(o))).join(', ')}</td></tr>` : ''}
        <tr><td>${T('common.tags')}</td><td class="small">${esc(w.tags.join(' '))}${w.tags.includes('noblueprint') || w.tags.includes('noplayerblueprint') ? ` · <span class="warn">${T('w.noBp')}</span>` : ''}</td></tr>
        ${mod ? `<tr><td>${T('st.thModule')}</td><td>${esc(Game.text(mod.name))} <button data-addfac="${esc(mod.macro)}">${T('w.addToSt')}</button></td></tr>` : ''}
      </tbody></table>
      ${Game.text(w.description) ? `<p class="small desc">${esc(Game.text(w.description))}</p>` : ''}
      <h3>${T('w.secProd')}</h3>${prods || `<p class="hint">${T('w.noProd')}</p>`}
      <h3>${T('w.secUsed')}</h3>${usersHtml}${foodHtml}`;
  }

  function render(root) {
    const groups = [...new Set([...Game.D.wares.values()].filter(w => (KINDS.find(k => k[0] === F.kind) || KINDS[0])[1](w)).map(w => w.group).filter(Boolean))]
      .sort((a, b) => ((Game.D.groups.get(a) || {}).tier || 99) - ((Game.D.groups.get(b) || {}).tier || 99) || Game.groupName(a).localeCompare(Game.groupName(b), I18n.locale()));
    const transports = [...new Set([...Game.D.wares.values()].map(w => w.transport).filter(Boolean))];
    const items = list();
    if (!F.sel || !Game.D.wares.has(F.sel)) F.sel = items[0] ? items[0].w.id : null;
    root.innerHTML = `<div class="wares">
      <section class="wlist">
        <div class="filters">
          <input id="wq" placeholder="${esc(T('w.search'))}" value="${esc(F.q)}">
          <select id="wkind">${KINDS.map(k => `<option value="${k[0]}" ${k[0] === F.kind ? 'selected' : ''}>${T('w.kind.' + k[0])}</option>`).join('')}</select>
          <select id="wgroup"><option value="">${T('common.allGroups')}</option>${groups.map(g => `<option value="${esc(g)}" ${g === F.group ? 'selected' : ''}>${esc(Game.groupName(g))}</option>`).join('')}</select>
          <select id="wtr"><option value="">${T('w.anyCargo')}</option>${transports.map(t => `<option value="${esc(t)}" ${t === F.transport ? 'selected' : ''}>${esc(trName(t))}</option>`).join('')}</select>
        </div>
        <table class="grid wtab"><thead><tr>
          <th data-wsort="name">${T('st.balWare')}</th><th data-wsort="group">${T('common.group')}</th><th data-wsort="volume">${T('unit.m3')}</th><th data-wsort="price">${T('common.price')}</th></tr></thead>
          <tbody>${items.slice(0, 600).map(({ w, name }) => `<tr class="${w.id === F.sel ? 'on' : ''}" data-ware="${esc(w.id)}"><td class="nm">${esc(name)}</td><td>${esc(Game.groupName(w.group))}</td><td>${fmt(w.volume)}</td><td>${fmt(w.price.avg)}</td></tr>`).join('')}</tbody></table>
        <p class="small">${items.length} ${T('unit.pcs')}${items.length > 600 ? T('w.shown600') : ''}</p>
      </section>
      <section class="wcard">${F.sel ? card(Game.D.wares.get(F.sel)) : `<p class="hint">${T('common.nothingDot')}</p>`}</section>
    </div>`;
  }

  // events from ui.js; true when handled
  function click(t, root) {
    const w = t.closest('[data-ware]');
    if (w) { F.sel = w.dataset.ware; if (!list().some(x => x.w.id === F.sel)) { F.kind = 'all'; F.group = ''; F.transport = ''; F.q = ''; } render(root); return true; }
    const s = t.closest('[data-wsort]');
    if (s) { F.sort = s.dataset.wsort; render(root); return true; }
    return false;
  }
  function change(t, root) {
    if (t.id === 'wkind') { F.kind = t.value; F.group = ''; render(root); return true; }
    if (t.id === 'wgroup') { F.group = t.value; render(root); return true; }
    if (t.id === 'wtr') { F.transport = t.value; render(root); return true; }
    return false;
  }
  function input(t, root) {
    if (t.id === 'wq') { F.q = t.value; const pos = t.selectionStart; render(root); const n = root.querySelector('#wq'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } return true; }
    return false;
  }

  return { render, click, change, input, F };
})();
