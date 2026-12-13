/* ══════════════ STATE ══════════════ */
const STORAGE_KEY   = 'hoyo_webhooks_v3';
const HISTORY_KEY   = 'hoyo_history_v1';
const PREF_KEY      = 'hoyo_preferences_v1';
const OPENED_KEY    = 'hoyo_opened_v1';
const OPENED_LIMIT  = 500;
const S = HoyoSafety, L = S.LIMITS;
const HISTORY_LIMIT = L.history;

let webhooks = [];
let histories = [];
let failedDeliveries = [];
let sendBusy = false, settingsLoadIssue = '', inputOverflow = false;
let inputUndo = null;
let saveEnabled = true;
let currentTheme = 'light';
let currentView = 'converter';
let resultView = 'links';
let lastCodeSignature = '';
let currentBaseUrl   = '';
let currentGameLabel = 'ゼンレスゾーンゼロ';
const openedCodes = new Set();
const delivery = new HoyoDelivery.Delivery({persist:()=>saveEnabled,onStorageError:()=>storageWarning()});

const gameKey = () => S.gameFromBase(currentBaseUrl);
const gameIconName = key => ({zzz:'game-zzz',genshin:'game-genshin',hsr:'game-hsr',planet:'game-planet'}[key]||'gift');
function syncGameTheme() { const key = gameKey(); if (key && document.body?.dataset) document.body.dataset.game = key; }
const targetKey = w => {try{return S.webhookUrl(w.url).key;}catch{return '';}};
const targetsForGame = () => webhooks.filter(w=>w.enabled && w.game===gameKey() && targetKey(w));
function boundedRead(key) {
  const raw = localStorage.getItem(key);
  if (raw && raw.length > L.storageChars) throw Error('保存データが大きすぎます。バックアップ後に読み込み直してください。');
  return raw;
}

/* ══════════════ INIT ══════════════ */
window.addEventListener('DOMContentLoaded', () => {
  try { if (matchMedia('(prefers-color-scheme: dark)').matches) currentTheme = 'dark'; } catch {}
  loadPreferences();
  applyTheme(currentTheme, false);
  loadOpenedCodes();
  loadWebhooks();
  loadHistories();
  bindControls();
  const checked = document.querySelector('.game-radio:checked');
  if (checked) {
    currentBaseUrl   = checked.value;
    currentGameLabel = checked.closest('.game-card')?.querySelector('.game-nm')?.textContent || S.GAMES[gameKey()]?.name || '';
  }
  syncGameTheme();
  const whGame = document.getElementById('webhookGame');
  if (whGame) whGame.value = gameKey();
  syncHeadingPills(document.getElementById('headingSelect')?.value ?? '#');
  setResultView(resultView, false);
  setSettingsView('list');
  renderPreview();
  setInterval(updateSendState, 1000);
  syncFromHash(false);
  document.querySelector('.segmented[role="tablist"]')?.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const view = e.key === 'Home' ? 'links' : e.key === 'End' ? 'markdown' : resultView === 'links' ? 'markdown' : 'links';
    setResultView(view);
    document.getElementById(`view-${view}`)?.focus();
  });
});

/* ══════════════ THEME ══════════════ */
function applyTheme(theme, persist = true) {
  currentTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = currentTheme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', currentTheme === 'dark' ? '#0d0f14' : '#f2f1ec');
  const btn = document.getElementById('themeToggleBtn');
  if (btn) {
    const isDark = currentTheme === 'dark';
    btn.innerHTML = iconSvg(isDark ? 'sun' : 'moon');
    btn.setAttribute('aria-label', isDark ? 'ライトテーマに切り替え' : 'ダークテーマに切り替え');
    btn.title = isDark ? 'ライトテーマに切り替え' : 'ダークテーマに切り替え';
  }
  if (persist && saveEnabled) storePreferences();
}
function toggleTheme() { applyTheme(currentTheme === 'dark' ? 'light' : 'dark'); }

/* ══════════════ NAVIGATION & VIEWS ══════════════ */
function syncFromHash(scrollAnchor = true) {
  const hash = location.hash.slice(1);
  if (hash === 'settings') return switchTab('settings', null, false);
  if (hash === 'history') return switchTab('history', null, false);
  if (hash === 'help' || hash.startsWith('help-')) {
    switchTab('help', null, false);
    if (scrollAnchor && hash.startsWith('help-')) requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }));
    return;
  }
  switchTab('converter', null, false);
}

function switchTab(id, btn, updateHash = true) {
  if (!['converter', 'history', 'settings', 'help'].includes(id)) id = 'converter';
  if (btn && btn.classList?.contains('nav-pill') && currentView === id && id !== 'converter') id = 'converter';
  currentView = id;
  document.body.dataset.page = id;
  for (const pane of document.querySelectorAll('.view-pane')) {
    const isActive = pane.id === `view-${id}`;
    pane.classList.toggle('active', isActive);
    pane.setAttribute('aria-hidden', String(!isActive));
  }
  for (const pill of document.querySelectorAll('.nav-pill[data-tab]')) {
    const isActive = pill.dataset.tab === id;
    pill.classList.toggle('active', isActive);
    pill.setAttribute('aria-pressed', String(isActive));
  }
  if (updateHash && location.hash !== `#${id}`) history.pushState(null, '', `#${id}`);
  if (id === 'converter') updateSendState();
}

function openHelp(anchor = 'helpHeading') {
  switchTab('help', null, false);
  if (location.hash !== `#${anchor}`) history.pushState(null, '', `#${anchor}`);
  requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ block: 'start' }));
}

function setSettingsView(view) {
  if (!['list', 'log', 'data'].includes(view)) return;
  const pane = document.getElementById('view-settings');
  if (pane?.dataset) pane.dataset.workspace = view;
  const panes = { list: 'settings-list-pane', log: 'settings-log-pane', data: 'settings-data-pane' };
  for (const [key, id] of Object.entries(panes)) {
    const el = document.getElementById(id);
    if (el) el.hidden = key !== view;
  }
  for (const button of document.querySelectorAll('.settings-tab')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  if (document.activeElement?.closest?.('[hidden]')) {
    document.querySelector(`.settings-tab[data-view="${view}"]`)?.focus({ preventScroll: true });
  }
}

function setAddDrawer(open) {
  const drawer = document.getElementById('addWebhookDrawer');
  const btn = document.getElementById('toggleAddBtn');
  if (!drawer || !btn) return;
  drawer.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) {
    const whGame = document.getElementById('webhookGame');
    if (whGame && !document.getElementById('webhookName').value && !document.getElementById('webhookUrl').value) {
      whGame.value = gameKey();
    }
    document.getElementById('webhookName')?.focus({ preventScroll: true });
  }
}

/* ══════════════ RESULT FORMAT & HEADING ══════════════ */
function syncHeadingPills(val) {
  const select = document.getElementById('headingSelect');
  if (select) select.value = val;
  for (const btn of document.querySelectorAll('.heading-pill')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.heading === val));
  }
}

function setHeading(val) {
  if (!['#', '##', '###', ''].includes(val)) return;
  syncHeadingPills(val);
  renderPreview();
  if (saveEnabled) storePreferences();
}

function setResultView(view, persist = true) {
  if (!['links', 'markdown'].includes(view)) return;
  resultView = view;
  for (const key of ['links', 'markdown']) {
    const active = key === view;
    const button = document.getElementById(`view-${key}`);
    if (button) {
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
  }
  document.getElementById('linkList').hidden = view !== 'links';
  document.getElementById('outputText').hidden = view !== 'markdown';
  const headingBar = document.getElementById('headingBar');
  if (headingBar) headingBar.hidden = view !== 'markdown';
  for (const [id, active] of [['copyUrls', view === 'links'], ['copyMarkdown', view === 'markdown']]) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.classList.toggle('btn-primary', active);
    el.classList.toggle('btn-secondary', !active);
  }
  const actions = document.getElementById('outputActions');
  if (actions) {
    actions.dataset.view = view;
    const first = document.getElementById(view === 'links' ? 'copyUrls' : 'copyMarkdown');
    if (first && actions.firstElementChild !== first) actions.prepend(first);
  }
  const progressBar = document.getElementById('progressBarRow');
  if (progressBar) {
    const count = analyzeCodes(document.getElementById('inputText').value).codes.length;
    progressBar.hidden = view !== 'links' || !count;
  }
  syncMobileCopyLabel();
  if (persist && saveEnabled) storePreferences();
}

/* ══════════════ GAME SELECT & AUTO-DETECTION ══════════════ */
function selectGameByKey(key) {
  if (!Object.hasOwn(S.GAMES, key)) return;
  const base = S.GAMES[key].base;
  for (const radio of document.querySelectorAll('.game-radio')) {
    if (radio.value === base) {
      radio.checked = true;
      onGameChange(radio);
      return;
    }
  }
}

