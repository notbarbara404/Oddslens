// popup.js — OddsLens popup v0.7
// Tabs: Activity / Portfolio / Wallet / Settings
// Preserves all settings contracts; adds trading-mode, wallet, portfolio stubs.

import { escHtml } from "./lib/format.js";
import { sanitizeSettings, DEFAULT_SETTINGS, normalizeDailyCounters } from "./lib/settings.js";

const DEFAULT_VERIFIED = DEFAULT_SETTINGS.verifiedAccounts || [];
const SITES = [{ id: "x.com", name: "X / Twitter", default: true }];

// Performance presets — map to existing scanIntervalMs / maxOverlays / cacheTtlMs
const PERF_PRESETS = {
  battery:    { scanIntervalMs: 5000, maxOverlays: 10, cacheTtlMs: 180_000, negCacheTtlMs: 600_000 },
  balanced:   { scanIntervalMs: 3000, maxOverlays: 15, cacheTtlMs: 60_000,  negCacheTtlMs: 300_000 },
  aggressive: { scanIntervalMs: 1500, maxOverlays: 25, cacheTtlMs: 30_000,  negCacheTtlMs: 120_000 },
};

// ---- State ----
let state = { ...DEFAULT_SETTINGS };

document.addEventListener("DOMContentLoaded", async () => {
  await loadState();
  initTabs();
  initAccordions();
  initHeaderToggle();
  initTradingMode();
  renderStatus();
  renderActivity();
  renderPortfolio();
  initWallet();
  initSettings();
  initAI();
  initSources();
  initEmbeddings();
  initDev();
  initActivity();
});

// ---- Storage ----

async function loadState() {
  try {
    const stored = await chrome.storage.local.get(null);
    const sanitized = sanitizeSettings(stored);
    const normalized = normalizeDailyCounters(sanitized);
    state = normalized;

    if (normalized.lastCounterDate !== stored.lastCounterDate) {
      await chrome.storage.local.set({
        matchCountDaily: normalized.matchCountDaily,
        scannedCountDaily: normalized.scannedCountDaily,
        lastCounterDate: normalized.lastCounterDate,
      });
    }
  } catch (e) { if (state?.debugEnabled) console.warn("[OddsLens]", e); }
}

function saveState(partial) {
  const merged = { ...state, ...partial };
  const sanitized = sanitizeSettings(merged);
  const sanitizedPartial = {};
  for (const key of Object.keys(partial)) {
    if (key in sanitized) sanitizedPartial[key] = sanitized[key];
    else sanitizedPartial[key] = partial[key]; // pass-through for new fields (tradingMode, walletEncrypted, etc.)
  }
  state = { ...sanitized, ...sanitizedPartial };
  chrome.storage.local.set(sanitizedPartial);
}

// ---- Tabs ----

function initTabs() {
  const tabs = document.querySelectorAll(".tab");
  const contents = document.querySelectorAll(".tab-content");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      tabs.forEach((t) => t.classList.remove("active"));
      contents.forEach((c) => c.classList.remove("active"));
      tab.classList.add("active");
      const content = document.getElementById(`tab-${target}`);
      if (content) content.classList.add("active");

      // Re-render on switch (data may have changed)
      if (target === "activity") renderActivity();
      if (target === "portfolio") renderPortfolio();
    });
  });
}

// ---- Accordions ----

function initAccordions() {
  document.querySelectorAll(".accordion-head").forEach((btn) => {
    const bodyId = btn.id.replace(/Btn$/, "Body");
    const body = document.getElementById(bodyId);
    if (!body) return;
    // Ensure no stale `hidden` attribute blocks the CSS transition
    body.hidden = false;
    btn.addEventListener("click", () => {
      const open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", String(!open));
      body.classList.toggle("open", !open);
    });
  });
}

// ---- Header: enable toggle + mode badge ----

function initHeaderToggle() {
  const toggle = document.getElementById("toggleEnabled");
  toggle.checked = state.enabled !== false;
  toggle.addEventListener("change", () => {
    saveState({ enabled: toggle.checked });
    renderStatus();
  });
}

function updateModeBadge() {
  const badge = document.getElementById("modeBadge");
  if (!badge) return;
  const trading = !!state.tradingMode;
  badge.classList.toggle("mode-trading", trading);
  badge.classList.toggle("mode-signal", !trading);
  badge.innerHTML = `<span class="mode-badge-dot"></span>${trading ? "TRADING" : "SIGNAL"}`;
  badge.title = trading ? "Trading mode on" : "Trading mode off";
}

