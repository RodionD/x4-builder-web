/*
  X4 Builder Web - interface. The station planner part of the original (page_ComplexList, page_ComplexProperies,
  page_ModulesList, page_BuildCosts): complexes of stations, modules with counts, workforce, the ware balance per
  period, storage and build costs.
*/
'use strict';

const UI = (() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = I18n.esc;
  const fmt = (v, d = 0) => I18n.fmt(v, d);
  const L = (k, v) => I18n.t(k, v);
  const sign = v => (v > 0 ? '+' : '') + fmt(v);

  const className = c => (I18n.STR['cls.' + c] ? L('cls.' + c) : c);
  const trName = t => (I18n.STR['tr.' + t] ? L('tr.' + t) : t);
  const PERIOD_KEYS = [[3600, 'period.h'], [600, 'period.10m'], [86400, 'period.d']];
  const periodName = p => { const x = PERIOD_KEYS.find(k => k[0] == p); return x ? L(x[1]) : ''; };

  const S = {
    settings: IO.loadSettings(),
    complexes: IO.loadComplexes().map(Planner.normComplex).filter(Boolean), // cleaned: an older import may have saved junk
    cur: null,       // complex id
    st: null,        // station id
    view: 'station', // station | total
    page: 'stations', // stations | one of PAGES
    filter: { q: '', cls: '', race: '', bp: false },
    loaded: false,
    gamePlans: [],
  };
  S.settings.period = S.settings.period || 3600;
  S.settings.price = S.settings.price || 'avg';
  S.settings.uiLang = ['auto', 'ru', 'en'].includes(S.settings.uiLang) ? S.settings.uiLang : 'auto';
  I18n.setMode(S.settings.uiLang);
  S.settings.lang = S.settings.lang || I18n.detectGameLang();

  // pages other than the station planner: {render(root), click(t, root), change(t, root), input(t, root)}
  const PAGES = { wares: Wares, mods: Mods, terraform: Terraform, factions: Factions, diplomacy: Diplomacy, ships: Ships, military: Military, savegame: Savegame, map: GalaxyMap };
  const page = () => PAGES[S.page] || null;
  // is this page still the shown one (an async page render checks it after its await before writing #main)
  const active = name => S.page === name;
  const save = () => { IO.saveComplexes(S.complexes); IO.saveSettings(S.settings); };
  const cx = () => S.complexes.find(c => c.id === S.cur) || null;
  const station = () => { const c = cx(); return c ? (c.stations.find(s => s.id === S.st) || c.stations[0] || null) : null; };

  // ---------- loading ----------
  let startStatus = { key: 'start.statusIdle', vars: null }, lastFolderName = null;
  function status(t) { startStatus = null; const e = $('#status'); if (e) e.textContent = t; }
  function statusKey(key, vars) { startStatus = { key, vars }; const e = $('#status'); if (e) e.textContent = L(key, vars); }

  async function collectFromHandle(dir) {
    const out = [];
    const take = async (h, rel) => { const f = await h.getFile(); f.relPath = rel; out.push(f); };
    for await (const [name, h] of dir.entries()) {
      const n = name.toLowerCase();
      if (h.kind === 'file' && (/\.(cat|dat)$/.test(n) || n === 'version.dat')) await take(h, name);
      if (h.kind === 'directory' && n === 'extensions') {
        for await (const [en, eh] of h.entries()) {
          if (eh.kind !== 'directory') continue;
          for await (const [fn, fh] of eh.entries()) {
            const f = fn.toLowerCase();
            if (fh.kind === 'file' && (/\.(cat|dat)$/.test(f) || f === 'content.xml')) await take(fh, `extensions/${en}/${fn}`);
          }
        }
      }
    }
    return out;
  }

  // the chosen game folder is kept (a directory handle in IndexedDB, Chromium browsers): the next visit opens it
  // at once while the browser still grants the access, else with one click; Firefox has no such handles
  const DB = { name: 'x4builderweb', store: 'handles' };
  function idb(mode, fn) {
    return new Promise((res, rej) => {
      if (!window.indexedDB) { res(null); return; }
      const r = indexedDB.open(DB.name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(DB.store);
      r.onerror = () => res(null);
      r.onsuccess = () => {
        const db = r.result;
        const tx = db.transaction(DB.store, mode);
        const q = fn(tx.objectStore(DB.store));
        tx.oncomplete = () => { db.close(); res(q && q.result !== undefined ? q.result : null); };
        tx.onerror = () => { db.close(); res(null); };
      };
    });
  }
  const saveHandle = h => idb('readwrite', st => st.put(h, 'game')).catch(() => null);
  const loadHandle = () => idb('readonly', st => st.get('game')).catch(() => null);

  async function openHandle(h, ask) {
    try {
      let p = await h.queryPermission({ mode: 'read' });
      if (p !== 'granted' && ask) p = await h.requestPermission({ mode: 'read' });
      if (p !== 'granted') return false;
      await startLoad(await collectFromHandle(h));
      return true;
    } catch (e) { statusKey('start.folderErr', { msg: e.message }); return false; }
  }

  async function pickFolder() {
    let list = null;
    if (window.showDirectoryPicker) {
      try {
        const h = await window.showDirectoryPicker({ id: 'x4game', mode: 'read' });
        await saveHandle(h);
        list = await collectFromHandle(h);
      } catch (e) { if (e.name === 'AbortError') return; list = null; }
    }
    if (!list) { $('#dirInput').click(); return; }
    await startLoad(list);
  }

  // on start: the kept folder, opened by itself or by one click
  async function resume() {
    if (!window.showDirectoryPicker) return;
    const h = await loadHandle();
    if (!h) return;
    lastFolderName = h.name;
    $('#lastFolder').hidden = false;
    $('#lastFolderBtn').textContent = L('start.openFolder', { name: h.name });
    $('#lastFolderBtn').onclick = () => openHandle(h, true);
    statusKey('start.openingFolder', { name: h.name });
    if (!(await openHandle(h, false))) statusKey('start.confirmFolder', { name: h.name });
  }

  async function startLoad(list) {
    if (!CatFS.setFiles(list)) {
      const msg = L('start.noArchives');
      if (S.loaded) toast(msg); else statusKey('start.noArchives');
      return;
    }
    // also when the folder is changed from inside the app: the start screen shows the progress
    $('#app').hidden = true; $('#start').hidden = false;
    $('#start').classList.add('busy');
    try {
      const enabled = S.settings.extensions ? new Set(S.settings.extensions) : null;
      const known = S.settings.extensionsKnown ? new Set(S.settings.extensionsKnown) : null;
      await CatFS.mount(enabled, status, known);
      await Game.loadAll(S.settings.lang, status);
      for (const p of Object.values(PAGES)) if (p.reset) p.reset();
      S.gamePlans = await IO.gamePlans().catch(() => []);
      S.loaded = true;
      if (!S.complexes.length) { const c = Planner.newComplex(L('default.myComplex')); S.complexes.push(c); }
      S.cur = S.cur || S.complexes[0].id;
      save();
      $('#start').hidden = true; $('#app').hidden = false;
      render();
    } catch (e) {
      console.error(e);
      statusKey('start.loadErr', { msg: e.message });
    } finally { $('#start').classList.remove('busy'); }
  }

  // ---------- rendering ----------
  function render() {
    renderTop(); renderSide();
    $('#pages').hidden = false;
    for (const b of document.querySelectorAll('[data-page]')) b.classList.toggle('on', b.dataset.page === S.page);
    if (page()) page().render($('#main')); else renderMain();
  }
  function toast(t) {
    const e = $('#toast'); e.textContent = t; e.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { e.hidden = true; }, 2500);
  }

  function renderPeriodOpts() {
    $('#period').innerHTML = PERIOD_KEYS.map(([v, k]) => `<option value="${v}" ${v == S.settings.period ? 'selected' : ''}>${L(k)}</option>`).join('');
  }
  function renderTop() {
    renderPeriodOpts();
    $('#priceMode').value = S.settings.price;
    $('#uiLang').value = S.settings.uiLang;
    $('#lang').value = S.settings.lang;
    $('#gameInfo').textContent = L('top.gameInfo', { modules: Game.D.modules.size, wares: Game.D.wares.size, exts: CatFS.extensions.filter(e => e.active).length });
  }

  function renderSide() {
    const list = S.complexes.map(c => `<li class="${c.id === S.cur ? 'on' : ''}" data-cx="${esc(c.id)}"><span>${esc(c.name)}</span><small>${L('side.stAbbr', { n: c.stations.length })}</small></li>`).join('');
    $('#cxList').innerHTML = list || `<li class="empty">${L('side.noComplexes')}</li>`;
    const q = ($('#planQ').value || '').toLowerCase();
    $('#plans').innerHTML = S.gamePlans.filter(p => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)).slice(0, 200)
      .map(p => `<li data-plan="${esc(p.id)}" title="${esc(p.id)}">${esc(Game.text(p.name) || p.id)}<small>${L('side.modAbbr', { n: p.modules.reduce((s, m) => s + m.count, 0) })}</small></li>`).join('') || '<li class="empty">—</li>';
  }

  function price(p) { return p ? p[S.settings.price] || 0 : 0; }

  function renderMain() {
    const c = cx();
    if (!c) { $('#main').innerHTML = `<p class="hint">${L('st.createLeft')}</p>`; return; }
    if (!c.stations.length) c.stations.push(Planner.newStation(L('default.stationN', { n: 1 })));
    if (!c.stations.find(s => s.id === S.st)) S.st = c.stations[0].id;
    const tabs = c.stations.map(s => `<button class="tab ${S.view === 'station' && s.id === S.st ? 'on' : ''}" data-st="${esc(s.id)}">${esc(s.name)}</button>`).join('');
    $('#main').innerHTML = `
      <div class="cxhead">
        <input id="cxName" value="${esc(c.name)}" aria-label="${esc(L('st.complexNameAria'))}">
        <div class="tabs">${tabs}<button class="tab add" data-act="addStation" title="${esc(L('st.addStationTitle'))}">+</button>
          <button class="tab ${S.view === 'total' ? 'on' : ''}" data-act="total">${L('st.totalTab')}</button></div>
      </div>
      <div id="body"></div>`;
    if (S.view === 'total') renderTotal(c); else renderStation(c, station());
  }

  function moduleRow(sm, i) {
    const m = Game.D.modules.get(sm.macro);
    if (!m) return `<tr class="missing"><td colspan="6">${L('st.missingGameMod', { macro: esc(sm.macro) })}</td><td><button data-rm="${i}">×</button></td></tr>`;
    let info = '';
    if (m.isProduction) info = m.queue.map(q => Game.wareName(q.ware)).join(', ') + (m.workforceMax ? ` · ${L('st.workersInfo', { n: m.workforceMax })}` : '');
    else if (m.class === 'habitation') info = `${Game.raceName(m.habRace)} · ${L('st.habBeds', { n: fmt(m.habCapacity) })}`;
    else if (m.cargoMax) info = `${(m.cargoTags || '').split(' ').map(trName).join(', ')} · ${fmt(m.cargoMax)} ${L('unit.m3')}`;
    // who sells the blueprint (the module ware's owners)
    if (m.owners && m.owners.length) info += (info ? ' · ' : '') + L('common.blueprint') + m.owners.map(o => { const f = Game.D.factions.get(o); return f && f.short ? Game.text(f.short) : Game.factionName(o); }).join(', ');
    const pi = partsText(m.parts);
    if (pi && !m.isProduction && m.class !== 'habitation' && m.class !== 'storage') info = pi;
    return `<tr class="${sm.enabled ? '' : 'off'}">
      <td><input type="checkbox" data-en="${i}" ${sm.enabled ? 'checked' : ''} title="${esc(L('st.enableMod'))}"></td>
      <td class="nm" title="${esc(m.macro)}">${esc(Game.text(m.name) || m.macro)}${m.ext ? ` <span class="tag">${esc(m.ext.replace('ego_dlc_', ''))}</span>` : ''}</td>
      <td>${esc(className(m.class))}</td>
      <td>${esc(Game.raceName(m.makerrace))}</td>
      <td class="cnt"><button data-dec="${i}">−</button><input type="number" min="0" value="${esc(sm.count)}" data-cnt="${i}"><button data-inc="${i}">+</button></td>
      <td class="info">${esc(info)}</td>
      <td><button data-rm="${i}" title="${esc(L('st.remove'))}">×</button></td></tr>`;
  }

  // turrets / shields / docks as short text: "турели L×2 M×4 · щиты M×2 · стыковка S×4 M×2"
  const SZ = { extralarge: 'XL', large: 'L', medium: 'M', small: 'S', dock_xl: 'XL', dock_l: 'L', dock_m: 'M', dock_s: 'S' };
  const ORDER = ['extralarge', 'large', 'medium', 'small', 'dock_xl', 'dock_l', 'dock_m', 'dock_s'];
  const sizes = o => ORDER.filter(k => o && o[k]).map(k => `${SZ[k]}×${fmt(o[k])}`).join(' ');
  function partsText(p) {
    if (!p) return '';
    const a = [];
    if (sizes(p.turret)) a.push(L('st.ptTurrets') + sizes(p.turret));
    if (sizes(p.shield)) a.push(L('st.ptShields') + sizes(p.shield));
    if (sizes(p.docks)) a.push(L('st.ptDocks') + sizes(p.docks));
    const inner = Object.keys(p.dockCapacity || {}).filter(k => (p.dockCapacity[k] || 0) > (p.docks[k] || 0));
    if (inner.length) a.push(L('st.ptHangar') + inner.map(k => `${SZ[k]}×${fmt(p.dockCapacity[k])}`).join(' '));
    if (p.drones) a.push(L('st.ptDrones') + fmt(p.drones));
    return a.join(' · ');
  }
  function partsTable(p) {
    const rows = [];
    const row = (name, o) => { const t = sizes(o); if (t) rows.push(`<tr><td>${name}</td><td>${t}</td></tr>`); };
    row(L('st.rowTurrets'), p.turret); row(L('st.rowShields'), p.shield); row(L('st.rowPads'), p.docks);
    const cap = {}; for (const k of Object.keys(p.dockCapacity)) cap[k] = p.dockCapacity[k];
    row(L('st.rowDockCap'), cap);
    if (p.drones) rows.push(`<tr><td>${L('st.rowDrones')}</td><td>${fmt(p.drones)}</td></tr>`);
    return rows.length ? `<h3>${L('st.secDefence')}</h3><table class="grid"><tbody>${rows.join('')}</tbody></table>` : '';
  }

  function balanceTable(balance) {
    const loc = I18n.locale();
    const rows = [...balance.values()].sort((a, b) => (a.net >= 0) - (b.net >= 0) || Game.wareName(a.id).localeCompare(Game.wareName(b.id), loc));
    if (!rows.length) return `<p class="hint">${L('st.noProd')}</p>`;
    let tv = 0;
    const body = rows.map(b => {
      const v = b.net * price(b.price); tv += v;
      return `<tr><td class="nm">${esc(Game.wareName(b.id))}</td><td>${fmt(b.produced)}</td><td>${fmt(b.consumed)}${b.food ? ` <small title="${esc(L('st.foodTip'))}">(${fmt(b.food)})</small>` : ''}${b.build ? ` <small title="${esc(L('st.buildTip'))}">[${fmt(b.build)}]</small>` : ''}</td>
        <td class="${b.net < 0 ? 'neg' : b.net > 0 ? 'pos' : ''}">${sign(b.net)}</td><td class="${v < 0 ? 'neg' : ''}">${fmt(v)}</td></tr>`;
    }).join('');
    return `<table class="grid bal"><thead><tr><th>${L('st.balWare')}</th><th>${L('st.balProd')}</th><th>${L('st.balCons')}</th><th>${L('st.balNet')}</th><th>${L('unit.cr')}</th></tr></thead>
      <tbody>${body}</tbody><tfoot><tr><td>${L('common.total')}</td><td></td><td></td><td></td><td class="${tv < 0 ? 'neg' : 'pos'}">${fmt(tv)}</td></tr></tfoot></table>`;
  }

  function costTable(buildcost, buildvalue, modPrice, time) {
    const loc = I18n.locale();
    const rows = [...buildcost].sort((a, b) => Game.wareName(a[0]).localeCompare(Game.wareName(b[0]), loc))
      .map(([id, a]) => { const w = Game.D.wares.get(id); return `<tr><td class="nm">${esc(Game.wareName(id))}</td><td>${fmt(a)}</td><td>${fmt(a * price(w && w.price))}</td></tr>`; }).join('');
    return `<table class="grid"><thead><tr><th>${L('st.costRes')}</th><th>${L('common.qty')}</th><th>${L('unit.cr')}</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td>${L('st.costBuildRes')}</td><td></td><td>${fmt(buildvalue[S.settings.price])}</td></tr>
      <tr><td>${L('st.costModPrice')}</td><td></td><td>${fmt(modPrice[S.settings.price])}</td></tr>
      ${time != null ? `<tr><td>${L('st.costTime')}</td><td colspan="2">${fmtTime(time)}</td></tr>` : ''}</tfoot></table>`;
  }
  const fmtTime = s => I18n.fmtTime(s);

  function renderStation(c, st) {
    // the ship building demand first: the balance below includes it
    if (st.shipOrders && st.shipOrders.length && Ships.api.loaded && Military.api.items().length) ShipBuild.compute(st);
    // the station's turrets and shields (their cost goes to the build cost)
    if (st.loadout && st.loadout.mode !== 'none') {
      if (StationLoadout.ready()) StationLoadout.compute(st);
      else StationLoadout.ensure(() => { if (S.page === 'stations' && station() === st) { save(); renderMain(); } });
    } else st.loadoutCalc = null;
    const r = Planner.calcStation(st, S.settings.period);
    const pname = periodName(S.settings.period);
    const rows = st.modules.map(moduleRow).join('');
    const wfRaces = r.races.map(x => `${esc(Game.raceName(x.race))}: ${fmt(r.spread[x.race] || 0)} / ${fmt(x.capacity)}`).join(', ');
    const demand = Expand.storageDemand(Planner.calcStation(st, 3600), Expand.storeHours(st));
    const storage = ['container', 'solid', 'liquid', 'condensate'].filter(t => r.storage.get(t) || demand.get(t)).map(t => {
      const cap = r.storage.get(t) || 0, need = demand.get(t) || 0;
      return `<tr><td>${trName(t)}</td><td>${fmt(cap)}</td><td>${fmt(need)}</td><td class="${cap < need ? 'neg' : 'pos'}">${need ? fmt(cap / need * 100) + '%' : '—'}</td></tr>`;
    }).join('');
    $('#body').innerHTML = `
      <div class="cols">
        <section class="modules">
          <div class="sthead">
            <input id="stName" value="${esc(st.name)}" aria-label="${esc(L('st.stationNameAria'))}">
            <button data-act="dupStation">${L('st.copyBtn')}</button><button data-act="delStation" class="danger">${L('st.delBtn')}</button>
            <button data-act="exportPlan" title="${esc(L('st.planBtnTitle'))}">${L('st.planBtn')}</button>
            ${window.showDirectoryPicker ? `<button data-act="exportPlanTo" title="${esc(L('st.planPickDirTitle'))}">…</button>` : ''}
            <button data-act="layout" title="${esc(L('st.layoutBtnTitle'))}">${L('st.layoutBtn')}</button>
            <label class="inl small" title="${esc(L('st.connectModsTitle'))}"><input type="checkbox" id="layOn" ${st.layoutOn !== false ? 'checked' : ''}> ${L('st.connectMods')}</label>
            <button data-act="expand" title="${esc(L('st.expandBtnTitle'))}">${L('st.expandBtn')}</button>
          </div>
          <div class="sthead small"><label class="inl" title="${esc(st.base ? L('st.extendTitleActive', { name: st.base.name, n: st.base.entries.length }) : L('st.extendTitleNew'))}"><input type="checkbox" id="stExtend" ${st.base && st.layoutMode !== 'scratch' ? 'checked' : ''}> ${L('st.extendCheck')}${st.base ? L('st.extendActive', { name: esc(st.base.name), n: st.base.entries.length }) : L('st.extendScratch')}</label>${st.base || !window.showDirectoryPicker ? '' : ` <button data-act="baseGrant" class="small" title="${esc(L('st.baseGrantTitle'))}">${L('st.baseGrant')}</button>`}</div>
          ${StationLoadout.html(st, loadoutRaces())}
          <table class="grid mods"><thead><tr><th></th><th>${L('st.thModule')}</th><th>${L('st.thType')}</th><th>${L('st.thRace')}</th><th>${L('st.thCount')}</th><th>${L('st.thInfo')}</th><th></th></tr></thead>
            <tbody>${rows || `<tr><td colspan="7" class="hint">${L('st.addFromBelow')}</td></tr>`}</tbody></table>
          ${r.missing.length ? `<p class="warn">${L('st.missingMods', { n: r.missing.length })}</p>` : ''}
          <div id="shipbuild" class="picker"></div>
          <div class="picker">
            <div class="filters">
              <input id="fq" placeholder="${esc(L('st.searchMod'))}" value="${esc(S.filter.q)}">
              <select id="fcls"><option value="">${L('common.allTypes')}</option>${['production', 'habitation', 'storage', 'dockarea', 'pier', 'defencemodule', 'welfaremodule', 'processingmodule', 'buildmodule', 'radar'].map(k => `<option value="${k}" ${S.filter.cls === k ? 'selected' : ''}>${className(k)}</option>`).join('')}</select>
              <select id="frace"><option value="">${L('common.allRaces')}</option>${raceOptions()}</select>
            </div>
            <ul id="pick" class="pick"></ul>
          </div>
        </section>
        <section class="results">
          <h3>${L('st.secWorkers')}</h3>
          <div class="wf">
            <label>${L('st.wfNeed')} <b>${fmt(r.need)}</b></label><label>${L('st.wfCap')} <b>${fmt(r.capacity)}</b></label>
            <label>${L('st.wfWorkers')} <input type="number" id="workers" min="0" value="${st.workers == null ? '' : esc(st.workers)}" placeholder="${fmt(r.workers)}" title="${esc(L('st.wfTitle'))}"></label>
            <label>${L('st.wfBonus')} <b>${fmt(r.effect * 100, 1)}%</b></label>
            <label>${L('st.sun')} <input type="number" id="sunlight" min="0" value="${esc(st.sunlight)}"></label>
            <label>${L('st.hull')} <input type="number" id="hull" min="0" max="100" value="${esc(st.hull)}"></label>
          </div>
          ${wfRaces ? `<p class="small">${wfRaces}</p>` : ''}
          ${r.need > r.capacity ? `<p class="warn">${L('st.habLack', { cap: fmt(r.capacity), need: fmt(r.need) })}</p>` : ''}
          <h3>${L('st.secBalance', { per: pname })}</h3>
          ${balanceTable(r.balance)}
          <div id="logistics"></div>
          ${storage ? `<h3>${L('st.secStorage')}</h3><table class="grid"><thead><tr><th>${L('st.thType')}</th><th>${L('st.stColVol')}</th><th title="${esc(L('st.stNeedTip', { h: Expand.storeHours(st) }))}">${L('st.stColNeed')}</th><th>${L('st.stColCov')}</th></tr></thead><tbody>${storage}</tbody></table>` : ''}
          ${partsTable(r.parts)}
          <h3>${L('st.secBuildCost')}</h3>
          ${costTable(r.buildcost, r.buildvalue, r.price, r.buildtime)}
        </section>
      </div>`;
    ShipBuild.render(st, $('#shipbuild'), () => { if (S.page === 'stations' && S.view === 'station' && station() === st) { save(); renderMain(); } });
    Logistics.render(st, $('#logistics'), () => { if (S.page === 'stations' && S.view === 'station' && station() === st) { save(); renderMain(); } });
    renderPick();
  }

  // races that make station turrets / shields (when the weapon data is loaded), else the main ones
  function loadoutRaces() {
    if (StationLoadout.ready()) {
      const s = new Set(Military.api.items().filter(w => w.kind === 'turret' && w.ware && w.race && !['xenon', 'khaak'].includes(w.race)).map(w => w.race));
      return [...s].sort((a, b) => Game.raceName(a).localeCompare(Game.raceName(b), I18n.locale()));
    }
    return ['argon', 'paranid', 'teladi', 'split', 'terran', 'boron'];
  }
  function raceOptions() {
    const races = new Set();
    for (const m of Game.D.modules.values()) if (m.makerrace) races.add(m.makerrace);
    return [...races].sort((a, b) => Game.raceName(a).localeCompare(Game.raceName(b), I18n.locale())).map(r => `<option value="${r}" ${S.filter.race === r ? 'selected' : ''}>${esc(Game.raceName(r))}</option>`).join('');
  }

  // the module list reaches down to the bottom of the window (at least 260 px), whatever is above it
  function fitPick() {
    const el = $('#pick');
    if (!el || el.dataset.userSized) return;
    const top = el.getBoundingClientRect().top + ($('#main').scrollTop || 0) - ($('#main').getBoundingClientRect().top || 0);
    const avail = $('#main').clientHeight - top - 28;
    el.style.height = Math.max(260, avail) + 'px';
  }
  function renderPick() {
    const q = S.filter.q.toLowerCase();
    const out = [];
    for (const m of Game.D.modules.values()) {
      if (S.filter.cls && m.class !== S.filter.cls) continue;
      if (S.filter.race && m.makerrace !== S.filter.race) continue;
      const name = Game.text(m.name) || m.macro;
      if (q) {
        const wares = m.queue.map(x => Game.wareName(x.ware)).join(' ');
        if (!(name.toLowerCase().includes(q) || m.macro.includes(q) || wares.toLowerCase().includes(q))) continue;
      }
      out.push([name, m]);
    }
    out.sort((a, b) => a[0].localeCompare(b[0], I18n.locale()));
    $('#pick').innerHTML = out.slice(0, 300).map(([name, m]) => `<li data-add="${esc(m.macro)}" title="${esc(m.macro)}">
      <span>${esc(name)}</span><small>${esc(className(m.class))} · ${esc(Game.raceName(m.makerrace))}${m.ext ? ' · ' + esc(m.ext.replace('ego_dlc_', '')) : ''}</small></li>`).join('')
      + (out.length > 300 ? `<li class="empty">${L('st.pickMore', { n: out.length - 300 })}</li>` : '') || `<li class="empty">${L('common.nothing')}</li>`;
    fitPick();
  }

  function renderTotal(c) {
    // the build cost as costTable: the resources and the yard price are two estimates of the same thing (the turrets and
    // shields are in both), so two columns, not their sum
    for (const s of c.stations) {
      if (s.shipOrders && s.shipOrders.length && Ships.api.loaded && Military.api.items().length) ShipBuild.compute(s);
      if (s.loadout && s.loadout.mode !== 'none' && StationLoadout.ready()) StationLoadout.compute(s);
      else if (!s.loadout || s.loadout.mode === 'none') s.loadoutCalc = null;
    }
    const res = Planner.calcComplex(c, S.settings.period);
    const pname = periodName(S.settings.period);
    const sts = c.stations.map((s, i) => { const r = res.stations[i]; return `<tr><td class="nm">${esc(s.name)}</td><td>${s.modules.reduce((a, m) => a + (m.count || 0), 0)}</td>
      <td>${fmt(r.workers)} / ${fmt(r.need)}</td><td>${fmt(r.effect * 100, 1)}%</td><td class="${r.value[S.settings.price] < 0 ? 'neg' : 'pos'}">${fmt(r.value[S.settings.price])}</td><td>${fmt(r.buildvalue[S.settings.price])}</td><td>${fmt(r.price[S.settings.price])}</td></tr>`; }).join('');
    $('#body').innerHTML = `<div class="cols"><section>
      <h3>${L('st.totStations')}</h3><table class="grid"><thead><tr><th>${L('st.totStation')}</th><th>${L('st.totModules')}</th><th>${L('st.secWorkers')}</th><th>${L('st.wfBonus')}</th><th>${L('st.totCrPer', { per: pname })}</th><th>${L('st.totResCost')}</th><th>${L('st.totShipCost')}</th></tr></thead><tbody>${sts}</tbody></table>
      <h3>${L('st.totBuildCost')}</h3>${costTable(res.total.buildcost, res.total.buildvalue, res.total.price, null)}
      </section><section class="results"><h3>${L('st.totBalance', { per: pname })}</h3>${balanceTable(res.total.balance)}</section></div>`;
  }

  // ---------- events ----------
  function changed() { save(); renderSide(); if (page()) page().render($('#main')); else renderMain(); }

  function onClick(e) {
    if (e.target.closest('#altPickBtn')) { e.preventDefault(); $('#dirInput').click(); return; }
    const pg = e.target.closest('[data-page]');
    if (pg && S.loaded) { S.page = pg.dataset.page; render(); return; }
    const af = e.target.closest('[data-addfac]');
    if (af) {
      const c = cx(), st = station();
      if (!c || !st) { toast(L('msg.createCxFirst')); return; }
      Planner.addModule(st, af.dataset.addfac); save();
      toast(`${Game.moduleName(af.dataset.addfac)} → ${c.name} / ${st.name}`);
      return;
    }
    // a ware link from another page opens it on the wares page
    const gw = e.target.closest('[data-goware]');
    if (gw) { e.preventDefault(); Wares.F.sel = gw.dataset.goware; Wares.F.kind = 'all'; Wares.F.group = ''; Wares.F.transport = ''; Wares.F.q = ''; S.page = 'wares'; render(); return; }
    if (page() && e.target.closest('#main')) {
      if (e.target.closest('a[href="#"]')) e.preventDefault();
      if (page().click(e.target, $('#main'))) return;
    }
    if (!page() && e.target.closest('#logistics')) {
      const st0 = station();
      if (st0 && Logistics.click(e.target, st0)) { changed(); return; }
    }
    if (!page() && e.target.closest('#shipbuild')) {
      const st0 = station();
      if (st0 && ShipBuild.click(e.target, st0)) {
        changed();
        // "everything for the building": the yard modules are in, now the expanding with its preview
        if (e.target.closest('[data-sball]')) { const s1 = station(); showExpand(s1); calcExpand(); }
        return;
      }
    }
    if (page() && e.target.closest('[data-cx]')) { S.cur = e.target.closest('[data-cx]').dataset.cx; S.st = null; save(); renderSide(); toast(L('msg.addedToCx', { name: cx().name })); return; }
    const t = e.target.closest('[data-cx],[data-st],[data-act],[data-add],[data-rm],[data-inc],[data-dec],[data-plan]');
    if (!t) return;
    const c = cx(), st = station();
    if (t.dataset.cx) { S.cur = t.dataset.cx; S.view = 'station'; S.st = null; changed(); return; }
    if (t.dataset.st) { S.st = t.dataset.st; S.view = 'station'; renderMain(); return; }
    if (t.dataset.add && st) { Planner.addModule(st, t.dataset.add); changed(); return; }
    if (t.dataset.rm != null && st) { st.modules.splice(+t.dataset.rm, 1); changed(); return; }
    if (t.dataset.inc != null && st) { st.modules[+t.dataset.inc].count++; changed(); return; }
    if (t.dataset.dec != null && st) { const m = st.modules[+t.dataset.dec]; m.count = Math.max(0, m.count - 1); changed(); return; }
    if (t.dataset.plan) {
      const p = S.gamePlans.find(x => x.id === t.dataset.plan);
      if (p && c) { const s = Planner.newStation(Game.text(p.name) || p.id); for (const m of p.modules) Planner.addModule(s, m.macro, m.count); c.stations.push(s); S.st = s.id; S.view = 'station'; S.page = 'stations'; render(); save(); }
      return;
    }
    switch (t.dataset.act) {
      case 'newCx': { const n = Planner.newComplex(L('default.complexN', { n: S.complexes.length + 1 })); S.complexes.push(n); S.cur = n.id; S.view = 'station'; changed(); break; }
      case 'delCx': if (c && confirm(L('msg.delCxConfirm', { name: c.name }))) { S.complexes = S.complexes.filter(x => x !== c); S.cur = S.complexes[0] ? S.complexes[0].id : null; changed(); } break;
      case 'dupCx': if (c) { const n = JSON.parse(JSON.stringify(c)); n.id = Planner.uid(); n.name += L('default.copySuffix'); n.stations.forEach(s => (s.id = Planner.uid())); S.complexes.push(n); S.cur = n.id; changed(); } break;
      case 'exportCx': if (c) IO.download(`${(String(c.name || L('default.complex')).replace(/[\\/:*?"<>|]+/g, '_').trim() || L('default.complex'))}.x4builder.json`, JSON.stringify({ format: 'x4builderweb', version: 1, complexes: [c] }, null, 1)); break;
      case 'exportAll': IO.download('x4builder-complexes.json', JSON.stringify({ format: 'x4builderweb', version: 1, complexes: S.complexes }, null, 1)); break;
      case 'importCx': importCx(); break;
      case 'importPlans': importPlans(); break;
      case 'addStation': if (c) { const s = Planner.newStation(L('default.stationN', { n: c.stations.length + 1 })); c.stations.push(s); S.st = s.id; S.view = 'station'; changed(); } break;
      case 'dupStation': if (c && st) { const s = JSON.parse(JSON.stringify(st)); s.id = Planner.uid(); s.name += L('default.copySuffix'); c.stations.push(s); S.st = s.id; changed(); } break;
      case 'delStation': if (c && st && confirm(L('msg.delStConfirm', { name: st.name }))) { c.stations = c.stations.filter(x => x !== st); S.st = null; changed(); } break;
      case 'total': S.view = 'total'; renderMain(); break;
      case 'exportPlan':
      case 'exportPlanTo':
        if (st) savePlanUI(st, t.dataset.act === 'exportPlanTo');
        break;
      case 'layout': if (st) showLayout(st); break;
      case 'baseLoad': if (st) loadBase(st, false, !!st.base); break;
      case 'baseGrant': if (st) IO.grantPlans().then(ok => { if (ok) loadBase(st, false); else toast(L('msg.plansAccessDenied')); }); break;
      case 'planDir': $('#planDirInput').click(); break;
      case 'baseOpen': if (st) loadBase(st, false, true); else alert(L('msg.openStationFirst')); break;
      case 'baseOff': if (st && confirm(L('msg.baseOffConfirm'))) { delete st.base; delete st.layoutMode; changed(); } break;
      case 'extensions': showExtensions(); break;
      case 'expand': if (st) showExpand(st); break;
      case 'reload': pickFolder(); break;
    }
  }

  function onInput(e) {
    const t = e.target, c = cx(), st = station();
    if (page() && page().input(t, $('#main'))) return;
    if (!page() && ShipBuild.input(t)) { const pos = t.selectionStart; renderMain(); const n = $('#sbq'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } return; }
    if (t.id === 'fq') { S.filter.q = t.value; renderPick(); return; }
    if (t.id === 'planQ') { renderSide(); return; }
  }

  function applyUiLang(val) {
    S.settings.uiLang = val;
    save();
    I18n.setMode(val);
    I18n.applyDOM();
    renderPeriodOpts();
    if (!S.loaded) {
      if (lastFolderName && $('#lastFolderBtn')) $('#lastFolderBtn').textContent = L('start.openFolder', { name: lastFolderName });
      if (startStatus && startStatus.key) statusKey(startStatus.key, startStatus.vars);
      return;
    }
    render();
    if ($('#extDlg').open) showExtensions();
    if ($('#layDlg').open && station()) showLayout(station());
    if ($('#expDlg').open) { const had = !!(EX && EX.result); renderExpand(); if (had) calcExpand(); }
  }

  function onChange(e) {
    const t = e.target, c = cx(), st = station();
    if (t.id === 'uiLang') { applyUiLang(t.value); return; }
    if (page() && page().change(t, $('#main'))) return;
    if (!page() && t.closest && t.closest('#shipbuild') && st && ShipBuild.change(t, st)) { changed(); return; }
    if (!page() && t.closest && t.closest('#logistics') && st && Logistics.change(t, st)) { changed(); return; }
    if (t.id === 'cxName' && c) { c.name = t.value || L('default.complex'); save(); renderSide(); return; }
    if (t.id === 'stName' && st) { st.name = t.value || L('default.station'); changed(); return; }
    if (t.id === 'stExtend' && st) {
      if (t.checked && !st.base) { t.checked = false; loadBase(st, false); return; }
      st.layoutMode = t.checked ? 'extend' : 'scratch'; changed(); return;
    }
    if (t.id === 'fcls') { S.filter.cls = t.value; renderPick(); return; }
    if (t.id === 'frace') { S.filter.race = t.value; renderPick(); return; }
    if (t.dataset.en != null && st) { st.modules[+t.dataset.en].enabled = t.checked; changed(); return; }
    if (t.dataset.cnt != null && st) { st.modules[+t.dataset.cnt].count = Math.max(0, parseInt(t.value, 10) || 0); changed(); return; }
    if (t.id === 'layOn' && st) { st.layoutOn = t.checked; save(); return; }
    if ((t.id === 'ldMode' || t.id === 'ldRace' || t.id === 'ldMissile') && st) {
      st.loadout = Object.assign({ mode: 'none', race: 'argon' }, st.loadout || {});
      if (t.id === 'ldMode') st.loadout.mode = t.value; else if (t.id === 'ldMissile') st.loadout.missile = t.checked; else st.loadout.race = t.value;
      changed(); return;
    }
    if ((t.id === 'ldMisRate' || t.id === 'ldDroneRate') && st) {
      st.loadout = Object.assign({ mode: 'none', race: 'argon' }, st.loadout || {});
      const v = Math.max(0, parseInt(t.value, 10) || 0);
      if (t.id === 'ldMisRate') st.loadout.misRate = v; else st.loadout.droneRate = v;
      changed(); return;
    }
    if (t.id === 'workers' && st) { st.workers = t.value === '' ? null : Math.max(0, parseInt(t.value, 10) || 0); changed(); return; }
    if (t.id === 'sunlight' && st) { st.sunlight = Math.max(0, parseFloat(t.value) || 0); changed(); return; }
    if (t.id === 'hull' && st) { st.hull = Math.min(100, Math.max(0, parseFloat(t.value) || 0)); changed(); return; }
    if (t.id === 'period') { S.settings.period = +t.value; changed(); return; }
    if (t.id === 'priceMode') { S.settings.price = t.value; changed(); return; }
    if (t.id === 'lang') { S.settings.lang = t.value; save(); Terraform.reset(); Game.loadTexts(t.value, () => {}).then(render).catch(err => toast(L('err.langLoad', { msg: err.message }))); return; }
  }

  async function importCx() {
    const f = await IO.pickFile('.json,application/json');
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const list = Array.isArray(data) ? data : data.complexes || [data];
      let n = 0;
      for (const c0 of list) {
        // only the known fields, of the right types: the file's values go into the page and the calculation
        const c = Planner.normComplex(c0);
        if (!c) continue;
        c.id = Planner.uid(); c.stations.forEach(s => (s.id = Planner.uid()));
        S.complexes.push(c); S.cur = c.id; n++;
      }
      changed(); alert(L('msg.loadedComplexes', { n }));
    } catch (e) { alert(L('msg.readFileErr', { msg: e.message })); }
  }

  async function importPlans() {
    const f = await IO.pickFile('.xml,application/xml,text/xml');
    if (!f) return;
    try {
      const plans = IO.parsePlans(await f.text());
      if (!plans.length) { alert(L('msg.noPlansInFile')); return; }
      const c = Planner.newComplex(f.name.replace(/\.xml$/i, ''));
      // the plan's entries are kept as the base: the layout can then change the plan instead of building from scratch
      c.stations = plans.map(p => { const s = Planner.newStation(p.name); for (const m of p.modules) Planner.addModule(s, m.macro, m.count);
        if (p.base && p.base.length) { s.base = { name: p.name, entries: p.base }; s.layoutMode = 'extend'; } return s; });
      S.complexes.push(c); S.cur = c.id; S.view = 'station'; S.st = null; changed();
    } catch (e) { alert(L('msg.readPlanErr', { msg: e.message })); }
  }

  function showExtensions() {
    const d = $('#extDlg');
    d.querySelector('ul').innerHTML = CatFS.extensions.map(e => `<li><label><input type="checkbox" value="${esc(e.id)}" ${e.active ? 'checked' : ''} ${e.hasData ? '' : 'disabled'}>
      ${esc(e.name)} <small>${esc(e.id)}${e.version ? ' · ' + esc(e.version) : ''}${e.hasData ? '' : ' · ' + L('dlg.noData')}</small></label></li>`).join('');
    d.showModal();
  }

  async function applyExtensions() {
    const ids = [...$('#extDlg').querySelectorAll('input:checked')].map(i => i.value);
    S.settings.extensions = ids;
    S.settings.extensionsKnown = CatFS.extensions.map(e => e.id);
    save();
    $('#extDlg').close();
    $('#app').hidden = true; $('#start').hidden = false;
    $('#start').classList.add('busy');
    try {
      await CatFS.mount(new Set(ids), status, new Set(S.settings.extensionsKnown));
      await Game.loadAll(S.settings.lang, status);
      for (const p of Object.values(PAGES)) if (p.reset) p.reset();
      S.gamePlans = await IO.gamePlans().catch(() => []);
      $('#start').hidden = true; $('#app').hidden = false; render();
    } catch (e) { statusKey('start.loadErr', { msg: e.message }); }
    finally { $('#start').classList.remove('busy'); }
  }

  // ---------- plan and layout ----------
  // the modules of the base plan the station has fewer of (they stay anyway: the plan is not changed)
  function baseMissing(st) {
    const need = new Map();
    for (const e of st.base.entries) if (!Game.isConnector(e.macro)) need.set(e.macro, (need.get(e.macro) || 0) + 1);
    const out = [];
    for (const [m, n] of need) { const have = st.modules.filter(x => x.macro === m && x.enabled).reduce((t, x) => t + x.count, 0); if (have < n) out.push(m); }
    return out;
  }
  // a game plan (XML) as the base of the station: its entries stay, the station gets at least its modules
  // own: the station's plan file in the plans folder first (the plan the station was saved as); else / pick: a file
  async function loadBase(st, preview = true, pick = false) {
    let text = null;
    if (!pick) {
      const own = await IO.readOwnPlan(st);
      if (own.text != null) text = own.text;
      else { toast(L('msg.baseReadErr', { name: own.name, err: own.error })); if (S.page === 'stations' && S.view === 'station' && station() === st) renderMain(); return; }
    }
    if (text == null) {
      const f = await IO.pickFile('.xml,application/xml,text/xml');
      if (!f) return;
      text = await f.text();
    }
    try {
      const plans = IO.parsePlans(text).filter(p => p.base && p.base.length);
      if (!plans.length) { alert(L('msg.noModulePlansInFile')); return; }
      const p = plans.find(x => x.name === st.name) || plans[0];
      st.base = { name: p.name, entries: p.base }; st.layoutMode = 'extend';
      for (const m of p.modules) {
        const have = st.modules.filter(x => x.macro === m.macro && x.enabled).reduce((t, x) => t + x.count, 0);
        if (have < m.count) Planner.addModule(st, m.macro, m.count - have);
      }
      save();
      if (S.page === 'stations' && S.view === 'station' && station() === st) renderMain();
      if (preview) showLayout(st); else toast(L('msg.baseLoaded', { name: p.name, n: p.base.length }));
    } catch (e) { alert(L('msg.readPlanErr', { msg: e.message })); }
  }
  function savePlanUI(st, change) {
    toast(L('msg.layingOut'));
    IO.savePlan(st, change, t => toast(t)).then(r => {
      if (!r) return;
      save();
      if (S.page === 'stations' && S.view === 'station' && station() === st) renderMain(); // the saved plan is the station's base now (io.savePlan)
      const L0 = r.L;
      const extra = L0 ? L('msg.planExtra', {
        placed: L0.entries.length - L0.connectors,
        conns: L0.connectors ? L('msg.planConns', { n: L0.connectors }) : '',
        unplaced: L0.unplaced.length ? L('msg.planUnplaced', { n: L0.unplaced.length }) : '',
      }) : '';
      toast((r.where === 'folder' ? L('msg.planSavedFolder', { name: r.name, folder: r.folder }) : L('msg.planSavedDownload', { name: r.name })) + extra + L('msg.planUsage'));
    }).catch(e => toast(L('msg.planSaveErr', { msg: e.message })));
  }
  // the layout preview: 3D WebGL view (simplified by default, full XMF meshes on demand) + 2D projections
  let layoutSeq = 0, view3d = null, viewMode = 'simple';
  const closeView3d = () => { if (view3d) { view3d.destroy(); view3d = null; } };
  async function showLayout(st) {
    const seq = ++layoutSeq;
    const d = $('#layDlg');
    closeView3d();
    $('#layBody').innerHTML = `<p class="hint">${L('lay.working')}</p>`;
    $('#laySave').disabled = true;
    $('#laySave').onclick = () => { d.close(); savePlanUI(st, false); };
    if (!d.open) d.showModal();
    await StationLoadout.prepare(st);
    if (seq !== layoutSeq || !d.open) return;
    const Lay = await Layout.make(st, t => { if (seq === layoutSeq) $('#layBody').innerHTML = `<p class="hint">${esc(t)}</p>`; });
    if (seq !== layoutSeq || !d.open) return;
    $('#laySave').disabled = false;
    const view = (ax, ay, title) => {
      const xs = Lay.entries.flatMap(e => [e.box.lo[ax], e.box.hi[ax]]), ys = Lay.entries.flatMap(e => [e.box.lo[ay], e.box.hi[ay]]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), pad = 200;
      const rects = Lay.entries.map(e => {
        const m = Game.D.modules.get(e.macro), cls = e.connector ? 'c' : m && (m.class === 'dockarea' || m.class === 'pier' || m.class === 'buildmodule') ? 'd' : m && m.class === 'habitation' ? 'h' : m && m.class === 'storage' ? 's' : 'p';
        const y = -e.box.hi[ay];
        return `<rect class="${cls}" x="${e.box.lo[ax]}" y="${y}" width="${e.box.hi[ax] - e.box.lo[ax]}" height="${e.box.hi[ay] - e.box.lo[ay]}"><title>${esc(Game.moduleName(e.macro))}</title></rect>`;
      }).join('');
      return `<figure><figcaption>${title}</figcaption><svg class="lay" viewBox="${x0 - pad} ${-y1 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}">${rects}</svg></figure>`;
    };
    const km = v => fmt(v / 1000, 1);
    const ci = Lay.connectorMacro ? Layout.connectorInfo(Lay.connectorMacro) : null;
    const auto = Layout.stationRace(st);
    const nb = st.base ? st.base.entries.filter(e => !Game.isConnector(e.macro)).length : 0;
    const modeSel = `<fieldset><legend>${L('lay.legend')}</legend>${st.base ? `
        <label class="inl"><input type="radio" name="layMode" value="extend" ${st.layoutMode !== 'scratch' ? 'checked' : ''}>${L('lay.modeExtend', { name: esc(st.base.name), nb })}</label><br>
        <label class="inl"><input type="radio" name="layMode" value="scratch" ${st.layoutMode === 'scratch' ? 'checked' : ''}>${L('lay.modeScratch')}</label>
        <button id="layBaseOff" class="small">${L('lay.baseOff')}</button>` : `<span class="small">${L('lay.scratchNote')}</span>`}
        <button id="layBaseLoad" class="small">${st.base ? L('lay.baseOther') : L('lay.baseLoad')}</button></fieldset>`;
    const raceSel = `<label class="inl">${L('lay.connectors')}<select id="layConnRace"><option value="">${L('lay.autoRace', { race: esc(Game.raceName(auto)) })}</option>${Object.keys(Layout.crosses()).sort((a, b) => Game.raceName(a).localeCompare(Game.raceName(b), I18n.locale()))
      .map(r => `<option value="${r}" ${st.connRace === r ? 'selected' : ''}>${esc(Game.raceName(r))}</option>`).join('')}</select></label>`;
    const has3d = typeof Viewer3D !== 'undefined' && Lay.entries.length;
    if (!has3d && viewMode !== '2d') viewMode = 'simple';
    const baseConns = Lay.base ? Lay.entries.slice(0, Lay.base).filter(e => e.connector).length : 0;
    const newConns = Lay.connectors - baseConns;
    const newMods = Lay.entries.length - Lay.base - newConns;
    const connCost = ci && ci.price ? `, ≈ ${fmt(ci.price.avg * Lay.connectors)} ${L('unit.cr')}` : '';
    const statsConns = Lay.connectors ? L('lay.statsConns', { n: Lay.connectors, name: esc(ci ? ci.name : Lay.connectorMacro), cost: connCost }) : '';
    $('#layBody').innerHTML = modeSel + (!Lay.entries.length ? `<p class="hint">${L('lay.noDockable')}</p>` : `
      ${Lay.base ? `<p class="small">${L('lay.extendSummary', { base: Lay.base, newMods, newConns })}${(() => { const miss = baseMissing(st); return miss.length ? ` <span class="warn">${L('lay.baseMissing', { mods: miss.map(x => esc(Game.moduleName(x))).join(', ') })}</span>` : ''; })()}</p>` : ''}
      <p>${raceSel}${ci ? ` <span class="small">${esc(ci.name)}${ci.owners.length ? ' · ' + L('common.blueprint') + esc(ci.owners.map(o => Game.factionName(o)).join(', ')) : ''}</span>` : ''}</p>
      <p>${L('lay.statsLine', { mods: Lay.entries.length - Lay.connectors, conns: statsConns, x: km(Lay.size[0]), y: km(Lay.size[1]), z: km(Lay.size[2]) })}${Math.max(...Lay.size) > 20000 ? ` <span class="warn">${L('lay.plotWarn')}</span>` : ''}
        ${Lay.unplaced.length ? `<br><span class="warn">${L('lay.unplacedWarn', { mods: Lay.unplaced.map(m => esc(Game.moduleName(m))).join(', ') })}</span>` : ''}</p>
      <div class="laybar">
        <span class="laytabs">
          <button data-lview="simple" class="${viewMode === 'simple' ? 'on' : ''}">${L('lay.viewSimple')}</button>
          <button data-lview="full" class="${viewMode === 'full' ? 'on' : ''}" title="${esc(L('lay.viewFullTitle'))}">${L('lay.viewFull')}</button>
          <button data-lview="2d" class="${viewMode === '2d' ? 'on' : ''}">${L('lay.view2d')}</button>
        </span>
        <span id="lay3dCtl" ${viewMode === '2d' ? 'hidden' : ''}>
          <button data-lcam="iso">${L('lay.camIso')}</button><button data-lcam="top">${L('lay.camTop')}</button><button data-lcam="side">${L('lay.camSide')}</button>
          <label class="inl small"><input type="checkbox" id="layBoxes"> ${L('lay.boxes')}</label>
          <label class="inl small"><input type="checkbox" id="layGrid" checked> ${L('lay.grid')}</label>
          <span id="lay3dStatus" class="small"></span>
        </span>
      </div>
      <div id="lay3dWrap" ${viewMode === '2d' ? 'hidden' : ''}><canvas id="lay3d" class="lay3d"></canvas><p class="small">${L('lay.controls')}</p></div>
      <div id="lay2dWrap" class="lays" ${viewMode === '2d' ? '' : 'hidden'}>${view(0, 2, L('lay.topView'))}${view(0, 1, L('lay.sideView'))}</div>
      <p class="small"><span class="lg"><i class="p"></i>${L('lay.lgProd')}</span> <span class="lg"><i class="h"></i>${L('lay.lgHab')}</span> <span class="lg"><i class="s"></i>${L('lay.lgStore')}</span> <span class="lg"><i class="d"></i>${L('lay.lgDock')}</span> <span class="lg"><i class="c"></i>${L('lay.lgConn')}</span>
        ${L('lay.snapNote')}</p>`);
    if (has3d) {
      view3d = Viewer3D.createViewport($('#lay3d'), Lay);
      const applyMode = m => {
        viewMode = m;
        d.querySelectorAll('[data-lview]').forEach(b => b.classList.toggle('on', b.dataset.lview === m));
        $('#lay3dWrap').hidden = m === '2d';
        $('#lay3dCtl').hidden = m === '2d';
        $('#lay2dWrap').hidden = m !== '2d';
        if (m === '2d') return;
        if (!view3d) { $('#lay3dStatus').textContent = L('lay.noWebGL'); return; }
        $('#lay3dStatus').textContent = m === 'full' ? L('lay.loadingMeshes') : '';
        view3d.setMode(m, (done, total) => {
          if (seq === layoutSeq && d.open && viewMode === 'full') {
            $('#lay3dStatus').textContent = done < total ? L('lay.meshesProgress', { done, total }) : '';
          }
        }).catch(() => { if ($('#lay3dStatus')) $('#lay3dStatus').textContent = L('lay.meshesErr'); });
      };
      d.querySelectorAll('[data-lview]').forEach(b => { b.onclick = () => applyMode(b.dataset.lview); });
      d.querySelectorAll('[data-lcam]').forEach(b => { b.onclick = () => view3d && view3d.setCamera(b.dataset.lcam); });
      $('#layBoxes').onchange = e => view3d && view3d.setBoxes(e.target.checked);
      $('#layGrid').onchange = e => view3d && view3d.setGrid(e.target.checked);
      if (viewMode !== '2d') applyMode(viewMode);
    }
    d.querySelectorAll('[name=layMode]').forEach(r => { r.onchange = () => { st.layoutMode = r.value; save(); showLayout(st); }; });
    if ($('#layBaseOff')) $('#layBaseOff').onclick = () => { if (confirm(L('msg.baseOffConfirm'))) { delete st.base; delete st.layoutMode; save(); showLayout(st); } };
    $('#layBaseLoad').onclick = () => loadBase(st, true, !!st.base);
    if ($('#layConnRace')) $('#layConnRace').onchange = e => { st.connRace = e.target.value || null; save(); showLayout(st); };
    $('#laySave').onclick = () => { d.close(); savePlanUI(st, false); };
  }

  // ---------- station expanding ----------
  let EX = null; // {st, opt, result}
  function showExpand(st) {
    EX = { st, opt: Expand.options(st, EX && EX.st === st ? EX.opt : null), result: null };
    renderExpand();
    $('#expResult').innerHTML = '';
    $('#expApply').disabled = true;
    $('#expDlg').showModal();
  }
  function renderExpand() {
    const o = EX.opt;
    const loc = I18n.locale();
    const raceSel = (id, races, val) => `<select id="${id}">${races.sort((a, b) => Game.raceName(a).localeCompare(Game.raceName(b), loc)).map(r => `<option value="${r}" ${r === val ? 'selected' : ''}>${esc(Game.raceName(r))}</option>`).join('')}</select>`;
    const res = [...o.resources.values()].sort((a, b) => (a.ref === 'workforce') - (b.ref === 'workforce') || Game.wareName(a.id).localeCompare(Game.wareName(b.id), loc));
    $('#expBody').innerHTML = `
      <fieldset><legend><label><input type="checkbox" id="exWf" ${o.workforce ? 'checked' : ''}> ${L('exp.wfLegend')}</label></legend>
        ${L('exp.wfRace')} ${raceSel('exHabRace', Expand.habRaces(), o.habRace)}</fieldset>
      ${o.shipMods ? `<fieldset><legend><label><input type="checkbox" id="exShipMods" ${o.shipMods.on ? 'checked' : ''}> ${L('exp.shipModsLegend')}</label></legend>
        ${o.shipMods.list.length ? L('exp.shipModsLack', { list: o.shipMods.list.map(([m, n]) => esc(Game.moduleName(m)) + ' ×' + n).join(', ') }) : L('exp.shipModsOk')}</fieldset>` : ''}
      ${o.alloy ? `<fieldset><legend><label><input type="checkbox" id="exAlloy" ${o.alloy.on ? 'checked' : ''}> ${L('exp.alloyLegend')}</label></legend>
        ${L('exp.alloyBody', { mod: esc(Game.moduleName(o.alloy.macro)) })}
        <input type="number" id="exAlloyN" min="1" max="50" step="1" value="${esc(o.alloy.n)}" style="width:4em">
        ${L('exp.alloyAfterCount', { mod: esc(Game.moduleName(o.alloy.macro)) })}
        <div class="small">${L('exp.alloyHint')}
        ${o.alloy.full ? L('exp.alloyEst', { val: fmt(o.alloy.value), n: o.alloy.full }) : L('exp.alloyNoOrders')}</div></fieldset>` : ''}
      <fieldset><legend><label><input type="checkbox" id="exRes" ${o.resourcesOn ? 'checked' : ''}> ${L('exp.resLegend')}</label></legend>
        <div class="small" style="margin-bottom:4px"><label class="inl">${L('exp.priReserve')} <input type="number" id="exPriRes" min="0" max="100" step="5" value="${esc(o.primaryReserve)}" style="width:4em">%</label></div>
        ${res.length ? `<table class="grid"><tbody>${res.map(x => `<tr><td><input type="checkbox" data-exr="${esc(x.id)}" ${x.enabled ? 'checked' : ''}></td>
          <td class="nm">${esc(Game.wareName(x.id))}${x.ref === 'workforce' ? ` <small>${L('exp.refWorkforce')}</small>` : x.ref === 'alloy' ? ` <small>${L('exp.refAlloy')}</small>` : ''}</td>
          <td>${x.methods.length > 1 ? `<select data-exm="${esc(x.id)}">${x.methods.map(m => `<option value="${esc(m)}" ${m === x.method ? 'selected' : ''}>${esc(Game.text(Game.production(x.id, m).name) || m)}</option>`).join('')}</select>` : esc(Game.text(Game.production(x.id, x.method).name) || x.method)}</td>
          <td class="small">${(() => { const fm = Expand.factory(x.id, x.method); return fm ? esc(Game.moduleName(fm.macro)) + (fm.owners && fm.owners.length ? ` <span title="${esc(L('exp.bpOwnerTitle'))}">· ${L('common.blueprint')}${esc(fm.owners.map(o => Game.factionName(o)).join(', '))}</span>` : '') : ''; })()}</td></tr>`).join('')}</tbody></table>` : `<p class="hint">${L('exp.noDeficit')}</p>`}</fieldset>
      <fieldset><legend><label><input type="checkbox" id="exSt" ${o.storagesOn ? 'checked' : ''}> ${L('exp.storeLegend')}</label></legend>
        ${L('exp.storeReserve', { input: `<input type="number" id="exStHours" min="1" max="48" step="1" value="${esc(o.storageHours)}" style="width:4em">` })}<br>
        ${L('exp.storeRace')} ${raceSel('exStRace', Expand.storageRaces(), o.storageRace)}
        ${o.transports.map(t => `<label class="inl"><input type="checkbox" data-ext="${esc(t.id)}" ${t.enabled ? 'checked' : ''}> ${esc(trName(t.id))}</label>`).join('')}</fieldset>
      <fieldset><legend>${L('exp.dockLegend')}</legend>
        <label class="inl"><input type="checkbox" id="exDock" ${o.dockOn ? 'checked' : ''}> ${L('exp.dockSM')}</label>
        <label class="inl"><input type="checkbox" id="exPier" ${o.pierOn ? 'checked' : ''}> ${L('exp.pierLXL')}</label>
        <span class="inl">${L('exp.dockRace')} ${raceSel('exDockRace', Expand.dockRaces(), o.dockRace)}</span></fieldset>`;
  }
  function readExpand() {
    const o = EX.opt, d = $('#expDlg');
    o.workforce = $('#exWf').checked; o.habRace = $('#exHabRace').value;
    if (o.shipMods) o.shipMods.on = $('#exShipMods').checked;
    if (o.alloy) { o.alloy.on = $('#exAlloy').checked; o.alloy.n = Math.max(1, Math.min(50, parseInt($('#exAlloyN').value, 10) || 1)); }
    o.resourcesOn = $('#exRes').checked;
    o.primaryReserve = Math.max(0, Math.min(100, parseInt($('#exPriRes').value, 10) || 0)); EX.st.primaryReserve = o.primaryReserve;
    o.storagesOn = $('#exSt').checked; o.storageHours = Math.max(1, Math.min(48, parseInt($('#exStHours').value, 10) || 3)); EX.st.storageHours = o.storageHours; o.storageRace = $('#exStRace').value;
    o.dockOn = $('#exDock').checked; o.pierOn = $('#exPier').checked; o.dockRace = $('#exDockRace').value;
    d.querySelectorAll('[data-exr]').forEach(i => { o.resources.get(i.dataset.exr).enabled = i.checked; });
    d.querySelectorAll('[data-exm]').forEach(i => { o.resources.get(i.dataset.exm).method = i.value; });
    d.querySelectorAll('[data-ext]').forEach(i => { const t = o.transports.find(x => x.id === i.dataset.ext); if (t) t.enabled = i.checked; });
    o.transportsOff = new Set(o.transports.filter(t => !t.enabled).map(t => t.id));
  }
  function calcExpand() {
    readExpand();
    const opt = Object.assign({}, EX.opt, { transports: EX.opt.transports.map(t => Object.assign({}, t)) });
    EX.result = Expand.run(EX.st, opt);
    const a = [...EX.result.added];
    const r = Planner.calcStation(EX.result.station, S.settings.period);
    const neg = [...r.balance.values()].filter(b => b.net < 0);
    $('#expResult').innerHTML = `<h3>${L('exp.willAdd')}</h3>${a.length ? `<table class="grid"><tbody>${a.map(([m, n]) => `<tr><td class="nm">${esc(Game.moduleName(m))}</td><td>+${n}</td></tr>`).join('')}</tbody></table>` : `<p class="hint">${L('exp.nothingAdd')}</p>`}
      <p class="small">${L('exp.afterSummary', { w: fmt(r.workers), need: fmt(r.need), cap: fmt(r.capacity), val: fmt(r.value[S.settings.price]), per: periodName(S.settings.period) })}
      ${neg.length ? L('exp.stillNeg', { wares: neg.map(b => esc(Game.wareName(b.id))).join(', ') }) : L('exp.noNeg')}</p>
      ${EX.result.notes.map(n => `<p class="warn">${esc(n)}</p>`).join('')}`;
    $('#expApply').disabled = !a.length;
  }
  function applyExpand() {
    if (!EX || !EX.result) return;
    for (const [m, n] of EX.result.added) Planner.addModule(EX.st, m, n);
    if (EX.opt.workforce) EX.st.workers = null;
    $('#expDlg').close();
    changed();
  }

  function init() {
    I18n.applyDOM();
    $('#uiLang').value = S.settings.uiLang;
    $('#lang').value = S.settings.lang;
    renderPeriodOpts();
    $('#priceMode').value = S.settings.price;
    $('#layClose').onclick = () => { closeView3d(); $('#layDlg').close(); };
    $('#layDlg').addEventListener('close', closeView3d);
    $('#expCalc').onclick = calcExpand;
    $('#expApply').onclick = applyExpand;
    $('#expClose').onclick = () => $('#expDlg').close();
    $('#expDlg').addEventListener('change', e => {
      $('#expApply').disabled = true;
      // another race of the residents or production method: prerequisites and transports may change
      if ((e.target.id === 'exHabRace' || e.target.matches('[data-exm]')) && EX) { readExpand(); EX.opt = Expand.options(EX.st, EX.opt); renderExpand(); }
    });
    $('#pickBtn').onclick = pickFolder;
    if (!window.showDirectoryPicker) $('#altPick').hidden = true;
    $('#dirInput').onchange = e => { if (e.target.files.length) startLoad([...e.target.files]); };
    $('#planDirInput').onchange = e => {
      const n = IO.setPlanFiles([...e.target.files]); e.target.value = '';
      const st = station();
      toast(n ? L('msg.planDirResult', { n }) : L('msg.planDirEmpty'));
      if (n && st && !st.base) loadBase(st, false);
    };
    $('#extApply').onclick = applyExtensions;
    $('#extCancel').onclick = () => $('#extDlg').close();
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('change', onChange);
    if (!window.showDirectoryPicker) $('#pickNote').hidden = false;
    resume();
    window.addEventListener('resize', fitPick);
    // a list the player resized by hand keeps its height
    document.addEventListener('mouseup', e => { const el = $('#pick'); if (el && e.target === el && el.style.height && el.offsetHeight !== parseInt(el.style.height, 10)) el.dataset.userSized = '1'; });
  }

  // startLoad is also the entry for a list of File objects from elsewhere (drag and drop, tests)
  // a complex made elsewhere (the savegame page): kept and shown in the planner
  function addComplex(c) { S.complexes.push(c); S.cur = c.id; S.st = null; S.view = 'station'; S.page = 'stations'; save(); render(); toast(L('msg.complexAdded', { name: c.name, n: c.stations.length })); }

  // the sunlight of a sector (map page) for the current station
  function setSunlight(pc) { const c = cx(), st = station(); if (!st) { toast(L('msg.noCurrentSt')); return; } st.sunlight = pc; save(); toast(L('msg.sunSet', { pc, cx: c.name, st: st.name })); }

  return { init, S, active, load: startLoad, addComplex, setSunlight };
})();

document.addEventListener('DOMContentLoaded', UI.init);