function onGameChange(radio) {
  currentBaseUrl   = radio.value;
  currentGameLabel = radio.closest('.game-card')?.querySelector('.game-nm')?.textContent || S.GAMES[gameKey()]?.name || '';
  syncGameTheme();
  const whName = document.getElementById('webhookName'), whUrl = document.getElementById('webhookUrl'), whGame = document.getElementById('webhookGame');
  if (whGame && !whName?.value && !whUrl?.value) whGame.value = gameKey();
  if (saveEnabled) storePreferences();
  renderPreview();
}

function detectOtherGame(raw, activeKey) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > L.inputChars) return '';
  const detected = new Set();
  for (const line of raw.split(/\r\n|[\n\r]/)) {
    const trimmed = line.trim();
    if (!/^https:\/\//i.test(trimmed)) continue;
    let u;
    try { u = new URL(trimmed); } catch { continue; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) continue;
    if ([...u.searchParams.keys()].length !== 1 || !u.searchParams.has('code')) continue;
    const matched = Object.keys(S.GAMES).find(k => {
      const base = new URL(S.GAMES[k].base);
      return u.origin === base.origin && u.pathname === base.pathname;
    });
    if (matched && matched !== activeKey) detected.add(matched);
  }
  return detected.size === 1 ? [...detected][0] : '';
}

const EXTRACT_STOPWORDS = new Set(['HTTPS', 'DISCORD', 'HOYOVERSE', 'HOYOLAB', 'TWITTER', 'YOUTUBE', 'TWITCH', 'STREAM', 'SPECIAL', 'PROGRAM', 'UPDATE', 'REDEEM']);
function normalizeFullWidth(str) {
  return str.replace(/[Ａ-Ｚａ-ｚ０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}
function extractCandidates(raw, activeKey) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > L.inputChars || !Object.hasOwn(S.GAMES, activeKey)) return [];
  const normalized = normalizeFullWidth(raw);
  const found = [];
  const seen = new Set();
  const add = code => {
    const up = code.toUpperCase();
    if (seen.has(up) || S.codeReason(up, activeKey) || found.length >= L.codes) return;
    seen.add(up); found.push(up);
  };
  const strippedUrls = normalized.replace(/https?:\/\/[^\s<>"'()\[\]（）「」【】、。,]+/gi, match => {
    try {
      const u = new URL(match);
      const base = new URL(S.GAMES[activeKey].base);
      if (u.protocol === 'https:' && !u.username && !u.password && !u.port && !u.hash && u.origin === base.origin && u.pathname === base.pathname && [...u.searchParams.keys()].length === 1 && u.searchParams.has('code')) {
        add(u.searchParams.get('code'));
      }
    } catch {}
    return ' ';
  });
  const plain = strippedUrls.replace(/<[^>]*>/g, ' ');
  for (const token of plain.split(/[^A-Za-z0-9]+/)) {
    if (token.length < 5 || token.length > 32) continue;
    const hasLetter = /[A-Za-z]/.test(token);
    const hasDigit = /[0-9]/.test(token);
    const isAllUpper = token === token.toUpperCase() && hasLetter;
    if (!hasLetter) continue;
    if (!hasDigit && !(isAllUpper && token.length >= 6)) continue;
    if (EXTRACT_STOPWORDS.has(token.toUpperCase())) continue;
    add(token);
  }
  return found;
}
function applyExtractedCodes() {
  const candidates = extractCandidates(document.getElementById('inputText').value, gameKey());
  if (!candidates.length) return;
  replaceInput(candidates.join('\n'));
  showToast(`${candidates.length}件のコードを抽出しました`, 'ok');
}

/* ══════════════ INPUT ANALYSIS ══════════════ */
function onCodesInput() { inputUndo = null; inputOverflow = false; renderPreview(); }
function analyzeCodes(raw) {
  const stats = S.analyze(raw, gameKey());
  if (inputOverflow) {
    stats.codes = [];
    stats.fatal = '入力は10,000文字までです。貼り付ける内容を減らしてください。';
  }
  return stats;
}

function renderCodeValidation(stats, raw) {
  const el = document.getElementById('codeValidation');
  const notes = [];
  if (stats.urls) notes.push(`公式URL ${stats.urls}件から抽出`);
  if (stats.duplicates) notes.push(`重複 ${stats.duplicates}件を整理`);
  if (stats.invalid.length) {
    notes.push(`除外 ${stats.invalid.length}件：` + stats.invalid.slice(0, 3).map(r => `${r.line}行目 ${r.reason}`).join('／') + (stats.invalid.length > 3 ? ' ほか' : ''));
  }
  const countEl = document.getElementById('codeCount');
  if (countEl) countEl.textContent = `${stats.codes.length} / 20`;
  const charEl = document.getElementById('charCount');
  if (charEl) {
    charEl.textContent = `${stats.charCount.toLocaleString()} / 10,000文字`;
    charEl.hidden = stats.charCount < 2000 && !stats.fatal;
  }
  const meter = document.getElementById('inputMeter'), fill = document.getElementById('inputMeterFill');
  if (meter && fill) {
    const pct = stats.fatal ? 100 : Math.min(100, Math.round((stats.codes.length / L.codes) * 100));
    fill.style?.setProperty('width', `${pct}%`);
    meter.dataset.state = stats.fatal || stats.invalid.length ? 'err' : stats.codes.length >= 16 ? 'warn' : 'ok';
  }
  el.textContent = stats.fatal || notes.join(' ・ ');
  el.className = `status-banner ${stats.fatal || stats.invalid.length ? 'err' : stats.duplicates ? 'warn' : ''}`.trim();
  document.getElementById('inputText').setAttribute('aria-invalid', String(!!stats.fatal || !!stats.invalid.length));

  const suggest = document.getElementById('gameSuggest');
  let other = '';
  if (suggest) {
    other = !stats.fatal && stats.invalid.length ? detectOtherGame(raw, gameKey()) : '';
    if (other) {
      suggest.hidden = false;
      suggest.innerHTML = `<span><strong>${esc(S.GAMES[other].name)}</strong>の交換URLを検出しました</span><button type="button" class="game-suggest-btn" data-action="switchDetectedGame" data-game="${esc(other)}">${esc(S.GAMES[other].short)}に切り替え</button>`;
    } else {
      suggest.hidden = true;
      suggest.textContent = '';
    }
  }

  const extractEl = document.getElementById('extractSuggest');
  if (extractEl) {
    const candidates = !stats.fatal && !other && stats.invalid.length ? extractCandidates(raw, gameKey()) : [];
    const different = candidates.length > 0 && candidates.join('\n') !== stats.codes.join('\n');
    if (different) {
      extractEl.hidden = false;
      extractEl.innerHTML = `<span>貼り付けた文章から <strong>${candidates.length}件</strong> のコード候補を見つけました</span><button type="button" class="extract-suggest-btn" data-action="applyExtract">コードを抽出</button>`;
    } else {
      extractEl.hidden = true;
      extractEl.textContent = '';
    }
  }
}

async function pasteCodes() {
  const ta = document.getElementById('inputText');
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) return showToast('クリップボードが空です', 'warn');
    const next = ta.value + (ta.value && !ta.value.endsWith('\n') ? '\n' : '') + text;
    if (next.length > L.inputChars) {
      inputOverflow = true;
      renderPreview();
      return showToast('10,000文字を超えるため貼り付けを中止しました。', 'err');
    }
    ta.value = next;
    onCodesInput();
    ta.focus();
  } catch {
    ta.focus();
    showToast('入力欄で Ctrl+V（長押し貼り付け）を使用してください', 'warn');
  }
}

function insertSample() {
  replaceInput('SAMPLE123\nSAMPLE456');
  showToast('サンプルコードを入力しました（実際の報酬コードではありません）', 'info');
}

function syncMobileCopyLabel(count = analyzeCodes(document.getElementById('inputText').value).codes.length) {
  const mobileBtn = document.getElementById('mobileCopyBtn');
  if (!mobileBtn || mobileBtn.dataset.state === 'copied') return;
  const label = resultView === 'links'
    ? (count > 1 ? `URLをまとめてコピー（${count}件）` : 'URLをコピー')
    : (count > 1 ? `Discord用をコピー（${count}件）` : 'Discord用をコピー');
  mobileBtn.innerHTML = `${iconSvg('copy')}<span>${label}</span>`;
}

function updateProgressUI(codes, gKey) {
  const row = document.getElementById('progressBarRow');
  if (!row) return;
  if (!codes.length || resultView !== 'links') { row.hidden = true; return; }
  const opened = codes.filter(c => openedCodes.has(`${gKey}:${c}`)).length;
  row.hidden = false;
  const summary = document.getElementById('progressSummary');
  const text = document.getElementById('progressText');
  const fill = document.getElementById('progressFill');
  const reset = document.getElementById('resetOpenedBtn');
  const allDone = opened === codes.length;
  if (summary) summary.classList.toggle('all-done', allDone);
  if (text) text.textContent = allDone ? `${opened} / ${codes.length} すべて開済` : `${opened} / ${codes.length} 開済`;
  if (fill) fill.style?.setProperty('width', `${Math.round((opened / codes.length) * 100)}%`);
  if (reset) reset.hidden = opened === 0;
}

