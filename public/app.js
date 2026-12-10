const state = {
  sessionId: null,
  sessionToken: null,
  tokenRevealed: false,
  theme: 'dark',
  mode: 'all', // all | pairs | mail | sms
  actionTab: 'pair', // pair | mail | sms
  inboxes: [],
  smsNumbers: [],
  pairs: [],
  mailMessages: [],
  smsMessages: [],
  providers: [],
  smsProviders: [],
  domains: [],
  poolSummary: null,
  catalog: [],
  catalogLimit: 80,
  catalogFreshOnly: false,
  catalogSearch: '',
  turboWait: null, // { active, kind, targetId, label, expiresAt, controller, timer }
  cmdkSelectedIndex: 0,
  settings: {
    defaultProvider: 'auto',
    pollIntervalMs: 5000,
    defaultTtlMinutes: 60,
    hideWelcomeEmails: false,
    autoCopyOtp: false,
    soundOnNewMail: true,
    browserNotifications: false,
  },
  selectedChannel: null, // null | { kind: 'pair' | 'mail' | 'sms', id: string }
  selectedItem: null, // null | { kind: 'mail' | 'sms', id: string }
  activeFilter: 'all', // all | otp | link | unread
  hideWelcome: false,
  hideHistory: false,
  searchQuery: '',
  activeReaderTab: 'html', // html | text | json
  activeSmsTab: 'text', // text | json
  lightPaper: false,
  snippetTopic: 'pair', // pair | mail | sms
  snippetLang: 'curl', // curl | powershell | node
  eventLog: [],
  justArrivedIds: new Set(),
  rotatingOps: new Set(),
  remoteImagesAllowedIds: new Set(),
};

const dom = {
  sseBadge: document.getElementById('sseBadge'),
  sseStatusText: document.getElementById('sseStatusText'),
  kpiPairs: document.getElementById('kpiPairs'),
  kpiActiveInboxes: document.getElementById('kpiActiveInboxes'),
  kpiActiveSms: document.getElementById('kpiActiveSms'),
  kpiOtpMessages: document.getElementById('kpiOtpMessages'),
  btnQuickPair: document.getElementById('btnQuickPair'),
  btnQuickMint: document.getElementById('btnQuickMint'),
  btnPollAll: document.getElementById('btnPollAll'),
  btnToggleDrawer: document.getElementById('btnToggleDrawer'),
  btnCmdk: document.getElementById('btnCmdk'),
  btnThemeToggle: document.getElementById('btnThemeToggle'),
  themeIcon: document.getElementById('themeIcon'),
  btnSettings: document.getElementById('btnSettings'),

  actionCard: document.getElementById('actionCard'),
  poolCapacityBadge: document.getElementById('poolCapacityBadge'),
  mintForm: document.getElementById('mintForm'),
  mintProvider: document.getElementById('mintProvider'),
  mintTtl: document.getElementById('mintTtl'),
  mintDomain: document.getElementById('mintDomain'),
  mintPrefix: document.getElementById('mintPrefix'),
  mintLabel: document.getElementById('mintLabel'),
  btnCreateInbox: document.getElementById('btnCreateInbox'),

  smsClaimForm: document.getElementById('smsClaimForm'),
  smsProvider: document.getElementById('smsProvider'),
  smsCountry: document.getElementById('smsCountry'),
  smsLabel: document.getElementById('smsLabel'),
  btnClaimSms: document.getElementById('btnClaimSms'),
  btnBrowseCatalog: document.getElementById('btnBrowseCatalog'),

  pairForm: document.getElementById('pairForm'),
  pairMailPrefix: document.getElementById('pairMailPrefix'),
  pairSmsCountry: document.getElementById('pairSmsCountry'),
  pairLabel: document.getElementById('pairLabel'),
  btnCreatePair: document.getElementById('btnCreatePair'),

  channelCountBadge: document.getElementById('channelCountBadge'),
  channelList: document.getElementById('channelList'),
  btnCheckProviders: document.getElementById('btnCheckProviders'),
  providerHealthList: document.getElementById('providerHealthList'),

  activePairBanner: document.getElementById('activePairBanner'),
  spotlightBar: document.getElementById('spotlightBar'),
  searchInput: document.getElementById('searchInput'),
  btnMarkAllRead: document.getElementById('btnMarkAllRead'),
  chipHideWelcome: document.getElementById('chipHideWelcome'),
  chipHideHistory: document.getElementById('chipHideHistory'),
  messageList: document.getElementById('messageList'),

  readerEmpty: document.getElementById('readerEmpty'),
  readerEmailContent: document.getElementById('readerEmailContent'),
  readerSubject: document.getElementById('readerSubject'),
  btnDownloadEml: document.getElementById('btnDownloadEml'),
  btnToggleRead: document.getElementById('btnToggleRead'),
  btnDeleteMessage: document.getElementById('btnDeleteMessage'),
  readerFrom: document.getElementById('readerFrom'),
  readerTo: document.getElementById('readerTo'),
  readerDate: document.getElementById('readerDate'),
  readerProviderChip: document.getElementById('readerProviderChip'),
  readerServiceChip: document.getElementById('readerServiceChip'),
  readerShieldPill: document.getElementById('readerShieldPill'),
  artifactsPanel: document.getElementById('artifactsPanel'),
  btnLoadRemoteImages: document.getElementById('btnLoadRemoteImages'),
  btnPaperToggle: document.getElementById('btnPaperToggle'),
  readerIframe: document.getElementById('readerIframe'),
  readerText: document.getElementById('readerText'),
  readerJson: document.getElementById('readerJson'),

  readerSmsContent: document.getElementById('readerSmsContent'),
  smsReaderSender: document.getElementById('smsReaderSender'),
  btnSmsToggleRead: document.getElementById('btnSmsToggleRead'),
  btnSmsDelete: document.getElementById('btnSmsDelete'),
  smsReaderTo: document.getElementById('smsReaderTo'),
  btnSmsReaderCopyNum: document.getElementById('btnSmsReaderCopyNum'),
  smsReaderCountry: document.getElementById('smsReaderCountry'),
  smsReaderProvider: document.getElementById('smsReaderProvider'),
  smsReaderDate: document.getElementById('smsReaderDate'),
  smsArtifactsPanel: document.getElementById('smsArtifactsPanel'),
  btnCopySmsBody: document.getElementById('btnCopySmsBody'),
  smsBubbleWrap: document.getElementById('smsBubbleWrap'),
  smsReaderBody: document.getElementById('smsReaderBody'),
  smsReaderJson: document.getElementById('smsReaderJson'),

  catalogBackdrop: document.getElementById('catalogBackdrop'),
  btnCloseCatalog: document.getElementById('btnCloseCatalog'),
  catalogSearchInput: document.getElementById('catalogSearchInput'),
  catalogProviderFilter: document.getElementById('catalogProviderFilter'),
  catalogCountryFilter: document.getElementById('catalogCountryFilter'),
  catalogSortFilter: document.getElementById('catalogSortFilter'),
  catalogFreshOnly: document.getElementById('catalogFreshOnly'),
  btnRefreshCatalog: document.getElementById('btnRefreshCatalog'),
  catalogSummary: document.getElementById('catalogSummary'),
  catalogList: document.getElementById('catalogList'),

  apiDrawer: document.getElementById('apiDrawer'),
  btnCloseDrawer: document.getElementById('btnCloseDrawer'),
  apiSnippetCode: document.getElementById('apiSnippetCode'),
  btnCopySnippet: document.getElementById('btnCopySnippet'),
  btnLoadSampleExtract: document.getElementById('btnLoadSampleExtract'),
  extractSubject: document.getElementById('extractSubject'),
  extractBody: document.getElementById('extractBody'),
  btnRunExtract: document.getElementById('btnRunExtract'),
  extractOutput: document.getElementById('extractOutput'),
  sessionTokenDisplay: document.getElementById('sessionTokenDisplay'),
  btnRevealSessionToken: document.getElementById('btnRevealSessionToken'),
  btnCopySessionToken: document.getElementById('btnCopySessionToken'),
  importTokenInput: document.getElementById('importTokenInput'),
  btnImportSessionToken: document.getElementById('btnImportSessionToken'),
  btnClearLog: document.getElementById('btnClearLog'),
  sseEventLog: document.getElementById('sseEventLog'),

  cmdkBackdrop: document.getElementById('cmdkBackdrop'),
  cmdkInput: document.getElementById('cmdkInput'),
  btnCloseCmdk: document.getElementById('btnCloseCmdk'),
  cmdkList: document.getElementById('cmdkList'),

  shortcutsBackdrop: document.getElementById('shortcutsBackdrop'),
  btnCloseShortcuts: document.getElementById('btnCloseShortcuts'),

  settingsBackdrop: document.getElementById('settingsBackdrop'),
  btnCloseSettings: document.getElementById('btnCloseSettings'),
  settingsForm: document.getElementById('settingsForm'),
  setDefaultProvider: document.getElementById('setDefaultProvider'),
  setPollInterval: document.getElementById('setPollInterval'),
  setDefaultTtl: document.getElementById('setDefaultTtl'),
  setHideWelcome: document.getElementById('setHideWelcome'),
  setAutoCopyOtp: document.getElementById('setAutoCopyOtp'),
  setSound: document.getElementById('setSound'),
  setBrowserNotify: document.getElementById('setBrowserNotify'),

  toastStack: document.getElementById('toastStack'),
};

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === null || val === undefined) continue;
    if (key === 'className') node.className = val;
    else if (key === 'textContent') node.textContent = String(val);
    else if (key === 'disabled') node.disabled = Boolean(val);
    else if (key === 'checked') node.checked = Boolean(val);
    else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

class ApiError extends Error {
  constructor(message, { status = 0, rateLimited = false, retryAfterMs = null, provider = null, blocked = false, data = {} } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.rateLimited = Boolean(rateLimited || status === 429);
    this.retryAfterMs = retryAfterMs;
    this.provider = provider || null;
    this.blocked = Boolean(blocked);
    this.data = data;
  }
}

function parseRetryAfterHeader(headerValue) {
  if (!headerValue) return null;
  const trimmed = String(headerValue).trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    return Math.max(0, parsedMs - Date.now());
  }
  return null;
}

function isSafeHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

function safeJsonParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function api(url, options = {}) {
  const { headers: customHeaders, body, ...rest } = options;
  const headers = {
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(customHeaders || {}),
  };
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...rest,
    headers,
    body: body !== undefined && typeof body !== 'string' ? JSON.stringify(body) : body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryAfterMs =
      typeof data.retryAfterMs === 'number' && Number.isFinite(data.retryAfterMs)
        ? data.retryAfterMs
        : parseRetryAfterHeader(res.headers.get('retry-after'));
    throw new ApiError(data.error || `Request failed (${res.status})`, {
      status: res.status,
      rateLimited: Boolean(data.rateLimited || res.status === 429),
      retryAfterMs,
      provider: data.provider || null,
      blocked: Boolean(data.blocked),
      data,
    });
  }
  return data;
}

function showToast(message, variant = 'success', durationMs = 3300) {
  const toast = el('div', { className: `toast ${variant}`, textContent: message });
  dom.toastStack.appendChild(toast);
  setTimeout(() => toast.remove(), durationMs);
}

let healthRefreshInFlight = null;
async function refreshProviderHealthQuiet() {
  if (healthRefreshInFlight) return healthRefreshInFlight;
  healthRefreshInFlight = (async () => {
    try {
      const h = await api('/api/health');
      if (Array.isArray(h.providers)) state.providers = h.providers;
      if (Array.isArray(h.smsProviders)) state.smsProviders = h.smsProviders;
      if (h.poolSummary) state.poolSummary = h.poolSummary;
      renderPoolCapacity();
      renderProviderHealth();
    } catch {
      // non-fatal background health sync
    } finally {
      healthRefreshInFlight = null;
    }
  })();
  return healthRefreshInFlight;
}

function showApiErrorToast(err, fallbackPrefix = '') {
  if (err?.rateLimited || err?.status === 429) {
    const secs = err.retryAfterMs ? Math.max(1, Math.ceil(err.retryAfterMs / 1000)) : null;
    if (err.provider) {
      const provLabel = getProviderLabel(err.provider, 'any');
      showToast(
        `Provider "${provLabel}" rate-limited${secs ? ` — retry in ${secs}s` : ' — please wait a moment'}`,
        'warning',
        4800
      );
      refreshProviderHealthQuiet();
    } else {
      showToast(
        secs ? `Rate limit reached — please wait ${secs}s` : 'Rate limit reached — please wait a moment',
        'warning',
        4800
      );
    }
    return;
  }

  if (err?.provider || err?.status === 502) {
    refreshProviderHealthQuiet();
  }
  const msg = err?.message || 'Request failed';
  showToast(fallbackPrefix ? `${fallbackPrefix}: ${msg}` : msg, 'error', 4200);
}

function fallbackCopyText(text) {
  const active = document.activeElement;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  if (active && typeof active.focus === 'function') {
    try {
      active.focus({ preventScroll: true });
    } catch {
      // ignore focus restore failure
    }
  }
  return ok;
}

async function copyText(value, label = 'Copied') {
  const str = String(value);
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str);
      showToast(`${label}: ${str}`);
      return;
    }
  } catch {
    // fall through to execCommand fallback
  }
  if (fallbackCopyText(str)) {
    showToast(`${label}: ${str}`);
  } else {
    showToast('Clipboard access blocked by browser', 'error');
  }
}

function playNotificationChime() {
  if (!state.settings.soundOnNewMail) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(784, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1046.5, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // ignore autoplay restriction
  }
}

