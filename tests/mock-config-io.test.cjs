"use strict";

const assert = require("node:assert/strict");
const { getEventListeners, once } = require("node:events");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const Mock = require("../desktop/src/mock-host.js");
const { FACTORY } = require("../desktop/src/prime-model.js");
const { parseConfigFile, serializeConfigFile } = require("../desktop/src/config-file.cjs");
const { thresholdDisplay } = require("../desktop/src/ui-model.js");

const metadata = { latency: { touch: 2, button: 7 } };
const pathFor = (backend) => (backend === "prime-touch-only" ? "PRIME:1" : "MOCK1");
async function connect(t, backend = "curva") {
  const host = Mock.create({ backend, emit() {} });
  t.after(host.dispose);
  const call = (op, ...args) => host.handle(op, args);
  const state = await call("connect", pathFor(backend));
  return { host, call, base: state.config };
}

test("Curva full INI round-trips the renderer draft, including a disabled zone", async (t) => {
  const { host, call, base } = await connect(t);
  const draft = structuredClone(base);
  draft.threshold.splice(0, 4, 0, 2345, 65534, 65535);
  draft.map.reverse();
  Object.assign(draft, { role: 2, activeHigh: 16383, debounceMs: 20, psocFormat: 1 });
  draft.key[13] = 221;

  const exported = await call("export-config", draft, metadata, "ini");
  assert.equal(exported.ok, true);
  assert.equal(exported.filename, "arcdeck-config.ini");
  assert.equal(host.lastConfigExport, exported);
  assert.match(exported.text, /^\[Curva Settings\]\r\nVersion=1\r\n/);
  assert.match(exported.text, /\[ArcDeck Studio\]\r\nSchema=1\r\nProduct=arcdeck-curva-v1/);
  assert.match(exported.text, /A4=0\r\n/);
  assert.deepEqual(parseConfigFile(exported.text, base).config, draft);
  assert.deepEqual(await call("action", "read"), base);

  const imported = await call("import-config", base, "\uFEFF" + exported.text);
  assert.deepEqual(imported, { config: draft, metadata, format: "ini", note: "已载入配置，应用参数后生效" });
  assert.deepEqual(await call("action", "read"), base);
  assert.deepEqual(await call("action", "apply", imported.config), draft);
  assert.deepEqual(await call("action", "read"), draft);
  await assert.rejects(call("export-config", draft, metadata, "legacy-ini"), /停用分区/);
  assert.equal(host.lastConfigExport, exported);
});

test("Curva legacy INI round-trips display thresholds and takes other fields from the import draft", async (t) => {
  const { call, base } = await connect(t);
  const draft = structuredClone(base);
  draft.threshold.splice(0, 3, 1, 2345, 65534);
  // Deliberately use a reverse identity, independent of the factory wiring.
  draft.map = Array.from({ length: 34 }, (_, i) => 33 - i);
  const exported = await call("export-config", draft, metadata, "legacy-ini");
  assert.equal(exported.filename, "arcdeck-config.ini");
  assert.match(exported.text, /Version=v0\.8b\r\n/);
  assert.match(exported.text, /Channel0=E8\r\n/);
  assert.doesNotMatch(exported.text, /\[RawThresholds\]|\[ArcDeck Studio\]|\[Device\]/);

  const importBase = { ...base, role: 2, activeHigh: 63, debounceMs: 7, psocFormat: 1, key: [...base.key].reverse() };
  const imported = await call("import-config", importBase, async () => exported.text);
  assert.equal(imported.format, "legacy-ini");
  assert.deepEqual(imported.metadata, metadata);
  const { threshold } = imported.config;
  assert.deepEqual(imported.config, { ...importBase, threshold, map: draft.map });
  assert.deepEqual(threshold.map(thresholdDisplay), draft.threshold.map(thresholdDisplay));
  assert.deepEqual(threshold.slice(0, 2), [16, 2329]);
  assert.deepEqual(await call("action", "read"), base);
});