function loadOpenedCodes() {
  openedCodes.clear();
  if (!saveEnabled) { storageRemove(OPENED_KEY); return; }
  try {
    const raw = boundedRead(OPENED_KEY);
    if (!raw) return;
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return;
    for (const entry of list.slice(-OPENED_LIMIT)) {
      if (typeof entry !== 'string') continue;
      const idx = entry.indexOf(':');
      if (idx <= 0) continue;
      const g = entry.slice(0, idx), c = entry.slice(idx + 1);
      if (Object.hasOwn(S.GAMES, g) && !S.codeReason(c, g)) openedCodes.add(`${g}:${c}`);
    }
  } catch {}
}

function saveOpenedCodes() {
  if (!saveEnabled) return;
  const items = [...openedCodes].slice(-OPENED_LIMIT);
  if (items.length) storageWrite(OPENED_KEY, items);
  else storageRemove(OPENED_KEY);
}

function toggleOpenedCode(code) {
  const gKey = gameKey();
  const key = `${gKey}:${code}`;
  const next = !openedCodes.has(key);
  if (next) openedCodes.add(key);
  else openedCodes.delete(key);
  saveOpenedCodes();
  const escCode = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(code) : code;
  const row = document.querySelector(`.code-row[data-code="${escCode}"]`);
  if (row) {
    if (row.dataset) row.dataset.opened = next ? 'true' : 'false';
    const checkBtn = row.querySelector?.('[data-action="toggleOpened"]');
    if (checkBtn) {
      checkBtn.setAttribute('aria-pressed', String(next));
      checkBtn.setAttribute('aria-label', `${code}を開済として${next ? '解除' : 'マーク'}`);
      checkBtn.title = next ? '開済を解除' : '開済にする';
    }
  }
  updateProgressUI(analyzeCodes(document.getElementById('inputText').value).codes, gKey);
}

function resetOpenedCodes() {
  const gKey = gameKey();
  const prefix = `${gKey}:`;
  for (const key of [...openedCodes]) if (key.startsWith(prefix)) openedCodes.delete(key);
  saveOpenedCodes();
  for (const row of document.querySelectorAll('.code-row[data-opened="true"]')) {
    row.dataset.opened = 'false';
    const checkBtn = row.querySelector?.('[data-action="toggleOpened"]');
    if (checkBtn) {
      const code = checkBtn.dataset.code || '';
      checkBtn.setAttribute('aria-pressed', 'false');
      checkBtn.setAttribute('aria-label', `${code}を開済としてマーク`);
      checkBtn.title = '開済にする';
    }
  }
  updateProgressUI(analyzeCodes(document.getElementById('inputText').value).codes, gKey);
  showToast('開済をリセットしました', 'info');
}

/* ══════════════ RENDER PREVIEW ══════════════ */
function renderPreview() {
  const raw = document.getElementById('inputText').value;
  const stats = analyzeCodes(raw);
  const codes = stats.codes;
  const gKey = gameKey();
  const rs = document.getElementById('resultSection');
  const resultCount = document.getElementById('resultCount');
  renderCodeValidation(stats, raw);
  updateInputActions(stats);

  if (document.body?.dataset) document.body.dataset.hasCodes = String(codes.length > 0);
  const hostEl = document.getElementById('portalHost');
  if (hostEl && currentBaseUrl) { try { hostEl.textContent = new URL(currentBaseUrl).hostname; } catch {} }

  const sig = `${gKey}:${codes.join(',')}`;
  if (codes.length && sig !== lastCodeSignature && resultCount.classList) {
    resultCount.classList.remove('pulse');
    void resultCount.offsetWidth;
    resultCount.classList.add('pulse');
  }
  lastCodeSignature = sig;

  resultCount.textContent = `${codes.length}件`;
  if (resultCount.dataset) resultCount.dataset.hasItems = String(codes.length > 0);

  const copyUrlsBtn = document.getElementById('copyUrls');
  const copyMdBtn = document.getElementById('copyMarkdown');
  copyUrlsBtn.disabled = !codes.length;
  copyMdBtn.disabled = !codes.length;
  if (copyUrlsBtn.dataset.state !== 'copied') {
    const urlLabel = codes.length > 1 ? `URLをまとめてコピー（${codes.length}件）` : 'URLをコピー';
    copyUrlsBtn.innerHTML = `${iconSvg('copy')}<span>${urlLabel}</span>`;
  }
  if (copyMdBtn.dataset.state !== 'copied') {
    const mdLabel = codes.length > 1 ? `Discord用テキストをコピー（${codes.length}件）` : 'Discord用テキストをコピー';
    copyMdBtn.innerHTML = `${iconSvg('copy')}<span>${mdLabel}</span>`;
  }
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) { shareBtn.hidden = !canShare; shareBtn.disabled = !codes.length; }
  const mobileShare = document.getElementById('mobileShareBtn');
  if (mobileShare) { mobileShare.hidden = !canShare || !codes.length; mobileShare.disabled = !codes.length; }
  syncMobileCopyLabel(codes.length);

  const emptyTitle = document.getElementById('emptyTitle');
  const emptySub = document.getElementById('emptySub');
  if (emptyTitle && emptySub) {
    emptyTitle.textContent = stats.fatal ? '入力上限を超えています' : stats.invalid.length && !codes.length ? '有効なコードがありません' : 'コードを入力するとリンクを作成します';
    const subMsg = stats.fatal ? '入力内容を減らしてください。' : stats.invalid.length && !codes.length ? '半角英数字のコードや公式URLを1行ずつ入力してください。' : '';
    emptySub.textContent = subMsg;
    emptySub.hidden = !subMsg;
  }
  updateProgressUI(codes, gKey);
  updateSendState();

  const mdMeta = document.getElementById('mdMeta');
  if (!codes.length || !currentBaseUrl) {
    rs.classList.remove('show');
    document.getElementById('outputText').textContent = '';
    document.getElementById('linkList').replaceChildren();
    if (mdMeta) mdMeta.textContent = '';
    return;
  }

  const prefix = document.getElementById('headingSelect')?.value ?? '#';
  const chunks = S.messages(codes, gKey, prefix);
  let md = '', html = '';
  codes.forEach(code => {
    const link = `${currentBaseUrl}${encodeURIComponent(code)}`;
    const isOpened = openedCodes.has(`${gKey}:${code}`);
    md += prefix ? `${prefix} [交換コード：${code}](${link})\n` : `[交換コード：${code}](${link})\n`;
    html += `<div class="code-row" data-code="${esc(code)}" data-link="${esc(link)}" data-opened="${isOpened ? 'true' : 'false'}">
      <button class="row-check" type="button" data-action="toggleOpened" data-code="${esc(code)}" aria-pressed="${isOpened ? 'true' : 'false'}" aria-label="${esc(code)}を開済として${isOpened ? '解除' : 'マーク'}" title="${isOpened ? '開済を解除' : '開済にする'}">
        <span class="row-check-circle" aria-hidden="true">${iconSvg('check')}</span>
      </button>
      <div class="code-info">
        <div class="code-head"><span class="code-text" translate="no">${esc(code)}</span><span class="opened-pill">開済</span></div>
        <span class="code-url" translate="no">${esc(link)}</span>
      </div>
      <div class="code-actions">
        <button class="row-btn" type="button" data-action="link" aria-label="${esc(code)}のURLをコピー" title="URLをコピー">${iconSvg('copy')}<span class="row-btn-label-copy">コピー</span></button>
        <a href="${esc(link)}" target="_blank" rel="noopener noreferrer" class="row-btn row-btn-open" data-open-code="${esc(code)}" aria-label="${esc(code)}の公式交換ページを開く" title="公式交換ページを開く">${iconSvg('external')}<span>開く</span></a>
      </div>
    </div>`;
  });

  const mdTrimmed = md.trim();
  document.getElementById('outputText').textContent = mdTrimmed;
  if (mdMeta) mdMeta.textContent = `${mdTrimmed.length.toLocaleString()}文字 · ${chunks.length}投稿`;
  document.getElementById('linkList').innerHTML = html;
  rs.classList.add('show');
}

/* ══════════════ COPY ══════════════ */
function getOutputSnapshot() {
  const codes = analyzeCodes(document.getElementById('inputText').value).codes;
  const prefix = document.getElementById('headingSelect').value;
  const markdown = codes.length ? S.lines(codes, gameKey(), prefix).map(r => r.content).join('\n') : '';
  return { game: S.GAMES[gameKey()]?.name, gameKey: gameKey(), baseUrl: currentBaseUrl, codes, prefix, markdown };
}

async function copyText(btn) {
  const snapshot = getOutputSnapshot();
  if (!snapshot.codes.length) return;
  if (!await copyToClipboard(snapshot.markdown)) return showToast('コピーに失敗しました。テキストを選択してコピーしてください。', 'err');
  saveHistory(snapshot.markdown, snapshot.codes, snapshot);
  copyFeedback(btn);
}