function formatRelativeTime(ts) {
  if (!ts) return 'never';
  const diff = Math.max(0, Date.now() - Number(ts));
  if (diff < 10_000) return 'just now';
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function formatTtlRemaining(expiresAt, status) {
  if (status === 'expired') return 'Expired';
  if (!expiresAt) return 'No TTL';
  const rem = expiresAt - Date.now();
  if (rem <= 0) return 'Expired';
  const mins = Math.ceil(rem / 60_000);
  if (mins < 60) return `${mins}m left`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m left` : `${hrs}h left`;
}

function formatCatalogAge(tsMs) {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return null;
  const diffMs = Math.max(0, Date.now() - tsMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(diffMs / 3_600_000);
  if (hrs < 48) return `${hrs}h ago`;
  const days = Math.floor(diffMs / 86_400_000);
  if (days < 14) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (days < 60) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

function getInServiceDisplay(item) {
  if (item?.addedAt) {
    const age = formatCatalogAge(item.addedAt) || item.addedText || 'recently';
    const isFresh = Date.now() - item.addedAt <= 7 * 86_400_000;
    return {
      text: `In service ${age}`,
      className: `service-pill ${isFresh ? 'service-fresh' : ''}`.trim(),
      title: `Put into service ${new Date(item.addedAt).toUTCString()}`,
    };
  }
  if (item?.isNew) {
    return {
      text: item.addedText ? `In service ${item.addedText.replace(/^Added\s+/i, '')}` : 'In service < 15d',
      className: 'service-pill service-fresh',
      title: 'Marked newly added (< 15 days) by provider',
    };
  }
  if (item?.lastActiveAt || item?.lastActiveText) {
    const active = item.lastActiveAt ? formatCatalogAge(item.lastActiveAt) : item.lastActiveText;
    return {
      text: `Active ${active}`,
      className: 'service-pill service-active',
      title: 'Latest incoming SMS activity reported by provider (put-into-service date unavailable)',
    };
  }
  return {
    text: 'Live · Age n/a',
    className: 'service-pill',
    title: 'Provider does not publish when this number entered service',
  };
}

function getProviderLabel(providerId, kind = 'mail') {
  if (kind === 'any') {
    const found =
      state.providers.find((p) => p.id === providerId) ||
      state.smsProviders.find((p) => p.id === providerId);
    return found ? found.label : providerId;
  }
  const list = kind === 'sms' ? state.smsProviders : state.providers;
  const found = list.find((p) => p.id === providerId);
  return found ? found.label : providerId;
}

function derivePairsFromState() {
  const byPair = new Map();
  const ensure = (pairId) => {
    if (!byPair.has(pairId)) {
      byPair.set(pairId, {
        pairId,
        label: '',
        createdAt: 0,
        inbox: null,
        smsNumber: null,
        persona: null,
        unreadCount: 0,
        latestOtp: null,
      });
    }
    return byPair.get(pairId);
  };

  for (const inb of state.inboxes) {
    if (!inb.pairId) continue;
    const p = ensure(inb.pairId);
    p.inbox = inb;
    if (inb.label) p.label = inb.label;
    if (inb.meta?.persona) p.persona = inb.meta.persona;
    p.createdAt = Math.max(p.createdAt, inb.createdAt || 0);
    p.unreadCount += inb.unreadCount || 0;
    if (inb.latestOtp && !p.latestOtp) p.latestOtp = inb.latestOtp;
  }

  for (const num of state.smsNumbers) {
    if (!num.pairId) continue;
    const p = ensure(num.pairId);
    p.smsNumber = num;
    if (!p.label && num.label) p.label = num.label;
    p.createdAt = Math.max(p.createdAt, num.createdAt || 0);
    p.unreadCount += num.unreadCount || 0;
    if (num.latestOtp && !p.latestOtp) p.latestOtp = num.latestOtp;
  }

  state.pairs = Array.from(byPair.values()).sort((a, b) => b.createdAt - a.createdAt);
  return state.pairs;
}

function getSelectedPair() {
  if (state.selectedChannel?.kind !== 'pair') return null;
  return state.pairs.find((p) => p.pairId === state.selectedChannel.id) || null;
}

function getUnifiedFeed() {
  const q = state.searchQuery.trim().toLowerCase();
  const activePair = getSelectedPair();
  const items = [];

  const allowMail =
    state.mode !== 'sms' &&
    (state.selectedChannel === null ||
      state.selectedChannel.kind === 'mail' ||
      (state.selectedChannel.kind === 'pair' && Boolean(activePair?.inbox)));

  const allowSms =
    state.mode !== 'mail' &&
    (state.selectedChannel === null ||
      state.selectedChannel.kind === 'sms' ||
      (state.selectedChannel.kind === 'pair' && Boolean(activePair?.smsNumber)));

  const pairInboxIds =
    state.mode === 'pairs' && !state.selectedChannel
      ? new Set(state.pairs.map((p) => p.inbox?.id).filter(Boolean))
      : null;
  const pairSmsIds =
    state.mode === 'pairs' && !state.selectedChannel
      ? new Set(state.pairs.map((p) => p.smsNumber?.id).filter(Boolean))
      : null;

  if (allowMail) {
    for (const msg of state.mailMessages) {
      if (state.selectedChannel?.kind === 'mail' && msg.inboxId !== state.selectedChannel.id) continue;
      if (activePair && msg.inboxId !== activePair.inbox?.id) continue;
      if (pairInboxIds && !pairInboxIds.has(msg.inboxId)) continue;
      if (state.hideWelcome && msg.isWelcome) continue;
      if (state.activeFilter === 'otp' && !msg.primaryOtp) continue;
      if (state.activeFilter === 'link' && !msg.primaryLink) continue;
      if (state.activeFilter === 'unread' && msg.isRead) continue;
      if (q) {
        const hay = `${msg.subject} ${msg.fromAddress} ${msg.fromName} ${msg.textBody} ${msg.primaryOtp || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      items.push({ kind: 'mail', receivedAt: msg.receivedAt, isHistorical: false, data: msg });
    }
  }

  if (allowSms) {
    for (const sms of state.smsMessages) {
      if (state.selectedChannel?.kind === 'sms' && sms.numberId !== state.selectedChannel.id) continue;
      if (activePair && sms.numberId !== activePair.smsNumber?.id) continue;
      if (pairSmsIds && !pairSmsIds.has(sms.numberId)) continue;
      if (state.hideHistory && sms.isHistorical) continue;
      if (state.activeFilter === 'otp' && !sms.primaryOtp) continue;
      if (state.activeFilter === 'link' && !sms.primaryLink) continue;
      if (state.activeFilter === 'unread' && sms.isRead) continue;
      if (q) {
        const hay = `${sms.sender} ${sms.body} ${sms.phoneNumber || ''} ${sms.primaryOtp || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      items.push({ kind: 'sms', receivedAt: sms.receivedAt, isHistorical: Boolean(sms.isHistorical), data: sms });
    }
  }

  items.sort((a, b) => {
    if (a.isHistorical !== b.isHistorical) return a.isHistorical ? 1 : -1;
    return b.receivedAt - a.receivedAt;
  });

  return items;
}

function getSelectedMessageRecord() {
  if (!state.selectedItem) return null;
  if (state.selectedItem.kind === 'mail') {
    const data = state.mailMessages.find((m) => m.id === state.selectedItem.id);
    return data ? { kind: 'mail', data } : null;
  }
  const data = state.smsMessages.find((m) => m.id === state.selectedItem.id);
  return data ? { kind: 'sms', data } : null;
}

function getSelectedInbox() {
  if (state.selectedChannel?.kind === 'pair') return getSelectedPair()?.inbox || null;
  if (state.selectedChannel?.kind === 'mail') {
    return state.inboxes.find((i) => i.id === state.selectedChannel.id) || null;
  }
  return state.inboxes[0] || null;
}

function getSelectedSmsNumber() {
  if (state.selectedChannel?.kind === 'pair') return getSelectedPair()?.smsNumber || null;
  if (state.selectedChannel?.kind === 'sms') {
    return state.smsNumbers.find((n) => n.id === state.selectedChannel.id) || null;
  }
  return state.smsNumbers[0] || null;
}

function getLatestOtpItem() {
  const feed = getUnifiedFeed();
  return feed.find((item) => Boolean(item.data.primaryOtp)) || null;
}

function getLatestLinkItem() {
  const feed = getUnifiedFeed();
  return feed.find((item) => Boolean(item.data.primaryLink)) || null;
}

function renderModeControls() {
  for (const btn of document.querySelectorAll('.mode-btn[data-mode]')) {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  for (const btn of document.querySelectorAll('.action-tab[data-action-tab]')) {
    const active = btn.dataset.actionTab === state.actionTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  dom.pairForm.classList.toggle('hidden', state.actionTab !== 'pair');
  dom.pairForm.setAttribute('aria-hidden', String(state.actionTab !== 'pair'));
  dom.mintForm.classList.toggle('hidden', state.actionTab !== 'mail');
  dom.mintForm.setAttribute('aria-hidden', String(state.actionTab !== 'mail'));
  dom.smsClaimForm.classList.toggle('hidden', state.actionTab !== 'sms');
  dom.smsClaimForm.setAttribute('aria-hidden', String(state.actionTab !== 'sms'));
  dom.btnQuickMint.textContent = state.mode === 'sms' ? '+ Claim SMS' : '+ Mint Mail';
}

function renderPoolCapacity() {
  const s = state.poolSummary;
  if (!s) {
    const domains = state.providers.reduce((sum, p) => sum + (p.domainCount || 1), 0);
    const nums = state.smsProviders.reduce((sum, p) => sum + (p.cachedCount || 0), 0);
    dom.poolCapacityBadge.textContent =
      nums > 0 ? `${domains} Domains · ${nums} Free SMS` : `${domains} Domains · Warming SMS Pool...`;
    return;
  }
  dom.poolCapacityBadge.textContent =
    `${s.emailDomainCount} Domains (${s.mailProvidersOnline}/${s.mailProvidersTotal}) · ${s.freeSmsNumberCount} SMS (${s.smsProvidersOnline}/${s.smsProvidersTotal})`;
}

const COUNTRY_DIAL_LABELS = {
  US: 'US (+1)',
  CA: 'CA (+1)',
  UK: 'UK (+44)',
  NL: 'NL (+31)',
  FI: 'FI (+358)',
  BE: 'BE (+32)',
  RO: 'RO (+40)',
  ES: 'ES (+34)',
  DE: 'DE (+49)',
  FR: 'FR (+33)',
  SE: 'SE (+46)',
  AU: 'AU (+61)',
  PL: 'PL (+48)',
  HK: 'HK (+852)',
  MY: 'MY (+60)',
  PH: 'PH (+63)',
  ID: 'ID (+62)',
  BG: 'BG (+359)',
  NZ: 'NZ (+64)',
  ZA: 'ZA (+27)',
  CZ: 'CZ (+420)',
};

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  state.theme = next;
  if (next === 'light') {
    document.documentElement.dataset.theme = 'light';
  } else {
    delete document.documentElement.dataset.theme;
  }
  try {
    localStorage.setItem('tmh_theme', next);
  } catch {
    // ignore storage restriction
  }
  if (dom.themeIcon) {
    dom.themeIcon.textContent = next === 'light' ? '🌙' : '☀';
  }
  if (dom.btnThemeToggle) {
    dom.btnThemeToggle.setAttribute('aria-pressed', String(next === 'light'));
    dom.btnThemeToggle.title = next === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme';
  }
}

function syncDomainOptions() {
  if (!dom.mintDomain) return;
  const current = dom.mintDomain.value;
  dom.mintDomain.replaceChildren(
    el('option', { value: '', textContent: 'Auto (Best Clean Domain)' })
  );
  const provFilter = dom.mintProvider?.value || 'auto';
  const filtered = state.domains.filter(
    (d) => provFilter === 'auto' || d.provider === provFilter
  );
  for (const d of filtered) {
    dom.mintDomain.appendChild(
      el('option', {
        value: d.domain,
        textContent: `@${d.domain} · ${d.providerLabel} (${d.trustScore})`,
      })
    );
  }
  if (current && filtered.some((d) => d.domain === current)) {
    dom.mintDomain.value = current;
  }
}

function syncCountryOptions() {
  const codes = new Set();
  for (const p of state.smsProviders) {
    for (const c of p.countries || []) {
      if (c && typeof c === 'string') codes.add(c.toUpperCase());
    }
  }
  for (const selectEl of [dom.pairSmsCountry, dom.smsCountry, dom.catalogCountryFilter]) {
    if (!selectEl) continue;
    const existing = new Set(Array.from(selectEl.options).map((o) => o.value));
    for (const c of Array.from(codes).sort()) {
      if (!existing.has(c)) {
        selectEl.appendChild(
          el('option', { value: c, textContent: COUNTRY_DIAL_LABELS[c] || c })
        );
      }
    }
  }
}

function renderOtpTilesButton(otpCode, title = 'Click to copy OTP (or press O)') {
  const chars = String(otpCode || '').split('');
  return el(
    'button',
    {
      className: 'otp-tiles-btn',
      type: 'button',
      title,
      onClick: () => copyText(otpCode, 'OTP copied'),
    },
    ...chars.map((ch) => el('span', { className: 'otp-tile', textContent: ch })),
    el('span', { className: 'otp-tiles-copy', textContent: 'Copy' })
  );
}

async function regeneratePairPersona(pair) {
  try {
    const { persona } = await api('/api/persona/generate', {
      method: 'POST',
      body: {
        country: pair?.smsNumber?.country || 'US',
        handle: pair?.inbox?.address?.split('@')[0] || '',
      },
    });
    if (pair?.inbox) {
      pair.inbox.meta = { ...(pair.inbox.meta || {}), persona };
    }
    pair.persona = persona;
    renderActivePairBanner();
    showToast(`Generated persona: ${persona.fullName}`);
  } catch (err) {
    showApiErrorToast(err);
  }
}

function renderPersonaStrip(pair) {
  const p = pair.persona || pair.inbox?.meta?.persona || null;
  if (!p) {
    return el(
      'div',
      { className: 'persona-strip' },
      el(
        'div',
        { className: 'persona-head' },
        el('span', { textContent: 'QA Identity Persona (synthetic name, handle & strong password)' }),
        el(
          'button',
          {
            className: 'mini-btn',
            type: 'button',
            onClick: () => regeneratePairPersona(pair),
          },
          '+ Generate Persona'
        )
      )
    );
  }

  const email = pair.inbox?.address || '';
  const phone = pair.smsNumber?.phoneNumber || '';
  const envSnippet = [
    `QA_EMAIL=${email}`,
    `QA_PHONE=${phone}`,
    `QA_FULL_NAME="${p.fullName}"`,
    `QA_USERNAME=${p.username}`,
    `QA_PASSWORD="${p.password}"`,
    `QA_POSTAL_CODE=${p.postalCode}`,
  ].join('\n');

  const jsonSnippet = JSON.stringify({ email, phone, ...p }, null, 2);

  return el(
    'div',
    { className: 'persona-strip' },
    el(
      'div',
      { className: 'persona-head' },
      el('strong', { style: 'font-size:11px;color:var(--text);', textContent: `QA Persona (${p.country})` }),
      el(
        'div',
        { className: 'inbox-actions' },
        el(
          'button',
          {
            className: 'mini-btn',
            type: 'button',
            onClick: () => copyText(envSnippet, '.env copied'),
          },
          'Copy .env'
        ),
        el(
          'button',
          {
            className: 'mini-btn',
            type: 'button',
            onClick: () => copyText(jsonSnippet, 'Persona JSON copied'),
          },
          'Copy JSON'
        ),
        el(
          'button',
          {
            className: 'mini-btn',
            type: 'button',
            onClick: () => regeneratePairPersona(pair),
          },
          '↻'
        )
      )
    ),
    el(
      'div',
      { className: 'persona-grid' },
      el(
        'button',
        {
          className: 'persona-chip',
          type: 'button',
          onClick: () => copyText(p.fullName, 'Name copied'),
        },
        el('span', { textContent: 'Name:' }),
        p.fullName
      ),
      el(
        'button',
        {
          className: 'persona-chip',
          type: 'button',
          onClick: () => copyText(p.username, 'Username copied'),
        },
        el('span', { textContent: 'User:' }),
        p.username
      ),
      el(
        'button',
        {
          className: 'persona-chip mono',
          type: 'button',
          onClick: () => copyText(p.password, 'Password copied'),
        },
        el('span', { textContent: 'Pass:' }),
        `${p.password.slice(0, 4)}••••`
      ),
      el(
        'button',
        {
          className: 'persona-chip',
          type: 'button',
          onClick: () => copyText(`${p.city}, ${p.region} ${p.postalCode}`, 'Location copied'),
        },
        el('span', { textContent: 'Loc:' }),
        `${p.city}, ${p.postalCode}`
      )
    )
  );
}

function cancelTurboWait({ quiet = false } = {}) {
  const tw = state.turboWait;
  if (!tw) return;
  if (tw.timer) clearInterval(tw.timer);
  try {
    tw.controller?.abort();
  } catch {
    // ignore abort error
  }
  state.turboWait = null;
  renderActivePairBanner();
  renderSpotlight();
  if (!quiet) showToast('OTP Wait Radar stopped', 'info', 2200);
}

function renderTurboWaitBanner() {
  const tw = state.turboWait;
  if (!tw || !tw.active) return null;
  const secsLeft = Math.max(0, Math.ceil((tw.expiresAt - Date.now()) / 1000));
  return el(
    'div',
    { className: 'turbo-wait-bar', role: 'status', 'aria-live': 'polite' },
    el(
      'div',
      { className: 'turbo-wait-left' },
      el('span', { className: 'radar-spinner', 'aria-hidden': 'true' }),
      el('span', {
        textContent: `Turbo OTP Radar listening on ${tw.label} · ${secsLeft}s remaining`,
      })
    ),
    el(
      'button',
      {
        className: 'mini-btn danger',
        type: 'button',
        onClick: () => cancelTurboWait(),
      },
      'Stop'
    )
  );
}

async function startTurboWait(target = null) {
  if (state.turboWait?.active) {
    cancelTurboWait({ quiet: true });
  }

  let kind = target?.kind || state.selectedChannel?.kind || null;
  let targetId = target?.id || state.selectedChannel?.id || null;
  if (!targetId) {
    if (state.pairs[0]) {
      kind = 'pair';
      targetId = state.pairs[0].pairId;
    } else if (state.inboxes[0]) {
      kind = 'mail';
      targetId = state.inboxes[0].id;
    } else if (state.smsNumbers[0]) {
      kind = 'sms';
      targetId = state.smsNumbers[0].id;
    }
  }
  if (!kind || !targetId) {
    showToast('Mint a Pair, Mail inbox, or SMS number first to start OTP Wait Radar', 'info');
    return;
  }

  const label =
    kind === 'pair'
      ? state.pairs.find((p) => p.pairId === targetId)?.label || 'Active Pair'
      : kind === 'mail'
        ? state.inboxes.find((i) => i.id === targetId)?.address || 'Mail Inbox'
        : state.smsNumbers.find((n) => n.id === targetId)?.phoneNumber || 'SMS Number';

  const timeoutMs = 60_000;
  const controller = new AbortController();
  const expiresAt = Date.now() + timeoutMs;
  const waitState = {
    active: true,
    kind,
    targetId,
    label,
    startedAt: Date.now(),
    expiresAt,
    controller,
    timer: null,
  };
  waitState.timer = setInterval(() => {
    if (!state.turboWait || !state.turboWait.active) return;
    if (Date.now() >= state.turboWait.expiresAt) {
      clearInterval(waitState.timer);
      return;
    }
    renderSpotlight();
  }, 1000);
  state.turboWait = waitState;
  renderActivePairBanner();
  renderSpotlight();

  const endpoint =
    kind === 'pair'
      ? `/api/pairs/${encodeURIComponent(targetId)}/wait?hasOtp=true&timeout=${timeoutMs}&since=${waitState.startedAt}`
      : kind === 'mail'
        ? `/api/inboxes/${encodeURIComponent(targetId)}/wait?hasOtp=true&timeout=${timeoutMs}&since=${waitState.startedAt}`
        : `/api/sms/numbers/${encodeURIComponent(targetId)}/wait?hasOtp=true&timeout=${timeoutMs}&since=${waitState.startedAt}`;

  try {
    const res = await fetch(endpoint, {
      credentials: 'same-origin',
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (state.turboWait?.controller !== controller) return;
    clearInterval(waitState.timer);
    state.turboWait = null;

    if (res.ok && data?.matched && data?.message) {
      const hitKind = data.channel === 'sms' || kind === 'sms' ? 'sms' : 'mail';
      if (hitKind === 'mail') upsertMailMessage(data.message);
      else upsertSmsMessage(data.message);
      state.selectedItem = { kind: hitKind, id: data.message.id };
      await refreshChannelsOnly();
      renderAll();
      if (data.message.primaryOtp) {
        showToast(`OTP ${data.message.primaryOtp} captured in ${data.elapsedMs || 0}ms!`);
        handleIncomingOtpNotification(
          `OTP Radar Hit (${hitKind.toUpperCase()})`,
          data.message.subject || data.message.body || '',
          data.message.primaryOtp,
          false
        );
      }
      return;
    }

    if (res.status === 408) {
      renderAll();
      showToast('Turbo OTP Radar timed out (no matching OTP in 60s)', 'info');
      return;
    }
    throw new ApiError(data?.error || `Wait failed (${res.status})`, {
      status: res.status,
      rateLimited: res.status === 429,
      retryAfterMs: data?.retryAfterMs ?? null,
    });
  } catch (err) {
    if (err?.name === 'AbortError') return;
    if (state.turboWait?.controller === controller) {
      clearInterval(waitState.timer);
      state.turboWait = null;
      renderAll();
      showApiErrorToast(err);
    }
  }
}

function toggleTurboWait(target = null) {
  if (state.turboWait?.active) {
    cancelTurboWait();
  } else {
    startTurboWait(target);
  }
}

function renderStats() {
  derivePairsFromState();
  const activeMail = state.inboxes.filter((i) => i.status === 'active').length;
  const activeSms = state.smsNumbers.filter((n) => n.status === 'active').length;
  const otpCount =
    state.mailMessages.filter((m) => Boolean(m.primaryOtp)).length +
    state.smsMessages.filter((m) => Boolean(m.primaryOtp)).length;

  dom.kpiPairs.textContent = String(state.pairs.length);
  dom.kpiActiveInboxes.textContent = String(activeMail);
  dom.kpiActiveSms.textContent = String(activeSms);
  dom.kpiOtpMessages.textContent = String(otpCount);
  dom.channelCountBadge.textContent = String(state.pairs.length + state.inboxes.filter((i) => !i.pairId).length + state.smsNumbers.filter((n) => !n.pairId).length);
}

function handleCardKeydown(e, onActivate) {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    onActivate();
  }
}

function renderPairCard(pair) {
  const isActive = state.selectedChannel?.kind === 'pair' && state.selectedChannel.id === pair.pairId;
  const inb = pair.inbox;
  const num = pair.smsNumber;
  const isHighTrust = inb?.meta?.trustTier === 'high';
  const isSwappingMail = state.rotatingOps.has(`mail:${pair.pairId}`);
  const isSwappingSms = state.rotatingOps.has(`sms:${pair.pairId}`);

  const selectPair = () => {
    state.selectedChannel = { kind: 'pair', id: pair.pairId };
    renderAll();
  };

  return el(
    'div',
    {
      className: `inbox-card pair-card ${isActive ? 'active' : ''}`,
      tabindex: '0',
      onClick: selectPair,
      onKeydown: (e) => handleCardKeydown(e, selectPair),
    },
    el(
      'div',
      { className: 'inbox-top' },
      el(
        'div',
        { className: 'inbox-badges' },
        el('span', { className: 'pair-pill', textContent: 'PAIR' }),
        el('strong', { style: 'font-size:12px;', textContent: pair.label || 'Paired Identity' }),
        pair.unreadCount > 0 ? el('span', { className: 'unread-pill', textContent: `${pair.unreadCount} new` }) : null,
        pair.latestOtp
          ? el(
              'button',
              {
                className: 'otp-mini-btn',
                type: 'button',
                onClick: (e) => {
                  e.stopPropagation();
                  copyText(pair.latestOtp, 'OTP copied');
                },
              },
              `OTP ${pair.latestOtp}`
            )
          : null
      )
    ),
    inb
      ? el(
          'div',
          { className: 'pair-row' },
          el(
            'div',
            { className: 'pair-row-main' },
            el('span', { className: 'channel-badge mail', textContent: 'MAIL' }),
            isHighTrust ? el('span', { className: 'trust-dot', title: 'High-trust .com domain' }) : null,
            el('span', { className: 'pair-row-val', textContent: inb.address, title: inb.address })
          ),
          el(
            'div',
            { className: 'inbox-actions' },
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                onClick: (e) => {
                  e.stopPropagation();
                  copyText(inb.address, 'Email copied');
                },
              },
              'Copy'
            ),
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                'data-rotate-op': `mail:${pair.pairId}`,
                disabled: isSwappingMail,
                title: 'Rotate to a fresh email provider/domain',
                onClick: async (e) => {
                  e.stopPropagation();
                  await rotatePairEmail(pair.pairId);
                },
              },
              isSwappingMail ? 'Swapping...' : 'Swap'
            )
          )
        )
      : null,
    num
      ? el(
          'div',
          { className: 'pair-row' },
          el(
            'div',
            { className: 'pair-row-main' },
            el('span', { className: 'channel-badge sms', textContent: 'SMS' }),
            el('span', { className: 'country-pill', textContent: num.country }),
            el('span', { className: 'pair-row-val', textContent: num.displayNumber || num.phoneNumber, title: num.phoneNumber })
          ),
          el(
            'div',
            { className: 'inbox-actions' },
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                onClick: (e) => {
                  e.stopPropagation();
                  copyText(num.phoneNumber, 'Phone copied');
                },
              },
              'Copy'
            ),
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                'data-rotate-op': `sms:${pair.pairId}`,
                disabled: isSwappingSms,
                title: 'Swap to another fresh free SMS number',
                onClick: async (e) => {
                  e.stopPropagation();
                  await rotatePairSms(pair.pairId);
                },
              },
              isSwappingSms ? 'Swapping...' : 'Swap'
            )
          )
        )
      : null,
    el(
      'div',
      { className: 'inbox-bottom' },
      el('span', {
        'data-ttl-expires': inb?.expiresAt ? String(inb.expiresAt) : '',
        'data-ttl-status': inb?.status || 'active',
        textContent: inb ? formatTtlRemaining(inb.expiresAt, inb.status) : 'Active',
      }),
      el(
        'div',
        { className: 'inbox-actions' },
        inb && num
          ? el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                onClick: (e) => {
                  e.stopPropagation();
                  copyText(`Email: ${inb.address}\nPhone: ${num.phoneNumber}`, 'Pair copied');
                },
              },
              'Copy Both'
            )
          : null,
        el(
          'button',
          {
            className: 'mini-btn',
            type: 'button',
            onClick: async (e) => {
              e.stopPropagation();
              await pollPair(pair.pairId);
            },
          },
          'Poll'
        ),
        el(
          'button',
          {
            className: 'mini-btn danger',
            type: 'button',
            onClick: async (e) => {
              e.stopPropagation();
              await deletePair(pair.pairId);
            },
          },
          'Del'
        )
      )
    )
  );
}

function renderChannels() {
  dom.channelList.replaceChildren();
  derivePairsFromState();

  const totalUnread =
    state.inboxes.reduce((sum, i) => sum + (i.unreadCount || 0), 0) +
    state.smsNumbers.reduce((sum, n) => sum + (n.unreadCount || 0), 0);

  const selectAllChannels = () => {
    state.selectedChannel = null;
    renderAll();
  };

  const allCard = el(
    'div',
    {
      className: `inbox-card ${state.selectedChannel === null ? 'active' : ''}`,
      tabindex: '0',
      onClick: selectAllChannels,
      onKeydown: (e) => handleCardKeydown(e, selectAllChannels),
    },
    el(
      'div',
      { className: 'inbox-top' },
      el('strong', { textContent: state.mode === 'pairs' ? 'All Pairs (Combined Feed)' : 'All Channels (Unified Feed)' }),
      totalUnread > 0 ? el('span', { className: 'unread-pill', textContent: String(totalUnread) }) : null
    ),
    el(
      'div',
      { className: 'inbox-bottom' },
      el('span', { textContent: `${state.pairs.length} pair · ${state.inboxes.length} mail · ${state.smsNumbers.length} SMS` }),
      el('span', { textContent: `${state.mailMessages.length + state.smsMessages.length} msgs` })
    )
  );
  dom.channelList.appendChild(allCard);

  // 1. Render grouped Pairs in Unified & Pairs modes
  if (state.mode === 'all' || state.mode === 'pairs') {
    for (const pair of state.pairs) {
      dom.channelList.appendChild(renderPairCard(pair));
    }
  }

  // 2. Standalone Mail inboxes (or all Mail inboxes when mode === 'mail')
  const visibleInboxes =
    state.mode === 'mail'
      ? state.inboxes
      : state.mode === 'all'
        ? state.inboxes.filter((i) => !i.pairId)
        : [];

  for (const inbox of visibleInboxes) {
    const isActive = state.selectedChannel?.kind === 'mail' && state.selectedChannel.id === inbox.id;
    const isExpired = inbox.status === 'expired';
    const isPaused = !inbox.autoPoll || inbox.status === 'paused';
    const aliasAddr = inbox.meta?.altAddress || inbox.meta?.aliasAddress || null;
    const isHighTrust = inbox.meta?.trustTier === 'high';

    const selectInboxCard = () => {
      state.selectedChannel = { kind: 'mail', id: inbox.id };
      renderAll();
    };

    dom.channelList.appendChild(
      el(
        'div',
        {
          className: `inbox-card ${isActive ? 'active' : ''} ${isExpired ? 'expired' : ''}`,
          tabindex: '0',
          onClick: selectInboxCard,
          onKeydown: (e) => handleCardKeydown(e, selectInboxCard),
        },
        el(
          'div',
          { className: 'inbox-top' },
          el(
            'div',
            { style: 'display:flex;align-items:center;gap:6px;min-width:0;' },
            el('span', { className: 'channel-badge mail', textContent: 'MAIL' }),
            el('div', { className: 'inbox-address', textContent: inbox.address })
          ),
          el(
            'button',
            {
              className: 'mini-btn',
              type: 'button',
              onClick: (e) => {
                e.stopPropagation();
                copyText(inbox.address, 'Address copied');
              },
            },
            'Copy'
          )
        ),
        el(
          'div',
          { className: 'inbox-badges' },
          el('span', { className: 'provider-pill', textContent: getProviderLabel(inbox.provider, 'mail') }),
          isHighTrust ? el('span', { className: 'trust-pill', textContent: 'High Trust' }) : null,
          inbox.label ? el('span', { className: 'label-pill', textContent: inbox.label }) : null,
          inbox.pairId ? el('span', { className: 'pair-pill', textContent: 'Paired' }) : null,
          inbox.unreadCount > 0 ? el('span', { className: 'unread-pill', textContent: `${inbox.unreadCount} new` }) : null,
          inbox.latestOtp
            ? el(
                'button',
                {
                  className: 'otp-mini-btn',
                  type: 'button',
                  onClick: (e) => {
                    e.stopPropagation();
                    copyText(inbox.latestOtp, 'OTP copied');
                  },
                },
                `OTP ${inbox.latestOtp}`
              )
            : null
        ),
        aliasAddr
          ? el('div', { className: 'mono', style: 'font-size:10.5px;color:var(--text-muted);', textContent: `Alias: ${aliasAddr}` })
          : null,
        inbox.lastError
          ? el('div', { style: 'font-size:11px;color:#fca5a5;', textContent: `Sync note: ${inbox.lastError}` })
          : null,
        el(
          'div',
          { className: 'inbox-bottom' },
          el('span', {
            'data-ttl-expires': inbox.expiresAt ? String(inbox.expiresAt) : '',
            'data-ttl-status': inbox.status,
            'data-ttl-paused': isPaused ? '1' : '0',
            textContent: `${formatTtlRemaining(inbox.expiresAt, inbox.status)}${isPaused && !isExpired ? ' · Paused' : ''}`,
          }),
          el(
            'div',
            { className: 'inbox-actions' },
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                onClick: async (e) => {
                  e.stopPropagation();
                  await pollSingleInbox(inbox.id);
                },
              },
              'Poll'
            ),
            !isExpired
              ? el(
                  'button',
                  {
                    className: 'mini-btn',
                    type: 'button',
                    onClick: async (e) => {
                      e.stopPropagation();
                      await toggleInboxPause(inbox);
                    },
                  },
                  isPaused ? 'Resume' : 'Pause'
                )
              : null,
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                onClick: async (e) => {
                  e.stopPropagation();
                  await extendInboxTtl(inbox.id);
                },
              },
              '+30m'
            ),
            el(
              'button',
              {
                className: 'mini-btn danger',
                type: 'button',
                onClick: async (e) => {
                  e.stopPropagation();
                  await deleteInbox(inbox.id);
                },
              },
              'Del'
            )
          )
        )
      )
    );
  }

  // 3. Standalone SMS numbers (or all SMS numbers when mode === 'sms')
  const visibleSms =
    state.mode === 'sms'
      ? state.smsNumbers
      : state.mode === 'all'
        ? state.smsNumbers.filter((n) => !n.pairId)
        : [];

  for (const num of visibleSms) {
    const isActive = state.selectedChannel?.kind === 'sms' && state.selectedChannel.id === num.id;
    const isPaused = !num.autoPoll || num.status === 'paused';

    const selectSmsCard = () => {
      state.selectedChannel = { kind: 'sms', id: num.id };
      renderAll();
    };

    dom.channelList.appendChild(
      el(
        'div',
        {
          className: `inbox-card sms-card ${isActive ? 'active' : ''}`,
          tabindex: '0',
          onClick: selectSmsCard,
          onKeydown: (e) => handleCardKeydown(e, selectSmsCard),
        },
        el(
          'div',
          { className: 'inbox-top' },
          el(
            'div',
            { style: 'display:flex;align-items:center;gap:6px;min-width:0;' },
            el('span', { className: 'channel-badge sms', textContent: 'SMS' }),
            el('div', { className: 'inbox-address', textContent: num.displayNumber || num.phoneNumber })
          ),
          el(
            'button',
            {
              className: 'mini-btn',
              type: 'button',
              title: `Copy ${num.phoneNumber}`,
              onClick: (e) => {
                e.stopPropagation();
                copyText(num.phoneNumber, 'Number copied');
              },
            },
            'Copy'
          )
        ),
        el(
          'div',
          { className: 'inbox-badges' },
          el('span', { className: 'country-pill', textContent: num.country }),
          el('span', { className: 'provider-pill', textContent: getProviderLabel(num.provider, 'sms') }),
          num.label ? el('span', { className: 'label-pill', textContent: num.label }) : null,
          num.pairId ? el('span', { className: 'pair-pill', textContent: 'Paired' }) : null,
          num.unreadCount > 0 ? el('span', { className: 'unread-pill', textContent: `${num.unreadCount} new` }) : null,
          num.latestOtp
            ? el(
                'button',
                {
                  className: 'otp-mini-btn',
                  type: 'button',
                  onClick: (e) => {
                    e.stopPropagation();
                    copyText(num.latestOtp, 'OTP copied');
                  },
                },
                `OTP ${num.latestOtp}`
              )
            : null
        ),
        num.lastError
          ? el('div', { style: 'font-size:11px;color:#fca5a5;', textContent: `Sync note: ${num.lastError}` })
          : null,
        el(
          'div',
          { className: 'inbox-bottom' },
          el('span', {
            textContent: `${num.messageCount} msgs · Public${isPaused ? ' · Paused' : ''}`,
          }),
          el(
            'div',
            { className: 'inbox-actions' },
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                onClick: async (e) => {
                  e.stopPropagation();
                  await pollSingleSms(num.id);
                },
              },
              'Poll'
            ),
            el(
              'button',
              {
                className: 'mini-btn',
                type: 'button',
                onClick: async (e) => {
                  e.stopPropagation();
                  await toggleSmsPause(num);
                },
              },
              isPaused ? 'Resume' : 'Pause'
            ),
            el(
              'button',
              {
                className: 'mini-btn danger',
                type: 'button',
                onClick: async (e) => {
                  e.stopPropagation();
                  await deleteSmsNumber(num.id);
                },
              },
              'Del'
            )
          )
        )
      )
    );
  }
}

function renderActivePairBanner() {
  const pair = getSelectedPair();
  dom.activePairBanner.replaceChildren();
  if (!pair) {
    dom.activePairBanner.classList.add('hidden');
    return;
  }

  dom.activePairBanner.classList.remove('hidden');
  const inb = pair.inbox;
  const num = pair.smsNumber;
  const isSwappingMail = state.rotatingOps.has(`mail:${pair.pairId}`);
  const isSwappingSms = state.rotatingOps.has(`sms:${pair.pairId}`);
  const isWaitingThisPair =
    state.turboWait?.active &&
    state.turboWait.kind === 'pair' &&
    state.turboWait.targetId === pair.pairId;

  dom.activePairBanner.appendChild(
    el(
      'div',
      { className: 'active-pair-head' },
      el(
        'div',
        { className: 'inbox-badges' },
        el('span', { className: 'pair-pill', textContent: 'ACTIVE PAIR' }),
        el('strong', { style: 'font-size:12.5px;', textContent: pair.label || 'Paired Identity' })
      ),
      el(
        'div',
        { style: 'display:flex;gap:6px;flex-wrap:wrap;' },
        el(
          'button',
          {
            className: `btn btn-xs ${isWaitingThisPair ? 'btn-danger' : 'btn-violet'}`,
            type: 'button',
            title: 'Long-poll Email + SMS concurrently for an OTP (W)',
            onClick: () => toggleTurboWait({ kind: 'pair', id: pair.pairId }),
          },
          isWaitingThisPair ? 'Stop Radar' : '⚡ Wait OTP'
        ),
        inb && num
          ? el(
              'button',
              {
                className: 'btn btn-xs btn-secondary',
                type: 'button',
                onClick: () => copyText(`Email: ${inb.address}\nPhone: ${num.phoneNumber}`, 'Pair copied'),
              },
              'Copy Both'
            )
          : null,
        el(
          'button',
          {
            className: 'btn btn-xs btn-primary',
            type: 'button',
            onClick: () => pollPair(pair.pairId),
          },
          'Poll Pair'
        )
      )
    )
  );

  const grid = el('div', { className: 'active-pair-grid' });
  if (inb) {
    grid.appendChild(
      el(
        'div',
        { className: 'pair-row' },
        el(
          'div',
          { className: 'pair-row-main' },
          el('span', { className: 'channel-badge mail', textContent: 'MAIL' }),
          el('span', { className: 'pair-row-val', textContent: inb.address })
        ),
        el(
          'div',
          { className: 'inbox-actions' },
          el('button', { className: 'mini-btn', type: 'button', onClick: () => copyText(inb.address, 'Email copied') }, 'Copy'),
          el(
            'button',
            {
              className: 'mini-btn',
              type: 'button',
              'data-rotate-op': `mail:${pair.pairId}`,
              disabled: isSwappingMail,
              onClick: () => rotatePairEmail(pair.pairId),
            },
            isSwappingMail ? 'Swapping...' : 'Swap Email'
          )
        )
      )
    );
  }
  if (num) {
    grid.appendChild(
      el(
        'div',
        { className: 'pair-row' },
        el(
          'div',
          { className: 'pair-row-main' },
          el('span', { className: 'channel-badge sms', textContent: 'SMS' }),
          el('span', { className: 'country-pill', textContent: num.country }),
          el('span', { className: 'pair-row-val', textContent: num.displayNumber || num.phoneNumber })
        ),
        el(
          'div',
          { className: 'inbox-actions' },
          el('button', { className: 'mini-btn', type: 'button', onClick: () => copyText(num.phoneNumber, 'Phone copied') }, 'Copy'),
          el(
            'button',
            {
              className: 'mini-btn',
              type: 'button',
              'data-rotate-op': `sms:${pair.pairId}`,
              disabled: isSwappingSms,
              onClick: () => rotatePairSms(pair.pairId),
            },
            isSwappingSms ? 'Swapping...' : 'Swap Phone'
          )
        )
      )
    );
  }

  dom.activePairBanner.appendChild(grid);
  dom.activePairBanner.appendChild(renderPersonaStrip(pair));
}

function renderProviderHealth() {
  dom.providerHealthList.replaceChildren();
  const combined = [
    ...state.providers.map((p) => ({ ...p, kind: 'MAIL' })),
    ...state.smsProviders.map((p) => ({ ...p, kind: 'SMS' })),
  ];

  for (const p of combined) {
    let dotClass = 'status-dot';
    let latencyText = '—';
    if (p.health?.ok === false) {
      dotClass += ' down';
      latencyText = p.health.status && p.health.status > 0 ? String(p.health.status) : 'down';
    } else if (p.inCooldown) {
      dotClass += ' cooldown';
      latencyText = '429';
    } else if (p.health?.ok === true) {
      dotClass += ' ok';
      const lat = p.metrics?.ewmaLatencyMs ?? p.health.latencyMs;
      latencyText = lat !== null && lat !== undefined ? `${lat}ms` : 'OK';
    }

    const slaPct =
      typeof p.metrics?.successRate === 'number' && (p.metrics.successCount + p.metrics.failureCount) > 0
        ? `${Math.round(p.metrics.successRate * 100)}%`
        : null;
    const trustHint = p.trustTier ? ` [${p.trustTier === 'high' ? 'High Trust' : 'Standard'}${Number.isFinite(p.trustScore) ? ` · ${p.trustScore}` : ''}]` : '';
    const extraTitle = slaPct ? ` · SLA ${slaPct}` : '';
    dom.providerHealthList.appendChild(
      el(
        'div',
        { className: 'health-item', title: `${p.kind}${trustHint}${extraTitle}: ${p.health?.detail || p.description}` },
        el(
          'span',
          { className: 'health-name' },
          el('span', { className: dotClass }),
          el('span', { className: 'health-kind', textContent: p.kind }),
          el('span', { textContent: p.label })
        ),
        el(
          'span',
          { className: 'health-meta-right' },
          slaPct ? el('span', { className: 'health-sla', textContent: slaPct }) : null,
          el('span', { className: 'health-latency', textContent: latencyText })
        )
      )
    );
  }
}

function renderSpotlight() {
  const otpItem = getLatestOtpItem();
  const linkItem = getLatestLinkItem();
  const waitBanner = renderTurboWaitBanner();

  dom.spotlightBar.replaceChildren();
  if (!otpItem && !linkItem && !waitBanner) {
    dom.spotlightBar.className = 'spotlight-bar empty';
    dom.spotlightBar.appendChild(
      el(
        'div',
        { className: 'spotlight-row' },
        el(
          'div',
          { className: 'spotlight-empty-text' },
          el('span', { className: 'pulse-dot muted', 'aria-hidden': 'true' }),
          el('span', { textContent: 'Waiting for incoming Email or SMS OTP codes...' })
        ),
        state.pairs.length + state.inboxes.length + state.smsNumbers.length > 0
          ? el(
              'button',
              {
                className: 'btn btn-xs btn-secondary',
                type: 'button',
                title: 'Start Turbo OTP Wait Radar (W)',
                onClick: () => toggleTurboWait(),
              },
              '⚡ Wait OTP'
            )
          : null
      )
    );
    return;
  }

  dom.spotlightBar.className = 'spotlight-bar has-items';
  const wrap = el('div', { className: 'spotlight-content' });
  if (waitBanner) wrap.appendChild(waitBanner);

  if (otpItem) {
    const isSms = otpItem.kind === 'sms';
    const d = otpItem.data;
    const contextText = isSms
      ? `${d.sender} · ${d.displayNumber || d.phoneNumber || ''}${d.isHistorical ? ' (history)' : ''}`
      : `${d.serviceName ? `[${d.serviceName}] ` : ''}${d.fromName || d.fromAddress} · ${d.subject}`;

    wrap.appendChild(
      el(
        'div',
        { className: 'spotlight-row' },
        el(
          'div',
          {},
          el('div', { className: 'spotlight-tag', textContent: isSms ? 'Latest SMS OTP' : 'Latest Email OTP' }),
          el('div', { style: 'font-size:11.5px;color:var(--text-muted);', textContent: contextText })
        ),
        renderOtpTilesButton(d.primaryOtp, 'Click to copy OTP (or press O)')
      )
    );
  }

  if (linkItem) {
    const d = linkItem.data;
    const primaryObj = d.actionLinks?.[0];
    wrap.appendChild(
      el(
        'div',
        { className: 'spotlight-link-row' },
        el(
          'span',
          { className: 'spotlight-link-host', title: d.primaryLink },
          `Action link (${primaryObj?.category || 'verify'}): ${primaryObj?.host || d.primaryLink}`
        ),
        el(
          'div',
          { style: 'display:flex;gap:6px;flex-shrink:0;' },
          el(
            'button',
            {
              className: 'btn btn-xs btn-secondary',
              type: 'button',
              onClick: () => copyText(d.primaryLink, 'Link copied'),
            },
            'Copy Link'
          ),
          isSafeHttpUrl(d.primaryLink)
            ? el(
                'a',
                {
                  className: 'btn btn-xs btn-primary',
                  href: d.primaryLink,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
                'Open'
              )
            : null
        )
      )
    );
  }

  dom.spotlightBar.appendChild(wrap);
}

function renderMessageFeed() {
  const items = getUnifiedFeed();
  dom.messageList.replaceChildren();

  if (items.length === 0) {
    dom.messageList.appendChild(
      el(
        'div',
        { className: 'empty-feed-state' },
        el('div', { style: 'font-size:22px;margin-bottom:6px;', 'aria-hidden': 'true', textContent: '📭' }),
        el('strong', { textContent: 'No messages match this view yet' }),
        el('p', {
          style: 'margin:6px 0 0;font-size:12px;',
          textContent: 'Mint a Mail + Free SMS Pair on the left to capture verification links and OTP codes in one stream.',
        })
      )
    );
    return;
  }

  for (const item of items) {
    const isSms = item.kind === 'sms';
    const d = item.data;
    const isSelected = state.selectedItem?.kind === item.kind && state.selectedItem.id === d.id;
    const isNew = state.justArrivedIds.has(d.id);

    const senderLabel = isSms
      ? d.sender || 'Unknown'
      : d.fromName
        ? `${d.fromName} <${d.fromAddress}>`
        : d.fromAddress || 'Unknown sender';

    const titleLine = isSms ? `To ${d.displayNumber || d.phoneNumber || ''}` : d.subject || '(No subject)';
    const snippetLine = isSms ? d.body : d.snippet || '(Empty message body)';
    const timeText = isSms && d.ageText ? d.ageText : formatRelativeTime(d.receivedAt);

    dom.messageList.appendChild(
      el(
        'div',
        {
          className: `message-card ${isSms ? 'sms-item-card' : ''} ${isSelected ? 'active' : ''} ${!d.isRead ? 'unread' : ''} ${isNew ? 'just-arrived' : ''}`,
          tabindex: '0',
          onClick: () => selectItem(item.kind, d.id),
          onKeydown: (e) => handleCardKeydown(e, () => selectItem(item.kind, d.id)),
        },
        el(
          'div',
          { className: 'msg-row-top' },
          el(
            'div',
            { className: 'msg-sender-wrap' },
            el('span', { className: `channel-badge ${isSms ? 'sms' : 'mail'}`, textContent: isSms ? 'SMS' : 'MAIL' }),
            el('span', { className: 'msg-sender', textContent: senderLabel })
          ),
          el('span', {
            className: 'msg-time',
            'data-rel-time': isSms && d.ageText ? '' : String(d.receivedAt),
            textContent: timeText,
          })
        ),
        el('div', { className: 'msg-subject', textContent: titleLine }),
        el('div', { className: 'msg-snippet', textContent: snippetLine }),
        el(
          'div',
          { className: 'msg-tags' },
          d.primaryOtp
            ? el(
                'button',
                {
                  className: 'otp-mini-btn',
                  type: 'button',
                  onClick: (e) => {
                    e.stopPropagation();
                    copyText(d.primaryOtp, 'OTP copied');
                  },
                },
                `OTP ${d.primaryOtp}`
              )
            : null,
          !isSms && d.serviceName ? el('span', { className: 'service-brand-pill', textContent: d.serviceName }) : null,
          d.primaryLink
            ? el('span', { className: 'link-mini-pill', textContent: `Link · ${d.actionLinks?.[0]?.category || 'verify'}` })
            : null,
          !isSms && d.isWelcome ? el('span', { className: 'welcome-pill', textContent: 'Welcome' }) : null,
          isSms && d.isHistorical ? el('span', { className: 'history-pill', textContent: 'History' }) : null,
          (!state.selectedChannel || state.selectedChannel.kind === 'pair') && (isSms ? d.phoneNumber : d.inboxAddress)
            ? el('span', { className: 'provider-pill mono', textContent: isSms ? d.phoneNumber : d.inboxAddress })
            : null
        )
      )
    );
  }
}

function renderArtifactsInto(panel, msg) {
  panel.replaceChildren();
  const hasOtps = Array.isArray(msg.otpCodes) && msg.otpCodes.length > 0;
  const hasLinks = Array.isArray(msg.actionLinks) && msg.actionLinks.length > 0;
  const hasRecovery = Array.isArray(msg.recoveryCodes) && msg.recoveryCodes.length > 0;
  const hasTotp = Array.isArray(msg.totpUris) && msg.totpUris.length > 0;

  if (!hasOtps && !hasLinks && !hasRecovery && !hasTotp) {
    panel.classList.add('hidden');
    return;
  }

  panel.classList.remove('hidden');
  if (hasOtps) {
    panel.appendChild(el('div', { className: 'artifact-group-title', textContent: 'Extracted OTP Codes' }));
    for (const otp of msg.otpCodes) {
      panel.appendChild(
        el(
          'div',
          { className: 'artifact-row' },
          el(
            'div',
            { className: 'artifact-info' },
            renderOtpTilesButton(otp.code, 'Click to copy OTP'),
            el('span', { className: 'provider-pill', textContent: `${otp.confidence}% · ${otp.reason}` })
          ),
          el(
            'button',
            {
              className: 'btn btn-xs btn-primary',
              type: 'button',
              onClick: () => copyText(otp.code, 'OTP copied'),
            },
            'Copy OTP'
          )
        )
      );
    }
  }

  if (hasRecovery) {
    panel.appendChild(el('div', { className: 'artifact-group-title', textContent: 'Backup / Recovery Codes' }));
    panel.appendChild(
      el(
        'div',
        { className: 'artifact-row' },
        el(
          'div',
          { className: 'persona-grid' },
          ...msg.recoveryCodes.map((code) =>
            el(
              'button',
              {
                className: 'otp-mini-btn',
                type: 'button',
                onClick: () => copyText(code, 'Recovery code copied'),
              },
              code
            )
          )
        ),
        el(
          'button',
          {
            className: 'btn btn-xs btn-secondary',
            type: 'button',
            onClick: () => copyText(msg.recoveryCodes.join('\n'), 'All recovery codes copied'),
          },
          'Copy All'
        )
      )
    );
  }

  if (hasTotp) {
    panel.appendChild(el('div', { className: 'artifact-group-title', textContent: '2FA Authenticator (TOTP) URIs' }));
    for (const uri of msg.totpUris) {
      panel.appendChild(
        el(
          'div',
          { className: 'artifact-row' },
          el(
            'div',
            { className: 'artifact-info' },
            el('span', { className: 'cat-badge', textContent: 'TOTP' }),
            el('span', { className: 'artifact-link-text mono', title: uri, textContent: uri })
          ),
          el(
            'button',
            {
              className: 'btn btn-xs btn-primary',
              type: 'button',
              onClick: () => copyText(uri, 'TOTP URI copied'),
            },
            'Copy URI'
          )
        )
      );
    }
  }

  if (hasLinks) {
    panel.appendChild(el('div', { className: 'artifact-group-title', textContent: 'Verification & Action Links' }));
    for (const link of msg.actionLinks) {
      panel.appendChild(
        el(
          'div',
          { className: 'artifact-row' },
          el(
            'div',
            { className: 'artifact-info' },
            el('span', { className: 'cat-badge', textContent: link.category }),
            el('span', {
              className: 'artifact-link-text',
              title: link.url,
              textContent: `${link.label} (${link.host})`,
            })
          ),
          el(
            'div',
            { style: 'display:flex;gap:6px;flex-shrink:0;' },
            el(
              'button',
              {
                className: 'btn btn-xs btn-secondary',
                type: 'button',
                onClick: () => copyText(link.url, 'Link copied'),
              },
              'Copy URL'
            ),
            isSafeHttpUrl(link.url)
              ? el(
                  'a',
                  {
                    className: 'btn btn-xs btn-primary',
                    href: link.url,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                  },
                  'Open'
                )
              : null
          )
        )
      );
    }
  }
}

function escapeBasicHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function hasRemoteImages(html) {
  if (!html || typeof html !== 'string') return false;
  return (
    /(?:src|srcset|poster|background)\s*=\s*(['"]?)\s*(?:https?:|\/\/)/i.test(html) ||
    /url\(\s*(['"]?)\s*(?:https?:|\/\/)/i.test(html)
  );
}

function stripRemoteImagesForPreview(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/\b(src|srcset|poster|background)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (full, attr, _raw, dq, sq, bare) => {
      const val = (dq ?? sq ?? bare ?? '').trim();
      if (/^(?:https?:|\/\/)/i.test(val)) {
        return `data-blocked-${attr.toLowerCase()}="${val.replace(/"/g, '&quot;')}"`;
      }
      return full;
    })
    .replace(/url\(\s*(['"]?)\s*(?:https?:|\/\/)[^)]*\)/gi, 'none');
}

function buildSandboxedSrcdoc(sanitizedHtml, lightPaper, { allowRemoteImages = false } = {}) {
  const bg = lightPaper ? '#ffffff' : '#0f1420';
  const fg = lightPaper ? '#111827' : '#e2e8f0';
  const linkColor = lightPaper ? '#0284c7' : '#38bdf8';
  const imgCsp = allowRemoteImages ? 'img-src https: http: data:;' : "img-src data:;";
  const renderedHtml = allowRemoteImages ? sanitizedHtml : stripRemoteImagesForPreview(sanitizedHtml);

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${imgCsp} style-src 'unsafe-inline';" />
  <style>
    html, body {
      margin: 0;
      padding: 16px;
      background: ${bg};
      color: ${fg};
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 14px;
      line-height: 1.55;
      word-break: break-word;
    }
    a { color: ${linkColor}; }
    img { max-width: 100%; height: auto; }
    table { max-width: 100%; }
  </style>
</head>
<body>${renderedHtml || '<p style="opacity:0.7;">(No HTML body in this message)</p>'}</body>
</html>`;
}

function renderReader() {
  const selected = getSelectedMessageRecord();
  if (!selected) {
    dom.readerEmpty.classList.remove('hidden');
    dom.readerEmpty.setAttribute('aria-hidden', 'false');
    dom.readerEmailContent.classList.add('hidden');
    dom.readerEmailContent.setAttribute('aria-hidden', 'true');
    dom.readerSmsContent.classList.add('hidden');
    dom.readerSmsContent.setAttribute('aria-hidden', 'true');
    return;
  }

  dom.readerEmpty.classList.add('hidden');
  dom.readerEmpty.setAttribute('aria-hidden', 'true');

  if (selected.kind === 'mail') {
    const msg = selected.data;
    dom.readerEmailContent.classList.remove('hidden');
    dom.readerEmailContent.setAttribute('aria-hidden', 'false');
    dom.readerSmsContent.classList.add('hidden');
    dom.readerSmsContent.setAttribute('aria-hidden', 'true');

    dom.readerSubject.textContent = msg.subject || '(No subject)';
    dom.readerFrom.textContent = msg.fromName ? `${msg.fromName} <${msg.fromAddress}>` : (msg.fromAddress || '—');
    dom.readerTo.textContent = msg.toAddress || msg.inboxAddress || '—';
    dom.readerDate.textContent = new Date(msg.receivedAt).toLocaleString();
    dom.readerProviderChip.textContent = getProviderLabel(msg.provider || '', 'mail');
    if (dom.readerServiceChip) {
      if (msg.serviceName) {
        dom.readerServiceChip.textContent = msg.serviceName;
        dom.readerServiceChip.classList.remove('hidden');
      } else {
        dom.readerServiceChip.classList.add('hidden');
      }
    }
    const trackers = Number(msg.trackerCount || 0);
    const hasRemote = hasRemoteImages(msg.htmlBody);
    const allowRemote = state.remoteImagesAllowedIds.has(msg.id);
    if (dom.readerShieldPill) {
      if (allowRemote && (hasRemote || trackers > 0)) {
        dom.readerShieldPill.textContent = '⚠ Remote images loaded';
        dom.readerShieldPill.classList.add('blocked');
        dom.readerShieldPill.title = 'External images temporarily enabled for this message';
      } else if (trackers > 0) {
        dom.readerShieldPill.textContent = `🛡 ${trackers} tracker pixel(s) blocked`;
        dom.readerShieldPill.classList.add('blocked');
        dom.readerShieldPill.title =
          'Remote images, scripts & event handlers blocked by default; use Load Remote Images to opt in';
      } else if (hasRemote) {
        dom.readerShieldPill.textContent = '🛡 Remote images blocked';
        dom.readerShieldPill.classList.remove('blocked');
        dom.readerShieldPill.title = 'Remote images blocked by default to protect your IP and User-Agent';
      } else {
        dom.readerShieldPill.textContent = '🛡 HTML Sanitized';
        dom.readerShieldPill.classList.remove('blocked');
        dom.readerShieldPill.title = 'Sanitized HTML rendered inside strict CSP-locked iframe sandbox';
      }
    }
    if (dom.btnLoadRemoteImages) {
      const showBtn = hasRemote || trackers > 0;
      dom.btnLoadRemoteImages.classList.toggle('hidden', !showBtn);
      dom.btnLoadRemoteImages.textContent = allowRemote ? 'Block Remote Images' : 'Load Remote Images';
      dom.btnLoadRemoteImages.setAttribute('aria-pressed', String(allowRemote));
    }
    dom.btnToggleRead.textContent = msg.isRead ? 'Mark Unread' : 'Mark Read';

    renderArtifactsInto(dom.artifactsPanel, msg);

    for (const btn of document.querySelectorAll('#readerEmailContent .tab-btn')) {
      const active = btn.dataset.tab === state.activeReaderTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }

    dom.readerIframe.classList.toggle('hidden', state.activeReaderTab !== 'html');
    dom.readerIframe.setAttribute('aria-hidden', String(state.activeReaderTab !== 'html'));
    const useLightPaper = state.lightPaper || state.theme === 'light';
    dom.readerIframe.classList.toggle('light-paper', useLightPaper);
    dom.btnPaperToggle.textContent = state.lightPaper ? 'Dark Paper' : 'Light Paper';
    dom.btnPaperToggle.setAttribute('aria-pressed', String(state.lightPaper));
    dom.readerText.classList.toggle('hidden', state.activeReaderTab !== 'text');
    dom.readerText.setAttribute('aria-hidden', String(state.activeReaderTab !== 'text'));
    dom.readerJson.classList.toggle('hidden', state.activeReaderTab !== 'json');
    dom.readerJson.setAttribute('aria-hidden', String(state.activeReaderTab !== 'json'));

    if (state.activeReaderTab === 'html') {
      const htmlSource =
        msg.htmlBody || `<pre style="white-space:pre-wrap;font-family:monospace;">${escapeBasicHtml(msg.textBody)}</pre>`;
      dom.readerIframe.srcdoc = buildSandboxedSrcdoc(htmlSource, useLightPaper, { allowRemoteImages: allowRemote });
    } else if (state.activeReaderTab === 'text') {
      dom.readerText.textContent = msg.textBody || '(No plain text content)';
    } else {
      dom.readerJson.textContent = JSON.stringify(
        {
          id: msg.id,
          inboxId: msg.inboxId,
          inboxAddress: msg.inboxAddress,
          provider: msg.provider,
          serviceName: msg.serviceName || null,
          trackerCount: Number(msg.trackerCount || 0),
          from: { name: msg.fromName, address: msg.fromAddress },
          subject: msg.subject,
          receivedAt: new Date(msg.receivedAt).toISOString(),
          primaryOtp: msg.primaryOtp,
          otpCodes: msg.otpCodes,
          recoveryCodes: msg.recoveryCodes || [],
          totpUris: msg.totpUris || [],
          primaryLink: msg.primaryLink,
          actionLinks: msg.actionLinks,
        },
        null,
        2
      );
    }
    return;
  }

  const sms = selected.data;
  dom.readerEmailContent.classList.add('hidden');
  dom.readerEmailContent.setAttribute('aria-hidden', 'true');
  dom.readerSmsContent.classList.remove('hidden');
  dom.readerSmsContent.setAttribute('aria-hidden', 'false');

  dom.smsReaderSender.textContent = sms.sender || 'Unknown Sender';
  dom.smsReaderTo.textContent = sms.displayNumber || sms.phoneNumber || '—';
  dom.smsReaderCountry.textContent = sms.country || 'INTL';
  dom.smsReaderProvider.textContent = getProviderLabel(sms.provider || '', 'sms');
  dom.smsReaderDate.textContent = sms.ageText
    ? `${new Date(sms.receivedAt).toLocaleString()} (${sms.ageText})`
    : new Date(sms.receivedAt).toLocaleString();
  dom.btnSmsToggleRead.textContent = sms.isRead ? 'Mark Unread' : 'Mark Read';

  renderArtifactsInto(dom.smsArtifactsPanel, sms);

  for (const btn of document.querySelectorAll('.sms-tab-btn')) {
    const active = btn.dataset.smsTab === state.activeSmsTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  dom.smsBubbleWrap.classList.toggle('hidden', state.activeSmsTab !== 'text');
  dom.smsBubbleWrap.setAttribute('aria-hidden', String(state.activeSmsTab !== 'text'));
  dom.smsReaderJson.classList.toggle('hidden', state.activeSmsTab !== 'json');
  dom.smsReaderJson.setAttribute('aria-hidden', String(state.activeSmsTab !== 'json'));

  if (state.activeSmsTab === 'text') {
    dom.smsReaderBody.textContent = sms.body || '(Empty SMS body)';
  } else {
    dom.smsReaderJson.textContent = JSON.stringify(
      {
        id: sms.id,
        numberId: sms.numberId,
        phoneNumber: sms.phoneNumber,
        country: sms.country,
        provider: sms.provider,
        sender: sms.sender,
        body: sms.body,
        ageText: sms.ageText,
        isHistorical: sms.isHistorical,
        receivedAt: new Date(sms.receivedAt).toISOString(),
        primaryOtp: sms.primaryOtp,
        otpCodes: sms.otpCodes,
        primaryLink: sms.primaryLink,
        actionLinks: sms.actionLinks,
      },
      null,
      2
    );
  }
}

function toggleCatalog(open) {
  dom.catalogBackdrop.classList.toggle('hidden', !open);
  dom.catalogBackdrop.setAttribute('aria-hidden', String(!open));
  dom.btnBrowseCatalog?.setAttribute('aria-expanded', String(Boolean(open)));
}

function sortCatalogItems(items, sortBy = 'newest') {
  const recencyTier = (x) => (x?.addedAt ? 3 : x?.isNew ? 2 : x?.lastActiveAt ? 1 : 0);
  return [...items].sort((a, b) => {
    if (sortBy === 'trust') {
      const td = (b.trustScore ?? 75) - (a.trustScore ?? 75);
      if (td !== 0) return td;
      const rd = recencyTier(b) - recencyTier(a);
      if (rd !== 0) return rd;
      if (a.addedAt && b.addedAt && b.addedAt !== a.addedAt) return b.addedAt - a.addedAt;
      return 0;
    }
    if (sortBy === 'active') {
      const aTs = a.lastActiveAt || a.addedAt || 0;
      const bTs = b.lastActiveAt || b.addedAt || 0;
      if (aTs !== bTs) return bTs - aTs;
      return (b.trustScore ?? 75) - (a.trustScore ?? 75);
    }
    if (sortBy === 'country') {
      const c = String(a.country || '').localeCompare(String(b.country || ''));
      if (c !== 0) return c;
    }
    const tierDiff = recencyTier(b) - recencyTier(a);
    if (tierDiff !== 0) return tierDiff;
    if (a.addedAt && b.addedAt && b.addedAt !== a.addedAt) return b.addedAt - a.addedAt;
    if (a.lastActiveAt && b.lastActiveAt && b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
    return (b.trustScore ?? 75) - (a.trustScore ?? 75);
  });
}

function renderCatalogModal() {
  dom.catalogList.replaceChildren();
  const provFilter = dom.catalogProviderFilter.value;
  const countryFilter = dom.catalogCountryFilter.value;
  const sortMode = dom.catalogSortFilter?.value || 'newest';
  const query = (state.catalogSearch || '').trim().toLowerCase();
  const sevenDaysMs = 7 * 86_400_000;

  const filtered = sortCatalogItems(
    state.catalog.filter((item) => {
      if (provFilter && provFilter !== 'auto' && item.provider !== provFilter) return false;
      if (countryFilter && item.country !== countryFilter) return false;
      if (state.catalogFreshOnly) {
        const isFresh =
          Boolean(item.isNew) ||
          (Number.isFinite(item.addedAt) && Date.now() - item.addedAt <= sevenDaysMs);
        if (!isFresh) return false;
      }
      if (query) {
        const provLabel = getProviderLabel(item.provider, 'sms').toLowerCase();
        const hay = `${item.phoneNumber} ${item.displayNumber} ${item.phoneDigits} ${item.country} ${item.provider} ${provLabel}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    }),
    sortMode
  );

  if (dom.catalogSummary) {
    const datedOrNew = filtered.filter((n) => n.addedAt || n.isNew).length;
    const highTrust = filtered.filter((n) => n.trustTier === 'high').length;
    dom.catalogSummary.textContent =
      filtered.length > 0
        ? `${filtered.length} open numbers · ${highTrust} high-trust · ${datedOrNew} with verified service age`
        : '0 matching numbers';
  }

  if (filtered.length === 0) {
    dom.catalogList.appendChild(
      el('div', { style: 'color:var(--text-muted);padding:16px;', textContent: 'No matching numbers in catalog. Try clearing filters or refreshing.' })
    );
    return;
  }

  const visible = filtered.slice(0, state.catalogLimit);
  for (const item of visible) {
    const already = state.smsNumbers.some(
      (n) => n.provider === item.provider && n.phoneDigits === item.phoneDigits
    );
    const serviceBadge = getInServiceDisplay(item);
    const isHighTrust = item.trustTier === 'high';
    const score = Number.isFinite(item.trustScore) ? item.trustScore : isHighTrust ? 90 : 78;

    dom.catalogList.appendChild(
      el(
        'div',
        { className: 'catalog-item' },
        el(
          'div',
          { className: 'catalog-info' },
          el('div', { className: 'mono', style: 'font-weight:700;font-size:13px;', textContent: item.displayNumber }),
          el(
            'div',
            { className: 'inbox-badges' },
            el('span', { className: 'country-pill', textContent: item.country }),
            el('span', { className: 'provider-pill', textContent: getProviderLabel(item.provider, 'sms') }),
            el('span', {
              className: isHighTrust ? 'trust-pill' : 'trust-score-pill',
              textContent: isHighTrust ? `High Trust · ${score}` : `Trust · ${score}`,
              title: isHighTrust ? 'Higher reliability public SMS pool' : 'Standard shared public SMS pool',
            }),
            el('span', {
              className: serviceBadge.className,
              title: serviceBadge.title,
              textContent: serviceBadge.text,
            })
          )
        ),
        el(
          'div',
          { className: 'catalog-actions' },
          el(
            'button',
            {
              className: `btn btn-xs ${already ? 'btn-secondary' : 'btn-violet'}`,
              type: 'button',
              onClick: async () => {
                const ok = await claimSmsNumber({
                  provider: item.provider,
                  country: item.country,
                  phoneDigits: item.phoneDigits,
                  label: dom.smsLabel.value,
                });
                if (ok) toggleCatalog(false);
              },
            },
            already ? 'Select' : 'Claim'
          ),
          el(
            'button',
            {
              className: 'btn btn-xs btn-primary',
              type: 'button',
              title: 'Claim this number + mint a high-trust Email inbox as a Pair',
              onClick: async () => {
                const ok = await createPair({
                  mailPrefix: dom.pairMailPrefix.value,
                  smsProvider: item.provider,
                  smsCountry: item.country,
                  smsPhoneDigits: item.phoneDigits,
                  label: dom.smsLabel.value || dom.pairLabel.value,
                });
                if (ok) toggleCatalog(false);
              },
            },
            'Pair'
          )
        )
      )
    );
  }

  if (filtered.length > visible.length) {
    const remaining = filtered.length - visible.length;
    dom.catalogList.appendChild(
      el(
        'div',
        { className: 'catalog-more-row' },
        el(
          'button',
          {
            className: 'btn btn-xs btn-secondary',
            type: 'button',
            onClick: () => {
              state.catalogLimit += 100;
              renderCatalogModal();
            },
          },
          `Show More (${remaining} remaining)`
        )
      )
    );
  }
}