function renderStatus() {
  const bar = document.getElementById("statusBar");
  const text = bar.querySelector(".status-text");
  const count = document.getElementById("matchCount");
  if (state.enabled !== false) {
    bar.classList.remove("paused");
    text.textContent = "Scanning active";
  } else {
    bar.classList.add("paused");
    text.textContent = "Paused";
  }
  count.textContent = `${state.matchCountDaily || 0} matches today`;
  updateModeBadge();
}

// ---- Trading mode (master) ----

function initTradingMode() {
  const toggle = document.getElementById("tradingMode");
  if (!toggle) return;
  toggle.checked = !!state.tradingMode;
  toggle.addEventListener("change", () => {
    saveState({ tradingMode: toggle.checked });
    updateModeBadge();
    renderPortfolio();
  });

  const enableBtn = document.getElementById("enableTradingFromPortfolio");
  if (enableBtn) {
    enableBtn.addEventListener("click", () => {
      saveState({ tradingMode: true });
      toggle.checked = true;
      updateModeBadge();
      renderPortfolio();
    });
  }

  const goWalletBtn = document.getElementById("goToWalletFromPortfolio");
  if (goWalletBtn) {
    goWalletBtn.addEventListener("click", () => {
      document.querySelector('.tab[data-tab="wallet"]')?.click();
    });
  }
}

// ---- Activity tab ----

const EMPTY_HOT_MARKUP = `
  <div class="empty-card">
    <div class="empty-card-icon">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden>
        <circle cx="11" cy="11" r="6"/>
        <path d="M20 20l-3.5-3.5"/>
      </svg>
    </div>
    <div class="empty-card-text">
      <div class="empty-card-title">Nothing hot yet</div>
      <div class="empty-card-sub">Open X — we’ll surface predictable takes as you scroll.</div>
    </div>
    <button type="button" class="empty-card-cta" data-open-x>Open X</button>
  </div>
`;

const EMPTY_RECENT_MARKUP = `
  <div class="empty-card empty-card-muted">
    <div class="empty-card-icon empty-card-icon-muted">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden>
        <path d="M3 12h4l2-5 4 10 2-5h6"/>
      </svg>
    </div>
    <div class="empty-card-text">
      <div class="empty-card-title">No matches yet today</div>
      <div class="empty-card-sub">Matches appear here the moment a tweet lines up with a market.</div>
    </div>
  </div>
`;

function renderActivity() {
  const hot = document.getElementById("hotFeed");
  const recent = document.getElementById("recentMatches");
  if (!hot || !recent) return;

  const hotList = Array.isArray(state.hotFeed) ? state.hotFeed.slice(0, 5) : [];
  if (hotList.length === 0) {
    hot.innerHTML = EMPTY_HOT_MARKUP;
    const openBtn = hot.querySelector("[data-open-x]");
    if (openBtn) openBtn.addEventListener("click", () => chrome.tabs.create({ url: "https://x.com" }));
  } else {
    hot.innerHTML = hotList.map((h) => `
      <div class="hot-item" data-url="${escHtml(h.url || "https://polymarket.com")}">
        ${h.hot ? '<span class="hot-badge">HOT</span>' : ''}
        <span class="hot-q">${escHtml(h.q || "")}</span>
        <span class="hot-pct mono">${(h.yes || 0).toFixed(0)}¢</span>
      </div>
    `).join("");
    hot.querySelectorAll(".hot-item").forEach((el) => {
      el.addEventListener("click", () => {
        chrome.tabs.create({ url: el.dataset.url });
      });
    });
  }

  const recentList = Array.isArray(state.recentMatches) ? state.recentMatches.slice(0, 10) : [];
  const clearBtn = document.getElementById("clearMatchesBtn");
  if (clearBtn) clearBtn.hidden = recentList.length === 0 && hotList.length === 0;
  if (recentList.length === 0) {
    recent.innerHTML = EMPTY_RECENT_MARKUP;
  } else {
    recent.innerHTML = recentList.map((r) => `
      <div class="recent-item" data-url="${escHtml(r.url || "https://polymarket.com")}">
        <span class="recent-q">${escHtml(r.q || "")}</span>
        <span class="recent-meta">${escHtml(r.handle || "")} · ${escHtml(r.t || "")}</span>
        <span class="recent-pct mono">${(r.yes || 0).toFixed(0)}¢</span>
      </div>
    `).join("");
    recent.querySelectorAll(".recent-item").forEach((el) => {
      el.addEventListener("click", () => {
        chrome.tabs.create({ url: el.dataset.url });
      });
    });
  }

}