test("Curva imports the shipped v0.8b fixture and exchanges JSON with the desktop codec", async (t) => {
  const { call, base } = await connect(t);
  const fixture = readFileSync(path.join(__dirname, "fixtures/curva-v08b.ini"), "utf8");
  const imported = await call("import-config", base, fixture);
  assert.equal(imported.config.map[0], 32);
  assert.equal(thresholdDisplay(imported.config.threshold[0]), 78);
  assert.deepEqual(await call("action", "read"), base);
  const { text, filename } = await call("export-config", imported.config, metadata, "json");
  assert.equal(filename, "arcdeck-config.json");
  assert.deepEqual(parseConfigFile(text, base).config, imported.config);
  const fromDesktop = serializeConfigFile(base, metadata, "json");
  assert.deepEqual(await call("import-config", imported.config, fromDesktop), {
    config: base, metadata, format: "json", note: "完整配置已载入",
  });
  assert.deepEqual(await call("action", "read"), base);
});

for (const backend of ["prime-combo", "prime-touch-only"]) {
  test(`${backend} imports a PRIME draft and updates RAM only on apply`, async (t) => {
    const { call, base } = await connect(t, backend);
    const { fw, dirty, ...original } = await call("prime-read");
    const draft = structuredClone(original);
    Object.assign(draft.thresholds, { 0: 0, 33: 255 });
    Object.assign(draft.gates, { 0: 60, 33: 0 });
    Object.assign(draft.gains, { 0: 10, 33: 255 });
    const exported = await call("export-config", draft, metadata, "prime-json");
    assert.equal(exported.filename, "arcdeck-config.json");
    assert.deepEqual(JSON.parse(exported.text), { schema: 1, product: "arcdeck-prime-v1", prime: draft });
    assert.deepEqual(await call("prime-read"), { fw, dirty, ...original });
    const imported = await call("import-config", base, exported.text);
    assert.deepEqual(imported, { prime: draft, format: "prime-json", note: "PRIME 预设已载入" });
    assert.deepEqual(await call("prime-read"), { fw, dirty, ...original });
    const zones = [0, 33].map((index) => ({
      index,
      threshold: imported.prime.thresholds[index],
      gate: imported.prime.gates[index],
      gain: imported.prime.gains[index],
    }));
    await call("prime-zone-apply", { zones, save: false });
    assert.deepEqual(await call("prime-read"), { fw, dirty: true, ...draft });
    assert.deepEqual(await call("prime-reload"), { fw, dirty, ...original });
  });
}

test("Prime Keys JSON exchanges only its key settings", async (t) => {
  const { call, base } = await connect(t, "prime-keys-only");
  const draft = { ...base, key: [...base.key].reverse(), role: 2 };
  const { text } = await call("export-config", draft, null, "keys-json");
  assert.deepEqual(JSON.parse(text), {
    schema: 1, product: "arcdeck-prime-keys-v1",
    keys: { key: draft.key, role: 2, activeHigh: base.activeHigh, debounceMs: base.debounceMs },
  });
  assert.deepEqual(await call("import-config", base, text), {
    config: draft, format: "keys-json", note: "按键配置已载入",
  });
  assert.deepEqual(await call("action", "read"), base);
});

test("Prime devices reject Curva INI imports", async (t) => {
  const ini = readFileSync(path.join(__dirname, "fixtures/curva-v08b.ini"), "utf8");
  for (const backend of ["prime-combo", "prime-touch-only", "prime-keys-only"]) {
    const { call, base } = await connect(t, backend);
    await assert.rejects(call("import-config", base, ini), /只支持 ArcDeck JSON 配置/);
  }
});

test("cancelled, invalid and cross-device imports leave the running state intact", async (t) => {
  const { call, base } = await connect(t);
  const { text } = await call("export-config", base, metadata, "ini");
  assert.equal(await call("import-config", base), null);
  assert.equal(await call("import-config", base, null), null);
  assert.equal(await call("import-config", base, async () => null), null);
  const duplicate = text.replace(/Channel0=(\w+)\r\nChannel1=\w+/, "Channel0=$1\r\nChannel1=$1");
  assert.notEqual(duplicate, text);
  await assert.rejects(call("import-config", base, duplicate), /配置无效/);
  await assert.rejects(call("import-config", base, text.replace("A1=2000", "A1=3000")), /原始阈值与显示值不一致/);
  await assert.rejects(call("import-config", base, "é".repeat(16385)), /文件过大/);
  const prime = serializeConfigFile(FACTORY, null, "prime-json", "prime-combo");
  await assert.rejects(call("import-config", base, prime), /版本或型号/);
  assert.deepEqual(await call("action", "read"), base);
});