function renderApiSnippets() {
  const base = window.location.origin;
  const inboxId = getSelectedInbox()?.id || '<INBOX_ID>';
  const smsId = getSelectedSmsNumber()?.id || '<SMS_NUMBER_ID>';
  const pairId = getSelectedPair()?.pairId || state.pairs[0]?.pairId || '<PAIR_ID>';
  const tokenVal = state.sessionToken || '<SESSION_TOKEN>';
  let code = '';

  if (state.snippetTopic === 'pair') {
    if (state.snippetLang === 'curl') {
      code = `# 1. Mint a paired High-Trust Email + Free SMS Identity + QA Persona
curl -s -X POST ${base}/api/pairs \\
  -H "Authorization: Bearer ${tokenVal}" \\
  -H "Content-Type: application/json" \\
  -d '{"mailProvider":"auto","smsProvider":"auto","smsCountry":"US","label":"signup-flow"}'

# 2. Wait up to 60s for an OTP on EITHER email or SMS!
curl -s -H "Authorization: Bearer ${tokenVal}" \\
  "${base}/api/pairs/${pairId}/wait?hasOtp=true&timeout=60000"

# 3. Seamlessly swap either side if needed
curl -s -X POST -H "Authorization: Bearer ${tokenVal}" ${base}/api/pairs/${pairId}/rotate-sms
curl -s -X POST -H "Authorization: Bearer ${tokenVal}" ${base}/api/pairs/${pairId}/rotate-email`;
    } else if (state.snippetLang === 'powershell') {
      code = `$headers = @{ Authorization = "Bearer ${tokenVal}" }
$pair = Invoke-RestMethod -Method Post -Uri "${base}/api/pairs" \`
  -Headers $headers -ContentType "application/json" \`
  -Body '{"mailProvider":"auto","smsProvider":"auto","smsCountry":"US","label":"signup-flow"}'
Write-Host "Email:" $pair.inbox.address "Phone:" $pair.smsNumber.phoneNumber

# Wait for OTP on either Email or SMS
$hit = Invoke-RestMethod -Headers $headers "${base}/api/pairs/$($pair.pairId)/wait?hasOtp=true&timeout=60000"
Write-Host $hit.channel "OTP:" $hit.message.primaryOtp`;
    } else if (state.snippetLang === 'python') {
      code = `import requests

BASE = "${base}"
HEADERS = {"Authorization": "Bearer ${tokenVal}"}

pair = requests.post(
    f"{BASE}/api/pairs",
    headers=HEADERS,
    json={"mailProvider": "auto", "smsProvider": "auto", "smsCountry": "US", "label": "signup-flow"},
    timeout=15,
).json()
print("Email:", pair["inbox"]["address"], "Phone:", pair["smsNumber"]["phoneNumber"])
print("QA Persona:", pair["persona"]["fullName"], pair["persona"]["password"])

hit = requests.get(f"{BASE}/api/pairs/{pair['pairId']}/wait?hasOtp=true&timeout=60000", headers=HEADERS, timeout=65).json()
print(hit["channel"], "OTP:", hit["message"]["primaryOtp"])`;
    } else if (state.snippetLang === 'playwright') {
      code = `import { test, expect } from '@playwright/test';

test('signup verification flow', async ({ page, request }) => {
  const headers = { Authorization: 'Bearer ${tokenVal}' };
  const pairRes = await request.post('${base}/api/pairs', {
    headers,
    data: { mailProvider: 'auto', smsProvider: 'auto', smsCountry: 'US' },
  });
  const pair = await pairRes.json();

  await page.goto('https://your-app.example.com/signup');
  await page.fill('[name="email"]', pair.inbox.address);
  await page.fill('[name="phone"]', pair.smsNumber.phoneNumber);
  await page.click('button[type="submit"]');

  const waitRes = await request.get(\`${base}/api/pairs/\${pair.pairId}/wait?hasOtp=true&timeout=60000\`, { headers });
  const { message } = await waitRes.json();
  expect(message.primaryOtp).toBeTruthy();
  await page.fill('[name="otp"]', message.primaryOtp);
});`;
    } else {
      code = `const headers = {
  'content-type': 'application/json',
  authorization: 'Bearer ${tokenVal}',
};
const pair = await (await fetch('${base}/api/pairs', {
  method: 'POST', headers,
  body: JSON.stringify({ mailProvider: 'auto', smsProvider: 'auto', smsCountry: 'US' }),
})).json();
console.log('Email:', pair.inbox.address, 'Phone:', pair.smsNumber.phoneNumber);

const hit = await (await fetch(\`${base}/api/pairs/\${pair.pairId}/wait?hasOtp=true&timeout=60000\`, { headers })).json();
console.log(hit.channel, 'OTP:', hit.message.primaryOtp);`;
    }
  } else if (state.snippetTopic === 'mail') {
    if (state.snippetLang === 'curl') {
      code = `# 1. Mint a high-trust disposable inbox
curl -s -X POST ${base}/api/inboxes \\
  -H "Authorization: Bearer ${tokenVal}" \\
  -H "Content-Type: application/json" \\
  -d '{"provider":"auto","label":"qa-signup","ttlMinutes":60}'

# 2. Long-poll up to 60s for an OTP email
curl -s -H "Authorization: Bearer ${tokenVal}" \\
  "${base}/api/inboxes/${inboxId}/wait?hasOtp=true&timeout=60000"`;
    } else if (state.snippetLang === 'powershell') {
      code = `$headers = @{ Authorization = "Bearer ${tokenVal}" }
$inbox = (Invoke-RestMethod -Method Post -Uri "${base}/api/inboxes" \`
  -Headers $headers -ContentType "application/json" -Body '{"provider":"auto","ttlMinutes":60}').inbox
$wait = Invoke-RestMethod -Headers $headers "${base}/api/inboxes/$($inbox.id)/wait?hasOtp=true&timeout=60000"
Write-Host "Email OTP:" $wait.message.primaryOtp "Link:" $wait.message.primaryLink`;
    } else if (state.snippetLang === 'python') {
      code = `import requests

HEADERS = {"Authorization": "Bearer ${tokenVal}"}
inbox = requests.post("${base}/api/inboxes", headers=HEADERS, json={"provider": "auto", "ttlMinutes": 60}).json()["inbox"]
hit = requests.get(f"${base}/api/inboxes/{inbox['id']}/wait?hasOtp=true&timeout=60000", headers=HEADERS, timeout=65).json()
print("OTP:", hit["message"]["primaryOtp"], "Link:", hit["message"]["primaryLink"])`;
    } else if (state.snippetLang === 'playwright') {
      code = `const headers = { Authorization: 'Bearer ${tokenVal}' };
const { inbox } = await (await request.post('${base}/api/inboxes', { headers, data: { provider: 'auto' } })).json();
await page.fill('input[type="email"]', inbox.address);
const { message } = await (await request.get(\`${base}/api/inboxes/\${inbox.id}/wait?hasOtp=true&timeout=60000\`, { headers })).json();
console.log(message.primaryOtp, message.primaryLink);`;
    } else {
      code = `const headers = { 'content-type': 'application/json', authorization: 'Bearer ${tokenVal}' };
const { inbox } = await (await fetch('${base}/api/inboxes', {
  method: 'POST', headers,
  body: JSON.stringify({ provider: 'auto', ttlMinutes: 60 }),
})).json();
const { message } = await (await fetch(\`${base}/api/inboxes/\${inbox.id}/wait?hasOtp=true&timeout=60000\`, { headers })).json();
console.log(message.primaryOtp, message.primaryLink);`;
    }
  } else {
    if (state.snippetLang === 'curl') {
      code = `# 1. Claim a 100% free public SMS number (auto failover)
curl -s -X POST ${base}/api/sms/numbers \\
  -H "Authorization: Bearer ${tokenVal}" \\
  -H "Content-Type: application/json" \\
  -d '{"provider":"auto","country":"US","label":"sms-qa"}'

# 2. Long-poll up to 60s for a new incoming SMS OTP
curl -s -H "Authorization: Bearer ${tokenVal}" \\
  "${base}/api/sms/numbers/${smsId}/wait?hasOtp=true&timeout=60000"`;
    } else if (state.snippetLang === 'powershell') {
      code = `$headers = @{ Authorization = "Bearer ${tokenVal}" }
$num = (Invoke-RestMethod -Method Post -Uri "${base}/api/sms/numbers" \`
  -Headers $headers -ContentType "application/json" -Body '{"provider":"auto","country":"US"}').number
Write-Host "Send SMS to:" $num.phoneNumber
$wait = Invoke-RestMethod -Headers $headers "${base}/api/sms/numbers/$($num.id)/wait?hasOtp=true&timeout=60000"
Write-Host "SMS OTP:" $wait.message.primaryOtp`;
    } else if (state.snippetLang === 'python') {
      code = `import requests

HEADERS = {"Authorization": "Bearer ${tokenVal}"}
num = requests.post("${base}/api/sms/numbers", headers=HEADERS, json={"provider": "auto", "country": "US"}).json()["number"]
hit = requests.get(f"${base}/api/sms/numbers/{num['id']}/wait?hasOtp=true&timeout=60000", headers=HEADERS, timeout=65).json()
print("SMS OTP:", hit["message"]["primaryOtp"])`;
    } else if (state.snippetLang === 'playwright') {
      code = `const headers = { Authorization: 'Bearer ${tokenVal}' };
const { number } = await (await request.post('${base}/api/sms/numbers', { headers, data: { provider: 'auto', country: 'US' } })).json();
await page.fill('input[type="tel"]', number.phoneNumber);
const { message } = await (await request.get(\`${base}/api/sms/numbers/\${number.id}/wait?hasOtp=true&timeout=60000\`, { headers })).json();
console.log('SMS OTP:', message.primaryOtp);`;
    } else {
      code = `const headers = { 'content-type': 'application/json', authorization: 'Bearer ${tokenVal}' };
const { number } = await (await fetch('${base}/api/sms/numbers', {
  method: 'POST', headers,
  body: JSON.stringify({ provider: 'auto', country: 'US' }),
})).json();
const { message } = await (await fetch(\`${base}/api/sms/numbers/\${number.id}/wait?hasOtp=true&timeout=60000\`, { headers })).json();
console.log('SMS OTP:', message.primaryOtp);`;
    }
  }

  dom.apiSnippetCode.textContent = code;
}