function initActivity() {
  const btn = document.getElementById("clearMatchesBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const res = await chrome.runtime.sendMessage({ type: "CLEAR_ACTIVITY" }).catch(() => null);
      if (res?.ok) {
        state.recentMatches = [];
        state.hotFeed = [];
        state.matchCounts = {};
        renderActivity();
      }
    } finally {
      btn.disabled = false;
    }
  });
}

// ---- Portfolio tab ----

function renderPortfolio() {
  const off = document.getElementById("portfolioTradingOff");
  const noWallet = document.getElementById("portfolioNoWallet");
  const main = document.getElementById("portfolioMain");
  if (!off || !noWallet || !main) return;

  const trading = !!state.tradingMode;
  const hasWallet = !!state.walletEncrypted;

  off.hidden = trading;
  noWallet.hidden = !(trading && !hasWallet);
  main.hidden = !(trading && hasWallet);

  if (!(trading && hasWallet)) return;

  // Mock / stub data — in v0.8 will come from Polymarket CLOB API
  const positions = Array.isArray(state.positions) ? state.positions : [];
  document.getElementById("positionsCount").textContent = String(positions.length);

  const totalValue = positions.reduce((acc, p) => acc + (p.value || 0), 0);
  const cost = positions.reduce((acc, p) => acc + (p.size || 0), 0);
  const pnl = totalValue - cost;
  const pnlPct = cost > 0 ? (pnl / cost) * 100 : 0;

  document.getElementById("sumTotal").textContent = `$${totalValue.toFixed(2)}`;
  const pnlEl = document.getElementById("sumPnl");
  pnlEl.innerHTML = `
    <span class="mono">${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}</span>
    <span class="pnl-pct">${pnl >= 0 ? "▲" : "▼"} ${Math.abs(pnlPct).toFixed(2)}%</span>
  `;
  pnlEl.classList.toggle("up", pnl >= 0);
  pnlEl.classList.toggle("down", pnl < 0);

  // Sparkline
  const sparkData = Array.isArray(state.pnlSpark) && state.pnlSpark.length > 1
    ? state.pnlSpark
    : [totalValue, totalValue];
  drawSparkline("pnlSpark", sparkData, pnl >= 0);

  // Positions
  const list = document.getElementById("positionsList");
  if (positions.length === 0) {
    list.innerHTML = `<div class="empty-mini">No open positions</div>`;
  } else {
    list.innerHTML = positions.map((p) => {
      const pPnl = (p.value || 0) - (p.size || 0);
      const pPct = p.size > 0 ? (pPnl / p.size) * 100 : 0;
      return `
        <div class="position" data-url="${escHtml(p.url || "https://polymarket.com")}">
          <span class="pos-side ${p.side === "no" ? "no" : "yes"}">${(p.side || "yes").toUpperCase()}</span>
          <span class="pos-q">${escHtml(p.q || "")}</span>
          <span class="pos-right">
            <span class="pos-value mono">$${(p.value || 0).toFixed(2)}</span>
            <span class="pos-pnl mono ${pPnl >= 0 ? "up" : "down"}">${pPnl >= 0 ? "+" : "−"}${Math.abs(pPct).toFixed(1)}%</span>
          </span>
        </div>
      `;
    }).join("");
    list.querySelectorAll(".position").forEach((el) => {
      el.addEventListener("click", () => chrome.tabs.create({ url: el.dataset.url }));
    });
  }
}

function drawSparkline(id, data, up) {
  const svg = document.getElementById(id);
  if (!svg) return;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const w = 100;
  const h = 34;
  const step = data.length > 1 ? w / (data.length - 1) : 0;
  const pts = data.map((v, i) => `${(i * step).toFixed(2)},${(h - ((v - min) / range) * h).toFixed(2)}`).join(" ");
  const color = up ? "#22c55e" : "#ef4444";
  const areaPts = `0,${h} ${pts} ${w},${h}`;
  svg.innerHTML = `
    <defs>
      <linearGradient id="sp-${id}" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.35"/>
        <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <polygon points="${areaPts}" fill="url(#sp-${id})"/>
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
  `;
}

