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

function isWeb(row) {
  return row?.app?.kind === 'web';
}

function icon(name) {
  const svg = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
  const inner = {
    bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21a2 2 0 0 0 4 0"/>',
    bellBadge:
      '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21a2 2 0 0 0 4 0"/><circle cx="18" cy="5.5" r="3" fill="currentColor" stroke="none"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    star: '<polygon points="12 3 14.9 9.3 22 10 16.5 14.7 18.2 22 12 18.2 5.8 22 7.5 14.7 2 10 9.1 9.3"/>',
    starFill:
      '<polygon points="12 3 14.9 9.3 22 10 16.5 14.7 18.2 22 12 18.2 5.8 22 7.5 14.7 2 10 9.1 9.3" fill="currentColor" stroke="currentColor"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    grid: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    more: '<circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  }[name];
  return inner ? `<svg ${svg}>${inner}</svg>` : '';
}

function panelHead(title, closeAct) {
  return `<div class="panel-head">
      <h2>${title}</h2>
      <button type="button" class="icon-btn panel-close" data-act="${esc(closeAct)}" title="Zavřít">${icon('close')}</button>
    </div>`;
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
  const byId = new Map((state.rows || []).map((r) => [r.app.id, r]));
  return (state.visible || []).map((id) => byId.get(id)).filter(Boolean);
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

function installLabel(row) {
  if (row.busy) return 'STAHUJI…';
  if (row.installed?.legacy && !row.updateAvailable) return 'PŘESUNOUT';
  if (row.installed) return 'AKTUALIZOVAT';
  return 'INSTALOVAT';
}

function versionLabel(row) {
  if (isWeb(row)) return 'WEB';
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
      ${row.installed || isWeb(row) ? `<button class="outline" data-act="open" data-id="${esc(row.app.id)}">OTEVŘÍT</button>` : ''}
      ${row.canInstall ? `<button class="${row.installed ? 'fill' : 'outline'}" data-act="install" data-id="${esc(row.app.id)}" ${row.busy ? 'disabled' : ''}>${esc(installLabel(row))}</button>` : ''}
      ${!row.canInstall && row.app.storeURL ? `<button class="outline" data-act="external" data-url="${esc(row.app.storeURL)}">APP STORE</button>` : ''}
      <button class="icon-btn" data-act="pin" data-id="${esc(row.app.id)}" title="Připnout">${pinned ? icon('starFill') : icon('star')}</button>
      <div class="menu">
        <button class="icon-btn" data-act="menu" data-id="${esc(row.app.id)}" title="Další">${icon('more')}</button>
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
  return `<article class="card${row.unavailableHere ? ' unavailable' : ''}" data-id="${esc(row.app.id)}">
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
  return `<div class="trow${row.unavailableHere ? ' unavailable' : ''}">
    <img class="glyph small" src="${iconSrc(row.app.id)}" alt="" />
    <div data-act="detail" data-id="${esc(row.app.id)}" style="cursor:pointer">
      <div style="font-weight:600">${esc(row.app.name)}</div>
      <div class="sub">${esc(row.app.subtitle)}</div>
    </div>
    <div class="ver">${isWeb(row) ? 'WEB' : row.installed ? esc(row.installed.version) : row.app.appStore ? 'iOS' : esc(row.remoteVersion || '—')}</div>
    <div class="msg">${esc(row.message || row.releaseStatus || '')}</div>
    <div class="msg">${row.published ? esc(formatDay(row.published)) : '—'}</div>
    <div class="actions">
      ${row.installed || isWeb(row) ? `<button class="compact" data-act="open" data-id="${esc(row.app.id)}">OTEVŘÍT</button>` : ''}
      ${row.canInstall ? `<button class="compact" data-act="install" data-id="${esc(row.app.id)}" ${row.busy ? 'disabled' : ''}>${esc(installLabel(row))}</button>` : ''}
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
  if (row.canInstall) {
    return row.installed?.legacy
      ? 'Přesunout do Koše? Teď leží ve staré cestě %LOCALAPPDATA%\\Programs\\SeznamAplikaci.'
      : 'Přesunout do Koše? Složka je v %ProgramFiles%\\SeznamAplikaci (smaže se přes UAC).';
  }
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
      ${panelHead(`${esc(row.app.name)}`, 'close-detail')}
      <div class="sub" style="margin-top:-8px">${esc(row.app.subtitle)}</div>
      ${shot ? `<p><img class="shot" src="${shotSrc(shot)}" alt="" /></p>` : ''}
      <p class="story">${esc(row.app.story)}</p>
      <div class="fact"><span>VERZE</span><span>${esc(row.installed?.version || (row.app.appStore ? 'jen iPhone' : 'není nainstalováno'))}</span></div>
      <div class="fact"><span>UMÍSTĚNÍ</span><span>${esc(row.installed?.url || '—')}</span></div>
      ${row.lookup?.kind === 'release' ? `<div class="fact"><span>RELEASE</span><span>${esc(row.lookup.release.tag)}</span></div>` : ''}
      ${row.lookup?.kind === 'release' && row.lookup.release.assetName ? `<div class="fact"><span>BALÍČEK</span><span>${esc(row.lookup.release.assetName)}</span></div>` : ''}
      <div class="actions" style="margin-top:16px">
        ${row.installed || isWeb(row) ? `<button class="outline" data-act="open" data-id="${esc(row.app.id)}">OTEVŘÍT</button>` : ''}
        ${row.installed ? `<button class="outline" data-act="confirm-remove" data-id="${esc(row.app.id)}">ODINSTALOVAT</button>` : ''}
        ${row.canInstall ? `<button class="fill" data-act="install" data-id="${esc(row.app.id)}">${esc(installLabel(row))}</button>` : ''}
      </div>
      ${row.message ? `<p class="msg">${esc(row.message)}</p>` : ''}
    </div>
  </div>`;
}

function noticesPanel() {
  const notices = (state.rows || []).filter((r) => r.updateAvailable || r.installed?.legacy);
  return `<div class="overlay" data-act="close-notices">
    <div class="panel narrow" data-stop="1">
      ${panelHead('Oznámení', 'close-notices')}
      ${notices.length === 0 ? `<p class="muted">${state.checking ? 'Kontroluji aktualizace…' : 'Žádné nové aktualizace.'}</p>` : notices.map((row) => `
        <div class="actions" style="margin:10px 0">
          <div style="flex:1">
            <div style="font-weight:600">${esc(row.app.name)}</div>
            <div class="msg">${row.installed?.legacy && !row.updateAvailable ? 'Přesunout z AppData do Program Files' : `${esc(row.installed?.version || '')} → ${esc(row.remoteVersion || '')}`}</div>
          </div>
          <button class="compact" data-act="install" data-id="${esc(row.app.id)}">${esc(installLabel(row))}</button>
        </div>`).join('')}
      ${notices.length ? `<button class="fill" data-act="install-all">${state.installingAll ? 'AKTUALIZUJI…' : 'AKTUALIZOVAT VŠE'}</button>` : ''}
      <p><button class="outline" data-act="check">${state.checking ? 'KONTROLUJI…' : 'ZKONTROLOVAT TEĎ'}</button></p>
    </div>
  </div>`;
}

function settingsPanel() {
  const s = state.settings;
  const byName = (a, b) => String(a.app.name).localeCompare(String(b.app.name), 'cs', { sensitivity: 'base' });
  const hidden = (state.rows || []).filter((r) => (s.hiddenIDs || []).includes(r.app.id)).sort(byName);
  const pinned = (state.rows || []).filter((r) => (s.pinnedIDs || []).includes(r.app.id)).sort(byName);
  return `<div class="overlay" data-act="close-settings">
    <div class="panel narrow" data-stop="1">
      ${panelHead('Nastavení', 'close-settings')}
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
        <p class="msg">Nastavení je v %APPDATA%\\SeznamAplikaci. Katalogové aplikace se instalují do %ProgramFiles%\\SeznamAplikaci\\&lt;id&gt; a jsou ve Windows Nastavení → Aplikace. UAC je jen při instalaci nebo aktualizaci launcheru, ne u každé app. Staré kopie v AppData přesuneš tlačítkem PŘESUNOUT. Self-update launcheru se vypnout nedá.</p>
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
  const boardEl = root.querySelector('.board');
  const savedScroll = boardEl ? boardEl.scrollTop : 0;
  const active = document.activeElement;
  const focusKey =
    active && active.getAttribute?.('data-act')
      ? `${active.getAttribute('data-act')}|${active.getAttribute('data-id') || ''}|${active.getAttribute('data-value') || ''}`
      : null;
  root.innerHTML = `
    <div class="header">
      <div class="brand">SEZNAM APLIKACÍ</div>
      ${launcherControl()}
      <div class="spacer"></div>
      <button class="icon-btn" data-act="notices" title="Oznámení">${state.updateCount > 0 ? icon('bellBadge') : icon('bell')}</button>
      ${cursorControl()}
      <button class="icon-btn" data-act="settings" title="Nastavení">${icon('gear')}</button>
    </div>
    <div class="line"></div>
    <div class="toolbar">
      <button class="tab on">APLIKACE</button>
      ${hiddenCount ? `<button class="tab" data-act="settings">SKRYTÉ</button>` : ''}
      <button class="icon-btn" data-act="check" ${state.checking ? 'disabled' : ''} title="Obnovit">${icon('refresh')}</button>
      <div class="spacer"></div>
      ${state.updateCount > 0 || state.installingAll ? `<button class="fill" data-act="install-all" ${state.installingAll ? 'disabled' : ''}>${state.installingAll ? 'AKTUALIZUJI…' : `AKTUALIZOVAT VŠE (${state.updateCount})`}</button>` : ''}
      <span class="label">SEŘADIT</span>
      <select data-act="sort">
        ${SORTS.map((s) => `<option value="${s.id}" ${state.settings.sort === s.id ? 'selected' : ''}>${s.title}</option>`).join('')}
      </select>
      <div class="search">${icon('search')}<input data-act="query" placeholder="Hledat aplikace" value="${esc(state.query || '')}" /></div>
      <div class="view-switch">
        <button class="view-btn ${state.settings.layout === 'grid' ? 'on' : ''}" data-act="layout" data-value="grid" title="Mřížka">${icon('grid')}</button>
        <button class="view-btn ${state.settings.layout === 'table' ? 'on' : ''}" data-act="layout" data-value="table" title="Seznam">${icon('list')}</button>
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
  const nextBoard = root.querySelector('.board');
  if (nextBoard) nextBoard.scrollTop = savedScroll;
  if (focusKey) {
    const [act, id, value] = focusKey.split('|');
    const sel = root.querySelector(
      `[data-act="${CSS.escape(act)}"]${id ? `[data-id="${CSS.escape(id)}"]` : ''}${value ? `[data-value="${CSS.escape(value)}"]` : ''}`,
    );
    if (sel && typeof sel.focus === 'function') sel.focus();
  }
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