async function copyUrls(btn) {
  const snapshot = getOutputSnapshot();
  if (!snapshot.codes.length) return;
  if (!await copyToClipboard(snapshot.codes.map(c => snapshot.baseUrl + encodeURIComponent(c)).join('\n'))) return showToast('コピーに失敗しました', 'err');
  saveHistory(snapshot.markdown, snapshot.codes, snapshot);
  copyFeedback(btn);
}

async function copyLinkValue(btn) {
  const row = btn.closest('.code-row');
  const value = row?.dataset.link;
  if (!value) return;
  if (!await copyToClipboard(value)) return showToast('コピーに失敗しました', 'err');
  copyFeedback(btn);
}

async function shareActiveOutput() {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return;
  const snapshot = getOutputSnapshot();
  if (!snapshot.codes.length) return;
  const text = resultView === 'links'
    ? snapshot.codes.map(c => snapshot.baseUrl + encodeURIComponent(c)).join('\n')
    : snapshot.markdown;
  try {
    await navigator.share({ title: `${snapshot.game || 'HoyoGift Hub'} 交換コード`, text });
    saveHistory(snapshot.markdown, snapshot.codes, snapshot);
  } catch (err) {
    if (err?.name !== 'AbortError') showToast('共有できませんでした', 'warn');
  }
}

function copyFeedback(btn) {
  if (!btn || btn.dataset.state === 'copied') return;
  const original = btn.innerHTML;
  const originalLabel = btn.getAttribute('aria-label');
  btn.dataset.state = 'copied';
  btn.innerHTML = `${iconSvg('check')}${btn.classList.contains('row-btn') ? '<span class="row-btn-label-copy">コピー済</span>' : '<span>コピーしました</span>'}`;
  btn.setAttribute('aria-label', 'コピーしました');
  setTimeout(() => {
    if (btn.isConnected) {
      btn.innerHTML = original;
      delete btn.dataset.state;
      if (originalLabel) btn.setAttribute('aria-label', originalLabel);
      else btn.removeAttribute('aria-label');
    }
  }, 1800);
}

/* ══════════════ DISCORD SEND ══════════════ */
function sendToDiscord() {
  if (sendBusy) return;
  try {
    const snapshot = getOutputSnapshot(), targets = targetsForGame().map(w => ({ ...w }));
    if (!snapshot.codes.length) throw Error('入力内容を確認してください。');
    if (!targets.length) throw Error('対応ゲームを設定した送信先を有効にしてください。');
    const items = targets.flatMap(target => S.messages(snapshot.codes, snapshot.gameKey, snapshot.prefix).map(chunk => ({ ...chunk, target, game: snapshot.gameKey, prefix: snapshot.prefix })));
    reviewPlan({ kind: 'normal', items, snapshot });
  } catch (error) { showToast(error.message, 'warn'); }
}

function reviewPlan(plan) {
  const keys = delivery.validatePlan(plan), left = delivery.remaining(plan.kind, keys);
  if (left) return showToast(`あと${Math.ceil(left / 1000)}秒お待ちください。`, 'warn');
  const repeats = plan.kind === 'test' ? [] : delivery.repeats(plan.items);
  const names = [...new Set(plan.items.map(i => i.target.name))];
  const count = new Set(plan.items.flatMap(i => i.codes)).size;
  const body = [
    plan.kind === 'test' ? '接続確認を1投稿送信します。' : `対象ゲーム：${S.GAMES[plan.items[0].game].name}\nコード：${count}件`,
    `送信先：${names.join('・')}\n実際の投稿数：${plan.items.length}件`,
    repeats.length ? `送信済みのコードと送信先の組み合わせが${repeats.length}件あります。再告知として送信しますか？` : '',
    plan.kind === 'retry' ? '未送信・失敗分だけを再送します。通信切断時は届いている可能性があるため、チャンネルを確認してください。' : '',
    failedDeliveries.length && plan.kind === 'normal' ? '前回の再送待ちを今回の送信結果で置き換えます。' : ''
  ].filter(Boolean).join('\n\n');
  plan.reviewedAt = Date.now();
  showModal(plan.kind === 'test' ? 'テスト送信' : plan.kind === 'retry' ? '失敗分を再送' : 'Discordへ送信', body, () => executePlan(plan), repeats.length ? 'それでも送信' : '送信する');
}

async function executePlan(plan) {
  if (sendBusy) return;
  for (const item of plan.items) {
    const current = webhooks.find(w => w.id === item.target.id);
    if (!current || current.url !== item.target.url || current.game !== item.target.game || (plan.kind !== 'test' && !current.enabled)) {
      return showToast('送信先が変更されました。内容を確認し直してください。', 'warn');
    }
  }
  sendBusy = true; updateSendState();
  const status = document.getElementById('deliveryStatus');
  status.textContent = '送信中…'; status.className = 'status-banner';
  try {
    const result = await delivery.run(plan, (item, r) => {
      appendLog(item.target.name, r.message, r.ok);
      if (r.dead) { const w = webhooks.find(w => w.id === item.target.id); if (w) w.enabled = false; saveWebhooks(); }
    }, (done, total) => { status.textContent = `送信中… ${done} / ${total}投稿`; });
    if (plan.kind !== 'test') failedDeliveries = result.failed;
    if (result.ok && plan.snapshot) saveHistory(plan.snapshot.markdown, plan.snapshot.codes, plan.snapshot);
    const labels = { success: '送信成功', partial: '一部送信成功', error: '送信失敗' };
    status.textContent = `${labels[result.state]}：${result.ok} / ${result.total}投稿${result.failed.length ? '。失敗分はDiscordの「送信履歴」から再送できます。' : ''}`;
    status.className = `status-banner ${result.state === 'success' ? 'ok' : result.state === 'partial' ? 'warn' : 'err'}`;
    showToast(status.textContent, result.state === 'success' ? 'ok' : 'warn');
  } catch (error) {
    status.textContent = error.message; status.className = 'status-banner err';
    showToast(error.message, 'warn');
  } finally {
    sendBusy = false; updateSendState(); renderWebhooks();
  }
}

function retryFailedWebhooks() {
  if (sendBusy || !failedDeliveries.length) return;
  try { reviewPlan({ kind: 'retry', items: failedDeliveries.map(i => ({ ...i, target: { ...i.target }, codes: [...i.codes] })) }); }
  catch (error) { showToast(error.message, 'warn'); }
}

function updateRetryButton() {
  const btn = document.getElementById('retryFailedBtn'); if (!btn) return;
  const left = delivery.remaining('retry', failedDeliveries.map(i => targetKey(i.target)));
  btn.disabled = sendBusy || left > 0;
  btn.classList.toggle('hidden', !failedDeliveries.length);
  btn.innerHTML = `${iconSvg('retry')}<span>${left ? `あと${Math.ceil(left / 1000)}秒` : `失敗分を再送（${failedDeliveries.length}）`}</span>`;
}

function testWebhook(id) {
  const target = webhooks.find(w => w.id === id); if (!target || sendBusy) return;
  try { reviewPlan({ kind: 'test', items: [{ target: { ...target }, content: 'HoyoGift Hub 接続確認', codes: [] }] }); }
  catch (error) { showToast(error.message, 'warn'); }
}

