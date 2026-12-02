const origins = ['https://hibid.com/*', 'https://www.liveauctioneers.com/*', 'https://www.proxibid.com/*'];
const out = document.getElementById('out');

browser.storage.local.get('last').then(({ last }) => { if (last) out.textContent = JSON.stringify(last, null, 1); });

document.getElementById('run').addEventListener('click', async () => {
  // MV3 host permissions can be withheld; request them from this click.
  const granted = await browser.permissions.request({ origins });
  if (!granted) { out.textContent = 'Host access denied. Click again and allow it.'; return; }
  out.textContent = 'Running…';
  const res = await browser.runtime.sendMessage('run');
  out.textContent = JSON.stringify(res, null, 1);
});