test("a delayed import cannot return a draft to a new connection", async (t) => {
  const { call, base } = await connect(t);
  const { text } = await call("export-config", { ...base, debounceMs: 15 }, null, "ini");
  let select;
  const pending = call("import-config", base, () => new Promise((resolve) => { select = resolve; }));
  await call("disconnect");
  await call("connect", "MOCK1");
  select(text);
  await assert.rejects(pending, /连接已变化/);
  assert.deepEqual(await call("action", "read"), base);
});

async function browserTransport(t, { hasShowPicker = true, showSaveFilePicker } = {}) {
  const appended = new Set();
  const pickerEvents = new EventTarget();
  const timeouts = new Map();
  const revoked = [];
  let download, blob;
  function opened(picker, method) {
    assert.ok(appended.has(picker));
    pickerEvents.dispatchEvent(Object.assign(new Event("open"), { picker, method }));
  }
  const document = {
    body: { append: (node) => appended.add(node) },
    createElement(tag) {
      const node = Object.assign(new EventTarget(), {
        remove() { appended.delete(this); },
        click() {
          if (tag === "input") opened(this, "click");
          else download = this;
        },
      });
      if (tag === "input" && hasShowPicker)
        node.showPicker = () => opened(node, "showPicker");
      return node;
    },
  };
  const window = Object.assign(new EventTarget(), {
    document, Blob, setInterval, clearInterval,
    setTimeout(callback, delay) {
      const id = Symbol();
      timeouts.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timeouts.delete(id); },
    URL: {
      createObjectURL(value) { blob = value; return "blob:mock-config"; },
      revokeObjectURL(url) { revoked.push(url); },
    },
  });
  if (showSaveFilePicker) window.showSaveFilePicker = showSaveFilePicker;
  const ctx = vm.createContext({ window, structuredClone, TextEncoder, URLSearchParams });
  for (const file of ["topology.js", "ui-model.js", "prime-model.js", "mock-host.js", "transport.js"])
    vm.runInContext(readFileSync(path.join(__dirname, "../desktop/src", file), "utf8"), ctx, { filename: file });
  const api = window.ArcDeckTransport.create({ kind: "mock" });
  t.after(() => api.call("disconnect"));
  const { config: base } = await api.call("connect", "MOCK1");
  return {
    api, base, window, appended, revoked,
    get download() { return download; },
    get blob() { return blob; },
    async openPicker() {
      const ready = once(pickerEvents, "open");
      const result = api.call("import-config", base);
      const [event] = await Promise.race([
        ready,
        result.then(() => { throw Error("Import completed before opening the picker"); }),
      ]);
      return { picker: event.picker, method: event.method, result };
    },
    expireTimeout(delay) {
      assert.equal(timeouts.size, 1);
      const [[id, timer]] = timeouts;
      assert.equal(timer.delay, delay);
      timeouts.delete(id);
      timer.callback();
    },
    assertPickerClosed(picker) {
      assert.equal(appended.size, 0);
      assert.equal(timeouts.size, 0);
      assert.equal(getEventListeners(window, "focus").length, 0);
      assert.equal(getEventListeners(picker, "cancel").length, 0);
      assert.equal(getEventListeners(picker, "change").length, 0);
    },
  };
}