/* ══════════════ PREFERENCES & STORAGE ══════════════ */
function loadPreferences() {
  try {
    const saved = JSON.parse(boundedRead(PREF_KEY) || '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved) || (saved.saveEnabled !== undefined && typeof saved.saveEnabled !== 'boolean')) throw Error();
    saveEnabled = saved.saveEnabled !== false;
    if (saveEnabled) {
      if (typeof saved.game === 'string' && Object.hasOwn(S.GAMES, saved.game)) {
        for (const radio of document.querySelectorAll('.game-radio')) radio.checked = radio.value === S.GAMES[saved.game].base;
      }
      if (['links', 'markdown'].includes(saved.view)) resultView = saved.view;
      if (['#', '##', '###', ''].includes(saved.heading)) document.getElementById('headingSelect').value = saved.heading;
      if (['light', 'dark'].includes(saved.theme)) currentTheme = saved.theme;
    }
  } catch { saveEnabled = false; }
  const toggle = document.getElementById('persistenceToggle');
  if (toggle) toggle.checked = saveEnabled;
  updateStorageModeUI();
}

function storePreferences() {
  storageWrite(PREF_KEY, {
    saveEnabled,
    ...(saveEnabled ? { game: gameKey(), view: resultView, heading: document.getElementById('headingSelect').value, theme: currentTheme } : {})
  });
}

function togglePersistence(enabled) {
  const toggle = document.getElementById('persistenceToggle');
  if (enabled) {
    saveEnabled = true;
    storePreferences();
    if (!settingsLoadIssue) storageWrite(STORAGE_KEY, webhooks);
    storageWrite(HISTORY_KEY, histories);
    saveOpenedCodes();
    updateStorageModeUI();
    return showToast('ブラウザ保存を有効にしました', 'ok');
  }
  toggle.checked = true;
  showModal('ブラウザ保存を停止', '保存済みのWebhookと履歴を削除し、以後は現在のタブを閉じるまでだけ保持します。', () => {
    saveEnabled = false;
    toggle.checked = false;
    storePreferences();
    storageRemove(STORAGE_KEY);
    storageRemove(HISTORY_KEY);
    storageRemove(OPENED_KEY);
    delivery.forgetSent();
    histories = [];
    renderHistories();
    updateStorageModeUI();
    showToast('保存しないモードに切り替えました', 'info');
  });
}

function updateStorageModeUI() {
  const status = document.getElementById('storageStatusBtn');
  if (status) {
    document.getElementById('storageStatusText').textContent = saveEnabled ? 'ブラウザ保存 ON' : 'ブラウザ保存 OFF';
    status.setAttribute('aria-label', saveEnabled ? '保存ON：設定と履歴をこのブラウザに保存。データ管理を開く' : '保存OFF：設定はこのタブ内だけで保持。データ管理を開く');
    status.classList.toggle('storage-off', !saveEnabled);
  }
  const help = document.getElementById('storageModeHelp');
  if (!help) return;
  help.textContent = saveEnabled
    ? 'Webhookと履歴をこのブラウザに保存します。送信済み記録は保存ON時のみ最大30日・1,000件。運営サーバーへは送信しません。'
    : '保存OFF：Webhookは現在のタブ内だけ保持し、履歴は記録しません。連打防止用の時刻とWebhook識別番号のみ共有します。';
  help.classList.toggle('storage-off', !saveEnabled);
}

function clearAllData() {
  if (sendBusy) return showToast('送信完了後に削除してください', 'warn');
  showModal('全ローカルデータを削除', 'Webhook、作成履歴、送信ログ、入力中のコードを削除します。連打防止用の時刻は残ります。この操作は取り消せません。', () => {
    [STORAGE_KEY, HISTORY_KEY, PREF_KEY, OPENED_KEY].forEach(storageRemove);
    delivery.forgetSent(); settingsLoadIssue = ''; inputOverflow = false; inputUndo = null;
    openedCodes.clear();
    webhooks = []; histories = []; failedDeliveries = []; saveEnabled = true;
    document.getElementById('persistenceToggle').checked = true;
    document.getElementById('webhookName').value = '';
    document.getElementById('webhookUrl').value = '';
    document.getElementById('inputText').value = '';
    renderWebhooks(); renderHistories(); renderPreview();
    clearLog(false); updateRetryButton(); updateStorageModeUI();
    showToast('すべてのローカルデータを削除しました', 'ok');
  });
}

/* ══════════════ WEBHOOKS ══════════════ */
function loadWebhooks() {
  webhooks = []; settingsLoadIssue = '';
  if (saveEnabled) {
    try {
      const raw = boundedRead(STORAGE_KEY);
      if (raw) webhooks = S.normalizeWebhooks(JSON.parse(raw), { legacy: true });
    } catch {
      settingsLoadIssue = '保存データを安全に読み込めませんでした。元のデータは保持しています。「保存・バックアップ」からURL付きバックアップを書き出し、正しいJSONを読み込むか全データを削除してください。';
    }
  } else {
    storageRemove(STORAGE_KEY); storageRemove(HISTORY_KEY); delivery.forgetSent();
  }
  renderWebhooks();
}

function saveWebhooks(refresh = true) {
  if (settingsLoadIssue) return;
  if (saveEnabled) storageWrite(STORAGE_KEY, webhooks);
  if (refresh) renderWebhooks();
  updateSendState();
}

function addWebhook() {
  if (sendBusy || settingsLoadIssue) return;
  const error = document.getElementById('webhookError'); error.textContent = '';
  const validName = validateNewWebhookField(document.getElementById('webhookName'));
  const validUrl = validateNewWebhookField(document.getElementById('webhookUrl'));
  if (!validName || !validUrl) { document.getElementById(!validName ? 'webhookName' : 'webhookUrl').focus(); return; }
  try {
    if (webhooks.length >= L.webhooks) throw Error('Webhookは10件までです。不要な送信先を削除してください。');
    const w = {
      id: nextWebhookId(),
      name: S.name(document.getElementById('webhookName').value),
      url: S.webhookUrl(document.getElementById('webhookUrl').value).url,
      game: document.getElementById('webhookGame').value,
      enabled: true
    };
    webhooks = S.normalizeWebhooks([...webhooks, w]);
    saveWebhooks();
    document.getElementById('webhookName').value = '';
    document.getElementById('webhookUrl').value = '';
    error.textContent = '';
    setAddDrawer(false);
    showToast('送信先を登録しました', 'ok');
  } catch (e) { error.textContent = e.message; showToast(e.message, 'err'); }
}

function updateWebhook(id, key, val) {
  if (sendBusy || settingsLoadIssue || !['name', 'url', 'game', 'enabled'].includes(key)) return;
  const w = webhooks.find(h => h.id === id); if (!w) return;
  try {
    if (key === 'url') val = S.webhookUrl(val).url;
    if (key === 'name') val = S.name(val);
    if (key === 'enabled' && val && (!w.url || !w.game)) throw Error('先にURLと対応ゲームを設定してください。');
    const candidate = { ...w, [key]: val };
    if (key === 'url') candidate.draft = false;
    const next = S.normalizeWebhooks(webhooks.map(h => h.id === id ? candidate : h));
    if (key === 'url') delivery.resetTarget(val);
    webhooks = next; saveWebhooks(false); refreshWebhookCard(id);
    const card = document.querySelector(`.wh-item[data-webhook-id="${id}"]`);
    card.querySelector('.wh-error').textContent = '';
    card.querySelector(`[data-edit="${key}"]`).removeAttribute('aria-invalid');
  } catch (e) {
    const card = document.querySelector(`.wh-item[data-webhook-id="${id}"]`), control = card?.querySelector(`[data-edit="${key}"]`);
    if (control) { if (key === 'enabled') control.checked = w.enabled; else control.value = w[key]; control.setAttribute('aria-invalid', 'true'); }
    if (card) card.querySelector('.wh-error').textContent = e.message;
  }
}

function deleteWebhook(id) {
  if (sendBusy) return;
  const w = webhooks.find(h => h.id === id); if (!w) return;
  showModal('送信先を削除', `「${w.name}」を削除しますか？`, () => {
    if (sendBusy) return;
    webhooks = webhooks.filter(h => h.id !== id);
    saveWebhooks();
  });
}

function toggleAll(state) {
  if (sendBusy || settingsLoadIssue) return;
  webhooks.forEach(w => w.enabled = !!state && !!w.url && !!w.game);
  saveWebhooks();
}

function gameOptions(game) {
  return `<option value="" ${game === '' ? 'selected' : ''}>ゲームを選択</option>` + Object.entries(S.GAMES).map(([key, g]) => `<option value="${key}" ${game === key ? 'selected' : ''}>${g.name}</option>`).join('');
}

function renderWebhooks() {
  const list = document.getElementById('webhookList'); if (!list) return;
  const open = new Set([...list.querySelectorAll('details[open]')].map(el => el.dataset.editor));
  document.getElementById('settingsIssue').textContent = settingsLoadIssue;
  document.getElementById('webhookCount').textContent = `${webhooks.length} / 10`;
  for (const btn of document.querySelectorAll('[data-action="allOn"],[data-action="allOff"]')) btn.disabled = !webhooks.length;
  const badge = document.getElementById('whBadge');
  const activeCount = webhooks.filter(w => w.enabled).length;
  if (badge) { badge.textContent = String(activeCount); badge.hidden = !webhooks.length; }
  if (!webhooks.length) {
    list.innerHTML = `<div class="empty-state">
      <div class="empty-badge" aria-hidden="true">${iconSvg('webhook')}</div>
      <p>Discord送信先はまだ登録されていません</p>
      <span>作品ごとにWebhook URLを登録すると、リンク作成画面から直接投稿できます。</span>
      <div class="empty-actions"><button type="button" class="btn btn-soft" data-action="openAdd">${iconSvg('plus')}<span>最初の送信先を追加</span></button></div>
    </div>`;
    updateSendState();
    return;
  }
  list.innerHTML = webhooks.map(h => `<div class="wh-item${h.enabled ? '' : ' off'}" data-webhook-id="${h.id}">
    <div class="wh-head">
      <span class="game-tag" data-game="${esc(h.game)}" data-summary-mark>${h.game ? iconSvg(gameIconName(h.game)) : ''}<span>${esc(S.GAMES[h.game]?.short || '未設定')}</span></span>
      <div class="wh-title"><strong data-summary-name>${esc(h.name)}</strong><span class="wh-state" data-summary-state>${h.enabled ? '送信ON' : '送信OFF'}</span></div>
      <div class="wh-actions">
        <button class="wh-test-btn" type="button" data-action="test" data-id="${h.id}" ${!h.url ? 'disabled' : ''} aria-label="${esc(h.name)}へテスト送信">テスト送信</button>
        <label class="switch-wrap"><input type="checkbox" ${h.enabled ? 'checked' : ''} data-edit="enabled" data-id="${h.id}" aria-label="${esc(h.name)}を有効にする"><span class="switch-track" aria-hidden="true"></span></label>
      </div>
    </div>
    <p class="status-banner warn wh-setup-note" ${h.game && h.url ? 'hidden' : ''}>URLと対応ゲームを設定してから有効にしてください。</p>
    <details class="wh-editor" data-editor="${h.id}" ${open.has(String(h.id)) || !h.game || !h.url ? 'open' : ''}>
      <summary>${iconSvg('settings')}<span>編集</span>${iconSvg('down', 'icon chevron')}</summary>
      <div class="wh-editor-fields">
        <label class="field"><span>わかりやすい名前</span><input class="text-input" maxlength="80" value="${esc(h.name)}" data-edit="name" data-id="${h.id}" aria-label="Webhookの表示名" autocomplete="off"></label>
        <label class="field"><span>対象ゲーム</span><select class="select-input" data-edit="game" data-id="${h.id}" aria-label="${esc(h.name)}の対象ゲーム">${gameOptions(h.game)}</select></label>
        <div class="field field-wide"><label for="wu${h.id}">Webhook URL</label><div class="password-wrap"><input type="password" id="wu${h.id}" class="text-input" maxlength="300" value="${esc(h.url)}" data-edit="url" data-id="${h.id}" aria-label="${esc(h.name)}のWebhook URL" autocomplete="off" spellcheck="false"><button class="field-eye" type="button" data-action="eye" data-field="wu${h.id}" aria-label="Webhook URLを表示">${iconSvg('eye')}</button></div></div>
        <p class="field-error wh-error field-wide" aria-live="polite"></p>
        <div class="wh-editor-foot field-wide"><span>入力欄を離れると自動で反映されます。</span><button class="icon-btn del" type="button" data-action="deleteWebhook" data-id="${h.id}" aria-label="${esc(h.name)}を削除">${iconSvg('trash')}<span>削除</span></button></div>
      </div>
    </details>
  </div>`).join('');
  updateSendState();
}

function refreshWebhookCard(id) {
  const w = webhooks.find(w => w.id === id), card = document.querySelector(`.wh-item[data-webhook-id="${id}"]`);
  if (!w || !card) return;
  card.classList.toggle('off', !w.enabled);
  card.querySelector('[data-summary-name]').textContent = w.name;
  const mark = card.querySelector('[data-summary-mark]');
  mark.dataset.game = w.game || '';
  mark.innerHTML = `${w.game ? iconSvg(gameIconName(w.game)) : ''}<span>${esc(S.GAMES[w.game]?.short || '未設定')}</span>`;
  card.querySelector('[data-summary-state]').textContent = w.enabled ? '送信ON' : '送信OFF';
  card.querySelector('.wh-setup-note').hidden = !!w.url && !!w.game;
  for (const input of card.querySelectorAll('[data-edit]')) {
    if (input.type === 'checkbox') input.checked = w.enabled;
    else input.value = w[input.dataset.edit];
  }
  card.querySelector('[data-edit="enabled"]').setAttribute('aria-label', `${w.name}を有効にする`);
  card.querySelector('[data-action="test"]').setAttribute('aria-label', `${w.name}へテスト送信`);
  const badge = document.getElementById('whBadge');
  if (badge) { badge.textContent = String(webhooks.filter(x => x.enabled).length); badge.hidden = !webhooks.length; }
  updateSendState();
}

function validateNewWebhookField(input) {
  if (!['webhookName', 'webhookUrl'].includes(input.id)) return true;
  const error = document.getElementById(input.id + 'Error');
  try {
    if (input.id === 'webhookName') S.name(input.value);
    else S.webhookUrl(input.value);
    error.textContent = ''; input.removeAttribute('aria-invalid');
    return true;
  } catch (e) {
    error.textContent = e.message; input.setAttribute('aria-invalid', 'true');
    return false;
  }
}

/* ══════════════ IMPORT / EXPORT ══════════════ */
function downloadSettings(data, label) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `hoyo_${label}_${new Date().toISOString().slice(0, 10)}.json` });
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportWebhooks(includeUrls = false) {
  if (includeUrls) return showModal('秘密情報を含むバックアップ', 'Webhook URLには投稿権限があります。JSONにURLが含まれます。公開・共有せず、安全な場所に保管してください。', () => {
    if (settingsLoadIssue) {
      try { downloadSettings(JSON.parse(boundedRead(STORAGE_KEY)), 'original_backup'); }
      catch { showToast('書き出せませんでした。ブラウザの保存データを確認してください。', 'err'); }
      return;
    }
    downloadSettings({ version: 1, kind: 'webhooks', webhooks }, 'private_backup');
  }, 'URL付きで書き出す');
  if (settingsLoadIssue) return showToast('元のデータはURL付きバックアップで保存してください。', 'warn');
  downloadSettings({ version: 1, kind: 'settings', webhooks: webhooks.map(({ id, name, game }) => ({ id, name, game, enabled: false })) }, 'settings');
}

