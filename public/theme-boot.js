// Runs before first paint so the saved theme/language never flashes.
// Kept as an external file (not inline) so a strict CSP can stay enabled.
(function () {
  try {
    var theme = localStorage.getItem('stock-dashboard:theme');
    if (theme !== 'light' && theme !== 'dark') {
      theme = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.dataset.theme = theme;

    var language = localStorage.getItem('stock-dashboard:language');
    if (language !== 'en' && language !== 'ar') language = 'en';
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  } catch (_) {
    // Private browsing can block storage; the app defaults are still applied.
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.lang = 'en';
    document.documentElement.dir = 'ltr';
  }
})();