test("browser transport exports a Blob and imports a selected file as a draft", async (t) => {
  const browser = await browserTransport(t);
  const { api, base, window } = browser;
  const draft = { ...base, debounceMs: 13 };
  assert.equal(await api.call("export-config", draft, metadata, "ini"), true);
  const { download, blob } = browser;
  assert.equal(download.download, "arcdeck-config.ini");
  assert.equal(download.href, "blob:mock-config");
  assert.equal(blob.type, "text/plain;charset=utf-8");
  assert.equal(browser.appended.size, 0);
  browser.expireTimeout(0);
  assert.deepEqual(browser.revoked, ["blob:mock-config"]);

  const { picker, method, result } = await browser.openPicker();
  assert.equal(method, "showPicker");
  assert.equal(picker.type, "file");
  assert.equal(picker.accept, ".ini,.json");
  window.dispatchEvent(new Event("focus"));
  picker.files = [blob];
  picker.dispatchEvent(new Event("change"));
  assert.equal((await result).config.debounceMs, 13);
  assert.equal((await api.call("action", "read")).debounceMs, base.debounceMs);
  browser.assertPickerClosed(picker);
});

test("browser export prefers the Save As picker and treats cancel as a no-op", async (t) => {
  const calls = [], written = [];
  let cancel = false;
  const browser = await browserTransport(t, {
    async showSaveFilePicker(options) {
      calls.push(options);
      if (cancel) throw Object.assign(Error("The user aborted a request."), { name: "AbortError" });
      return {
        async createWritable() {
          return {
            async write(data) { written.push(data); },
            async close() { written.push("<closed>"); },
          };
        },
      };
    },
  });
  const { api, base } = browser;
  assert.equal(await api.call("export-config", { ...base, debounceMs: 14 }, metadata, "ini"), true);
  assert.equal(calls[0].suggestedName, "arcdeck-config.ini");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].types[0].accept)), { "text/plain": [".ini"] });
  assert.equal(written.length, 2);
  assert.equal(written[1], "<closed>");
  assert.equal(typeof written[0], "string");
  assert.equal((await api.call("import-config", base, written[0])).config.debounceMs, 14);
  assert.equal(browser.download, undefined, "Save As must not fall back to <a download>");

  assert.equal(await api.call("export-config", base, metadata, "json"), true);
  assert.equal(calls[1].suggestedName, "arcdeck-config.json");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].types[0].accept)), { "application/json": [".json"] });

  cancel = true;
  assert.equal(await api.call("export-config", base, metadata, "ini"), false);
  assert.equal(browser.download, undefined);
  assert.equal(written.length, 4);
});

test("browser picker falls back to click, rejects reentry and handles cancel", async (t) => {
  const browser = await browserTransport(t, { hasShowPicker: false });
  const { picker, method, result } = await browser.openPicker();
  assert.equal(method, "click");
  await assert.rejects(browser.api.call("import-config", browser.base), /已有配置文件选择正在进行/);
  assert.equal(browser.appended.size, 1);
  picker.dispatchEvent(new Event("cancel"));
  assert.equal(await result, null);
  browser.assertPickerClosed(picker);
});

test("browser picker recovers when window focus returns without a cancel event", async (t) => {
  const browser = await browserTransport(t);
  const { picker, result } = await browser.openPicker();
  browser.window.dispatchEvent(new Event("focus"));
  await assert.rejects(browser.api.call("import-config", browser.base), /已有配置文件选择正在进行/);
  browser.expireTimeout(300);
  assert.equal(await result, null);
  browser.assertPickerClosed(picker);

  const retry = await browser.openPicker();
  retry.picker.dispatchEvent(new Event("cancel"));
  assert.equal(await retry.result, null);
  browser.assertPickerClosed(retry.picker);
});

test("browser picker rejects files over 32 KiB before reading them", async (t) => {
  const browser = await browserTransport(t);
  const { picker, result } = await browser.openPicker();
  picker.files = [{ size: 32 * 1024 + 1, text() { assert.fail("Oversized file was read"); } }];
  picker.dispatchEvent(new Event("change"));
  await assert.rejects(result, /配置文件过大/);
  browser.assertPickerClosed(picker);
});

test("disconnecting with the browser picker open cancels the import", async (t) => {
  const browser = await browserTransport(t);
  const { picker, result } = await browser.openPicker();
  browser.window.dispatchEvent(new Event("focus"));
  await browser.api.call("disconnect");
  assert.equal(await result, null);
  browser.assertPickerClosed(picker);
});