function importWebhooks(e) {
  const input = e.target, f = input.files[0]; if (!f) return;
  input.value = ''; if (sendBusy) return;
  if (f.size > L.importBytes) return showToast('JSONは100KBまでです。ファイルを小さくしてください。', 'err');
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const next = S.parseImport(reader.result, f.size);
      showModal('設定を読み込み', `${next.length}件の設定で現在の登録を置き換えます。ゲーム未設定・URLなしの送信先は無効になります。`, () => {
        if (sendBusy) return;
        webhooks = next; settingsLoadIssue = ''; failedDeliveries = [];
        saveWebhooks(); setSettingsView('list'); showToast('設定を読み込みました', 'ok');
      }, '読み込む');
    } catch (error) { showToast(error.message, 'err'); }
  };
  reader.onerror = () => showToast('ファイルを読み込めませんでした。既存設定は保持しています。', 'err');
  reader.readAsText(f, 'UTF-8');
}

/* ══════════════ LOG ══════════════ */
function appendLog(name, msg, ok) {
  const area = document.getElementById('logArea');
  area.querySelector('.empty-state')?.remove();
  const row = document.createElement('div');
  row.className = `log-row ${ok ? 'ok' : 'err'}`;
  row.innerHTML = `<span class="log-time">[${new Date().toLocaleTimeString('ja-JP')}]</span><span class="log-name">${esc(name)}</span><span>${esc(msg)}</span>`;
  area.appendChild(row);
  while (area.children.length > L.logRows) area.firstElementChild.remove();
  area.scrollTop = area.scrollHeight;
}

function clearLog(notify = true) {
  if (sendBusy) return showToast('送信完了後にログを消去してください', 'warn');
  document.getElementById('logArea').innerHTML = `<div class="empty-state"><div class="empty-badge" aria-hidden="true">${iconSvg('log')}</div><p>送信ログはまだありません</p><span>テスト送信や一括送信の結果がここに記録されます。</span></div>`;
  failedDeliveries = []; updateRetryButton();
  if (notify) showToast('ログをクリアしました', 'info');
}

/* ══════════════ HISTORY ══════════════ */
function loadHistories() {
  histories = [];
  if (saveEnabled) {
    try {
      const value = JSON.parse(boundedRead(HISTORY_KEY) || '[]');
      if (!Array.isArray(value) || value.length > L.history) throw Error();
      histories = value.flatMap(h => {
        try {
          const game = S.gameFromBase(h.baseUrl);
          if (!Number.isSafeInteger(h.id) || !Number.isFinite(Date.parse(h.timestamp))) return [];
          const markdown = S.lines(h.codes, game, '#').map(r => r.content).join('\n');
          return [{ id: h.id, timestamp: h.timestamp, game: S.GAMES[game].name, baseUrl: h.baseUrl, codes: [...h.codes], markdown }];
        } catch { return []; }
      });
    } catch { showToast('一部の履歴を読み込めませんでした。', 'warn'); }
  }
  renderHistories();
}

function saveHistory(markdown, codes, snapshot = { game: currentGameLabel, baseUrl: currentBaseUrl }) {
  if (!saveEnabled) return;
  const codeKey = codes.join('\n');
  histories = histories.filter(h => !(h.game === snapshot.game && h.codes.join('\n') === codeKey));
  histories.unshift({ id: Math.max(Date.now(), ...histories.map(h => h.id + 1)), timestamp: new Date().toISOString(), game: snapshot.game, baseUrl: snapshot.baseUrl, codes, markdown });
  if (histories.length > HISTORY_LIMIT) histories = histories.slice(0, HISTORY_LIMIT);
  storageWrite(HISTORY_KEY, histories);
  renderHistories();
}

function deleteHistory(id) {
  histories = histories.filter(h => h.id !== id);
  if (saveEnabled) storageWrite(HISTORY_KEY, histories);
  renderHistories();
  showToast('履歴を削除しました', 'info');
}