function renderSessionPortability() {
  if (!dom.sessionTokenDisplay) return;
  const tok = state.sessionToken;
  if (!tok) {
    dom.sessionTokenDisplay.textContent = 'No active session token';
    return;
  }
  if (state.tokenRevealed) {
    dom.sessionTokenDisplay.textContent = tok;
    if (dom.btnRevealSessionToken) dom.btnRevealSessionToken.textContent = 'Hide';
  } else {
    const dot = tok.indexOf('.');
    const prefix = dot > 0 ? tok.slice(0, Math.min(16, dot)) : tok.slice(0, 14);
    dom.sessionTokenDisplay.textContent = `${prefix}••••••••${tok.slice(-6)}`;
    if (dom.btnRevealSessionToken) dom.btnRevealSessionToken.textContent = 'Reveal';
  }
}

function renderEventLog() {
  dom.sseEventLog.replaceChildren();
  for (const item of state.eventLog) {
    dom.sseEventLog.appendChild(
      el(
        'div',
        { className: 'log-line' },
        el('span', { style: 'color:var(--text-dim);', textContent: item.time }),
        el('span', { className: 'log-type', textContent: item.type }),
        el('span', { textContent: item.summary })
      )
    );
  }
}

function pushEventLog(type, summary) {
  state.eventLog.unshift({ time: new Date().toLocaleTimeString(), type, summary });
  if (state.eventLog.length > 50) state.eventLog.length = 50;
  renderEventLog();
}