// ---- Wallet tab ----

function initWallet() {
  const pk = document.getElementById("pkInput");
  const pw = document.getElementById("pwInput");
  const btn = document.getElementById("btnImportWallet");
  if (!pk || !pw || !btn) return;

  function update() {
    btn.disabled = pk.value.trim().length < 10 || pw.value.length < 6;
  }
  pk.addEventListener("input", update);
  pw.addEventListener("input", update);
  update();

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const prevLabel = btn.textContent;
    btn.textContent = "Encrypting…";
    try {
      const res = await chrome.runtime.sendMessage({
        type: "WALLET_IMPORT",
        pkHex: pk.value.trim(),
        password: pw.value,
      });
      if (!res || !res.ok) {
        btn.textContent = res?.error || "Import failed";
        setTimeout(() => { btn.textContent = prevLabel; btn.disabled = false; }, 1800);
        return;
      }
      // Clear sensitive inputs immediately
      pk.value = "";
      pw.value = "";
      // Refresh state from storage (background wrote walletEncrypted + walletAddr)
      await loadState();
      // Background now auto-unlocks on import — pick that up before painting.
      await refreshLockState();
      renderWalletView();
      // Kick off balance + positions fetch
      refreshWalletData();
      startWalletPoll();
    } catch (e) {
      btn.textContent = "Error — try again";
      setTimeout(() => { btn.textContent = prevLabel; btn.disabled = false; }, 1800);
    }
  });

  // Unlock flow — shown when wallet is encrypted but session has no plaintext key.
  const pwUnlock = document.getElementById("pwUnlock");
  const btnUnlock = document.getElementById("btnUnlockWallet");
  const unlockErr = document.getElementById("unlockError");
  if (pwUnlock && btnUnlock) {
    pwUnlock.addEventListener("input", () => {
      btnUnlock.disabled = pwUnlock.value.length < 6;
      if (unlockErr) unlockErr.textContent = "";
    });
    pwUnlock.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !btnUnlock.disabled) btnUnlock.click();
    });
    btnUnlock.addEventListener("click", async () => {
      btnUnlock.disabled = true;
      const prev = btnUnlock.textContent;
      btnUnlock.textContent = "Unlocking…";
      try {
        const res = await chrome.runtime.sendMessage({
          type: "WALLET_UNLOCK",
          password: pwUnlock.value,
        });
        if (!res?.ok) {
          if (unlockErr) unlockErr.textContent = res?.error === "Invalid password"
            ? "Wrong password"
            : (res?.error || "Unlock failed");
          btnUnlock.textContent = prev;
          btnUnlock.disabled = false;
          return;
        }
        pwUnlock.value = "";
        if (unlockErr) unlockErr.textContent = "";
        _walletUnlocked = true;
        await loadState();
        renderWalletView();
        refreshWalletData();
        startWalletPoll();
        btnUnlock.textContent = prev;
      } catch (e) {
        if (unlockErr) unlockErr.textContent = "Unlock failed";
        btnUnlock.textContent = prev;
        btnUnlock.disabled = false;
      }
    });
  }

  // Initial paint waits for the lock-state probe so we don't flash the
  // unlocked slab for a locked session.
  refreshLockState().then(renderWalletView);

  document.getElementById("btnLockWallet")?.addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "WALLET_LOCK" }).catch(() => {});
    _walletUnlocked = false;
    renderWalletView();
  });

  document.getElementById("btnRemoveWallet")?.addEventListener("click", async () => {
    if (!confirm("Remove wallet? You'll need to re-import the private key.")) return;
    await chrome.runtime.sendMessage({ type: "WALLET_REMOVE" }).catch(() => {});
    _walletUnlocked = false;
    await loadState();
    renderWalletView();
    renderPortfolio();
  });

  // Prefs — saved to state
  bindSelect("prefDefaultAmount", "quickTradeDefaultAmount", Number);
  bindSelect("prefMaxPerClick", "quickTradeMaxPerClick", Number);
  bindSelect("prefDailyMax", "quickTradeDailyMax", Number);
  bindSelect("prefSlippage", "quickTradeSlippage", (v) => parseFloat(v) / 100);
  bindSelect("prefAutoLock", "walletAutoLockMin", (v) => parseInt(v));

  // Initial refresh if wallet is imported
  if (state.walletEncrypted) {
    refreshWalletData();
    startWalletPoll();
  }
}

