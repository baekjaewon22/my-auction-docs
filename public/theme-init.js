(function () {
  try {
    var saved = localStorage.getItem('theme');
    var isNative = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
    var path = location.pathname.replace(/\/+$/, '') || '/';
    var forceLight = path === '/login' || (isNative && path === '/');
    var theme = 'light';
    if (!forceLight) {
      if (saved === 'dark' || saved === 'light') theme = saved;
      else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) theme = 'dark';
    }
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0f172a' : '#174ea6');
  } catch (_error) {
    document.documentElement.dataset.theme = 'light';
  }
})();
