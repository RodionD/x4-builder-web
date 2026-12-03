/*
  X4 Builder Web - diplomacy (the original's module_diplomacy, page_DiplomacyList / page_DiplomacyProperties):
  libraries/diplomacy.xml with the extensions' diffs. Agent actions by category and events with their options:
  agent (experience, type, risk), cost (money, influence, wares), reward, time, success / failure, the relation an
  option sets (as the game's UI value), parameters. References: gifts by faction, agent experience levels and ranks,
  the influence cost curve.
*/
'use strict';

const Diplomacy = (() => {
  const esc = I18n.esc;
  const fmt = (v, d = 0) => I18n.fmt(v, d);
  const L = (k, v) => I18n.t(k, v);
  const F = { q: '', kind: '', sel: null };
  let X = null, loading = null; // {actions: [], events: [], gifts: [], experience: [], rank: [], curve: []}

  const kids = (el, tag) => (el ? [...el.children].filter(c => !tag || c.tagName === tag) : []);
  const childEl = (el, tag) => kids(el, tag)[0] || null;
  const A = (el, n) => (el ? el.getAttribute(n) : null);
  const T = s => Game.text(s);
  const catName = k => (I18n.STR['dp.cat.' + k] ? L('dp.cat.' + k) : k);
  const riskName = r => (I18n.STR['dp.risk.' + r] ? L('dp.risk.' + r) : r);

  async function load() {
    if (X) return;
    if (loading) return loading;
    loading = (async () => {
      try {
        const x = { actions: [], events: [], gifts: [], experience: [], rank: [], curve: [] };
        const doc = await XmlDiff.loadPatched('libraries/diplomacy.xml');
        if (doc) {
          const root = doc.documentElement;
          x.actions = kids(childEl(root, 'actions'), 'action');
          x.events = kids(childEl(root, 'events'), 'event');
          x.gifts = kids(childEl(root, 'gifts'), 'gift');
          x.giftDefaults = childEl(childEl(root, 'gifts'), 'defaults');
          x.experience = kids(childEl(root, 'experience'), 'level');
          x.rank = kids(childEl(root, 'rank'), 'level');
          x.curve = kids(childEl(root, 'influencecostcurve'), 'influence');
        }
        X = x;
      } finally { loading = null; }
    })();
    return loading;
  }

  const expName = v => { let n = ''; for (const l of X.experience) if (Number(A(l, 'value')) <= Number(v)) n = T(A(l, 'name')); return n; };
  const wlink = id => `<a href="#" data-goware="${esc(id)}">${esc(Game.wareName(id))}</a>`;

  function costHtml(c) {
    if (!c) return '';
    const a = [];
    if (A(c, 'money')) a.push(`${fmt(Number(A(c, 'money')))} ${L('unit.cr')}`);
    if (A(c, 'influence')) a.push(L('dp.inf', { v: esc(A(c, 'influence')) }));
    if (A(c, 'maxinfluencefactor')) a.push(L('dp.infScale', { v: esc(A(c, 'maxinfluencefactor')) }));
    const wares = kids(childEl(c, 'wares'), 'ware').map(w => `${wlink(A(w, 'ware'))} ×${fmt(Number(A(w, 'amount')))}`);
    return a.join(', ') + (wares.length ? (a.length ? '; ' : '') + wares.join(', ') : '');
  }
  function agentHtml(g) {
    if (!g) return '';
    const a = [];
    if (A(g, 'type')) a.push(catName(A(g, 'type')));
    if (A(g, 'experience') != null) a.push(L('dp.exp', { v: esc(A(g, 'experience')) }) + (expName(A(g, 'experience')) ? ' (' + esc(expName(A(g, 'experience'))) + ')' : ''));
    if (A(g, 'risk')) a.push(L('dp.risk', { r: riskName(A(g, 'risk')) }));
    return esc(a.join(', '));
  }
  const dur = s => I18n.fmtTime(s);
  const relUi = v => { const u = Factions.ui(v); return `<span class="${u > 0 ? 'pos' : u < 0 ? 'neg' : ''}">${u > 0 ? '+' : ''}${u}</span> <small>(${fmt(Number(v), 3)})</small>`; };

  function actionCard(a) {
    const rows = [];
    const add = (k, v) => { if (v) rows.push(`<tr><td>${k}</td><td>${v}</td></tr>`); };
    add(L('dp.category'), esc(catName(A(a, 'category'))));
    add(L('dp.agent'), agentHtml(childEl(a, 'agent')));
    add(L('dp.cost'), costHtml(childEl(a, 'cost')));
    const t = childEl(a, 'time');
    if (t) add(L('dp.time'), `${dur(A(t, 'duration'))}${A(t, 'cooldown') ? L('dp.cooldown', { d: dur(A(t, 'cooldown')) }) : ''}${A(t, 'maxinfluencefactor') ? L('dp.speedup', { v: esc(A(t, 'maxinfluencefactor')) }) : ''}`);
    const r = childEl(a, 'reward');
    if (r) add(L('dp.reward'), [A(r, 'influence') ? L('dp.infPlus', { v: esc(A(r, 'influence')) }) : '', A(r, 'relation') ? L('dp.relPfx') + relUi(A(r, 'relation')) : '', A(r, 'money') ? fmt(Number(A(r, 'money'))) + ' ' + L('unit.cr') : ''].filter(Boolean).join(', ') + (A(r, 'text') ? `<br><small>${esc(T(A(r, 'text')))}</small>` : ''));
    const s = childEl(a, 'success');
    if (s) add(L('dp.success'), `${A(s, 'chance') != null ? esc(A(s, 'chance')) + '%' : ''}${A(s, 'text') ? ` <small>${esc(T(A(s, 'text')))}</small>` : ''}`);
    const f = childEl(a, 'failure');
    if (f) add(L('dp.failure'), `${A(f, 'chance') != null ? esc(A(f, 'chance')) + '%' : ''}${A(f, 'text') ? ` <small>${esc(T(A(f, 'text')))}</small>` : ''}`);
    if (A(a, 'unique') === 'true') add(L('dp.unique'), L('dp.uniqueVal'));
    const params = kids(childEl(a, 'params'), 'param').map(p => esc(T(A(p, 'text')) || A(p, 'name'))).join(', ');
    add(L('dp.target'), params);
    return `<h2>${esc(T(A(a, 'name')) || A(a, 'id'))}</h2>
      ${T(A(a, 'shortdescription')) ? `<p><b>${esc(T(A(a, 'shortdescription')))}</b></p>` : ''}
      <table class="grid facts"><tbody><tr><td>${L('common.id')}</td><td><code>${esc(A(a, 'id'))}</code></td></tr>${rows.join('')}</tbody></table>
      ${T(A(a, 'description')) ? `<p class="small desc">${esc(T(A(a, 'description')))}</p>` : ''}`;
  }

  function eventCard(e) {
    const opts = kids(childEl(e, 'options'), 'option').map(o => {
      const rel = childEl(o, 'relation'), suc = childEl(o, 'success');
      return `<div class="method"><h4>${esc(T(A(o, 'name')) || A(o, 'id'))}</h4>
        ${T(A(o, 'description')) ? `<p class="small">${esc(T(A(o, 'description')))}</p>` : ''}
        <table class="grid facts"><tbody>
          ${childEl(o, 'agent') ? `<tr><td>${L('dp.agent')}</td><td>${agentHtml(childEl(o, 'agent'))}</td></tr>` : ''}
          ${childEl(o, 'cost') ? `<tr><td>${L('dp.cost')}</td><td>${costHtml(childEl(o, 'cost'))}</td></tr>` : ''}
          ${rel ? `<tr><td>${L('f.relation')}</td><td>${relUi(A(rel, 'value'))}</td></tr>` : ''}
          ${suc ? `<tr><td>${L('dp.weight')}</td><td>${esc(A(suc, 'weight') || '')}${A(suc, 'selectionweightbonus') ? L('dp.bonus', { v: esc(A(suc, 'selectionweightbonus')) }) : ''}</td></tr>` : ''}
          ${childEl(o, 'conclusion') ? `<tr><td>${L('dp.outcome')}</td><td class="small">${esc(T(A(childEl(o, 'conclusion'), 'text')))}</td></tr>` : ''}
        </tbody></table></div>`;
    }).join('');
    return `<h2>${esc(T(A(e, 'name')) || A(e, 'id'))}</h2>
      ${T(A(e, 'shortdescription')) ? `<p><b>${esc(T(A(e, 'shortdescription')))}</b></p>` : ''}
      <table class="grid facts"><tbody><tr><td>${L('common.id')}</td><td><code>${esc(A(e, 'id'))}</code></td></tr>
        ${A(e, 'duration') ? `<tr><td>${L('tf.dur')}</td><td>${dur(A(e, 'duration'))}</td></tr>` : ''}</tbody></table>
      ${T(A(e, 'description')) ? `<p class="small desc">${esc(T(A(e, 'description')))}</p>` : ''}
      <h3>${L('dp.options')}</h3>${opts}`;
  }

  function references() {
    const gifts = X.gifts.map(g => `<tr><td>${wlink(A(g, 'ware'))}</td><td class="small info">${(A(g, 'faction') || '').replace(/[[\]]/g, '').split(/\s*,\s*/).filter(Boolean).map(f => esc(Game.factionName(f))).join(', ')}</td></tr>`).join('');
    const lv = list => list.map(l => `<tr><td>${esc(A(l, 'value'))}</td><td>${esc(T(A(l, 'name')))}</td><td>${A(l, 'eventbonus') ? '×' + esc(A(l, 'eventbonus')) : ''}</td></tr>`).join('');
    return `<h2>${L('dp.refTitle')}</h2>
      <h3>${L('dp.gifts')}</h3>${X.giftDefaults ? `<p class="small">${L('dp.giftRel', { pos: esc(A(X.giftDefaults, 'positive')), neg: esc(A(X.giftDefaults, 'negative')) })}</p>` : ''}
      <table class="grid"><thead><tr><th>${L('dp.gift')}</th><th>${L('dp.likedBy')}</th></tr></thead><tbody>${gifts}</tbody></table>
      <h3>${L('dp.agentExp')}</h3><table class="grid"><tbody>${lv(X.experience)}</tbody></table>
      <h3>${L('dp.agentRanks')}</h3><table class="grid"><thead><tr><th>${L('dp.colExp')}</th><th>${L('dp.colRank')}</th><th>${L('dp.colEvBonus')}</th></tr></thead><tbody>${lv(X.rank)}</tbody></table>
      <h3>${L('dp.infCost')}</h3><table class="grid"><thead><tr><th>${L('dp.colInf')}</th><th>${L('dp.colMul')}</th></tr></thead><tbody>${X.curve.map(c => `<tr><td>${esc(A(c, 'position'))}</td><td>×${esc(A(c, 'value'))}</td></tr>`).join('')}</tbody></table>`;
  }

  async function render(root) {
    if (!X) { root.innerHTML = `<p class="hint">${L('dp.loading')}</p>`; await load(); if (!UI.active('diplomacy')) return; }
    const q = F.q.toLowerCase();
    const match = el => !q || (T(A(el, 'name')) || '').toLowerCase().includes(q) || (A(el, 'id') || '').includes(q);
    const items = [];
    for (const a of X.actions) if ((!F.kind || F.kind === 'actions') && match(a)) items.push({ key: 'a:' + A(a, 'id'), el: a, kind: 'action', group: catName(A(a, 'category')) });
    for (const e of X.events) if ((!F.kind || F.kind === 'events') && match(e)) items.push({ key: 'e:' + A(e, 'id'), el: e, kind: 'event', group: L('dp.eventsGroup') });
    if (!F.sel) F.sel = 'ref';
    let rows = `<tr data-dip="ref" class="${F.sel === 'ref' ? 'on' : ''}"><td class="nm" colspan="2"><b>${L('dp.refItem')}</b></td></tr>`;
    const groups = [...new Set(items.map(i => i.group))];
    for (const g of groups) {
      const list = items.filter(i => i.group === g);
      rows += `<tr class="grp"><td colspan="2">${esc(g)} <small>${list.length}</small></td></tr>`;
      rows += list.map(i => {
        const c = i.kind === 'action' ? childEl(i.el, 'cost') : null;
        return `<tr data-dip="${esc(i.key)}" class="${i.key === F.sel ? 'on' : ''}"><td class="nm">${esc(T(A(i.el, 'name')) || A(i.el, 'id'))}</td><td class="small">${c && A(c, 'money') ? fmt(Number(A(c, 'money'))) + ' ' + L('unit.cr') : i.kind === 'event' ? L('dp.optAbbr', { n: kids(childEl(i.el, 'options'), 'option').length }) : ''}</td></tr>`;
      }).join('');
    }
    const sel = items.find(i => i.key === F.sel) || null;
    root.innerHTML = `<div class="wares">
      <section class="wlist">
        <div class="filters"><input id="dq" placeholder="${esc(L('dp.search'))}" value="${esc(F.q)}">
          <select id="dkind"><option value="">${L('dp.allKinds')}</option><option value="actions" ${F.kind === 'actions' ? 'selected' : ''}>${L('dp.actions')}</option><option value="events" ${F.kind === 'events' ? 'selected' : ''}>${L('dp.eventsGroup')}</option></select></div>
        <table class="grid wtab mtab"><tbody>${rows}</tbody></table>
      </section>
      <section class="wcard">${F.sel === 'ref' ? references() : sel ? (sel.kind === 'action' ? actionCard(sel.el) : eventCard(sel.el)) : ''}</section></div>`;
  }

  function click(t, root) {
    const d = t.closest('[data-dip]');
    if (d) { F.sel = d.dataset.dip; render(root); return true; }
    return false;
  }
  function change(t, root) {
    if (t.id === 'dkind') { F.kind = t.value; render(root); return true; }
    return false;
  }
  function input(t, root) {
    if (t.id === 'dq') { F.q = t.value; const pos = t.selectionStart; render(root).then(() => { const n = root.querySelector('#dq'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }); return true; }
    return false;
  }
  function reset() { X = null; loading = null; }

  return { render, click, change, input, reset, F };
})();