function renderAll() {
  renderModeControls();
  renderPoolCapacity();
  syncDomainOptions();
  syncCountryOptions();
  renderStats();
  renderChannels();
  renderProviderHealth();
  renderActivePairBanner();
  renderSpotlight();
  renderMessageFeed();
  renderReader();
  renderApiSnippets();
  renderSessionPortability();
}

function upsertMailMessage(message) {
  const idx = state.mailMessages.findIndex((m) => m.id === message.id);
  if (idx >= 0) state.mailMessages[idx] = message;
  else {
    state.mailMessages.unshift(message);
    state.mailMessages.sort((a, b) => b.receivedAt - a.receivedAt);
  }
}

function upsertSmsMessage(message) {
  const idx = state.smsMessages.findIndex((m) => m.id === message.id);
  if (idx >= 0) state.smsMessages[idx] = message;
  else {
    state.smsMessages.unshift(message);
    state.smsMessages.sort((a, b) => b.receivedAt - a.receivedAt);
  }
}

function upsertInbox(inbox) {
  if (!inbox) return;
  const idx = state.inboxes.findIndex((i) => i.id === inbox.id);
  if (idx >= 0) state.inboxes[idx] = inbox;
  else state.inboxes.unshift(inbox);
}

function upsertSmsNumber(num) {
  if (!num) return;
  const idx = state.smsNumbers.findIndex((n) => n.id === num.id);
  if (idx >= 0) state.smsNumbers[idx] = num;
  else state.smsNumbers.unshift(num);
}

async function selectItem(kind, id) {
  state.selectedItem = { kind, id };
  renderMessageFeed();
  renderReader();

  const rec = getSelectedMessageRecord();
  if (rec && !rec.data.isRead) {
    try {
      const endpoint =
        kind === 'mail'
          ? `/api/messages/${encodeURIComponent(id)}`
          : `/api/sms/messages/${encodeURIComponent(id)}`;
      const { message } = await api(endpoint, { method: 'PATCH', body: { isRead: true } });
      if (kind === 'mail') upsertMailMessage(message);
      else upsertSmsMessage(message);
      renderMessageFeed();
      renderReader();
      await refreshChannelsOnly();
    } catch {
      // non-fatal
    }
  }
}

async function refreshChannelsOnly() {
  try {
    const [inbRes, smsRes] = await Promise.all([api('/api/inboxes'), api('/api/sms/numbers')]);
    state.inboxes = inbRes.inboxes || [];
    state.smsNumbers = smsRes.numbers || [];
    renderStats();
    renderChannels();
    renderActivePairBanner();
    renderApiSnippets();
  } catch {
    // non-fatal background refresh
  }
}