async function refreshWalletData() {
  // Fetch balances + positions in parallel (silent — errors show as $0 / empty)
  try {
    const status = await chrome.runtime.sendMessage({ type: "WALLET_STATUS" }).catch(() => null);
    if (!status?.hasWallet) return;
    _walletUnlocked = !!status.unlocked;
    await Promise.all([
      chrome.runtime.sendMessage({ type: "FETCH_BALANCES" }).catch(() => null),
      chrome.runtime.sendMessage({ type: "FETCH_POSITIONS" }).catch(() => null),
    ]);
    // Re-read state after background writes to storage
    await loadState();
    renderWalletView();
    renderPortfolio();
  } catch (e) {
    if (state?.debugEnabled) console.warn("[OddsLens] refreshWalletData", e);
  }
}

// Poll every 30s while popup is open — background writes, popup re-reads
let walletPollTimer = null;
function startWalletPoll() {
  if (walletPollTimer) return;
  walletPollTimer = setInterval(() => {
    if (document.hidden) return;
    if (state.walletEncrypted) refreshWalletData();
  }, 30_000);
}
function stopWalletPoll() {
  if (walletPollTimer) clearInterval(walletPollTimer);
  walletPollTimer = null;
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopWalletPoll();
  else if (state?.walletEncrypted) startWalletPoll();
});
window.addEventListener("beforeunload", stopWalletPoll);


// Wallet view has three states: import / locked / unlocked. Lock state is in
// background memory (`walletSession.unlocked`), so we re-query on every render.
let _walletUnlocked = false;

function renderWalletView() {
  const imp = document.getElementById("walletImport");
  const locked = document.getElementById("walletLocked");
  const conn = document.getElementById("walletConnected");
  if (!imp || !conn || !locked) return;
  const has = !!state.walletEncrypted;
  const unlocked = _walletUnlocked;
  imp.hidden = has;
  locked.hidden = !(has && !unlocked);
  conn.hidden = !(has && unlocked);
  if (has) {
    const addr = state.walletAddr || "0x----…----";
    document.getElementById("walletAddrLocked").textContent = addr;
    document.getElementById("walletAddr").textContent = addr;
    document.getElementById("balUsdc").textContent = `$${(state.balUsdc || 0).toFixed(2)}`;
    // MATIC is the native token, not USD. Show 3 decimals — ~$0.001 step.
    document.getElementById("balMatic").textContent = `${(state.balMatic || 0).toFixed(3)} MATIC`;
  }
}

async function refreshLockState() {
  try {
    const status = await chrome.runtime.sendMessage({ type: "WALLET_STATUS" }).catch(() => null);
    _walletUnlocked = !!status?.unlocked;
  } catch { _walletUnlocked = false; }
}

function bindSelect(elId, stateKey, transform = (v) => v) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (state[stateKey] != null) {
    // Match closest option
    const want = String(state[stateKey]);
    for (const opt of el.options) {
      if (String(opt.value || opt.textContent).includes(want)) {
        el.value = opt.value || opt.textContent;
        break;
      }
    }
  }
  el.addEventListener("change", () => {
    const raw = el.value || el.options[el.selectedIndex]?.textContent || "";
    saveState({ [stateKey]: transform(raw) });
  });
}

// ---- Settings: sources, sensitivity, sites, perf preset ----