function clearHistory() {
  if (!histories.length) return;
  showModal('履歴を全削除', 'すべての作成履歴を削除しますか？', () => {
    histories = []; storageRemove(HISTORY_KEY); renderHistories();
    showToast('履歴をクリアしました', 'info');
  });
}

async function copyHistory(id, btn) {
  const h = histories.find(x => x.id === id);
  if (!h || !h.codes?.length) return;
  const text = h.codes.map(c => h.baseUrl + encodeURIComponent(c)).join('\n');
  if (!await copyToClipboard(text)) return showToast('コピーに失敗しました', 'err');
  copyFeedback(btn);
}

function restoreHistory(id) {
  inputUndo = null;
  const h = histories.find(x => x.id === id); if (!h) return;
  for (const r of document.querySelectorAll('.game-radio')) {
    if (r.value === h.baseUrl) { r.checked = true; currentBaseUrl = h.baseUrl; currentGameLabel = h.game; }
  }
  syncGameTheme();
  inputOverflow = false;
  document.getElementById('inputText').value = h.codes.join('\n');
  renderPreview();
  switchTab('converter', null);
  showToast(`「${h.game}」の履歴を復元しました`, 'ok');
}

function renderHistories() {
  const list = document.getElementById('historyList'); if (!list) return;
  const badge = document.getElementById('histBadge');
  if (badge) { badge.textContent = String(histories.length); badge.hidden = !histories.length; }
  const clearBtn = document.getElementById('clearHistoryBtn');
  if (clearBtn) clearBtn.disabled = !histories.length;
  if (!histories.length) {
    list.innerHTML = saveEnabled
      ? `<div class="empty-state"><div class="empty-badge" aria-hidden="true">${iconSvg('history')}</div><p>履歴はまだありません</p><span>リンクをコピーまたはDiscord送信すると自動でここに記録されます。</span><div class="empty-actions"><button type="button" class="btn btn-secondary" data-action="tab" data-tab="converter">${iconSvg('wand')}<span>リンク作成へ戻る</span></button></div></div>`
      : `<div class="empty-state"><div class="empty-badge" aria-hidden="true">${iconSvg('database')}</div><p>ブラウザ保存がOFFになっています</p><span>保存をONにすると、作成したリンクの履歴が残ります。</span><div class="empty-actions"><button type="button" class="btn btn-secondary" data-action="storageSettings">${iconSvg('database')}<span>保存設定を開く</span></button></div></div>`;
    return;
  }
  list.innerHTML = histories.map(h => {
    const dt = new Date(h.timestamp);
    const date = dt.toLocaleDateString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit' });
    const time = dt.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    const gKey = S.gameFromBase(h.baseUrl);
    return `<div class="hist-item">
      <div class="hist-top">
        <div class="hist-meta">
          <span class="game-tag" data-game="${esc(gKey)}">${iconSvg(gameIconName(gKey))}<span>${esc(h.game)}</span></span>
          <span class="hist-time">${date} ${time}</span>
        </div>
        <div class="hist-actions">
          <button class="btn btn-secondary" type="button" data-action="copyHistory" data-id="${h.id}" aria-label="${esc(h.game)}のURLをコピー">${iconSvg('copy')}<span>コピー</span></button>
          <button class="btn btn-secondary" type="button" data-action="restore" data-id="${h.id}" aria-label="${esc(h.game)}の履歴を復元">${iconSvg('restore')}<span>使う</span></button>
          <button class="icon-btn del" type="button" data-action="deleteHistory" data-id="${h.id}" aria-label="${esc(h.game)}の履歴を削除" title="削除">${iconSvg('trash')}</button>
        </div>
      </div>
      <div class="hist-codes">${h.codes.map(c => `<span class="hist-code" translate="no">${esc(c)}</span>`).join('')}</div>
    </div>`;
  }).join('');
}

/* ══════════════ TOAST & MODAL ══════════════ */
function showToast(msg, type = 'info') {
  const map = { ok: 't-ok', err: 't-err', info: 't-info', warn: 't-warn' };
  const ico = { ok: 'check', err: 'close', info: 'info', warn: 'info' };
  const el = document.createElement('div');
  el.className = `toast ${map[type] || 't-info'}`;
  el.innerHTML = `<span class="t-ico">${iconSvg(ico[type] || 'info')}</span><span>${esc(msg)}</span>`;
  document.getElementById('toast-root').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 180); }, 2800);
}

let _mcb = null, _lastFocus = null;
function showModal(title, body, cb, confirmLabel = '実行する') {
  _lastFocus = document.activeElement;
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').textContent = body;
  document.getElementById('modalOk').textContent = confirmLabel;
  document.getElementById('app').inert = true;
  _mcb = cb;
  document.getElementById('modalOk').onclick = () => {
    const action = _mcb; _mcb = null; closeModal();
    Promise.resolve(action?.()).catch(() => showToast('処理に失敗しました。再度お試しください', 'err'));
  };
  document.getElementById('modal-root').classList.add('open');
  document.querySelector('#modal-root .modal-acts button')?.focus();
}
function closeModal() {
  document.getElementById('modal-root').classList.remove('open');
  document.getElementById('app').inert = false;
  _mcb = null;
  _lastFocus?.focus?.();
}