async function loadInitialState() {
  const sess = await api('/api/session');
  state.sessionId = sess.sessionId || null;
  state.sessionToken = sess.sessionToken || null;

  const [healthRes, inbRes, smsNumRes, mailMsgRes, smsMsgRes, setRes, domainRes] = await Promise.all([
    api('/api/health'),
    api('/api/inboxes'),
    api('/api/sms/numbers'),
    api('/api/messages?limit=200'),
    api('/api/sms/messages?limit=200'),
    api('/api/settings'),
    api('/api/domains').catch(() => ({ domains: [] })),
  ]);

  state.providers = healthRes.providers || [];
  state.smsProviders = healthRes.smsProviders || [];
  state.domains = Array.isArray(domainRes?.domains) ? domainRes.domains : [];
  state.poolSummary = healthRes.poolSummary || null;
  state.inboxes = inbRes.inboxes || [];
  state.smsNumbers = smsNumRes.numbers || [];
  state.mailMessages = mailMsgRes.messages || [];
  state.smsMessages = smsMsgRes.messages || [];
  state.settings = { ...state.settings, ...(setRes.settings || {}) };
  state.hideWelcome = Boolean(state.settings.hideWelcomeEmails);

  dom.mintProvider.value = state.settings.defaultProvider || 'auto';
  dom.mintTtl.value = String(state.settings.defaultTtlMinutes || 60);
  dom.chipHideWelcome.classList.toggle('active', state.hideWelcome);
  dom.chipHideWelcome.setAttribute('aria-pressed', String(state.hideWelcome));

  syncSettingsForm();
  renderAll();
}

function syncSettingsForm() {
  dom.setDefaultProvider.value = state.settings.defaultProvider || 'auto';
  dom.setPollInterval.value = String(state.settings.pollIntervalMs || 5000);
  dom.setDefaultTtl.value = String(state.settings.defaultTtlMinutes || 60);
  dom.setHideWelcome.checked = Boolean(state.settings.hideWelcomeEmails);
  dom.setAutoCopyOtp.checked = Boolean(state.settings.autoCopyOtp);
  dom.setSound.checked = Boolean(state.settings.soundOnNewMail);
  dom.setBrowserNotify.checked = Boolean(state.settings.browserNotifications);
}

function handleFailoverFeedback(res, channelKind = 'mail') {
  if (!res || typeof res !== 'object') return;
  const hasTopAttempts = Array.isArray(res.attempts) && res.attempts.length > 0;
  const attemptSources = [
    { obj: res, kind: channelKind },
    ...(hasTopAttempts
      ? []
      : [
          { obj: res.mail, kind: 'mail' },
          { obj: res.sms, kind: 'sms' },
        ]),
    { obj: res.pair, kind: channelKind },
  ].filter((s) => s.obj && typeof s.obj === 'object');

  const metaSources = [res, res.mail, res.sms, res.pair].filter((s) => s && typeof s === 'object');
  const warnings = [];
  const failedAttempts = [];
  let fallbackUsed = false;

  for (const src of metaSources) {
    if (src.fallbackUsed) fallbackUsed = true;
    if (Array.isArray(src.warnings)) {
      for (const w of src.warnings) {
        if (w && !warnings.includes(String(w))) warnings.push(String(w));
      }
    }
  }

  for (const { obj, kind } of attemptSources) {
    if (Array.isArray(obj.attempts)) {
      for (const a of obj.attempts) {
        if (a && a.ok === false) {
          const resolvedKind =
            a.channel === 'sms' || a.channel === 'mail'
              ? a.channel
              : kind === 'sms'
                ? 'sms'
                : kind === 'mail'
                  ? 'mail'
                  : 'any';
          failedAttempts.push({ ...a, _channelKind: resolvedKind });
        }
      }
    }
  }

  if (warnings.length > 0) {
    showToast(warnings.join(' · '), 'warning', 4800);
    pushEventLog('failover.warning', warnings.join(' | '));
  } else if (fallbackUsed) {
    const failedNames = [];
    for (const a of failedAttempts) {
      const label = getProviderLabel(a.providerId, a._channelKind);
      if (label && !failedNames.includes(label)) failedNames.push(label);
    }
    showToast(
      `Failover active — routed around ${failedNames.join(', ') || 'degraded provider'}`,
      'info',
      4200
    );
    pushEventLog('failover.routed', failedNames.join(', ') || 'auto fallback');
  }

  if (fallbackUsed || failedAttempts.length > 0 || warnings.length > 0) {
    refreshProviderHealthQuiet();
  }
}

async function createNewInbox({ provider, prefix, domain = '', label, ttlMinutes }) {
  dom.btnCreateInbox.disabled = true;
  dom.btnQuickMint.disabled = true;
  dom.btnCreateInbox.textContent = 'Creating...';
  try {
    const res = await api('/api/inboxes', {
      method: 'POST',
      body: { provider, prefix, ...(domain ? { domain } : {}), label, ttlMinutes: Number(ttlMinutes) },
    });
    upsertInbox(res.inbox);
    state.selectedChannel = { kind: 'mail', id: res.inbox.id };
    dom.mintPrefix.value = '';
    dom.mintLabel.value = '';
    renderAll();
    showToast(`Minted ${res.inbox.address}`);
    handleFailoverFeedback(res, 'mail');
    pollSingleInbox(res.inbox.id, true);
  } catch (err) {
    showApiErrorToast(err);
  } finally {
    dom.btnCreateInbox.disabled = false;
    dom.btnQuickMint.disabled = false;
    dom.btnCreateInbox.textContent = 'Create Live Inbox';
  }
}

async function claimSmsNumber({ provider, country, phoneDigits, label }) {
  dom.btnClaimSms.disabled = true;
  dom.btnQuickMint.disabled = true;
  dom.btnClaimSms.textContent = 'Claiming...';
  try {
    const res = await api('/api/sms/numbers', {
      method: 'POST',
      body: { provider, country, phoneDigits, label },
    });
    upsertSmsNumber(res.number);
    state.selectedChannel = { kind: 'sms', id: res.number.id };
    dom.smsLabel.value = '';
    renderAll();
    showToast(`Claimed ${res.number.phoneNumber} (${res.initialMessageCount} baseline SMS synced)`);
    handleFailoverFeedback(res, 'sms');

    try {
      const msgRes = await api(`/api/sms/numbers/${encodeURIComponent(res.number.id)}/messages`);
      for (const m of msgRes.messages || []) upsertSmsMessage(m);
      if (msgRes.messages?.[0]) {
        state.selectedItem = { kind: 'sms', id: msgRes.messages[0].id };
      }
      renderAll();
    } catch {
      // non-fatal secondary message hydration
    }
    return true;
  } catch (err) {
    showApiErrorToast(err);
    return false;
  } finally {
    dom.btnClaimSms.disabled = false;
    dom.btnQuickMint.disabled = false;
    dom.btnClaimSms.textContent = 'Claim Free Number';
  }
}

async function createPair({ mailPrefix, smsProvider = 'auto', smsCountry = '', smsPhoneDigits = '', label = '' }) {
  dom.btnCreatePair.disabled = true;
  dom.btnQuickPair.disabled = true;
  dom.btnCreatePair.textContent = 'Minting Pair...';
  try {
    const res = await api('/api/pairs', {
      method: 'POST',
      body: {
        mailProvider: state.settings.defaultProvider || 'auto',
        mailPrefix,
        smsProvider,
        smsCountry,
        ...(smsPhoneDigits ? { smsPhoneDigits } : {}),
        label,
        ttlMinutes: state.settings.defaultTtlMinutes || 60,
      },
    });
    upsertInbox(res.inbox);
    upsertSmsNumber(res.smsNumber);
    state.selectedChannel = { kind: 'pair', id: res.pairId };
    dom.pairMailPrefix.value = '';
    dom.pairLabel.value = '';
    renderAll();
    showToast(`Paired ${res.inbox.address} + ${res.smsNumber.phoneNumber}`);
    handleFailoverFeedback(res, 'pair');
    pollSingleInbox(res.inbox.id, true);

    try {
      const msgRes = await api(`/api/sms/numbers/${encodeURIComponent(res.smsNumber.id)}/messages`);
      for (const m of msgRes.messages || []) upsertSmsMessage(m);
      renderAll();
    } catch {
      // non-fatal secondary message hydration
    }
    return true;
  } catch (err) {
    showApiErrorToast(err);
    return false;
  } finally {
    dom.btnCreatePair.disabled = false;
    dom.btnQuickPair.disabled = false;
    dom.btnCreatePair.textContent = 'Mint Mail + Free SMS Pair';
  }
}

async function pollPair(pairId) {
  try {
    const res = await api(`/api/pairs/${encodeURIComponent(pairId)}/poll`, { method: 'POST' });
    if (res.pair?.inbox) upsertInbox(res.pair.inbox);
    if (res.pair?.smsNumber) upsertSmsNumber(res.pair.smsNumber);
    for (const m of res.mail?.newMessages || []) upsertMailMessage(m);
    for (const m of res.sms?.newMessages || []) upsertSmsMessage(m);
    renderAll();
    const totalNew = (res.mail?.insertedCount || 0) + (res.sms?.insertedCount || 0);
    showToast(totalNew > 0 ? `Pair synced: +${totalNew} new message(s)` : 'Pair checked — up to date');
  } catch (err) {
    showApiErrorToast(err);
  }
}

function lockRotateButtons(opKey) {
  for (const btn of document.querySelectorAll('button[data-rotate-op]')) {
    if (btn.dataset.rotateOp === opKey) {
      btn.disabled = true;
      btn.textContent = 'Swapping...';
    }
  }
}

async function rotatePairEmail(pairId) {
  const opKey = `mail:${pairId}`;
  if (state.rotatingOps.has(opKey)) return;
  state.rotatingOps.add(opKey);
  lockRotateButtons(opKey);
  try {
    const oldInboxId = state.pairs.find((p) => p.pairId === pairId)?.inbox?.id;
    const res = await api(`/api/pairs/${encodeURIComponent(pairId)}/rotate-email`, {
      method: 'POST',
      body: {},
    });
    const { pair } = res;
    if (oldInboxId && oldInboxId !== pair?.inbox?.id) {
      state.inboxes = state.inboxes.filter((i) => i.id !== oldInboxId);
      state.mailMessages = state.mailMessages.filter((m) => m.inboxId !== oldInboxId);
    }
    if (pair?.inbox) upsertInbox(pair.inbox);
    if (!getSelectedMessageRecord()) state.selectedItem = null;
    showToast(`Swapped Email -> ${pair?.inbox?.address || ''}`);
    handleFailoverFeedback(res, 'mail');
  } catch (err) {
    showApiErrorToast(err);
  } finally {
    state.rotatingOps.delete(opKey);
    renderAll();
  }
}

async function rotatePairSms(pairId) {
  const opKey = `sms:${pairId}`;
  if (state.rotatingOps.has(opKey)) return;
  state.rotatingOps.add(opKey);
  lockRotateButtons(opKey);
  try {
    const oldSmsId = state.pairs.find((p) => p.pairId === pairId)?.smsNumber?.id;
    const res = await api(`/api/pairs/${encodeURIComponent(pairId)}/rotate-sms`, {
      method: 'POST',
      body: {},
    });
    const { pair } = res;
    if (oldSmsId && oldSmsId !== pair?.smsNumber?.id) {
      state.smsNumbers = state.smsNumbers.filter((n) => n.id !== oldSmsId);
      state.smsMessages = state.smsMessages.filter((m) => m.numberId !== oldSmsId);
    }
    if (pair?.smsNumber) {
      upsertSmsNumber(pair.smsNumber);
      try {
        const msgRes = await api(`/api/sms/numbers/${encodeURIComponent(pair.smsNumber.id)}/messages`);
        for (const m of msgRes.messages || []) upsertSmsMessage(m);
      } catch {
        // non-fatal secondary message hydration
      }
    }
    if (!getSelectedMessageRecord()) state.selectedItem = null;
    showToast(`Swapped Phone -> ${pair?.smsNumber?.phoneNumber || ''}`);
    handleFailoverFeedback(res, 'sms');
  } catch (err) {
    showApiErrorToast(err);
  } finally {
    state.rotatingOps.delete(opKey);
    renderAll();
  }
}

async function deletePair(pairId) {
  try {
    const pair = state.pairs.find((p) => p.pairId === pairId);
    await api(`/api/pairs/${encodeURIComponent(pairId)}`, { method: 'DELETE' });
    if (pair?.inbox?.id) {
      state.inboxes = state.inboxes.filter((i) => i.id !== pair.inbox.id);
      state.mailMessages = state.mailMessages.filter((m) => m.inboxId !== pair.inbox.id);
    }
    if (pair?.smsNumber?.id) {
      state.smsNumbers = state.smsNumbers.filter((n) => n.id !== pair.smsNumber.id);
      state.smsMessages = state.smsMessages.filter((m) => m.numberId !== pair.smsNumber.id);
    }
    if (state.selectedChannel?.kind === 'pair' && state.selectedChannel.id === pairId) {
      state.selectedChannel = null;
    }
    if (!getSelectedMessageRecord()) state.selectedItem = null;
    renderAll();
    showToast('Pair deleted');
  } catch (err) {
    showApiErrorToast(err);
  }
}

async function pollSingleInbox(inboxId, quiet = false) {
  try {
    const res = await api(`/api/inboxes/${encodeURIComponent(inboxId)}/poll`, { method: 'POST' });
    if (res.inbox) upsertInbox(res.inbox);
    for (const m of res.newMessages || []) upsertMailMessage(m);
    renderAll();
    if (!quiet) {
      showToast(res.insertedCount > 0 ? `Fetched ${res.insertedCount} new email(s)` : 'Inbox checked — no new mail');
    }
  } catch (err) {
    if (!quiet) showApiErrorToast(err);
  }
}

async function pollSingleSms(numberId, quiet = false) {
  try {
    const res = await api(`/api/sms/numbers/${encodeURIComponent(numberId)}/poll`, { method: 'POST' });
    if (res.number) upsertSmsNumber(res.number);
    for (const m of res.newMessages || []) upsertSmsMessage(m);
    renderAll();
    if (!quiet) {
      showToast(res.insertedCount > 0 ? `Fetched ${res.insertedCount} new SMS` : 'SMS number checked — no new SMS');
    }
  } catch (err) {
    if (!quiet) showApiErrorToast(err);
  }
}

async function toggleInboxPause(inbox) {
  try {
    const nextAuto = !inbox.autoPoll;
    const { inbox: updated } = await api(`/api/inboxes/${encodeURIComponent(inbox.id)}`, {
      method: 'PATCH',
      body: { autoPoll: nextAuto, status: nextAuto ? 'active' : 'paused' },
    });
    upsertInbox(updated);
    renderAll();
  } catch (err) {
    showApiErrorToast(err);
  }
}

async function toggleSmsPause(num) {
  try {
    const nextAuto = !num.autoPoll;
    const { number: updated } = await api(`/api/sms/numbers/${encodeURIComponent(num.id)}`, {
      method: 'PATCH',
      body: { autoPoll: nextAuto, status: nextAuto ? 'active' : 'paused' },
    });
    upsertSmsNumber(updated);
    renderAll();
  } catch (err) {
    showApiErrorToast(err);
  }
}

async function extendInboxTtl(inboxId) {
  try {
    const { inbox } = await api(`/api/inboxes/${encodeURIComponent(inboxId)}`, {
      method: 'PATCH',
      body: { extendMinutes: 30 },
    });
    upsertInbox(inbox);
    renderAll();
    showToast('Extended TTL by +30m');
  } catch (err) {
    showApiErrorToast(err);
  }
}

async function deleteInbox(inboxId) {
  try {
    await api(`/api/inboxes/${encodeURIComponent(inboxId)}`, { method: 'DELETE' });
    state.inboxes = state.inboxes.filter((i) => i.id !== inboxId);
    state.mailMessages = state.mailMessages.filter((m) => m.inboxId !== inboxId);
    if (state.selectedChannel?.kind === 'mail' && state.selectedChannel.id === inboxId) state.selectedChannel = null;
    if (!getSelectedMessageRecord()) state.selectedItem = null;
    renderAll();
    showToast('Inbox deleted');
  } catch (err) {
    showApiErrorToast(err);
  }
}

async function deleteSmsNumber(numberId) {
  try {
    await api(`/api/sms/numbers/${encodeURIComponent(numberId)}`, { method: 'DELETE' });
    state.smsNumbers = state.smsNumbers.filter((n) => n.id !== numberId);
    state.smsMessages = state.smsMessages.filter((m) => m.numberId !== numberId);
    if (state.selectedChannel?.kind === 'sms' && state.selectedChannel.id === numberId) state.selectedChannel = null;
    if (!getSelectedMessageRecord()) state.selectedItem = null;
    renderAll();
    showToast('SMS number removed');
  } catch (err) {
    showApiErrorToast(err);
  }
}

function handleIncomingOtpNotification(title, body, primaryOtp, isSuppressed) {
  if (isSuppressed) return;
  playNotificationChime();
  const otpPart = primaryOtp ? ` · OTP ${primaryOtp}` : '';
  showToast(`${title}${otpPart}`);

  if (state.settings.autoCopyOtp && primaryOtp && document.hasFocus()) {
    const otpStr = String(primaryOtp);
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(otpStr)
        .then(() => showToast(`Auto-copied OTP: ${otpStr}`))
        .catch(() => {
          if (fallbackCopyText(otpStr)) showToast(`Auto-copied OTP: ${otpStr}`);
        });
    } else if (fallbackCopyText(otpStr)) {
      showToast(`Auto-copied OTP: ${otpStr}`);
    }
  }
  if (state.settings.browserNotifications && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(primaryOtp ? `OTP ${primaryOtp}` : title, { body });
    } catch {
      // ignore Notification construction errors
    }
  }
}

let sseReconnectSyncInFlight = null;
async function syncStateAfterSseReconnect() {
  if (sseReconnectSyncInFlight) return sseReconnectSyncInFlight;
  sseReconnectSyncInFlight = (async () => {
    try {
      const [healthRes, inbRes, smsNumRes, mailMsgRes, smsMsgRes] = await Promise.all([
        api('/api/health'),
        api('/api/inboxes'),
        api('/api/sms/numbers'),
        api('/api/messages?limit=200'),
        api('/api/sms/messages?limit=200'),
      ]);
      if (Array.isArray(healthRes.providers)) state.providers = healthRes.providers;
      if (Array.isArray(healthRes.smsProviders)) state.smsProviders = healthRes.smsProviders;
      if (healthRes.poolSummary) state.poolSummary = healthRes.poolSummary;
      state.inboxes = inbRes.inboxes || [];
      state.smsNumbers = smsNumRes.numbers || [];
      state.mailMessages = mailMsgRes.messages || [];
      state.smsMessages = smsMsgRes.messages || [];

      if (state.selectedChannel?.kind === 'pair' && !derivePairsFromState().some((p) => p.pairId === state.selectedChannel.id)) {
        state.selectedChannel = null;
      } else if (state.selectedChannel?.kind === 'mail' && !state.inboxes.some((i) => i.id === state.selectedChannel.id)) {
        state.selectedChannel = null;
      } else if (state.selectedChannel?.kind === 'sms' && !state.smsNumbers.some((n) => n.id === state.selectedChannel.id)) {
        state.selectedChannel = null;
      }
      if (!getSelectedMessageRecord()) state.selectedItem = null;
      renderAll();
    } catch {
      // non-fatal reconnect sync
    } finally {
      sseReconnectSyncInFlight = null;
    }
  })();
  return sseReconnectSyncInFlight;
}