function initSettings() {
  // Scan mode selector
  const btns = document.querySelectorAll(".mode-btn");
  btns.forEach((btn) => {
    if (btn.dataset.mode === state.scanMode) btn.classList.add("active");
    else btn.classList.remove("active");
    btn.addEventListener("click", () => {
      btns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      saveState({ scanMode: btn.dataset.mode });
    });
  });

  // Sensitivity slider
  const slider = document.getElementById("sensitivity");
  if (slider) {
    slider.value = state.sensitivity;
    slider.addEventListener("input", () => saveState({ sensitivity: parseInt(slider.value) }));
  }

  // Sites
  const container = document.getElementById("siteToggles");
  if (container) {
    container.innerHTML = SITES.map((s) => `
      <div class="site-row">
        <span class="site-name">${escHtml(s.name)}</span>
        <label class="toggle">
          <input type="checkbox" data-site="${escHtml(s.id)}" ${state.sites?.[s.id] !== false ? "checked" : ""} />
          <span class="toggle-track"></span>
        </label>
      </div>
    `).join("");
    container.querySelectorAll("input[data-site]").forEach((input) => {
      input.addEventListener("change", () => {
        const sites = { ...(state.sites || {}), [input.dataset.site]: input.checked };
        saveState({ sites });
      });
    });
  }

  // Performance preset
  const perf = document.getElementById("perfPreset");
  if (perf) {
    // Infer current preset from scanIntervalMs
    const currentPreset = state.perfPreset
      || (state.scanIntervalMs >= 5000 ? "battery" : state.scanIntervalMs <= 1500 ? "aggressive" : "balanced");
    perf.value = currentPreset;
    perf.addEventListener("change", () => {
      const p = PERF_PRESETS[perf.value] || PERF_PRESETS.balanced;
      saveState({ perfPreset: perf.value, ...p });
    });
  }
}

// ---- Sources (verified + custom) ----

function initSources() {
  renderVerifiedSources();
  renderCustomSources();
  const input = document.getElementById("customHandle");
  const addBtn = document.getElementById("addSourceBtn");
  if (!input || !addBtn) return;
  const add = () => {
    let handle = input.value.trim().replace(/^@/, "");
    if (!handle) return;
    if (!state.customAccounts.includes(handle) && !state.verifiedAccounts.includes(handle)) {
      state.customAccounts.push(handle);
      saveState({ customAccounts: state.customAccounts });
      renderCustomSources();
    }
    input.value = "";
  };
  addBtn.addEventListener("click", add);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
}

// Real X.com avatars via unavatar.io (redirects to Twitter CDN).
// Broken requests fall back to a gradient + 1-letter monogram.
function avatarMarkup(handle) {
  const safe = encodeURIComponent(String(handle || "").replace(/^@/, ""));
  const initial = escHtml(String(handle || "?").replace(/^@/, "").charAt(0).toUpperCase());
  return `
    <div class="source-ava" data-initial="${initial}">
      <img src="https://unavatar.io/x/${safe}?fallback=false" alt="" loading="lazy" referrerpolicy="no-referrer" />
    </div>
  `;
}

function bindAvatarFallback(root) {
  root.querySelectorAll(".source-ava img").forEach((img) => {
    img.addEventListener("error", () => {
      const host = img.parentElement;
      img.remove();
      if (host && host.dataset.initial) host.textContent = host.dataset.initial;
    });
  });
}

function renderVerifiedSources() {
  const list = document.getElementById("sourceList");
  if (!list) return;
  list.innerHTML = state.verifiedAccounts.map((a) => `
    <div class="source-row">
      <div class="source-left">
        ${avatarMarkup(a)}
        <span class="source-name">@${escHtml(a)}</span>
        <span class="source-verified">✓</span>
      </div>
    </div>
  `).join("");
  bindAvatarFallback(list);
}

function renderCustomSources() {
  const list = document.getElementById("customSourceList");
  if (!list) return;
  if (!state.customAccounts.length) {
    list.innerHTML = `<div class="empty-mini">No custom accounts</div>`;
    return;
  }
  list.innerHTML = state.customAccounts.map((a, i) => `
    <div class="source-row">
      <div class="source-left">
        ${avatarMarkup(a)}
        <span class="source-name">@${escHtml(a)}</span>
      </div>
      <button class="source-remove" data-idx="${i}" aria-label="Remove">×</button>
    </div>
  `).join("");
  bindAvatarFallback(list);
  list.querySelectorAll(".source-remove").forEach((el) => {
    el.addEventListener("click", () => {
      state.customAccounts.splice(parseInt(el.dataset.idx), 1);
      saveState({ customAccounts: state.customAccounts });
      renderCustomSources();
    });
  });
}

// ---- AI accordion ----

