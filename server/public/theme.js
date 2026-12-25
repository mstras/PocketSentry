// Runs before the page is drawn, so the right theme shows from the first frame.
const theme = (() => {
  const KEY = 'pocketsentry_theme';
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  let choice = 'system';
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') choice = saved;
  } catch { /* storage is blocked, so follow the system */ }

  function apply() {
    const dark = choice === 'dark' || (choice === 'system' && systemDark.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#0f1513' : '#f3f5f4';
  }

  systemDark.addEventListener('change', apply);
  apply();
  return {
    get choice() { return choice; },
    set(next) {
      choice = next;
      try { localStorage.setItem(KEY, next); } catch { /* applies to this visit only */ }
      apply();
    },
  };
})();
