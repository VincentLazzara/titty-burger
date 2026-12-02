'use strict';
async function show() {
  const all = await browser.storage.local.get(null);
  const recs = Object.entries(all)
    .filter(([k]) => k.startsWith('menu:'))
    .map(([, v]) => v)
    .sort((a, b) => b.clickedAt - a.clickedAt);
  document.getElementById('out').textContent = JSON.stringify(recs, null, 1);
}
document.getElementById('refresh').addEventListener('click', show);
document.getElementById('clear').addEventListener('click', () => browser.storage.local.clear().then(show));
show();