function initAI() {
  const toggle = document.getElementById("llmEnabled");
  const apiKey = document.getElementById("llmApiKey");
  const model = document.getElementById("llmModel");
  const baseUrl = document.getElementById("llmBaseUrl");
  const customField = document.getElementById("customModelField");
  const customModel = document.getElementById("llmCustomModel");
  const testBtn = document.getElementById("testLLM");
  const testResult = document.getElementById("llmTestResult");
  if (!toggle || !apiKey || !model || !baseUrl) return;

  toggle.checked = !!state.llmEnabled;
  apiKey.value = state.llmApiKey || "";
  baseUrl.value = state.llmBaseUrl || "";
  if (state.llmModel && !["gpt-5-mini", "gpt-5-nano", "gpt-4o-mini", "gpt-4o"].includes(state.llmModel)) {
    model.value = "custom";
    customField.style.display = "block";
    customModel.value = state.llmModel;
  } else {
    model.value = state.llmModel || "gpt-5-mini";
  }

  toggle.addEventListener("change", async () => {
    if (toggle.checked) {
      const ok = await chrome.permissions.request({ origins: ["https://api.openai.com/*"] });
      if (!ok) { toggle.checked = false; return; }
    } else if (!state.embeddingsEnabled) {
      await chrome.permissions.remove({ origins: ["https://api.openai.com/*"] });
    }
    saveState({ llmEnabled: toggle.checked });
  });

  apiKey.addEventListener("blur", () => saveState({ llmApiKey: apiKey.value.trim() }));
  baseUrl.addEventListener("blur", () => saveState({ llmBaseUrl: baseUrl.value.trim() }));

  model.addEventListener("change", () => {
    if (model.value === "custom") {
      customField.style.display = "block";
      if (customModel.value) saveState({ llmModel: customModel.value });
    } else {
      customField.style.display = "none";
      saveState({ llmModel: model.value });
    }
  });
  customModel.addEventListener("blur", () => {
    if (customModel.value.trim()) saveState({ llmModel: customModel.value.trim() });
  });

  testBtn.addEventListener("click", async () => {
    saveState({
      llmApiKey: apiKey.value.trim(),
      llmBaseUrl: baseUrl.value.trim(),
      llmModel: model.value === "custom" ? customModel.value.trim() : model.value,
    });
    testResult.className = "test-result";
    testResult.textContent = "Testing…";
    try {
      const res = await chrome.runtime.sendMessage({ type: "TEST_LLM" });
      if (res?.ok) {
        testResult.className = "test-result ok";
        const cat = res.result?.category || "unknown";
        const conf = Number.isFinite(res.result?.confidence) ? Math.round(res.result.confidence * 100) : 0;
        testResult.textContent = `Connected · ${cat} · ${conf}% confidence`;
      } else {
        testResult.className = "test-result err";
        testResult.textContent = "Failed — check key and base URL";
      }
    } catch {
      testResult.className = "test-result err";
      testResult.textContent = "Connection error";
    }
  });
}

// ---- Embeddings accordion ----

function initEmbeddings() {
  const toggle = document.getElementById("embeddingsEnabled");
  const provider = document.getElementById("embeddingProvider");
  const stats = document.getElementById("embeddingStats");
  if (!toggle || !provider) return;

  toggle.checked = state.embeddingsEnabled !== false;
  provider.value = state.embeddingProvider === "openai" ? "openai" : "local";

  async function ensureOpenAI() {
    const has = await chrome.permissions.contains({ origins: ["https://api.openai.com/*"] });
    if (has) return true;
    return chrome.permissions.request({ origins: ["https://api.openai.com/*"] });
  }
  async function maybeRevoke() {
    const llm = !!state.llmEnabled;
    const emb = toggle.checked && provider.value === "openai";
    if (llm || emb) return;
    await chrome.permissions.remove({ origins: ["https://api.openai.com/*"] });
  }

  toggle.addEventListener("change", async () => {
    if (toggle.checked && provider.value === "openai") {
      const ok = await ensureOpenAI();
      if (!ok) { toggle.checked = false; return; }
    } else {
      await maybeRevoke();
    }
    saveState({ embeddingsEnabled: toggle.checked });
  });

  provider.addEventListener("change", async () => {
    if (toggle.checked && provider.value === "openai") {
      const ok = await ensureOpenAI();
      if (!ok) { provider.value = "local"; return; }
    } else {
      await maybeRevoke();
    }
    saveState({ embeddingProvider: provider.value });
  });

  chrome.runtime.sendMessage({ type: "EMBEDDING_STATUS" })
    .then((status) => {
      if (status && stats) stats.textContent = `Embedded: ${status.marketCount}/${status.poolSize} markets`;
    })
    .catch(() => {});
}

