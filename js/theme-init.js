/* Apply saved or OS theme before first paint to prevent light/dark flash. */
(() => {
  'use strict';
  let theme = 'light';
  try {
    if (matchMedia('(prefers-color-scheme: dark)').matches) theme = 'dark';
  } catch {}
  try {
    const raw = localStorage.getItem('hoyo_preferences_v1');
    if (raw && raw.length <= 500000) {
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object' && saved.saveEnabled !== false && (saved.theme === 'dark' || saved.theme === 'light')) {
        theme = saved.theme;
      }
    }
  } catch {}
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0d0f14' : '#f2f1ec');
})();
