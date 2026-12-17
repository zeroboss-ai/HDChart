// Test helper: makes this Node process believe it is FAKE_NOW_OFFSET_MS later/earlier than it is, so a browser test can run "during
// market hours" at any real time. Loaded with NODE_OPTIONS=--require. Never used outside tests.
const off = Number(process.env.FAKE_NOW_OFFSET_MS || 0);
if (off) {
  const R = Date;
  const now = () => R.now() + off;
  class D extends R {
    constructor(...a) {
      if (a.length === 0) super(now());
      else super(...a);
    }
    static now() {
      return now();
    }
  }
  globalThis.Date = D;
}