// ---- Developer accordion ----

function initDev() {
  const debug = document.getElementById("debugEnabled");
  if (debug) {
    debug.checked = !!state.debugEnabled;
    debug.addEventListener("change", () => saveState({ debugEnabled: debug.checked }));
  }

  const clearBtn = document.getElementById("clearCache");
  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      try {
        await chrome.runtime.sendMessage({ type: "CLEAR_CACHE" });
        clearBtn.textContent = "Cache cleared ✓";
        setTimeout(() => { clearBtn.textContent = "Clear market cache"; }, 2000);
      } catch (e) { if (state?.debugEnabled) console.warn(e); }
    });
  }

  const refreshBtn = document.getElementById("refreshHealth");
  if (refreshBtn) refreshBtn.addEventListener("click", refreshHealth);
  refreshHealth();

  const evalMode = document.getElementById("evalMode");
  if (evalMode) {
    evalMode.checked = !!state.evalMode;
    evalMode.addEventListener("change", () => {
      saveState({ evalMode: evalMode.checked });
      refreshEval();
    });
  }
  document.getElementById("evalRefresh")?.addEventListener("click", refreshEval);
  document.getElementById("evalClear")?.addEventListener("click", async () => {
    await chrome.storage.local.set({ evalLog: [] });
    refreshEval();
  });
  document.getElementById("evalExport")?.addEventListener("click", exportEval);
  refreshEval();
}

async function refreshHealth() {
  const out = document.getElementById("healthOutput");
  if (!out) return;
  out.textContent = "Loading…";
  try {
    const health = await chrome.runtime.sendMessage({ type: "API_HEALTH" });
    out.textContent = JSON.stringify({
      gamma: health?.gamma,
      clob: health?.clob,
      llm: health?.llm,
      effective: health?.settings,
    }, null, 2);
  } catch {
    out.textContent = "Diagnostics unavailable";
  }
}

async function refreshEval() {
  const summary = document.getElementById("evalSummary");
  const misses = document.getElementById("evalMisses");
  if (!summary || !misses) return;
  try {
    const { evalLog } = await chrome.storage.local.get(["evalLog"]);
    const log = Array.isArray(evalLog) ? evalLog : [];
    if (!state.evalMode && !log.length) {
      summary.textContent = "Eval off. Enable + scroll x.com/polymarket to record.";
      misses.textContent = "";
      return;
    }
    if (!log.length) {
      summary.textContent = "Eval on. Scroll to record.";
      misses.textContent = "";
      return;
    }
    const n = log.length;
    const hit1 = log.filter((r) => r.rank === 1).length;
    const hit3 = log.filter((r) => r.rank > 0 && r.rank <= 3).length;
    const hit10 = log.filter((r) => r.rank > 0 && r.rank <= 10).length;
    const miss = log.filter((r) => r.rank < 0).length;
    const mrr = log.reduce((acc, r) => acc + (r.rank > 0 ? 1 / r.rank : 0), 0) / n;
    summary.textContent = [
      `Samples: ${n}`,
      `Hit@1:  ${((hit1 / n) * 100).toFixed(1)}%`,
      `Hit@3:  ${((hit3 / n) * 100).toFixed(1)}%`,
      `Hit@10: ${((hit10 / n) * 100).toFixed(1)}%`,
      `Misses: ${miss}`,
      `MRR:    ${mrr.toFixed(3)}`,
    ].join("\n");
    const interesting = log.filter((r) => r.rank < 0 || r.rank > 3).slice(-20).reverse();
    misses.textContent = interesting.length
      ? interesting.map((r) => {
          const top = r.topMatches?.[0]?.slug || "(none)";
          return `[${r.rank < 0 ? "MISS" : "rank " + r.rank}] ${r.expectedSlug}\n  top=${top}\n  "${(r.text || "").slice(0, 120)}"`;
        }).join("\n\n")
      : "All top-3 hits.";
  } catch (e) {
    summary.textContent = "Error loading eval log";
  }
}

async function exportEval() {
  try {
    const { evalLog } = await chrome.storage.local.get(["evalLog"]);
    const json = JSON.stringify(Array.isArray(evalLog) ? evalLog : [], null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `oddslens-eval-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    console.warn("[OddsLens] eval export failed", e);
  }
}
