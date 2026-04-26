// onboarding.js — Extracted from inline script for MV3 CSP compliance
document.addEventListener('DOMContentLoaded', function() {
  // Dynamic version (ONBD-02)
  var manifest = chrome.runtime.getManifest();
  var versionEl = document.querySelector('.logo-version');
  if (versionEl) versionEl.textContent = 'v' + manifest.version;

  // Pre-fill existing API key if user revisits (defensive)
  (async function() {
    try {
      var stored = await chrome.storage.local.get(['llmApiKey']);
      if (stored.llmApiKey) {
        document.getElementById('api-key-input').value = stored.llmApiKey;
      }
    } catch (e) { /* silent fail */ }
  })();

  // API key save handler (ONBD-03)
  document.getElementById('api-key-save').addEventListener('click', async function() {
    var input = document.getElementById('api-key-input');
    var feedback = document.getElementById('api-key-feedback');
    var key = input.value.trim();

    if (!key) {
      feedback.textContent = '';
      feedback.className = 'feedback';
      return;
    }

    if (!key.startsWith('sk-') || key.length < 20) {
      feedback.textContent = 'Invalid key format. OpenAI keys start with sk-';
      feedback.className = 'feedback error';
      return;
    }

    try {
      await chrome.storage.local.set({ llmApiKey: key });
      feedback.textContent = 'API key saved successfully.';
      feedback.className = 'feedback success';
    } catch (e) {
      feedback.textContent = 'Could not save key. Please try again.';
      feedback.className = 'feedback error';
    }
  });
});
