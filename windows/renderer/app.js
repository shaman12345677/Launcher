'use strict';

const SORTS = [
  { id: 'nameAsc', title: 'Název (A–Z)' },
  { id: 'nameDesc', title: 'Název (Z–A)' },
  { id: 'updated', title: 'Naposledy aktualizováno' },
  { id: 'frequent', title: 'Nejčastěji používané' },
];

let state = null;
let detailID = null;
let showSettings = false;
let showNotices = false;
let confirmRemoveID = null;
let openMenuID = null;
let shotIndex = 0;

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pretty(tag) {
  const t = String(tag || '');
  return t.toLowerCase().startsWith('v') ? t.slice(1) : t;
}

function applyTheme(appearance) {
  let theme = appearance;
  if (theme === 'system' || !theme) {
    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;
}

function iconSrc(id) {
  return `seznam://icons/${encodeURIComponent(id)}.png`;
}

function shotSrc(name) {
  return `seznam://shots/${encodeURIComponent(name)}.png`;
}

function rowById(id) {
  return (state.rows || []).find((r) => r.app.id === id);
}

function visibleRows() {
  const ids = new Set(state.visible || []);
  return (state.rows || []).filter((r) => ids.has(r.app.id));
}

function footerText() {
  if (!state.lastChecked) {
    return state.checking ? 'KONTROLUJI GITHUB…' : 'ZDROJE: GITHUB';
  }
  const seconds = Math.floor((Date.now() - new Date(state.lastChecked).getTime()) / 1000);
  let when = 'TEĎ';
  if (seconds >= 45 && seconds < 3600) when = `PŘED ${Math.max(Math.floor(seconds / 60), 1)} MIN`;
  else if (seconds >= 3600 && seconds < 86400) when = `PŘED ${Math.floor(seconds / 3600)} H`;
  else if (seconds >= 86400) when = `PŘED ${Math.floor(seconds / 86400)} DNY`;
  return `ZKONTROLOVÁNO ${when}  ·  ZDROJE: GITHUB`;
}

function launcherControl() {
  if (state.launcherProgress) {
    return `<button class="compact" disabled>${esc(state.launcherProgress)}</button>`;
  }
  if (state.launcherOffer) {
    return `<button class="compact" data-act="install-launcher">STÁHNOUT ${esc(state.launcherOffer.version)}</button>`;
  }
  return '';
}

function cursorControl() {
  const c = state.cursor || { kind: 'idle' };
  if (c.kind === 'offer') {
    return `<button class="compact" data-act="install-cursor">${c.installed ? 'AKTUALIZOVAT CURSOR' : 'INSTALOVAT CURSOR'}</button>`;
  }
  if (c.kind === 'working') {
    return `<button class="compact" disabled>${esc(c.label || 'PRACUJI…')}</button>`;
  }
  if (c.kind === 'current') {
    return `<span class="label">CURSOR ${esc(c.version)}</span>`;
  }
  if (c.kind === 'failed') {
    return `<button class="compact" data-act="retry-cursor" title="${esc(c.message)}">CURSOR ZNOVU</button>`;
  }
  return '';
}

function versionLabel(row) {
  if (row.installed) return `V${esc(row.installed.version)}`;
  if (row.lookup?.kind === 'release') return `V${esc(pretty(row.lookup.release.tag))}`;
  if (row.app.appStore) return 'iOS';
  return '—';
}

function card(row) {
  const pinned = (state.settings.pinnedIDs || []).includes(row.app.id);
  const confirm = confirmRemoveID === row.app.id;
  const menu = openMenuID === row.app.id;
  let actions = '';
  if (confirm) {
    actions = `
      <div class="msg">${esc(removeHint(row))}</div>
      <div class="actions">
        <button class="outline" data-act="cancel-remove">ZRUŠIT</button>
        <button class="danger" data-act="uninstall" data-id="${esc(row.app.id)}" ${row.busy ? 'disabled' : ''}>${row.busy ? 'MAŽU…' : 'DO KOŠE'}</button>
      </div>`;
  } else {
    actions = `<div class="actions">
      ${row.installed ? `<button class="outline" data-act="open" data-id="${esc(row.app.id)}">OTEVŘÍT</button>` : ''}
      ${row.canInstall ? `<button class="${row.installed ? 'fill' : 'outline'}" data-act="install" data-id="${esc(row.app.id)}" ${row.busy ? 'disabled' : ''}>${row.busy ? 'STAHUJI…' : row.installed ? 'AKTUALIZOVAT' : 'INSTALOVAT'}</button>` : ''}
      ${!row.canInstall && row.app.storeURL ? `<button class="outline" data-act="external" data-url="${esc(row.app.storeURL)}">APP STORE</button>` : ''}
      <button class="icon-btn" data-act="pin" data-id="${esc(row.app.id)}" title="Připnout">${pinned ? '★' : '☆'}</button>
      <div class="menu">
        <button class="icon-btn" data-act="menu" data-id="${esc(row.app.id)}">⋯</button>
        ${menu ? `<div class="menu-list">
          <button data-act="detail" data-id="${esc(row.app.id)}">Podrobnosti</button>
          <button data-act="pin" data-id="${esc(row.app.id)}">${pinned ? 'Odepnout' : 'Připnout'}</button>
          <button data-act="hide" data-id="${esc(row.app.id)}">Skrýt</button>
          ${row.installed ? `<button data-act="confirm-remove" data-id="${esc(row.app.id)}">Odinstalovat…</button>` : ''}
          ${row.installed ? `<button data-act="reveal" data-id="${esc(row.app.id)}">Zobrazit ve složce</button>` : ''}
        </div>` : ''}
      </div>
    </div>`;
  }
  const link = row.app.storeURL
    ? `<button class="muted" data-act="external" data-url="${esc(row.app.storeURL)}">APP STORE ↗</button>`
    : row.app.appStore
      ? `<span class="muted">JEŠTĚ NENÍ VYDÁNO</span>`
      : row.app.repo
        ? `<button class="muted" data-act="external" data-url="https://github.com/${esc(row.app.repo)}">GITHUB ↗</button>`
        : '';
  return `<article class="card" data-id="${esc(row.app.id)}">
    <div class="card-top"><span class="ver">${versionLabel(row)}</span>${link}</div>
    <div class="line"></div>
    <div class="card-body">
      <div class="app-head" data-act="detail" data-id="${esc(row.app.id)}">
        <img class="glyph" src="${iconSrc(row.app.id)}" alt="" />
        <div>
          <div class="name">${esc(row.app.name)}</div>
          <div class="sub">${esc(row.app.subtitle)}</div>
        </div>
      </div>
      ${row.installed ? '' : `<div class="pill">${esc(row.releaseStatus || '')}</div>`}
      <div class="summary">${esc(row.app.summary)}</div>
      ${row.published ? `<div class="msg">Naposledy aktualizováno: ${esc(formatDay(row.published))}</div>` : ''}
      ${row.message ? `<div class="msg">${esc(row.message)}</div>` : ''}
      ${row.progress != null ? `<div class="bar"><span style="width:${Math.round(row.progress * 100)}%"></span></div>` : ''}
      ${actions}
    </div>
  </article>`;
}

function tableLine(row) {
  return `<div class="trow">
    <img class="glyph small" src="${iconSrc(row.app.id)}" alt="" />
    <div data-act="detail" data-id="${esc(row.app.id)}" style="cursor:pointer">
      <div style="font-weight:600">${esc(row.app.name)}</div>
      <div class="sub">${esc(row.app.subtitle)}</div>
    </div>
    <div class="ver">${row.installed ? esc(row.installed.version) : row.app.appStore ? 'iOS' : esc(row.remoteVersion || '—')}</div>
    <div class="msg">${esc(row.message || row.releaseStatus || '')}</div>
    <div class="msg">${row.published ? esc(formatDay(row.published)) : '—'}</div>
    <div class="actions">
      ${row.installed ? `<button class="compact" data-act="open" data-id="${esc(row.app.id)}">OTEVŘÍT</button>` : ''}
      ${row.canInstall ? `<button class="compact" data-act="install" data-id="${esc(row.app.id)}" ${row.busy ? 'disabled' : ''}>${row.busy ? 'STAHUJI…' : row.installed ? 'AKTUALIZOVAT' : 'INSTALOVAT'}</button>` : ''}
    </div>
  </div>`;
}

function formatDay(iso) {
  try {
    return new Date(iso).toLocaleDateString('cs-CZ');
  } catch {
    return iso;
  }
}

function removeHint(row) {
  if (row.app.appStore && !row.app.storeURL) {
    return 'Přesunout do Koše? V App Storu ještě není, launcher ji znovu nestáhne.';
  }
  if (row.app.storeURL) return 'Přesunout do Koše? Znovu ji vezmeš z App Storu.';
  if (row.canInstall) return 'Přesunout do Koše? Složka je jen v %LOCALAPPDATA%\\Programs\\SeznamAplikaci.';
  return 'Veřejný balíček pro Windows teď není k dispozici. Po smazání ji launcher znovu nestáhne.';
}

function board() {
  const shown = visibleRows();
  const direct = shown.filter((r) => !r.app.appStore);
  const store = shown.filter((r) => r.app.appStore);
  if (!shown.length) return `<div class="empty">Nic neodpovídá hledání.</div>`;
  if (state.settings.layout === 'table') {
    return `${direct.length ? `<div class="table">${direct.map(tableLine).join('')}</div>` : ''}
      ${store.length ? `<div class="section">APP STORE</div><div class="table">${store.map(tableLine).join('')}</div>` : ''}`;
  }
  return `${direct.length ? `<div class="grid">${direct.map(card).join('')}</div>` : ''}
    ${store.length ? `<div class="section">APP STORE</div><div class="grid">${store.map(card).join('')}</div>` : ''}`;
}

function detailPanel() {
  const row = rowById(detailID);
  if (!row) return '';
  const shots = row.app.shots || [];
  const shot = shots[Math.min(shotIndex, Math.max(shots.length - 1, 0))];
  return `<div class="overlay" data-act="close-detail">
    <div class="panel" data-stop="1">
      <div style="display:flex;gap:8px;align-items:center">
        <div style="flex:1">
          <h2>${esc(row.app.name)}</h2>
          <div class="sub">${esc(row.app.subtitle)}</div>
        </div>
        <button class="icon-btn" data-act="close-detail">✕</button>
      </div>
      ${shot ? `<p><img class="shot" src="${shotSrc(shot)}" alt="" /></p>` : ''}
      <p class="story">${esc(row.app.story)}</p>
      <div class="fact"><span>VERZE</span><span>${esc(row.installed?.version || (row.app.appStore ? 'jen iPhone' : 'není nainstalováno'))}</span></div>
      <div class="fact"><span>UMÍSTĚNÍ</span><span>${esc(row.installed?.url || '—')}</span></div>
      ${row.lookup?.kind === 'release' ? `<div class="fact"><span>RELEASE</span><span>${esc(row.lookup.release.tag)}</span></div>` : ''}
      ${row.lookup?.kind === 'release' && row.lookup.release.assetName ? `<div class="fact"><span>BALÍČEK</span><span>${esc(row.lookup.release.assetName)}</span></div>` : ''}
      <div class="actions" style="margin-top:16px">
        ${row.installed ? `<button class="outline" data-act="open" data-id="${esc(row.app.id)}">OTEVŘÍT</button>` : ''}
        ${row.installed ? `<button class="outline" data-act="confirm-remove" data-id="${esc(row.app.id)}">ODINSTALOVAT</button>` : ''}
        ${row.canInstall ? `<button class="fill" data-act="install" data-id="${esc(row.app.id)}">${row.busy ? 'STAHUJI…' : row.installed ? 'AKTUALIZOVAT' : 'INSTALOVAT'}</button>` : ''}
      </div>
      ${row.message ? `<p class="msg">${esc(row.message)}</p>` : ''}
    </div>
  </div>`;
}

function noticesPanel() {
  const notices = (state.rows || []).filter((r) => r.updateAvailable);
  return `<div class="overlay" data-act="close-notices">
    <div class="panel narrow" data-stop="1">
      <div style="display:flex"><h2 style="flex:1">Oznámení</h2><button class="icon-btn" data-act="close-notices">✕</button></div>
      ${notices.length === 0 ? `<p class="muted">${state.checking ? 'Kontroluji aktualizace…' : 'Žádné nové aktualizace.'}</p>` : notices.map((row) => `
        <div class="actions" style="margin:10px 0">
          <div style="flex:1">
            <div style="font-weight:600">${esc(row.app.name)}</div>
            <div class="msg">${esc(row.installed?.version || '')} → ${esc(row.remoteVersion || '')}</div>
          </div>
          <button class="compact" data-act="install" data-id="${esc(row.app.id)}">${row.busy ? 'STAHUJI…' : 'AKTUALIZOVAT'}</button>
        </div>`).join('')}
      ${notices.length ? `<button class="fill" data-act="install-all">${state.installingAll ? 'AKTUALIZUJI…' : 'AKTUALIZOVAT VŠE'}</button>` : ''}
      <p><button class="outline" data-act="check">${state.checking ? 'KONTROLUJI…' : 'ZKONTROLOVAT TEĎ'}</button></p>
    </div>
  </div>`;
}

function settingsPanel() {
  const s = state.settings;
  const hidden = (state.rows || []).filter((r) => (s.hiddenIDs || []).includes(r.app.id));
  const pinned = (state.rows || []).filter((r) => (s.pinnedIDs || []).includes(r.app.id));
  return `<div class="overlay" data-act="close-settings">
    <div class="panel narrow" data-stop="1">
      <div style="display:flex"><h2 style="flex:1">Nastavení</h2><button class="icon-btn" data-act="close-settings">✕</button></div>
      <div class="group">
        <div class="section">VZHLED</div>
        <div class="choices">
          <button class="choice ${s.appearance === 'dark' ? 'on' : ''}" data-act="appearance" data-value="dark">TMAVÝ</button>
          <button class="choice ${s.appearance === 'light' ? 'on' : ''}" data-act="appearance" data-value="light">SVĚTLÝ</button>
          <button class="choice ${s.appearance === 'system' ? 'on' : ''}" data-act="appearance" data-value="system">SYSTÉM</button>
        </div>
      </div>
      <div class="group">
        <div class="section">ZOBRAZENÍ</div>
        <div class="choices">
          <button class="choice ${s.layout === 'grid' ? 'on' : ''}" data-act="layout" data-value="grid">MŘÍŽKA</button>
          <button class="choice ${s.layout === 'table' ? 'on' : ''}" data-act="layout" data-value="table">SEZNAM</button>
        </div>
      </div>
      <div class="group">
        <div class="section">AKTUALIZACE</div>
        <label><input type="checkbox" data-act="check-on-launch" ${s.checkOnLaunch ? 'checked' : ''} /> Kontrolovat při spuštění</label>
        <p class="msg">Nastavení je v %APPDATA%\\SeznamAplikaci. Aplikace z katalogu se instalují do %LOCALAPPDATA%\\Programs\\SeznamAplikaci. Self-update launcheru se vypnout nedá.</p>
        <p class="msg">Windows binárky zatím nejsou podepsané kódem — SmartScreen může zobrazit varování. Podrobnosti v README.</p>
        <button class="outline" data-act="check-launcher">ZKONTROLOVAT AKTUALIZACI LAUNCHERU</button>
      </div>
      <div class="group">
        <div class="section">PŘIPNUTÉ</div>
        ${pinned.length ? pinned.map((r) => `<div class="actions"><span>${esc(r.app.name)}</span><button class="compact" data-act="pin" data-id="${esc(r.app.id)}">Odepnout</button></div>`).join('') : '<div class="msg">Žádné připnuté aplikace.</div>'}
      </div>
      <div class="group">
        <div class="section">SKRYTÉ APLIKACE</div>
        ${hidden.length ? hidden.map((r) => `<div class="actions"><span>${esc(r.app.name)}</span><button class="compact" data-act="unhide" data-id="${esc(r.app.id)}">Zobrazit</button></div>`).join('') : '<div class="msg">Žádné skryté aplikace.</div>'}
      </div>
      <div class="group">
        <div class="section">O APLIKACI</div>
        <div>Seznam Aplikací ${esc(state.version || '')}</div>
        <div class="msg">© 2026 Samek Tomáš</div>
        <div class="msg">Jedno místo pro instalaci, aktualizaci a spuštění. Windows verze sdílí katalog a pravidla updateru s macOS aplikací.</div>
      </div>
    </div>
  </div>`;
}

function render() {
  if (!state) return;
  applyTheme(state.settings?.appearance);
  const hiddenCount = (state.settings.hiddenIDs || []).length;
  const root = document.getElementById('app');
  root.innerHTML = `
    <div class="header">
      <div class="brand">SEZNAM APLIKACÍ</div>
      ${launcherControl()}
      <div class="spacer"></div>
      <button class="icon-btn" data-act="notices" title="Oznámení">${state.updateCount > 0 ? '🔔' : 'bell'}</button>
      ${cursorControl()}
      <button class="icon-btn" data-act="settings" title="Nastavení">⚙</button>
    </div>
    <div class="line"></div>
    <div class="toolbar">
      <button class="tab on">APLIKACE</button>
      ${hiddenCount ? `<button class="tab" data-act="settings">SKRYTÉ</button>` : ''}
      <button class="icon-btn" data-act="check" ${state.checking ? 'disabled' : ''} title="Obnovit">↻</button>
      <div class="spacer"></div>
      ${state.updateCount > 0 || state.installingAll ? `<button class="fill" data-act="install-all" ${state.installingAll ? 'disabled' : ''}>${state.installingAll ? 'AKTUALIZUJI…' : `AKTUALIZOVAT VŠE (${state.updateCount})`}</button>` : ''}
      <span class="label">SEŘADIT</span>
      <select data-act="sort">
        ${SORTS.map((s) => `<option value="${s.id}" ${state.settings.sort === s.id ? 'selected' : ''}>${s.title}</option>`).join('')}
      </select>
      <div class="search"><span>⌕</span><input data-act="query" placeholder="Hledat aplikace" value="${esc(state.query || '')}" /></div>
      <div class="view-switch">
        <button class="view-btn ${state.settings.layout === 'grid' ? 'on' : ''}" data-act="layout" data-value="grid" title="Mřížka">▦</button>
        <button class="view-btn ${state.settings.layout === 'table' ? 'on' : ''}" data-act="layout" data-value="table" title="Seznam">☰</button>
      </div>
    </div>
    <div class="line"></div>
    <div class="board">${board()}</div>
    <div class="line"></div>
    <div class="footer">
      <span class="label">${esc(footerText())}</span>
      <div class="spacer"></div>
      <span class="label">© 2026 SAMEK TOMÁŠ</span>
      <span class="label">VERZE ${esc(state.version || '')}</span>
    </div>
    ${detailID ? detailPanel() : ''}
    ${showNotices ? noticesPanel() : ''}
    ${showSettings ? settingsPanel() : ''}
  `;
}

async function handleClick(event) {
  const stop = event.target.closest('[data-stop]');
  const overlayAct = event.target.closest('.overlay')?.dataset.act;
  if (event.target.classList.contains('overlay') && overlayAct) {
    if (overlayAct === 'close-detail') detailID = null;
    if (overlayAct === 'close-notices') showNotices = false;
    if (overlayAct === 'close-settings') showSettings = false;
    render();
    return;
  }
  const node = event.target.closest('[data-act]');
  if (!node) {
    openMenuID = null;
    return;
  }
  const act = node.dataset.act;
  const id = node.dataset.id;
  const value = node.dataset.value;
  try {
    if (act === 'query') return;
    if (act === 'sort') return;
    if (act === 'check-on-launch') return;
    if (act === 'detail') {
      detailID = id;
      shotIndex = 0;
      openMenuID = null;
    } else if (act === 'close-detail') detailID = null;
    else if (act === 'notices') {
      showNotices = true;
      showSettings = false;
    } else if (act === 'settings') {
      showSettings = true;
      showNotices = false;
    } else if (act === 'close-notices') showNotices = false;
    else if (act === 'close-settings') showSettings = false;
    else if (act === 'menu') openMenuID = openMenuID === id ? null : id;
    else if (act === 'check') await window.launcher.checkUpdates();
    else if (act === 'install') await window.launcher.install(id);
    else if (act === 'install-all') await window.launcher.installAll();
    else if (act === 'open') await window.launcher.open(id);
    else if (act === 'uninstall') {
      await window.launcher.uninstall(id);
      confirmRemoveID = null;
    } else if (act === 'confirm-remove') confirmRemoveID = id;
    else if (act === 'cancel-remove') confirmRemoveID = null;
    else if (act === 'pin') await window.launcher.togglePin(id);
    else if (act === 'hide') await window.launcher.hide(id);
    else if (act === 'unhide') await window.launcher.unhide(id);
    else if (act === 'reveal') await window.launcher.reveal(id);
    else if (act === 'layout') await window.launcher.setLayout(value);
    else if (act === 'appearance') await window.launcher.setAppearance(value);
    else if (act === 'external') await window.launcher.openExternal(node.dataset.url);
    else if (act === 'check-launcher') await window.launcher.checkLauncher(true);
    else if (act === 'install-launcher') await window.launcher.installLauncher();
    else if (act === 'install-cursor') await window.launcher.installCursor();
    else if (act === 'retry-cursor') await window.launcher.checkCursor();
    if (!['menu'].includes(act)) openMenuID = null;
  } catch (err) {
    console.error(err);
  }
  render();
}

async function handleChange(event) {
  const node = event.target.closest('[data-act]');
  if (!node) return;
  if (node.dataset.act === 'sort') await window.launcher.setSort(node.value);
  if (node.dataset.act === 'check-on-launch') await window.launcher.setCheckOnLaunch(node.checked);
  render();
}

let queryTimer = null;
function handleInput(event) {
  const node = event.target.closest('[data-act="query"]');
  if (!node) return;
  clearTimeout(queryTimer);
  queryTimer = setTimeout(() => window.launcher.setQuery(node.value), 80);
}

async function boot() {
  state = await window.launcher.state();
  applyTheme(state.settings?.appearance);
  window.launcher.onChange((snap) => {
    state = snap;
    render();
  });
  document.body.addEventListener('click', handleClick);
  document.body.addEventListener('change', handleChange);
  document.body.addEventListener('input', handleInput);
  render();
}

boot();
