// Loaded into each test process by test-later.mjs: this process's clock runs TEST_DAYS_LATER days ahead. A test that puts its
// own Date.now in place keeps it; only the clock underneath is moved.
const RealDate = globalThis.Date, realNow = RealDate.now.bind(RealDate), ahead = Number(process.env.TEST_DAYS_LATER) * 86_400_000;
if (Number.isFinite(ahead)) {
  class Later extends RealDate {
    constructor(...given) {
      if (given.length) super(...given);
      else super(Later.now());
    }
    static now() {
      return realNow() + ahead;
    }
  }
  Object.defineProperty(Later, "name", { value: "Date" });
  Object.defineProperty(Later, Symbol.hasInstance, { value: (x) => x instanceof RealDate });
  globalThis.Date = new Proxy(Later, { apply: () => new Later().toString() }); // Date() without new gives a string
}
