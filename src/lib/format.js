// format.js — Formatting utilities
// Reconciled: lib/ escHtml (string replace chain) + popup.js timeLeft improvements

export function parseOutcomePrices(raw) {
  try {
    const p = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (Array.isArray(p)) return { yes: parseFloat(p[0]) || 0, no: parseFloat(p[1]) || 0 };
    if (p && typeof p === "object") return { yes: parseFloat(p.yes) || 0, no: parseFloat(p.no) || 0 };
  } catch {}
  return { yes: 0, no: 0 };
}

export function fmtVol(v) {
  const n = parseFloat(v) || 0;
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + n.toFixed(0);
}

export function pct(v) {
  return (v * 100).toFixed(1);
}

export function timeLeft(endDate) {
  if (!endDate) return "";
  const diff = new Date(endDate) - Date.now();
  if (diff <= 0) return "Ended";
  const d = Math.floor(diff / 86400000);
  if (d > 30) return Math.floor(d / 30) + "mo left";
  if (d > 0) return d + "d left";
  const h = Math.floor(diff / 3600000);
  if (h > 0) return h + "h left";
  return "<1h left";
}

export function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
