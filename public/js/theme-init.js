// Runs in <head> before paint so a pinned light/dark theme never flashes. Shares the key with vinc-global.com.
(function () {
  try {
    var t = localStorage.getItem('vg:theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: follow the system */ }
})();