document.getElementById('modal-root')?.addEventListener('click', e => { if (e.target === e.currentTarget) closeModal(); });
document.addEventListener('keydown', e => {
  const root = document.getElementById('modal-root');
  if (root?.classList.contains('open')) {
    if (e.key === 'Escape') return closeModal();
    if (e.key !== 'Tab') return;
    const focusable = [...root.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && currentView === 'converter') {
    const btn = document.getElementById(resultView === 'links' ? 'copyUrls' : 'copyMarkdown');
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  }
});

/* ══════════════ INPUT UTILS & SEND STATE ══════════════ */
function updateInputActions(stats = analyzeCodes(document.getElementById('inputText').value)) {
  const raw = document.getElementById('inputText').value;
  document.getElementById('normalizeInputBtn').disabled = !!stats.fatal || !stats.codes.length || raw === stats.codes.join('\n');
  document.getElementById('undoInputBtn').disabled = inputUndo === null;
  const clearBtn = document.getElementById('clearInputBtn');
  if (clearBtn) clearBtn.disabled = !raw && !inputOverflow;
}

function replaceInput(value) {
  const input = document.getElementById('inputText');
  if (input.value === value) { inputOverflow = false; renderPreview(); return; }
  inputUndo = input.value.length <= L.inputChars ? input.value : null;
  input.value = value; inputOverflow = false; renderPreview();
  input.focus({ preventScroll: true });
}

function normalizeInput() {
  const stats = analyzeCodes(document.getElementById('inputText').value);
  if (stats.fatal || !stats.codes.length) return;
  replaceInput(stats.codes.join('\n'));
}

function undoInput() {
  if (inputUndo === null) return;
  const value = inputUndo; inputUndo = null; inputOverflow = false;
  document.getElementById('inputText').value = value;
  renderPreview();
  document.getElementById('inputText').focus({ preventScroll: true });
}

function clearField(id) {
  if (id === 'inputText') return replaceInput('');
  document.getElementById(id).value = '';
}

function togglePw(id, btn) {
  const el = document.getElementById(id); if (!el) return;
  el.type = el.type === 'password' ? 'text' : 'password';
  if (btn) {
    const isHidden = el.type === 'password';
    btn.innerHTML = iconSvg(isHidden ? 'eye' : 'eye-off');
    btn.setAttribute('aria-label', isHidden ? 'Webhook URLを表示' : 'Webhook URLを隠す');
  }
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch {}
  const helper = document.createElement('textarea');
  helper.value = text; helper.setAttribute('readonly', '');
  helper.style.position = 'fixed'; helper.style.opacity = '0';
  document.body.appendChild(helper); helper.select();
  try { return document.execCommand('copy'); }
  catch { return false; }
  finally { helper.remove(); }
}

function iconSvg(name, className = 'icon') { return `<svg class="${className}" aria-hidden="true"><use href="#icon-${name}"></use></svg>`; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function updateSendState() {
  const targets = targetsForGame(), btn = document.getElementById('sendBtn'); if (!btn) return;
  const codes = analyzeCodes(document.getElementById('inputText').value).codes;
  const posts = codes.length ? S.messages(codes, gameKey(), document.getElementById('headingSelect').value).length * targets.length : 0;
  const left = delivery.remaining('normal', targets.map(targetKey));
  btn.hidden = !targets.length;
  btn.disabled = sendBusy || !targets.length || left > 0 || !codes.length || targets.length > L.targets || posts > L.messages;
  btn.innerHTML = sendBusy ? '<div class="spin"></div><span>送信中…</span>' : `${iconSvg('send')}<span>${left ? `あと${Math.ceil(left / 1000)}秒` : 'Discordへ送信'}</span>`;
  const mobileSend = document.getElementById('mobileSendBtn');
  if (mobileSend) {
    mobileSend.hidden = !targets.length;
    mobileSend.disabled = btn.disabled;
  }
  const hint = document.getElementById('sendHint');
  const shortName = S.GAMES[gameKey()]?.short || 'この作品';
  const label = targets.length
    ? `${shortName} · ${targets.length}送信先${codes.length ? `（${posts}投稿）` : ''}`
    : `Discord送信：未設定`;
  const warning = targets.length > L.targets ? '送信先は1回5件以下にしてください。' : posts > L.messages ? '合計10投稿以内になるよう送信先やコードを減らしてください。' : '';
  const markup = `<span>${esc(warning || label)}</span><button type="button" class="discord-setup-link" data-action="settings">${targets.length ? '管理' : '設定'}</button>`;
  if (hint.dataset.signature !== markup) { hint.innerHTML = markup; hint.dataset.signature = markup; }
  hint.classList.toggle('limit-warning', !!warning);

  for (const control of document.querySelectorAll('#view-settings input,#view-settings button,#view-settings select')) {
    if (control.closest('.settings-tabs') || control.dataset.action === 'tab') continue;
    if (sendBusy) {
      if (control.dataset.busyDisabled === undefined) control.dataset.busyDisabled = String(control.disabled);
      control.disabled = true;
    } else if (control.dataset.busyDisabled !== undefined) {
      control.disabled = control.dataset.busyDisabled === 'true';
      delete control.dataset.busyDisabled;
    }
  }
  if (!sendBusy) {
    for (const button of document.querySelectorAll('[data-action="test"]')) {
      const w = webhooks.find(x => x.id === Number(button.dataset.id));
      const tLeft = w?.url ? delivery.remaining('test', [targetKey(w)]) : 0;
      const stopped = w?.url && delivery.rate.dead[targetKey(w)] > delivery.now();
      button.disabled = !w?.url || tLeft > 0;
      button.textContent = stopped ? 'URL要確認' : tLeft ? `あと${Math.ceil(tLeft / 1000)}秒` : 'テスト送信';
      button.title = stopped ? 'DiscordでURL・権限を確認し、URLを再設定してください。' : '';
    }
  }
  updateRetryButton();
}

/* ══════════════ EVENT BINDING ══════════════ */
function bindControls() {
  const actions = {
    toggleTheme,
    sample: insertSample,
    switchDetectedGame: el => selectGameByKey(el.dataset.game),
    applyExtract: applyExtractedCodes,
    toggleOpened: el => toggleOpenedCode(el.dataset.code),
    resetOpened: resetOpenedCodes,
    copyActive: el => resultView === 'links' ? copyUrls(el) : copyText(el),
    share: shareActiveOutput,
    heading: el => setHeading(el.dataset.heading),
    normalize: normalizeInput,
    undoInput,
    storageSettings: () => { switchTab('settings', null); setSettingsView('data'); },
    settingsView: el => setSettingsView(el.dataset.view),
    toggleAdd: () => setAddDrawer(document.getElementById('addWebhookDrawer').hidden),
    openAdd: () => setAddDrawer(true),
    closeAdd: () => setAddDrawer(false),
    settings: () => { setSettingsView('list'); switchTab('settings', null); if (!webhooks.length) setAddDrawer(true); },
    tab: el => switchTab(el.dataset.tab, el),
    help: el => openHelp(el.dataset.anchor),
    view: el => setResultView(el.dataset.view),
    paste: pasteCodes,
    clear: () => clearField('inputText'),
    copy: copyText,
    urls: copyUrls,
    send: sendToDiscord,
    link: copyLinkValue,
    add: addWebhook,
    eye: el => togglePw(el.dataset.field, el),
    allOn: () => toggleAll(true),
    allOff: () => toggleAll(false),
    export: () => exportWebhooks(false),
    backup: () => exportWebhooks(true),
    import: () => document.getElementById('importFile').click(),
    clearAll: clearAllData,
    clearHistory,
    clearLog,
    retry: retryFailedWebhooks,
    close: closeModal,
    test: el => testWebhook(Number(el.dataset.id)),
    deleteWebhook: el => deleteWebhook(Number(el.dataset.id)),
    copyHistory: el => copyHistory(Number(el.dataset.id), el),
    restore: el => restoreHistory(Number(el.dataset.id)),
    deleteHistory: el => deleteHistory(Number(el.dataset.id))
  };

  document.addEventListener('click', e => {
    const openLink = e.target.closest('a.row-btn-open[data-open-code]');
    if (openLink) {
      openedCodes.add(`${gameKey()}:${openLink.dataset.openCode}`);
      saveOpenedCodes();
      const row = openLink.closest('.code-row');
      if (row?.dataset) row.dataset.opened = 'true';
      const checkBtn = row?.querySelector('[data-action="toggleOpened"]');
      if (checkBtn) {
        checkBtn.setAttribute('aria-pressed', 'true');
        checkBtn.setAttribute('aria-label', `${openLink.dataset.openCode}を開済として解除`);
        checkBtn.title = '開済を解除';
      }
      updateProgressUI(analyzeCodes(document.getElementById('inputText').value).codes, gameKey());
      return;
    }
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const action = actions[el.dataset.action];
    if (action) {
      e.preventDefault();
      Promise.resolve(action(el)).catch(() => showToast('操作を完了できませんでした。', 'err'));
    }
  });

  document.addEventListener('change', e => {
    const el = e.target;
    if (el.matches('.game-radio')) onGameChange(el);
    else if (el.id === 'headingSelect') setHeading(el.value);
    else if (el.id === 'persistenceToggle') togglePersistence(el.checked);
    else if (el.id === 'importFile') importWebhooks(e);
    else if (el.dataset.edit) updateWebhook(Number(el.dataset.id), el.dataset.edit, el.type === 'checkbox' ? el.checked : el.value);
  });

  document.getElementById('webhookForm')?.addEventListener('submit', e => { e.preventDefault(); addWebhook(); });
  for (const id of ['webhookName', 'webhookUrl']) {
    const field = document.getElementById(id);
    field?.addEventListener('blur', e => {
      if (e.relatedTarget?.closest('#webhookForm button')) return;
      if (e.target.value || e.target.hasAttribute('aria-invalid')) validateNewWebhookField(e.target);
    });
    field?.addEventListener('input', e => { if (e.target.hasAttribute('aria-invalid')) validateNewWebhookField(e.target); });
  }

  window.addEventListener('popstate', () => syncFromHash(true));
  window.addEventListener('hashchange', () => syncFromHash(true));

  const input = document.getElementById('inputText');
  input?.addEventListener('input', onCodesInput);
  input?.addEventListener('paste', e => {
    const text = e.clipboardData?.getData('text') || '';
    if (input.value.length - (input.selectionEnd - input.selectionStart) + text.length > L.inputChars) {
      e.preventDefault(); inputOverflow = true; renderPreview();
      showToast('10,000文字を超えるため貼り付けを中止しました。', 'err');
    }
  });
  document.addEventListener('paste', e => {
    if (currentView !== 'converter' || document.getElementById('modal-root')?.classList.contains('open')) return;
    if (e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    const text = e.clipboardData?.getData('text') || '';
    if (!text.trim() || !input) return;
    e.preventDefault();
    const next = input.value + (input.value && !input.value.endsWith('\n') ? '\n' : '') + text;
    if (next.length > L.inputChars) {
      inputOverflow = true; renderPreview();
      return showToast('10,000文字を超えるため貼り付けを中止しました。', 'err');
    }
    input.value = next;
    onCodesInput();
    input.focus({ preventScroll: true });
    showToast('貼り付けた内容を読み取りました', 'ok');
  });

  window.addEventListener('storage', e => {
    if (e.key === PREF_KEY) {
      let pref;
      try { pref = JSON.parse(boundedRead(PREF_KEY) || '{}'); } catch { return; }
      if (pref.saveEnabled === false && saveEnabled) {
        saveEnabled = false; delivery.forgetSent(); histories = []; openedCodes.clear();
        document.getElementById('persistenceToggle').checked = false;
        renderHistories(); renderPreview(); updateStorageModeUI(); closeModal();
      }
    }
    if (e.key === OPENED_KEY && saveEnabled) { loadOpenedCodes(); renderPreview(); }
    if (e.key === STORAGE_KEY && saveEnabled && !sendBusy) { loadWebhooks(); closeModal(); }
    updateSendState();
  });
}

let storageWarningShown = false;
function storageWrite(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { storageWarning(); return false; }
}
function storageRemove(key) {
  try { localStorage.removeItem(key); return true; }
  catch { showToast('保存データを削除できませんでした。ブラウザのサイトデータ設定を確認してください。', 'err'); return false; }
}
function nextWebhookId() { return Math.max(Date.now(), ...webhooks.map(w => w.id + 1)); }
function storageWarning() {
  if (!storageWarningShown) {
    storageWarningShown = true;
    showToast('ブラウザに保存できません。設定の保持と複数タブの制限に影響します。', 'warn');
  }
}