let activeEventSource = null;
function connectSse() {
  if (activeEventSource) {
    try {
      activeEventSource.close();
    } catch {
      // ignore close error
    }
    activeEventSource = null;
  }
  const es = new EventSource('/api/events');
  activeEventSource = es;
  let hasSseConnected = false;
  let needsReconnectSync = false;

  es.addEventListener('connected', (ev) => {
    dom.sseBadge.className = 'sse-badge live';
    dom.sseStatusText.textContent = 'Live Stream';
    const data = safeJsonParse(ev.data);
    if (data?.payload?.sessionId && !state.sessionId) {
      state.sessionId = data.payload.sessionId;
    }
    if (data?.payload?.providers) state.providers = data.payload.providers;
    if (data?.payload?.smsProviders) state.smsProviders = data.payload.smsProviders;
    if (data?.payload?.poolSummary) state.poolSummary = data.payload.poolSummary;
    renderPoolCapacity();
    renderProviderHealth();
    pushEventLog('connected', hasSseConnected ? 'Real-time Mail + SMS SSE reconnected' : 'Real-time Mail + SMS SSE established');
    if (hasSseConnected && needsReconnectSync) {
      syncStateAfterSseReconnect();
    }
    hasSseConnected = true;
    needsReconnectSync = false;
  });

  es.addEventListener('inbox.created', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (payload?.inbox) {
      upsertInbox(payload.inbox);
      renderAll();
      pushEventLog('inbox.created', payload.inbox.address);
    }
  });

  es.addEventListener('sms.claimed', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (payload?.number) {
      upsertSmsNumber(payload.number);
      renderAll();
      pushEventLog('sms.claimed', `${payload.number.phoneNumber} (${payload.number.provider})`);
    }
  });

  es.addEventListener('pair.created', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (payload?.inbox) upsertInbox(payload.inbox);
    if (payload?.smsNumber) upsertSmsNumber(payload.smsNumber);
    renderAll();
    pushEventLog('pair.created', `${payload?.inbox?.address || ''} + ${payload?.smsNumber?.phoneNumber || ''}`);
  });

  es.addEventListener('pair.updated', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    const p = payload?.pair;
    if (p) {
      const removedInboxIds = new Set(
        state.inboxes.filter((i) => i.pairId === p.pairId && i.id !== p.inbox?.id).map((i) => i.id)
      );
      if (removedInboxIds.size > 0) {
        state.inboxes = state.inboxes.filter((i) => !removedInboxIds.has(i.id));
        state.mailMessages = state.mailMessages.filter((m) => !removedInboxIds.has(m.inboxId));
      }
      const removedSmsIds = new Set(
        state.smsNumbers.filter((n) => n.pairId === p.pairId && n.id !== p.smsNumber?.id).map((n) => n.id)
      );
      if (removedSmsIds.size > 0) {
        state.smsNumbers = state.smsNumbers.filter((n) => !removedSmsIds.has(n.id));
        state.smsMessages = state.smsMessages.filter((m) => !removedSmsIds.has(m.numberId));
      }
      if (p.inbox) upsertInbox(p.inbox);
      if (p.smsNumber) upsertSmsNumber(p.smsNumber);
      if (!getSelectedMessageRecord()) state.selectedItem = null;
      renderAll();
      pushEventLog('pair.updated', `Rotated ${payload.rotated || 'channel'} for ${p.pairId}`);
    }
  });

  es.addEventListener('pair.deleted', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    const pid = payload?.pairId;
    if (pid) {
      const removedInboxIds = new Set(state.inboxes.filter((i) => i.pairId === pid).map((i) => i.id));
      const removedSmsIds = new Set(state.smsNumbers.filter((n) => n.pairId === pid).map((n) => n.id));
      state.inboxes = state.inboxes.filter((i) => i.pairId !== pid);
      state.smsNumbers = state.smsNumbers.filter((n) => n.pairId !== pid);
      if (removedInboxIds.size > 0) {
        state.mailMessages = state.mailMessages.filter((m) => !removedInboxIds.has(m.inboxId));
      }
      if (removedSmsIds.size > 0) {
        state.smsMessages = state.smsMessages.filter((m) => !removedSmsIds.has(m.numberId));
      }
      if (state.selectedChannel?.kind === 'pair' && state.selectedChannel.id === pid) state.selectedChannel = null;
      if (!getSelectedMessageRecord()) state.selectedItem = null;
      renderAll();
    }
  });

  es.addEventListener('inbox.polled', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (!payload) return;
    if (payload.inbox) upsertInbox(payload.inbox);
    if (payload.insertedCount > 0) pushEventLog('inbox.polled', `${payload.address} (+${payload.insertedCount})`);
    renderStats();
    renderChannels();
    renderActivePairBanner();
  });

  es.addEventListener('inbox.error', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (payload?.inbox) upsertInbox(payload.inbox);
    renderChannels();
  });

  es.addEventListener('sms.polled', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (!payload) return;
    if (payload.number) upsertSmsNumber(payload.number);
    if (payload.insertedCount > 0) {
      pushEventLog('sms.polled', `${payload.phoneNumber} (+${payload.insertedCount}${payload.initialSync ? ' baseline' : ''})`);
      if (payload.initialSync) {
        api(`/api/sms/numbers/${encodeURIComponent(payload.numberId)}/messages`)
          .then((res) => {
            for (const m of res.messages || []) upsertSmsMessage(m);
            renderAll();
          })
          .catch(() => {});
      }
    }
    renderStats();
    renderChannels();
    renderActivePairBanner();
  });

  es.addEventListener('sms.error', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (payload?.number) upsertSmsNumber(payload.number);
    renderChannels();
  });

  es.addEventListener('inbox.updated', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (payload?.inbox) {
      upsertInbox(payload.inbox);
      renderAll();
      pushEventLog('inbox.updated', `${payload.inbox.address} (${payload.inbox.status})`);
    }
  });

  es.addEventListener('inbox.expired', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (!payload?.inboxId && !payload?.inbox) return;
    if (payload.inbox) {
      upsertInbox(payload.inbox);
      renderAll();
    } else {
      const existing = state.inboxes.find((i) => i.id === payload.inboxId);
      if (existing) {
        upsertInbox({ ...existing, status: 'expired', autoPoll: false });
        renderAll();
      }
    }
    pushEventLog('inbox.expired', payload.address || payload.inbox?.address || payload.inboxId);
  });

  es.addEventListener('sms.updated', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (payload?.number) {
      upsertSmsNumber(payload.number);
      renderAll();
      if (payload.reason === 'idle_timeout') {
        pushEventLog('sms.updated', `${payload.number.phoneNumber} paused (idle timeout)`);
      } else {
        pushEventLog('sms.updated', `${payload.number.phoneNumber} (${payload.number.status})`);
      }
    }
  });

  es.addEventListener('message.received', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    const msg = payload?.message;
    if (!msg) return;
    if (payload?.inbox) upsertInbox(payload.inbox);
    upsertMailMessage(msg);
    state.justArrivedIds.add(msg.id);
    setTimeout(() => state.justArrivedIds.delete(msg.id), 1800);
    if (!state.selectedItem && (!state.hideWelcome || !msg.isWelcome)) {
      state.selectedItem = { kind: 'mail', id: msg.id };
    }
    renderAll();
    pushEventLog('message.received', `${msg.subject}${msg.primaryOtp ? ` · OTP ${msg.primaryOtp}` : ''}`);
    handleIncomingOtpNotification(`Email: ${msg.subject}`, `From ${msg.fromAddress}`, msg.primaryOtp, msg.isWelcome && state.hideWelcome);
  });

  es.addEventListener('sms.received', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    const sms = payload?.message;
    if (!sms) return;
    if (payload?.number) upsertSmsNumber(payload.number);
    upsertSmsMessage(sms);
    state.justArrivedIds.add(sms.id);
    setTimeout(() => state.justArrivedIds.delete(sms.id), 1800);
    if (!state.selectedItem) {
      state.selectedItem = { kind: 'sms', id: sms.id };
    }
    renderAll();
    pushEventLog('sms.received', `${sms.sender} -> ${sms.phoneNumber}${sms.primaryOtp ? ` · OTP ${sms.primaryOtp}` : ''}`);
    handleIncomingOtpNotification(`SMS from ${sms.sender}`, sms.body.slice(0, 100), sms.primaryOtp, false);
  });

  es.addEventListener('inbox.deleted', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (!payload) return;
    state.inboxes = state.inboxes.filter((i) => i.id !== payload.inboxId);
    state.mailMessages = state.mailMessages.filter((m) => m.inboxId !== payload.inboxId);
    if (state.selectedChannel?.kind === 'mail' && state.selectedChannel.id === payload.inboxId) {
      state.selectedChannel = null;
    }
    if (!getSelectedMessageRecord()) state.selectedItem = null;
    renderAll();
  });

  es.addEventListener('sms.deleted', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (!payload) return;
    state.smsNumbers = state.smsNumbers.filter((n) => n.id !== payload.numberId);
    state.smsMessages = state.smsMessages.filter((m) => m.numberId !== payload.numberId);
    if (state.selectedChannel?.kind === 'sms' && state.selectedChannel.id === payload.numberId) {
      state.selectedChannel = null;
    }
    if (!getSelectedMessageRecord()) state.selectedItem = null;
    renderAll();
  });

  es.addEventListener('providers.checked', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (!payload) return;
    if (Array.isArray(payload.providers)) state.providers = payload.providers;
    if (Array.isArray(payload.smsProviders)) state.smsProviders = payload.smsProviders;
    if (payload.poolSummary) state.poolSummary = payload.poolSummary;
    renderPoolCapacity();
    renderProviderHealth();
  });

  es.addEventListener('sms.providers_checked', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const payload = parsed?.payload;
    if (Array.isArray(payload?.providers)) {
      state.smsProviders = payload.providers;
      renderPoolCapacity();
      syncCountryOptions();
      renderProviderHealth();
    }
  });

  es.addEventListener('messages.marked_read', (ev) => {
    const parsed = safeJsonParse(ev.data);
    const ch = parsed?.payload?.channel || 'all';
    if (ch === 'all' || ch === 'mail') {
      for (const m of state.mailMessages) m.isRead = true;
      for (const i of state.inboxes) i.unreadCount = 0;
    }
    if (ch === 'all' || ch === 'sms') {
      for (const m of state.smsMessages) m.isRead = true;
      for (const n of state.smsNumbers) n.unreadCount = 0;
    }
    renderAll();
  });

  es.onerror = () => {
    needsReconnectSync = true;
    dom.sseBadge.className = 'sse-badge error';
    dom.sseStatusText.textContent = 'Reconnecting...';
  };
}

async function markAllMessagesRead() {
  if (dom.btnMarkAllRead) dom.btnMarkAllRead.disabled = true;
  try {
    const channel = state.mode === 'mail' ? 'mail' : state.mode === 'sms' ? 'sms' : 'all';
    const res = await api('/api/messages/mark-all-read', {
      method: 'POST',
      body: { channel },
    });
    if (channel === 'all' || channel === 'mail') {
      for (const m of state.mailMessages) m.isRead = true;
      for (const i of state.inboxes) i.unreadCount = 0;
    }
    if (channel === 'all' || channel === 'sms') {
      for (const m of state.smsMessages) m.isRead = true;
      for (const n of state.smsNumbers) n.unreadCount = 0;
    }
    renderAll();
    showToast(
      res.totalUpdated > 0
        ? `Marked ${res.totalUpdated} message(s) read`
        : 'All visible messages already read',
      'info'
    );
  } catch (err) {
    showApiErrorToast(err);
  } finally {
    if (dom.btnMarkAllRead) dom.btnMarkAllRead.disabled = false;
  }
}

function selectFeedRelative(delta) {
  const feed = getUnifiedFeed();
  if (feed.length === 0) return;
  const curIdx = state.selectedItem
    ? feed.findIndex((x) => x.kind === state.selectedItem.kind && x.data.id === state.selectedItem.id)
    : -1;
  let nextIdx = curIdx === -1 ? (delta > 0 ? 0 : feed.length - 1) : curIdx + delta;
  if (nextIdx < 0) nextIdx = 0;
  if (nextIdx >= feed.length) nextIdx = feed.length - 1;
  const item = feed[nextIdx];
  if (item) selectItem(item.kind, item.data.id);
}

function toggleShortcuts(open) {
  if (!dom.shortcutsBackdrop) return;
  dom.shortcutsBackdrop.classList.toggle('hidden', !open);
  dom.shortcutsBackdrop.setAttribute('aria-hidden', String(!open));
}

function toggleCmdk(open) {
  if (!dom.cmdkBackdrop) return;
  dom.cmdkBackdrop.classList.toggle('hidden', !open);
  dom.cmdkBackdrop.setAttribute('aria-hidden', String(!open));
  dom.btnCmdk?.setAttribute('aria-expanded', String(Boolean(open)));
  if (open) {
    state.cmdkSelectedIndex = 0;
    if (dom.cmdkInput) dom.cmdkInput.value = '';
    renderCmdkList();
    setTimeout(() => dom.cmdkInput?.focus(), 20);
  }
}

function getCmdkItems() {
  const actions = [
    {
      group: 'Quick Actions',
      title: 'Mint High-Trust Mail + Free SMS Pair',
      sub: 'Shortcut: P',
      run: () => dom.btnQuickPair.click(),
    },
    {
      group: 'Quick Actions',
      title: state.turboWait?.active ? 'Stop Turbo OTP Wait Radar' : 'Start Turbo OTP Wait Radar (60s)',
      sub: 'Shortcut: W',
      run: () => toggleTurboWait(),
    },
    {
      group: 'Quick Actions',
      title: 'Browse Free SMS Number Catalog',
      sub: '520+ live public numbers',
      run: () => dom.btnBrowseCatalog.click(),
    },
    {
      group: 'Quick Actions',
      title: 'Poll All Active Channels Now',
      sub: 'Shortcut: R',
      run: () => dom.btnPollAll.click(),
    },
    {
      group: 'Quick Actions',
      title: 'Mark All Unread Messages Read',
      sub: 'Clear unread badges',
      run: () => markAllMessagesRead(),
    },
    {
      group: 'Quick Actions',
      title: `Switch Theme to ${state.theme === 'light' ? 'Dark' : 'Light'} Mode`,
      sub: 'Visual appearance',
      run: () => applyTheme(state.theme === 'light' ? 'dark' : 'light'),
    },
    {
      group: 'Quick Actions',
      title: 'Open Automation API & Extractor Lab',
      sub: 'curl, Python, Playwright, OpenAPI 3.1',
      run: () => dom.btnToggleDrawer.click(),
    },
    {
      group: 'Quick Actions',
      title: 'Generate Fresh QA Persona',
      sub: 'Localized name, handle, strong password',
      run: async () => {
        const res = await api('/api/persona/generate', { method: 'POST', body: {} });
        await copyText(`${res.persona.fullName} | ${res.persona.username} | ${res.persona.password}`, 'QA Persona copied');
      },
    },
    {
      group: 'Quick Actions',
      title: 'Export Session as JSON / CSV',
      sub: 'Open /api/export?format=csv',
      run: () => {
        window.open('/api/export?format=csv', '_blank', 'noopener,noreferrer');
      },
    },
    {
      group: 'Quick Actions',
      title: 'Open Hub Settings',
      sub: 'Default provider, poll interval, auto-copy OTP',
      run: () => dom.btnSettings.click(),
    },
  ];

  for (const pair of state.pairs) {
    actions.push({
      group: 'Active Pairs',
      title: pair.label || 'Paired Identity',
      sub: `${pair.inbox?.address || ''} · ${pair.smsNumber?.phoneNumber || ''}`,
      run: () => {
        state.selectedChannel = { kind: 'pair', id: pair.pairId };
        renderAll();
      },
    });
  }

  for (const inb of state.inboxes) {
    actions.push({
      group: 'Mail Inboxes',
      title: inb.address,
      sub: `${getProviderLabel(inb.provider, 'mail')} · ${inb.status}`,
      run: () => {
        state.selectedChannel = { kind: 'mail', id: inb.id };
        renderAll();
      },
    });
  }

  for (const num of state.smsNumbers) {
    actions.push({
      group: 'SMS Numbers',
      title: num.displayNumber || num.phoneNumber,
      sub: `${num.country} · ${getProviderLabel(num.provider, 'sms')}`,
      run: () => {
        state.selectedChannel = { kind: 'sms', id: num.id };
        renderAll();
      },
    });
  }

  const q = (dom.cmdkInput?.value || '').trim().toLowerCase();
  if (!q) return actions;
  return actions.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.sub.toLowerCase().includes(q) ||
      item.group.toLowerCase().includes(q)
  );
}

function renderCmdkList() {
  if (!dom.cmdkList) return;
  const items = getCmdkItems();
  dom.cmdkList.replaceChildren();
  if (items.length === 0) {
    dom.cmdkList.appendChild(
      el('div', { style: 'padding:16px;color:var(--text-muted);font-size:12px;', textContent: 'No matching commands or channels' })
    );
    return;
  }
  if (state.cmdkSelectedIndex >= items.length) state.cmdkSelectedIndex = 0;

  let lastGroup = '';
  items.forEach((item, idx) => {
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      dom.cmdkList.appendChild(el('div', { className: 'cmdk-group-label', textContent: item.group }));
    }
    dom.cmdkList.appendChild(
      el(
        'button',
        {
          className: `cmdk-item ${idx === state.cmdkSelectedIndex ? 'selected' : ''}`,
          type: 'button',
          role: 'option',
          'aria-selected': String(idx === state.cmdkSelectedIndex),
          onClick: () => executeCmdkItem(item),
        },
        el('span', { textContent: item.title }),
        el('span', { className: 'cmdk-item-sub', textContent: item.sub })
      )
    );
  });
}

function executeCmdkItem(item) {
  toggleCmdk(false);
  if (item && typeof item.run === 'function') {
    Promise.resolve(item.run()).catch((err) => showApiErrorToast(err));
  }
}

function updateRelativeTimersSurgically() {
  for (const node of document.querySelectorAll('[data-ttl-expires]')) {
    const rawExp = node.getAttribute('data-ttl-expires');
    const expiresAt = rawExp ? Number(rawExp) : null;
    const status = node.getAttribute('data-ttl-status') || 'active';
    const paused = node.getAttribute('data-ttl-paused') === '1';
    node.textContent = `${formatTtlRemaining(expiresAt, status)}${paused && status !== 'expired' ? ' · Paused' : ''}`;
  }
  for (const node of document.querySelectorAll('[data-rel-time]')) {
    const rawTs = node.getAttribute('data-rel-time');
    if (rawTs) node.textContent = formatRelativeTime(Number(rawTs));
  }
}

