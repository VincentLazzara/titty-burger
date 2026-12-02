// vitest:cutout_battery (WP-10.18, phase-6 verification): the queue pauses while the battery is
// low and not charging (navigator.getBattery). Plugging in, or the level rising past the mark,
// looks for work at once instead of waiting for the next sweep, visibility change or row change.
import { describe, expect, it } from 'vitest';
import { batteryWatch } from './cutouts';

class FakeBattery extends EventTarget {
  constructor(
    public level: number,
    public charging: boolean,
  ) {
    super();
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the battery watch', () => {
  it('says low while low and not charging, and calls back when that ends', async () => {
    const battery = new FakeBattery(0.1, false);
    let calls = 0;
    const low = batteryWatch({ getBattery: async () => battery }, () => calls++);
    await settle();
    expect(low()).toBe(true);
    expect(calls).toBe(0);

    battery.charging = true;
    battery.dispatchEvent(new Event('chargingchange'));
    expect(low()).toBe(false);
    expect(calls).toBe(1);

    // Unplugged again while low: paused, no call (nothing to look for).
    battery.charging = false;
    battery.dispatchEvent(new Event('chargingchange'));
    expect(low()).toBe(true);
    expect(calls).toBe(1);

    battery.level = 0.5;
    battery.dispatchEvent(new Event('levelchange'));
    expect(low()).toBe(false);
    expect(calls).toBe(2);

    // A change that keeps it not low calls nothing.
    battery.level = 0.6;
    battery.dispatchEvent(new Event('levelchange'));
    expect(calls).toBe(2);
  });

  it('is never low where the browser does not tell', async () => {
    const low = batteryWatch({}, () => undefined);
    await settle();
    expect(low()).toBe(false);
    const refused = batteryWatch(
      { getBattery: () => Promise.reject(new Error('no')) },
      () => undefined,
    );
    await settle();
    expect(refused()).toBe(false);
  });
});
