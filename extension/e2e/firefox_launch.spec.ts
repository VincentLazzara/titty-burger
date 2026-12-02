import { expect, test } from 'vitest';
import { launchFirefox } from './firefox';

const MIN_FIREFOX = 140;

test('Firefox launches over WebDriver BiDi and meets the version floor', async () => {
  const firefox = await launchFirefox();
  const { browser } = firefox;
  try {
    const major = Number((await browser.version()).match(/(\d+)\./)?.[1]);
    expect(major).toBeGreaterThanOrEqual(MIN_FIREFOX);

    const page = await browser.newPage();
    await page.goto('data:text/html,<title>saver</title>');
    expect(await page.title()).toBe('saver');
  } finally {
    await firefox.close();
  }
});