function wireEvents() {
  for (const btn of document.querySelectorAll('.mode-btn[data-mode]')) {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      if (state.mode === 'mail') state.actionTab = 'mail';
      else if (state.mode === 'sms') state.actionTab = 'sms';
      else if (state.mode === 'pairs') state.actionTab = 'pair';
      if (state.selectedChannel && state.mode !== 'all') {
        if (state.mode === 'pairs' && state.selectedChannel.kind !== 'pair') state.selectedChannel = null;
        if (state.mode === 'mail' && state.selectedChannel.kind !== 'mail') state.selectedChannel = null;
        if (state.mode === 'sms' && state.selectedChannel.kind !== 'sms') state.selectedChannel = null;
      }
      renderAll();
    });
  }

  for (const btn of document.querySelectorAll('.action-tab[data-action-tab]')) {
    btn.addEventListener('click', () => {
      state.actionTab = btn.dataset.actionTab;
      renderModeControls();
    });
  }

  dom.mintProvider.addEventListener('change', () => syncDomainOptions());

  dom.mintForm.addEventListener('submit', (e) => {
    e.preventDefault();
    createNewInbox({
      provider: dom.mintProvider.value,
      prefix: dom.mintPrefix.value,
      domain: dom.mintDomain?.value || '',
      label: dom.mintLabel.value,
      ttlMinutes: Number(dom.mintTtl.value),
    });
  });

  dom.smsClaimForm.addEventListener('submit', (e) => {
    e.preventDefault();
    claimSmsNumber({
      provider: dom.smsProvider.value,
      country: dom.smsCountry.value,
      label: dom.smsLabel.value,
    });
  });

  dom.pairForm.addEventListener('submit', (e) => {
    e.preventDefault();
    createPair({
      mailPrefix: dom.pairMailPrefix.value,
      smsCountry: dom.pairSmsCountry.value,
      label: dom.pairLabel.value,
    });
  });

  dom.btnQuickPair.addEventListener('click', () => {
    createPair({ mailPrefix: '', smsCountry: dom.pairSmsCountry.value || '', label: '' });
  });

  dom.btnQuickMint.addEventListener('click', () => {
    if (state.mode === 'sms') {
      claimSmsNumber({ provider: 'auto', country: dom.smsCountry.value, label: '' });
    } else {
      createNewInbox({
        provider: state.settings.defaultProvider || 'auto',
        prefix: '',
        label: '',
        ttlMinutes: state.settings.defaultTtlMinutes || 60,
      });
    }
  });

  dom.btnPollAll.addEventListener('click', async () => {
    dom.btnPollAll.disabled = true;
    dom.btnPollAll.textContent = 'Polling...';
    try {
      const [mailRes, smsRes] = await Promise.all([
        api('/api/inboxes/poll-all', { method: 'POST' }),
        api('/api/sms/numbers/poll-all', { method: 'POST' }),
      ]);
      const [freshMail, freshSms] = await Promise.all([
        api('/api/messages?limit=200'),
        api('/api/sms/messages?limit=200'),
      ]);
      state.mailMessages = freshMail.messages || [];
      state.smsMessages = freshSms.messages || [];
      await refreshChannelsOnly();
      renderAll();
      showToast(
        `Polled ${mailRes.polledCount} mail + ${smsRes.polledCount} SMS · ${mailRes.insertedCount + smsRes.insertedCount} new`
      );
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnPollAll.disabled = false;
      dom.btnPollAll.textContent = 'Poll All';
    }
  });

  dom.btnCheckProviders.addEventListener('click', async () => {
    dom.btnCheckProviders.disabled = true;
    dom.btnCheckProviders.textContent = '...';
    try {
      const [mRes, sRes, healthRes] = await Promise.all([
        api('/api/providers/check', { method: 'POST' }),
        api('/api/sms/providers/check', { method: 'POST' }),
        api('/api/health'),
      ]);
      state.providers = mRes.providers || [];
      state.smsProviders = sRes.providers || [];
      state.poolSummary = healthRes.poolSummary || state.poolSummary;
      renderPoolCapacity();
      renderProviderHealth();
      showToast('Mail & SMS provider health updated');
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnCheckProviders.disabled = false;
      dom.btnCheckProviders.textContent = 'Check All';
    }
  });

  const openCatalog = async (force = false) => {
    toggleCatalog(true);
    if (state.catalog.length === 0 || force) {
      dom.catalogList.textContent = 'Loading live 100% free numbers...';
      if (dom.catalogSummary) dom.catalogSummary.textContent = 'Fetching live numbers & service recency...';
      try {
        const res = await api(`/api/sms/catalog${force ? '?force=true' : ''}`);
        state.catalog = res.numbers || [];
        state.catalogLimit = 80;
        renderCatalogModal();
      } catch (err) {
        dom.catalogList.textContent = err?.message || 'Failed to load catalog';
        showApiErrorToast(err);
      }
    } else {
      renderCatalogModal();
    }
  };
  dom.btnBrowseCatalog.addEventListener('click', () => openCatalog(false));
  dom.btnRefreshCatalog.addEventListener('click', () => openCatalog(true));
  dom.btnCloseCatalog.addEventListener('click', () => toggleCatalog(false));
  dom.catalogBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.catalogBackdrop) toggleCatalog(false);
  });
  const onCatalogFilterChange = () => {
    state.catalogLimit = 80;
    renderCatalogModal();
  };
  dom.catalogProviderFilter.addEventListener('change', onCatalogFilterChange);
  dom.catalogCountryFilter.addEventListener('change', onCatalogFilterChange);
  dom.catalogSortFilter?.addEventListener('change', onCatalogFilterChange);
  dom.catalogSearchInput?.addEventListener('input', (e) => {
    state.catalogSearch = e.target.value;
    state.catalogLimit = 80;
    renderCatalogModal();
  });
  dom.catalogFreshOnly?.addEventListener('click', () => {
    state.catalogFreshOnly = !state.catalogFreshOnly;
    dom.catalogFreshOnly.classList.toggle('active', state.catalogFreshOnly);
    dom.catalogFreshOnly.setAttribute('aria-pressed', String(state.catalogFreshOnly));
    state.catalogLimit = 80;
    renderCatalogModal();
  });

  dom.btnMarkAllRead?.addEventListener('click', () => markAllMessagesRead());
  dom.btnDownloadEml?.addEventListener('click', () => {
    const rec = getSelectedMessageRecord();
    if (!rec || rec.kind !== 'mail') return;
    const a = document.createElement('a');
    a.href = `/api/messages/${encodeURIComponent(rec.data.id)}/raw`;
    a.download = `message-${rec.data.id}.eml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  dom.searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderSpotlight();
    renderMessageFeed();
  });

  for (const chip of document.querySelectorAll('.filter-chips .chip[data-filter]')) {
    chip.addEventListener('click', () => {
      state.activeFilter = chip.dataset.filter;
      for (const b of document.querySelectorAll('.filter-chips .chip[data-filter]')) {
        const active = b === chip;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      }
      renderSpotlight();
      renderMessageFeed();
    });
  }

  dom.chipHideWelcome.addEventListener('click', () => {
    state.hideWelcome = !state.hideWelcome;
    dom.chipHideWelcome.classList.toggle('active', state.hideWelcome);
    dom.chipHideWelcome.setAttribute('aria-pressed', String(state.hideWelcome));
    renderSpotlight();
    renderMessageFeed();
  });

  dom.chipHideHistory.addEventListener('click', () => {
    state.hideHistory = !state.hideHistory;
    dom.chipHideHistory.classList.toggle('active', state.hideHistory);
    dom.chipHideHistory.setAttribute('aria-pressed', String(state.hideHistory));
    renderSpotlight();
    renderMessageFeed();
  });

  for (const tabBtn of document.querySelectorAll('#readerEmailContent .tab-btn')) {
    tabBtn.addEventListener('click', () => {
      state.activeReaderTab = tabBtn.dataset.tab;
      renderReader();
    });
  }

  for (const smsTab of document.querySelectorAll('.sms-tab-btn')) {
    smsTab.addEventListener('click', () => {
      state.activeSmsTab = smsTab.dataset.smsTab;
      renderReader();
    });
  }

  if (dom.btnLoadRemoteImages) {
    dom.btnLoadRemoteImages.addEventListener('click', () => {
      const rec = getSelectedMessageRecord();
      if (!rec || rec.kind !== 'mail') return;
      if (state.remoteImagesAllowedIds.has(rec.data.id)) {
        state.remoteImagesAllowedIds.delete(rec.data.id);
      } else {
        state.remoteImagesAllowedIds.add(rec.data.id);
      }
      renderReader();
    });
  }

  dom.btnPaperToggle.addEventListener('click', () => {
    state.lightPaper = !state.lightPaper;
    renderReader();
  });

  dom.btnToggleRead.addEventListener('click', async () => {
    const rec = getSelectedMessageRecord();
    if (!rec || rec.kind !== 'mail') return;
    dom.btnToggleRead.disabled = true;
    try {
      const { message } = await api(`/api/messages/${encodeURIComponent(rec.data.id)}`, {
        method: 'PATCH',
        body: { isRead: !rec.data.isRead },
      });
      upsertMailMessage(message);
      await refreshChannelsOnly();
      renderAll();
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnToggleRead.disabled = false;
    }
  });

  dom.btnDeleteMessage.addEventListener('click', async () => {
    const rec = getSelectedMessageRecord();
    if (!rec || rec.kind !== 'mail') return;
    dom.btnDeleteMessage.disabled = true;
    try {
      await api(`/api/messages/${encodeURIComponent(rec.data.id)}`, { method: 'DELETE' });
      state.mailMessages = state.mailMessages.filter((m) => m.id !== rec.data.id);
      state.selectedItem = null;
      await refreshChannelsOnly();
      renderAll();
      showToast('Message deleted');
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnDeleteMessage.disabled = false;
    }
  });

  dom.btnSmsToggleRead.addEventListener('click', async () => {
    const rec = getSelectedMessageRecord();
    if (!rec || rec.kind !== 'sms') return;
    dom.btnSmsToggleRead.disabled = true;
    try {
      const { message } = await api(`/api/sms/messages/${encodeURIComponent(rec.data.id)}`, {
        method: 'PATCH',
        body: { isRead: !rec.data.isRead },
      });
      upsertSmsMessage(message);
      await refreshChannelsOnly();
      renderAll();
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnSmsToggleRead.disabled = false;
    }
  });

  dom.btnSmsDelete.addEventListener('click', async () => {
    const rec = getSelectedMessageRecord();
    if (!rec || rec.kind !== 'sms') return;
    dom.btnSmsDelete.disabled = true;
    try {
      await api(`/api/sms/messages/${encodeURIComponent(rec.data.id)}`, { method: 'DELETE' });
      state.smsMessages = state.smsMessages.filter((m) => m.id !== rec.data.id);
      state.selectedItem = null;
      await refreshChannelsOnly();
      renderAll();
      showToast('SMS deleted');
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnSmsDelete.disabled = false;
    }
  });

  dom.btnSmsReaderCopyNum.addEventListener('click', () => {
    const rec = getSelectedMessageRecord();
    if (rec?.kind === 'sms' && rec.data.phoneNumber) copyText(rec.data.phoneNumber, 'Number copied');
  });

  dom.btnCopySmsBody.addEventListener('click', () => {
    const rec = getSelectedMessageRecord();
    if (rec?.kind === 'sms') copyText(rec.data.body, 'SMS text copied');
  });

  const toggleDrawer = (open) => {
    dom.apiDrawer.classList.toggle('hidden', !open);
    dom.apiDrawer.setAttribute('aria-hidden', String(!open));
    dom.btnToggleDrawer.setAttribute('aria-expanded', String(open));
    if (open) {
      renderApiSnippets();
    }
  };
  dom.btnToggleDrawer.addEventListener('click', () => toggleDrawer(dom.apiDrawer.classList.contains('hidden')));
  dom.btnCloseDrawer.addEventListener('click', () => toggleDrawer(false));

  for (const btn of document.querySelectorAll('.snippet-tabs .chip[data-topic]')) {
    btn.addEventListener('click', () => {
      state.snippetTopic = btn.dataset.topic;
      for (const b of document.querySelectorAll('.snippet-tabs .chip[data-topic]')) {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      }
      renderApiSnippets();
    });
  }

  for (const btn of document.querySelectorAll('.snippet-tabs .chip[data-lang]')) {
    btn.addEventListener('click', () => {
      state.snippetLang = btn.dataset.lang;
      for (const b of document.querySelectorAll('.snippet-tabs .chip[data-lang]')) {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      }
      renderApiSnippets();
    });
  }

  dom.btnCopySnippet.addEventListener('click', () => copyText(dom.apiSnippetCode.textContent, 'Snippet copied'));

  dom.btnLoadSampleExtract.addEventListener('click', () => {
    dom.extractSubject.value = 'WeChat';
    dom.extractBody.value = '[WeChat] Use the code (153869) on WeChat to log in to your account. Verify at https://auth.example.com/verify?token=tok_abc';
  });

  dom.btnRunExtract.addEventListener('click', async () => {
    const bodyText = dom.extractBody.value;
    const isHtml = /<[a-z][\s\S]*>/i.test(bodyText);
    dom.btnRunExtract.disabled = true;
    try {
      const { artifacts } = await api('/api/extract', {
        method: 'POST',
        body: { subject: dom.extractSubject.value, text: isHtml ? '' : bodyText, html: isHtml ? bodyText : '' },
      });
      dom.extractOutput.textContent = JSON.stringify(artifacts, null, 2);
      dom.extractOutput.classList.remove('hidden');
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnRunExtract.disabled = false;
    }
  });

  dom.btnClearLog.addEventListener('click', () => {
    state.eventLog = [];
    renderEventLog();
  });

  dom.btnRevealSessionToken?.addEventListener('click', () => {
    state.tokenRevealed = !state.tokenRevealed;
    renderSessionPortability();
  });

  dom.btnCopySessionToken?.addEventListener('click', () => {
    if (!state.sessionToken) {
      showToast('No active session token to copy', 'info');
      return;
    }
    copyText(state.sessionToken, 'Session token copied');
  });

  dom.btnImportSessionToken?.addEventListener('click', async () => {
    const raw = (dom.importTokenInput?.value || '').trim();
    if (!raw) {
      showToast('Paste a session token first', 'warning');
      return;
    }
    dom.btnImportSessionToken.disabled = true;
    try {
      const res = await api('/api/session/import', {
        method: 'POST',
        body: { sessionToken: raw },
      });
      state.sessionId = res.sessionId;
      state.sessionToken = res.sessionToken;
      state.tokenRevealed = false;
      state.selectedChannel = null;
      state.selectedItem = null;
      if (dom.importTokenInput) dom.importTokenInput.value = '';
      await loadInitialState();
      connectSse();
      showToast(`Restored session ${res.sessionId.slice(0, 12)}...`);
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      dom.btnImportSessionToken.disabled = false;
    }
  });

  dom.btnThemeToggle?.addEventListener('click', () => {
    applyTheme(state.theme === 'light' ? 'dark' : 'light');
    renderReader();
  });

  dom.btnCmdk?.addEventListener('click', () => toggleCmdk(true));
  dom.btnCloseCmdk?.addEventListener('click', () => toggleCmdk(false));
  dom.cmdkBackdrop?.addEventListener('click', (e) => {
    if (e.target === dom.cmdkBackdrop) toggleCmdk(false);
  });
  dom.cmdkInput?.addEventListener('input', () => {
    state.cmdkSelectedIndex = 0;
    renderCmdkList();
  });
  dom.cmdkInput?.addEventListener('keydown', (e) => {
    const items = getCmdkItems();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      state.cmdkSelectedIndex = items.length > 0 ? (state.cmdkSelectedIndex + 1) % items.length : 0;
      renderCmdkList();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      state.cmdkSelectedIndex = items.length > 0 ? (state.cmdkSelectedIndex - 1 + items.length) % items.length : 0;
      renderCmdkList();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[state.cmdkSelectedIndex]) executeCmdkItem(items[state.cmdkSelectedIndex]);
    }
  });

  dom.btnCloseShortcuts?.addEventListener('click', () => toggleShortcuts(false));
  dom.shortcutsBackdrop?.addEventListener('click', (e) => {
    if (e.target === dom.shortcutsBackdrop) toggleShortcuts(false);
  });

  const toggleSettings = (open) => {
    dom.settingsBackdrop.classList.toggle('hidden', !open);
    dom.settingsBackdrop.setAttribute('aria-hidden', String(!open));
    dom.btnSettings.setAttribute('aria-expanded', String(open));
    if (open) syncSettingsForm();
  };
  dom.btnSettings.addEventListener('click', () => toggleSettings(true));
  dom.btnCloseSettings.addEventListener('click', () => toggleSettings(false));
  dom.settingsBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.settingsBackdrop) toggleSettings(false);
  });

  dom.setBrowserNotify.addEventListener('change', async () => {
    try {
      if (dom.setBrowserNotify.checked && 'Notification' in window && Notification.permission === 'default') {
        const perm = await Notification.requestPermission().catch(() => 'denied');
        if (perm !== 'granted') {
          dom.setBrowserNotify.checked = false;
          showToast('Desktop notification permission not granted', 'error');
        }
      }
    } catch (err) {
      dom.setBrowserNotify.checked = false;
      showApiErrorToast(err);
    }
  });

  dom.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = dom.settingsForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const { settings } = await api('/api/settings', {
        method: 'PATCH',
        body: {
          defaultProvider: dom.setDefaultProvider.value,
          pollIntervalMs: Number(dom.setPollInterval.value),
          defaultTtlMinutes: Number(dom.setDefaultTtl.value),
          hideWelcomeEmails: dom.setHideWelcome.checked,
          autoCopyOtp: dom.setAutoCopyOtp.checked,
          soundOnNewMail: dom.setSound.checked,
          browserNotifications: dom.setBrowserNotify.checked,
        },
      });
      state.settings = settings;
      state.hideWelcome = Boolean(settings.hideWelcomeEmails);
      dom.chipHideWelcome.classList.toggle('active', state.hideWelcome);
      dom.chipHideWelcome.setAttribute('aria-pressed', String(state.hideWelcome));
      toggleSettings(false);
      renderAll();
      showToast('Settings saved');
    } catch (err) {
      showApiErrorToast(err);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const isOpen = dom.cmdkBackdrop && !dom.cmdkBackdrop.classList.contains('hidden');
      toggleCmdk(!isOpen);
      return;
    }
    if (e.key === 'Escape') {
      toggleDrawer(false);
      toggleSettings(false);
      toggleCatalog(false);
      toggleCmdk(false);
      toggleShortcuts(false);
      return;
    }
    if (isTyping) return;
    if (e.key === '?') {
      e.preventDefault();
      const isOpen = dom.shortcutsBackdrop && !dom.shortcutsBackdrop.classList.contains('hidden');
      toggleShortcuts(!isOpen);
    } else if (e.key === '/') {
      e.preventDefault();
      dom.searchInput.focus();
    } else if (e.key.toLowerCase() === 'w') {
      e.preventDefault();
      toggleTurboWait();
    } else if (e.key.toLowerCase() === 'j') {
      e.preventDefault();
      selectFeedRelative(1);
    } else if (e.key.toLowerCase() === 'k') {
      e.preventDefault();
      selectFeedRelative(-1);
    } else if (e.key.toLowerCase() === 'p') {
      e.preventDefault();
      dom.btnQuickPair.click();
    } else if (e.key.toLowerCase() === 'n') {
      e.preventDefault();
      if (state.actionTab === 'pair') dom.pairMailPrefix.focus();
      else if (state.actionTab === 'mail') dom.mintPrefix.focus();
      else dom.smsLabel.focus();
      dom.actionCard.classList.add('highlight');
      setTimeout(() => dom.actionCard.classList.remove('highlight'), 1000);
    } else if (e.key.toLowerCase() === 'c') {
      if (state.selectedChannel?.kind === 'pair') {
        const pair = getSelectedPair();
        if (pair?.inbox && pair?.smsNumber) {
          copyText(`Email: ${pair.inbox.address}\nPhone: ${pair.smsNumber.phoneNumber}`, 'Pair copied');
        }
      } else if (state.selectedChannel?.kind === 'sms') {
        const num = getSelectedSmsNumber();
        if (num) copyText(num.phoneNumber, 'Number copied');
      } else {
        const inb = getSelectedInbox();
        if (inb) copyText(inb.address, 'Address copied');
      }
    } else if (e.key.toLowerCase() === 'o') {
      const rec = getSelectedMessageRecord();
      const otp = rec?.data?.primaryOtp || getLatestOtpItem()?.data?.primaryOtp;
      if (otp) copyText(otp, 'OTP copied');
    } else if (e.key.toLowerCase() === 'r') {
      if (state.selectedChannel?.kind === 'pair') pollPair(state.selectedChannel.id);
      else if (state.selectedChannel?.kind === 'mail') pollSingleInbox(state.selectedChannel.id);
      else if (state.selectedChannel?.kind === 'sms') pollSingleSms(state.selectedChannel.id);
      else dom.btnPollAll.click();
    }
  });

  setInterval(updateRelativeTimersSurgically, 15_000);
}

async function boot() {
  let savedTheme = 'dark';
  try {
    savedTheme = localStorage.getItem('tmh_theme') || 'dark';
  } catch {
    savedTheme = 'dark';
  }
  applyTheme(savedTheme);
  wireEvents();
  try {
    await loadInitialState();
  } catch (err) {
    showApiErrorToast(err, 'Failed to load initial data');
  }
  connectSse();
}

boot();
