const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  encodeLighting,
  decodeLighting,
} = require("../desktop/src/lighting-wire.cjs");
const {
  preferences,
  validatePreferences,
} = require("../desktop/src/ui-model.js");
const { Device } = require("../desktop/src/device.cjs");
test("lighting preferences migrate and every effect round-trips without changing shared color", () => {
  const old = preferences();
  delete old.lightIdleMode;
  delete old.lightingConfigured;
  delete old.lightBrightnessScale;
  old.lightBrightness = 8;
  const migrated = validatePreferences(old);
  assert.equal(migrated.lightIdleMode, "sleep");
  assert.equal(migrated.lightBrightness, 40);
  assert.equal(migrated.lightBrightnessScale, 100);
  // Explicit 0..100 scale values <= 20 are NOT multiplied again.
  assert.equal(
    validatePreferences({ ...preferences(), lightBrightness: 8 }).lightBrightness,
    8,
  );
  for (const mode of ["sleep", "solid", "breathe", "gradient"]) {
    const p = { ...preferences(), lightIdleMode: mode, lightColor: "#abcdef" };
    const encoded = encodeLighting(p);
    const decoded = decodeLighting(
      Buffer.concat([encoded, Buffer.from([3, 1])]),
    );
    assert.equal(decoded.lightColor, p.lightColor);
    assert.equal(decoded.lightIdleMode, mode);
    assert.equal(decoded.dirty, true);
    assert.equal(decoded.state, 3);
  }
  for (const b of [0, 50, 100]) {
    const encoded = encodeLighting({ ...preferences(), lightBrightness: b });
    const decoded = decodeLighting(
      Buffer.concat([encoded, Buffer.from([1, 0])]),
    );
    assert.equal(decoded.lightBrightness, b);
  }
  assert.throws(() =>
    encodeLighting({ ...preferences(), lightBrightness: 101 }),
  );
  assert.throws(() =>
    encodeLighting({ ...preferences(), lightBrightness: -1 }),
  );
  assert.throws(() => decodeLighting(Buffer.alloc(10)));
});
test("lighting apply/save uses its own command and leaves unsaved touch settings unsaved", async () => {
  const device = new Device();
  try {
    await device.connect("SIMULATOR");
    const before = await device.action("read");
    const edited = structuredClone(before);
    edited.threshold[0] = 1234;
    await device.action("apply", edited);
    const result = await device.action("lighting-apply", {
      ...preferences(),
      lightIdleMode: "breathe",
      lightColor: "#ff0102",
    });
    assert.equal(result.saved, true);
    assert.equal(result.lightIdleMode, "breathe");
    assert.equal(result.lightColor, "#ff0102");
    assert.equal(device.transport.saved.threshold[0], before.threshold[0]);
    assert.equal(device.transport.dirty, true);
    assert.equal((await device.action("read")).threshold[0], 1234);
  } finally {
    await device.disconnect();
  }
});
test("old firmware explicitly reports that lighting policy needs an upgrade", async () => {
  const device = new Device();
  device.info = {};
  assert.deepEqual(await device.action("lighting-read"), { supported: false });
  assert.deepEqual(await device.action("lighting-apply", preferences()), {
    supported: false,
  });
});
test("busy games defer only the flash save, and an identical retry still persists the policy", async () => {
  const device = new Device();
  try {
    await device.connect("SIMULATOR");
    device.transport.refuseMaintenance = true;
    const p = { ...preferences(), lightIdleMode: "breathe" };
    const pending = await device.action("lighting-apply", p);
    assert.equal(pending.saved, false);
    assert.equal(pending.dirty, true);
    device.transport.refuseMaintenance = false;
    const result = await device.action("lighting-apply", p);
    assert.equal(result.saved, true);
    assert.equal(result.dirty, false);
    assert.deepEqual(device.transport.savedLightPolicy, encodeLighting(p));
  } finally {
    await device.disconnect();
  }
});
test("hardware input delay round-trips, persists separately from touch config, and defers flash save while busy", async () => {
  const device = new Device();
  try {
    await device.connect("SIMULATOR");
    const init = await device.action("delay-read");
    assert.equal(init.supported, true);
    assert.equal(init.buttonDelayMs, 0);
    assert.equal(init.touchDelayMs, 0);
    assert.equal(init.maxDelayMs, 1000);
    device.transport.refuseMaintenance = true;
    const pending = await device.action("delay-apply", {
      buttonDelayMs: 35,
      touchDelayMs: 18,
    });
    assert.equal(pending.saved, false);
    assert.equal(pending.dirty, true);
    assert.equal(pending.buttonDelayMs, 35);
    assert.equal(pending.touchDelayMs, 18);
    device.transport.refuseMaintenance = false;
    const saved = await device.action("delay-apply", {
      buttonDelayMs: 35,
      touchDelayMs: 18,
    });
    assert.equal(saved.saved, true);
    assert.equal(saved.dirty, false);
    assert.deepEqual(device.transport.savedDelay, {
      buttonDelayMs: 35,
      touchDelayMs: 18,
    });
    await assert.rejects(() =>
      device.action("delay-apply", { buttonDelayMs: 1001, touchDelayMs: 0 }),
    );
  } finally {
    await device.disconnect();
  }
});
