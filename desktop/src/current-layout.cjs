"use strict";
const fs = require("node:fs/promises"),
  path = require("node:path"),
  assert = require("node:assert/strict");
async function captureLayouts(win, temp) {
  const js = (s) => win.webContents.executeJavaScript(s),
    wait = () => new Promise((r) => setTimeout(r, 220));
  for (const orientation of ["landscape", "portrait"]) {
    const portrait = orientation === "portrait";
    win.webContents.setZoomFactor(portrait ? 0.75 : 1);
    win.setContentSize(portrait ? 1080 : 1440, portrait ? 1849 : 1400);
    const cabinet = portrait
      ? require("./display-layout.cjs").maximizedCabinet(
          { x: 0, y: 0, width: 1080, height: 1880 },
          { x: 0, y: 31, width: 1080, height: 1849 },
          0.75,
          true,
        )
      : null;
    win.webContents.send("window-state", { maximized: portrait, cabinet });
    for (const page of ["overview", "config", "settings", "update"]) {
      await js(
        `document.querySelector('nav [data-page="${page}"]').click();window.scrollTo(0,0);document.querySelector('.content').scrollTop=0`,
      );
      await wait();
      const actual = await js(
        `(()=>{const n=document.querySelector('nav').getBoundingClientRect(),p=document.querySelector('.connection-panel').getBoundingClientRect();return {delta:Math.abs(n.y+n.height/2-p.y-p.height/2),separated:n.right<p.left,overflow:document.documentElement.scrollWidth>innerWidth}})()`,
      );
      assert.ok(
        actual.delta < 1 && actual.separated && !actual.overflow,
        JSON.stringify(actual),
      );
      await fs.writeFile(
        path.join(temp, `arcdeck-alpha11-${orientation}-${page}.png`),
        (
          await win.webContents.capturePage(undefined, {
            stayHidden: true,
            stayAwake: true,
          })
        ).toPNG(),
      );
      if (page === "settings") {
        await js(
          "document.querySelector('#advanced-settings summary').click();document.getElementById('advanced-settings').scrollIntoView({block:'end'})",
        );
        await wait();
        assert.equal(
          await js("document.getElementById('advanced-settings').open"),
          true,
        );
        const bounds = await js(
          `(()=>{const d=document.getElementById('advanced-settings').getBoundingClientRect(),p=document.getElementById('presence-mode').getBoundingClientRect(),s=document.getElementById('psoc-format').getBoundingClientRect();return {visible:p.width>0&&s.width>0,inside:p.left>=d.left&&p.right<=d.right&&s.left>=d.left&&s.right<=d.right,overflow:document.documentElement.scrollWidth>innerWidth}})()`,
        );
        assert.ok(
          bounds.visible && bounds.inside && !bounds.overflow,
          JSON.stringify(bounds),
        );
        await fs.writeFile(
          path.join(temp, `arcdeck-alpha11-${orientation}-advanced.png`),
          (
            await win.webContents.capturePage(undefined, {
              stayHidden: true,
              stayAwake: true,
            })
          ).toPNG(),
        );
        if (portrait) {
          const rect = await js(
            `(()=>{const a=document.querySelector('.lighting-card').getBoundingClientRect(),b=document.querySelector('.advanced-card').getBoundingClientRect();return{x:a.x-8,y:a.y-8,width:a.width+20,height:b.bottom-a.y+20,viewport:innerWidth}})()`,
          );
          const shot = await win.webContents.capturePage(undefined, {
            stayHidden: true,
            stayAwake: true,
          });
          const scale = shot.getSize().width / rect.viewport;
          await fs.writeFile(
            path.join(temp, "arcdeck-alpha11-settings-detail.png"),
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
        await js(
          "document.getElementById('advanced-settings').open=false;window.scrollTo(0,0)",
        );
      }
    }
  }
  win.webContents.send("window-state", { maximized: false, cabinet: null });
  win.webContents.setZoomFactor(1);
  win.setContentSize(1050, 760);
  await wait();
  assert.ok(
    await js(
      `(()=>{const n=document.querySelector('nav').getBoundingClientRect(),p=document.querySelector('.connection-panel').getBoundingClientRect();return Math.abs(n.y+n.height/2-p.y-p.height/2)<1&&n.right<p.left})()`,
    ),
    "narrow header should stay on one row",
  );
  await js(`document.querySelector('nav [data-page="overview"]').click()`);
}
module.exports = { captureLayouts };
