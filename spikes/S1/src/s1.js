const result = document.getElementById('result');
const logEl = document.getElementById('log');

async function send(cmd) {
  result.textContent = `${cmd} ...`;
  try {
    const answer = await browser.runtime.sendMessage({ cmd });
    result.textContent = JSON.stringify(answer, null, 2);
  } catch (e) {
    result.textContent = `${cmd} failed: ${e}`;
  }
  await renderLog();
}

async function renderLog() {
  const { 's1.log': log = [] } = await browser.storage.local.get('s1.log');
  logEl.textContent = log.map((e) => `${e.t}  ${e.event}  ${JSON.stringify(e.data ?? {})}`).join('\n') || '-';
  logEl.scrollTop = logEl.scrollHeight;
}

for (const cmd of ['info', 'signin', 'session', 'refresh', 'signout']) {
  document.getElementById(cmd).addEventListener('click', () => send(cmd));
}
document.getElementById('clear').addEventListener('click', async () => {
  await browser.storage.local.set({ 's1.log': [] });
  await renderLog();
});
browser.storage.onChanged.addListener((changes) => {
  if (changes['s1.log']) renderLog();
});
renderLog();
