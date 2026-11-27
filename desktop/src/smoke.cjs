"use strict";
const fs = require("node:fs/promises"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const M = require("./ui-model.js"),
  { decodeSnapshot } = require("./protocol.cjs");
async function runSmoke(win, device, temp) {
  const js = (s) => win.webContents.executeJavaScript(s),
    wait = (ms) => new Promise((r) => setTimeout(r, ms || 180));
  async function click(id) {
    await js("document.getElementById('" + id + "').click()");
    await wait();
  }
  async function nav(name) {
    await js(
      "document.querySelector('nav [data-page=" +
        name +
        "]').click();window.scrollTo(0,0)",
    );
    await wait();
  }
  async function select(i) {
    await js(
      "document.querySelector('[data-index=\"" +
        i +
        "\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))",
    );
  }
  async function captureDialog(id, name) {
    const rect = await js(
      `(()=>{const r=document.getElementById('${id}').getBoundingClientRect();return{x:Math.max(0,r.x-8),y:Math.max(0,r.y-8),width:r.width+16,height:r.height+16,viewport:innerWidth}})()`,
    );
    const shot = await win.webContents.capturePage(undefined, {
      stayHidden: true,
      stayAwake: true,
    });
    const scale = shot.getSize().width / rect.viewport;
    await fs.writeFile(
      path.join(temp, name),
      shot
        .crop({
          x: Math.floor(rect.x * scale),
          y: Math.floor(rect.y * scale),
          width: Math.ceil(rect.width * scale),
          height: Math.ceil(rect.height * scale),
        })
        .toPNG(),
    );
  }
  async function mouseRegion(i, side = 0) {
    const point = await js(`(() => {
      const r=window.ArcDeckTopology.regions[${i}], svg=document.getElementById('topology');
      const path=document.querySelector('[data-index="${i}"] path.zone');
      const box=path.getBBox(), candidates=[];
      for(let y=box.y+8;y<box.y+box.height-8;y+=6) for(let x=box.x+8;x<box.x+box.width-8;x+=6) {
        if(Math.hypot(x-r.label[0],y-r.label[1])<42) continue;
        if([[0,0],[-6,0],[6,0],[0,-6],[0,6]].every(([dx,dy])=>path.isPointInFill(new DOMPoint(x+dx,y+dy)))) candidates.push([x,y]);
      }
      if(!candidates.length) throw Error('No non-label hit point: '+r.name);
      const [x,y]=candidates[${side} ? candidates.length-1 : 0];
      const p=new DOMPoint(x,y).matrixTransform(svg.getScreenCTM());
      const hit=document.elementFromPoint(p.x,p.y);
      return {x:Math.round(p.x),y:Math.round(p.y),name:r.name,hit:hit?.closest('.sensor')?.dataset.index};
    })()`);
    assert.equal(Number(point.hit), i, JSON.stringify(point));
    for (const type of ["mouseMove", "mouseDown", "mouseUp"])
      win.webContents.sendInputEvent({
        type,
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
      });
    await wait(25);
    assert.equal(
      await js("document.getElementById('selection-label').textContent"),
      point.name,
    );
    assert.equal(
      await js("document.querySelectorAll('.sensor.selected').length"),
      1,
    );
  }
  await wait(350);
  await js("document.fonts.ready");
  assert.equal(await js("document.getElementById('demo')"), null);
  assert.equal(
    await js("/无板|演示|模拟/.test(document.body.textContent)"),
    false,
  );
  assert.equal(await js("document.querySelectorAll('.zone-dot').length"), 34);
  assert.equal(
    await js("document.querySelectorAll('.strength-meter').length"),
    34,
  );
  assert.ok(
    await js(
      "document.fonts.check('500 20px Fredoka') && document.fonts.check('400 20px \\\"ZCOOL KuaiLe\\\"') && document.fonts.check('400 14px \\\"Noto Sans SC\\\"') && document.fonts.check('400 14px \\\"DM Mono\\\"')",
    ),
  );
  // Capture the real disconnected UI before test transport data is introduced.
  for (const page of ["overview", "config", "settings", "update"]) {
    await nav(page);
    win.setContentSize(
      1440,
      { overview: 1300, config: 1220, settings: 1100, update: 900 }[page],
    );
    await wait();
    const height = await js("document.documentElement.scrollHeight");
    win.setContentSize(1440, Math.min(1600, Math.max(900, height)));
    await wait();
    assert.ok(
      await js("document.documentElement.scrollWidth <= window.innerWidth"),
    );
    await fs.writeFile(
      path.join(temp, "arcdeck-studio-design-" + page + ".png"),
      (
        await win.webContents.capturePage(undefined, {
          stayHidden: true,
          stayAwake: true,
        })
      ).toPNG(),
    );
  }
  await nav("overview");
  const { cabinetCircle, maximizedCabinet } = require("./display-layout.cjs");
  for (const [width, height, zoom] of [
    [1080, 1920, 1],
    [1080, 1920, 0.75],
    [1440, 2560, 1],
    [1024, 1280, 1],
  ]) {
    win.webContents.setZoomFactor(zoom);
    win.setContentSize(width, height);
    await wait(250);
    const actual = await js(`(() => {
      const svg=document.getElementById('topology'), matrix=svg.getScreenCTM();
      const center=new DOMPoint(450,450).matrixTransform(matrix), edge=new DOMPoint(850,450).matrixTransform(matrix);
      return {width:innerWidth,height:innerHeight,x:center.x,y:center.y,diameter:2*Math.hypot(edge.x-center.x,edge.y-center.y)};
    })()`);
    const expected = cabinetCircle(actual.width, actual.height);
    for (const key of ["x", "y", "diameter"])
      assert.ok(
        Math.abs(actual[key] - expected[key]) < 1,
        JSON.stringify({ actual, expected, key }),
      );
    await js("document.querySelector('.content').scrollTop=100");
    const afterScroll = await js(
      "new DOMPoint(450,450).matrixTransform(document.getElementById('topology').getScreenCTM()).y",
    );
    assert.ok(Math.abs(afterScroll - actual.y) < 1);
    if (width === 1080 && zoom === 1) {
      await fs.writeFile(
        path.join(temp, "arcdeck-studio-design-portrait.png"),
        (
          await win.webContents.capturePage(undefined, {
            stayHidden: true,
            stayAwake: true,
          })
        ).toPNG(),
      );
    }
  }
  // A normal maximized window loses caption height in its content area. Keep
  // the same screen-space circle as the reference's custom-titlebar window.
  win.webContents.setZoomFactor(0.75);
  win.setContentSize(1080, 1849);
  const cabinet = maximizedCabinet(
    { x: 1920, y: 0, width: 1080, height: 1880 },
    { x: 1920, y: 31, width: 1080, height: 1849 },
    0.75,
    true,
  );
  win.webContents.send("window-state", { maximized: true, cabinet });
  await wait(250);
  const aligned = await js(
    `(() => {const m=document.getElementById('topology').getScreenCTM(),c=new DOMPoint(450,450).matrixTransform(m),e=new DOMPoint(850,450).matrixTransform(m);return{x:c.x,y:c.y,d:2*(e.x-c.x)}})()`,
  );
  assert.ok(Math.abs(aligned.x * 0.75 - 540) < 1);
  assert.ok(Math.abs(aligned.y * 0.75 + 31 - 1351.25) < 1);
  assert.ok(Math.abs(aligned.d * 0.75 - 1057.5) < 1);
  await fs.writeFile(
    path.join(temp, "arcdeck-studio-design-portrait.png"),
    (
      await win.webContents.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true,
      })
    ).toPNG(),
  );
  win.webContents.send("window-state", { maximized: false, cabinet: null });
  win.webContents.setZoomFactor(1);
  await require("./current-layout.cjs").captureLayouts(win, temp);
  win.setContentSize(1050, 760);
  await wait();
  for (const name of ["overview", "config", "settings", "update"]) {
    await nav(name);
    assert.ok(
      await js("document.documentElement.scrollWidth <= innerWidth"),
      name + " overflows narrow desktop",
    );
  }
  win.setContentSize(1440, 1300);
  await nav("overview");
  await js("window.arcdeckHost.call('connect','SIMULATOR')");
  await wait(700);
  assert.equal(await js("document.getElementById('psoc-link-controls').hidden"), false);
  await nav("settings");
  await js("document.getElementById('advanced-settings').open=true;document.getElementById('psoc-link-controls').scrollIntoView({block:'center'})");
  assert.equal(await js("document.getElementById('psoc-baud').value"), "230400");
  await js("document.getElementById('psoc-baud').value='222222'");
  await click("apply-psoc-baud");
  assert.equal(device.transport.savedPsocBaud,222222);
  await captureDialog("advanced-settings", "arcdeck-alpha11-link-settings.png");
  await js("document.getElementById('psoc-baud').value='230400'");
  await click("apply-psoc-baud");
  assert.equal(device.transport.savedPsocBaud,230400);
  await js("document.getElementById('advanced-settings').open=false");
  await nav("overview");
  assert.equal(await js("document.getElementById('adapt-com').disabled"), true);
  assert.equal(
    await js("document.getElementById('com-role').textContent"),
    "1P",
  );
  assert.equal(
    await js("document.getElementById('com-touch').textContent"),
    "—",
  );
  assert.equal(
    await js("document.getElementById('com-lighting').textContent"),
    "—",
  );
  await assert.rejects(
    () => js("window.arcdeckHost.call('com-apply','invalid')"),
    /不执行系统端口改号/,
  );
  win.webContents.send("com-status", {
    ok: true,
    rebootRecommended: true,
    message: "COM 口适配完成，建议手动重启电脑后再打开游戏。",
    plan: {
      role: 1,
      touch: "COM3",
      lighting: "COM21",
      management: "COM35",
      changes: [
        { kind: "conflict", label: "<img src=x>", from: "COM3", to: "COM38" },
      ],
    },
  });
  await wait();
  assert.equal(
    await js("document.getElementById('com-restart').hidden"),
    false,
  );
  assert.equal(
    await js("document.getElementById('com-management').textContent"),
    "—",
  );
  assert.equal(await js("document.querySelector('#com-log img')"), null);
  assert.match(
    await js("document.getElementById('com-log').textContent"),
    /COM3 → COM38/,
  );
  await nav("settings");
  assert.equal(
    await js("document.getElementById('advanced-settings').open"),
    false,
  );
  assert.equal(
    await js(
      "document.getElementById('presence-mode').closest('#advanced-settings')!==null",
    ),
    true,
  );
  assert.equal(
    await js(
      "document.getElementById('psoc-format').closest('#advanced-settings')!==null",
    ),
    true,
  );
  await js("document.querySelector('#advanced-settings summary').click()");
  assert.equal(
    await js("document.getElementById('advanced-settings').open"),
    true,
  );
  await js("document.querySelector('#advanced-settings summary').click()");
  assert.equal(
    await js("document.getElementById('advanced-settings').open"),
    false,
  );
  await js(
    `currentCom={role:1,current:{touch:'COM20',lighting:'COM36',management:'COM35'}};renderComTargets();window._review={plan:{role:1,touch:'COM3',lighting:'COM21',management:'COM35',changes:[{kind:'conflict',label:'Other device',from:'COM3',to:'COM38'}]},current:currentCom.current};void confirmCom(window._review).then(v=>window._choice=v)`,
  );
  await wait();
  assert.equal(await js("document.getElementById('com-confirm').open"), true);
  assert.match(
    await js("document.getElementById('com-confirm-rows').textContent"),
    /COM20→COM3/,
  );
  assert.equal(
    await js("document.getElementById('com-touch').textContent"),
    "COM20",
  );
  await captureDialog("com-confirm", "arcdeck-alpha11-com-confirm.png");
  await click("com-confirm-cancel");
  assert.equal(await js("window._choice"), false);
  await js("void confirmCom(window._review).then(v=>window._choice=v)");
  await click("com-confirm-apply");
  assert.equal(await js("window._choice"), true);
  win.webContents.setZoomFactor(0.75);
  win.setContentSize(1080, 1849);
  await wait();
  await js("void confirmCom(window._review).then(v=>window._choice=v)");
  assert.equal(
    await js(
      "document.getElementById('com-confirm').getBoundingClientRect().width<=innerWidth-48",
    ),
    true,
  );
  await captureDialog("com-confirm", "arcdeck-alpha11-com-confirm-portrait.png");
  await click("com-confirm-cancel");
  win.webContents.setZoomFactor(1);
  win.setContentSize(1440, 1300);
  await wait();
  await click("open-color");
  assert.equal(await js("document.getElementById('color-picker').open"), true);
  await js(
    "document.querySelector('#color-presets button[aria-label=\"#ff8fb8\"]').click()",
  );
  assert.equal(await js("document.getElementById('color-picker').open"), false);
  assert.equal(
    await js("document.getElementById('light-color').value"),
    "#ff8fb8",
  );
  await click("open-color");
  await js(
    "document.getElementById('color-hue').value='240';document.getElementById('color-hue').dispatchEvent(new Event('input'))",
  );
  const palette = await js(
    "(()=>{const r=document.getElementById('color-plane').getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),right:Math.ceil(r.right)+20,top:Math.floor(r.top)-20}})()",
  );
  for (const type of ["mouseMove", "mouseDown"])
    win.webContents.sendInputEvent({
      type,
      x: palette.x,
      y: palette.y,
      button: "left",
      clickCount: 1,
    });
  for (const type of ["mouseMove", "mouseUp"])
    win.webContents.sendInputEvent({
      type,
      x: palette.right,
      y: palette.top,
      button: "left",
      clickCount: 1,
    });
  await wait();
  assert.equal(
    await js("document.getElementById('color-hex').value"),
    "#0000FF",
  );
  assert.equal(
    await js("document.getElementById('light-color').value"),
    "#ff8fb8",
  );
  await js(
    "document.getElementById('color-hue').value='0';document.getElementById('color-hue').dispatchEvent(new Event('input'));document.getElementById('color-plane').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))",
  );
  assert.equal(
    await js("document.getElementById('color-hex').value"),
    "#FF0303",
  );
  await click("color-cancel");
  assert.equal(
    await js("document.getElementById('light-color').value"),
    "#ff8fb8",
  );
  await click("open-color");
  await js(
    "document.getElementById('color-hex').value='#12ab34';document.getElementById('color-hex').dispatchEvent(new Event('input'))",
  );
  assert.equal(await js("document.getElementById('color-r').value"), "18");
  await captureDialog("color-picker", "arcdeck-alpha11-color-picker.png");
  win.webContents.setZoomFactor(0.75);
  win.setContentSize(1080, 1849);
  await wait();
  assert.equal(
    await js(
      "(()=>{const r=document.getElementById('color-picker').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.right<=innerWidth})()",
    ),
    true,
  );
  await captureDialog(
    "color-picker",
    "arcdeck-alpha11-color-picker-portrait.png",
  );
  win.webContents.setZoomFactor(1);
  win.setContentSize(1050, 760);
  await wait();
  await js(
    "document.getElementById('color-picker').querySelector('details').open=true;document.getElementById('color-confirm').scrollIntoView({block:'end'})",
  );
  assert.equal(
    await js(
      "(()=>{const d=document.getElementById('color-picker'),b=document.getElementById('color-confirm').getBoundingClientRect(),r=d.getBoundingClientRect();return d.clientWidth>=d.scrollWidth&&b.top>=r.top&&b.bottom<=r.bottom})()",
    ),
    true,
  );
  win.webContents.setZoomFactor(1);
  win.setContentSize(1440, 1300);
  await wait();
  await click("color-confirm");
  assert.equal(await js("document.getElementById('color-picker').open"), false);
  assert.equal(
    await js("document.getElementById('light-color').value"),
    "#12ab34",
  );
  for (const mode of ["solid", "breathe", "gradient"]) {
    await js(`document.querySelector('[data-effect="${mode}"]').click()`);
    assert.equal(
      await js("document.getElementById('light-keep-on').checked"),
      true,
    );
    assert.equal(
      await js("document.getElementById('light-timeout').disabled"),
      true,
    );
  }
  await click("save-preferences");
  assert.equal(
    (await device.action("lighting-read")).lightIdleMode,
    "gradient",
  );
  assert.equal((await device.action("lighting-read")).lightColor, "#12ab34");
  assert.equal((await device.action("lighting-read")).dirty, false);
  await click("light-keep-on");
  assert.equal(
    await js("document.getElementById('light-timeout').disabled"),
    false,
  );
  await nav("overview");
  assert.equal(await js("document.querySelectorAll('.sensor').length"), 34);
  assert.equal(await js("document.querySelectorAll('.zone').length"), 34);
  // Exercise the actual browser paths, including arc winding and mirrored
  // quadrants: every label must hit its own region, with no overlapping fills.
  assert.deepEqual(
    await js(`(() => {
      const ctx = document.createElement('canvas').getContext('2d');
      const regions = window.ArcDeckTopology.regions;
      const paths = regions.map(r => new Path2D(r.path));
      const misses = regions.filter((r,i) => !ctx.isPointInPath(paths[i], ...r.label)).map(r => r.name);
      for (let y=50; y<=850; y+=4) for (let x=50; x<=850; x+=4) {
        const hits = paths.flatMap((p,i) => ctx.isPointInPath(p,x,y) ? [regions[i].name] : []);
        if (hits.length > 1) return {misses, overlap: hits, point:[x,y]};
      }
      return {misses, overlap:[]};
    })()`),
    { misses: [], overlap: [] },
  );
  assert.equal(await js("typeof require"), "undefined");
  assert.equal(
    await js("document.getElementById('stat-inputs').textContent"),
    "8 个按键 / 2 个功能键",
  );
  assert.equal(
    await js("document.querySelectorAll('.function-key').length"),
    6,
  );
  assert.equal(
    await js("document.querySelectorAll('.function-key:not(.absent)').length"),
    2,
  );
  assert.equal(
    await js(
      "document.querySelectorAll('.button-divider:not([hidden])').length",
    ),
    8,
  );
  assert.equal(await js("document.querySelector('[data-page=wave]')"), null);
  assert.equal(await js("document.getElementById('key-config')"), null);
  // Real mouse clicks on two non-label points of every contour. Selection must
  // neither accumulate nor move the card, circle, or legend.
  const geometry = () =>
    js(
      `['.touch-card','.touch-toolbar','#topology','.legend'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height]})`,
    );
  const beforeSelection = await geometry();
  for (let i = 0; i < 34; i++) {
    await mouseRegion(i);
    await mouseRegion(i, 1);
    assert.deepEqual(
      await geometry(),
      beforeSelection,
      "selection moved the touch layout",
    );
  }
  win.setContentSize(1080, 1849);
  await wait();
  const portraitSelection = await geometry();
  for (let i = 0; i < 34; i++) {
    await mouseRegion(i);
    assert.deepEqual(
      await geometry(),
      portraitSelection,
      "portrait selection moved the circle",
    );
  }
  win.setContentSize(1440, 1300);
  await wait();
  assert.equal(
    await js(
      "document.querySelectorAll('#threshold-table input[type=checkbox]:checked').length",
    ),
    0,
  );
  await select(0);
  await select(1);
  await select(2);
  assert.equal(
    await js("document.querySelectorAll('.sensor.selected').length"),
    1,
  );
  assert.equal(
    await js(
      "getComputedStyle(document.querySelector('.sensor.selected')).outlineStyle",
    ),
    "none",
  );
  assert.ok(
    await js(
      "Array.from(document.querySelectorAll('.sensor-intensity')).every(n=>Number(n.textContent)>=0)",
    ),
  );
  assert.equal(await js("document.getElementById('maintenance')"), null);
  assert.equal(await js("document.querySelector('.sensitivity-bar')"), null);
  assert.equal(await js("document.getElementById('quick-threshold')"), null);
  const original = await device.action("read");
  // An inline edit targets only its own zone.
  await select(0);
  await js(
    "document.getElementById('zone-threshold-0').value='500';document.getElementById('zone-threshold-0').dispatchEvent(new Event('input'))",
  );
  await wait(700);
  let current = await device.action("read");
  assert.equal(current.threshold[0], M.thresholdRaw(500));
  assert.deepEqual(current.threshold.slice(1), original.threshold.slice(1));
  assert.equal(decodeSnapshot(await device.request(2)).maintenance, false);
  // Escape cancels the not-yet-applied editor value.
  await select(1);
  await js(
    "document.getElementById('zone-threshold-1').value='300';document.getElementById('zone-threshold-1').dispatchEvent(new Event('input'));document.getElementById('zone-threshold-1').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
  );
  await wait(500);
  assert.equal(
    (await device.action("read")).threshold[1],
    original.threshold[1],
  );
  await js(
    "document.getElementById('zone-threshold-1').value='400';document.getElementById('zone-threshold-1').dispatchEvent(new Event('input'));document.getElementById('zone-threshold-1').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",
  );
  await wait(250);
  current = await device.action("read");
  assert.equal(current.threshold[1], M.thresholdRaw(400));
  assert.equal(current.threshold[3], original.threshold[3]);
  assert.equal(current.debounceMs, original.debounceMs);
  await select(0);
  await js(
    "document.getElementById('zone-threshold-0').value='0';document.getElementById('zone-threshold-0').dispatchEvent(new Event('input'));document.getElementById('zone-threshold-0').dispatchEvent(new Event('blur'))",
  );
  await wait(450);
  assert.equal((await device.action("read")).threshold[0], M.thresholdRaw(500));
  assert.equal(
    await js("document.getElementById('zone-threshold-0').value"),
    "500",
  );
  const action = device.action.bind(device);
  device.action = async (name, arg) => {
    if (name === "apply") await wait(250);
    return action(name, arg);
  };
  try {
    await js(
      "document.getElementById('zone-threshold-0').value='501';document.getElementById('zone-threshold-0').dispatchEvent(new Event('input'));document.getElementById('zone-threshold-0').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",
    );
    await wait(30);
    await select(2);
    await js(
      "document.getElementById('zone-threshold-2').value='333';document.getElementById('zone-threshold-2').dispatchEvent(new Event('input'))",
    );
    await wait(1000);
    current = await action("read");
    assert.equal(current.threshold[0], M.thresholdRaw(501));
    assert.equal(current.threshold[2], M.thresholdRaw(333));
  } finally {
    device.action = action;
  }
  await click("calibrate");
  assert.equal(decodeSnapshot(await device.request(2)).maintenance, false);
  await nav("config");
  for (const i of [0, 1, 2]) await click("select-" + i);
  assert.equal(
    await js(
      "document.querySelectorAll('#threshold-table input[type=checkbox]:checked').length",
    ),
    3,
  );
  assert.equal(
    await js("document.querySelectorAll('.sensor.selected').length"),
    1,
  );
  await js(
    "document.getElementById('map-0').value='1';document.getElementById('map-0').dispatchEvent(new Event('change'))",
  );
  await wait();
  assert.equal(await js("document.getElementById('map-1').value"), "0");
  await click("apply-config");
  current = await device.action("read");
  assert.deepEqual(current.map.slice(0, 2), [1, 0]);
  await js("document.getElementById('batch-threshold').value='250'");
  await click("batch-selected");
  current = await device.action("read");
  assert.deepEqual(
    current.threshold.slice(0, 3),
    Array(3).fill(M.thresholdRaw(250)),
  );
  assert.equal(current.threshold[3], original.threshold[3]);
  await js(
    "document.getElementById('map-0').value='34';document.getElementById('map-0').dispatchEvent(new Event('change'))",
  );
  await wait();
  assert.equal(await js("document.getElementById('map-0').value"), "1");
  await js("document.getElementById('batch-threshold').value='200'");
  await click("batch-all");
  assert.equal(new Set((await device.action("read")).threshold).size, 1);
  await nav("overview");
  await click("bind-1");
  await js(
    "window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyU',key:'u',bubbles:true}))",
  );
  await wait();
  current = await device.action("read");
  assert.equal(current.key[9], 24);
  assert.deepEqual(current.key.slice(0, 8), original.key.slice(0, 8));
  assert.equal(current.debounceMs, original.debounceMs);
  await nav("config");
  await click("save-config");
  assert.equal(decodeSnapshot(await device.request(2)).dirty, false);
  // Exercise real main-process file handlers using hidden test dialogs.
  const { dialog } = require("electron");
  const { parseConfigFile, serializeConfigFile } = require("./config-file.cjs");
  const openDialog = dialog.showOpenDialog,
    saveDialog = dialog.showSaveDialog;
  const importPath = path.join(temp, "arcdeck-smoke-import.ini");
  const exportPath = path.join(temp, "arcdeck-smoke-export.ini");
  const importedConfig = structuredClone(await device.action("read"));
  importedConfig.map.reverse();
  importedConfig.threshold[0] = M.thresholdRaw(78);
  const fileMeta = { latency: { touch: 2, button: 3 } };
  await fs.writeFile(
    importPath,
    serializeConfigFile(importedConfig, fileMeta, "legacy-ini"),
  );
  try {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [importPath],
    });
    dialog.showSaveDialog = async () => ({
      canceled: false,
      filePath: exportPath,
    });
    await click("import-config");
    assert.equal(
      await js("document.getElementById('threshold-0').value"),
      "78",
    );
    assert.equal(
      Number(await js("document.getElementById('map-0').value")),
      importedConfig.map[0],
    );
    await click("apply-config");
    await click("export-config");
    const exported = parseConfigFile(
      await fs.readFile(exportPath, "utf8"),
      original,
    );
    assert.deepEqual(exported.config, await device.action("read"));
    assert.deepEqual(exported.metadata, fileMeta);
  } finally {
    dialog.showOpenDialog = openDialog;
    dialog.showSaveDialog = saveDialog;
  }
  await nav("settings");
  await js("document.getElementById('light-timeout').value='5'");
  await click("save-preferences");
  assert.equal(
    (await js("window.arcdeckHost.call('load-preferences')")).lightIdleMinutes,
    5,
  );
  await js(
    "document.getElementById('presence-mode').value='manual';document.getElementById('presence-mode').dispatchEvent(new Event('change'));for(let i=0;i<14;i++)document.getElementById('presence-'+i).checked=[0,1,8].includes(i)",
  );
  await click("save-preferences");
  assert.equal(
    await js("document.getElementById('stat-inputs').textContent"),
    "2 个按键 / 1 个功能键",
  );
  await js(
    "document.getElementById('presence-mode').value='auto';document.getElementById('presence-mode').dispatchEvent(new Event('change'))",
  );
  await click("save-preferences");
  assert.equal(
    await js("document.getElementById('stat-inputs').textContent"),
    "8 个按键 / 2 个功能键",
  );
  await click("open-diagnostics");
  await click("pause-wave");
  const count = await js(
    "document.getElementById('capture-count').textContent",
  );
  await wait(300);
  assert.equal(
    await js("document.getElementById('capture-count').textContent"),
    count,
  );
  await click("pause-wave");
  win.setSize(1460, 1160);
  await wait();
  for (const page of ["overview", "config", "settings", "wave", "update"]) {
    if (page === "wave") await click("open-diagnostics");
    else await nav(page);
    await js("document.getElementById('toast').hidden=true");
    await wait();
    await fs.writeFile(
      path.join(temp, "arcdeck-studio-" + page + ".png"),
      (
        await win.webContents.capturePage(undefined, {
          stayHidden: true,
          stayAwake: true,
        })
      ).toPNG(),
    );
    if (page === "overview") {
      await js(
        "document.getElementById('topology').scrollIntoView({block:'center'})",
      );
      await wait();
      const rect = await js(
        "(()=>{const r=document.getElementById('topology').getBoundingClientRect();return{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}})()",
      );
      await fs.writeFile(
        path.join(temp, "arcdeck-studio-topology.png"),
        (
          await win.webContents.capturePage(rect, {
            stayHidden: true,
            stayAwake: true,
          })
        ).toPNG(),
      );
    }
  }
  await click("disconnect");
  assert.equal(device.transport, null);
  assert.equal(
    await js(
      "document.querySelectorAll('.touch-on,.button-on,.function-key.on').length",
    ),
    0,
  );
  assert.equal(
    await js("document.getElementById('sensor-intensity-0').textContent"),
    "—",
  );
  await nav("overview");
  await click("clear-selection");
  assert.equal(
    await js("document.querySelectorAll('.sensor.selected').length"),
    0,
  );
  await js(
    "document.getElementById('toast').hidden=true;document.getElementById('topology').scrollIntoView({block:'center'})",
  );
  await wait();
  const neutralRect = await js(
    "(()=>{const r=document.getElementById('topology').getBoundingClientRect();return{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}})()",
  );
  await fs.writeFile(
    path.join(temp, "arcdeck-studio-topology-neutral.png"),
    (
      await win.webContents.capturePage(neutralRect, {
        stayHidden: true,
        stayAwake: true,
      })
    ).toPNG(),
  );
  console.log("Layout previews: " + temp);
  console.log(
    "SMOKE PASS: palette drag/capture/keyboard/hue, cancel without commit, RGB/HEX sync, portrait and small-window picker, actual COM vs targets, themed confirmation, lighting sync, 34-zone single selection, portrait alignment, INI/keys/diagnostics",
  );
}
module.exports = { runSmoke };
