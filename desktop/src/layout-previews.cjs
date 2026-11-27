"use strict";
// Invoked only by the hidden smoke test; these are layout proposals, not a
// persisted preference or a second device connection implementation.
const fs = require("node:fs/promises");
const path = require("node:path");
async function captureLayouts(win, temp) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = () => new Promise((resolve) => setTimeout(resolve, 220));
  const css = await win.webContents.insertCSS(`
    body[data-layout-proposal="left"] .page-heading {display:grid;grid-template-columns:minmax(0,1fr);gap:18px}
    body[data-layout-proposal="left"] .connection-panel {justify-self:start;max-width:100%}
    body[data-layout-proposal="top-right"] .app-header {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px 24px;padding-top:16px;padding-bottom:16px}
    body[data-layout-proposal="top-right"] .brand {grid-area:1/1}
    body[data-layout-proposal="top-right"] .connection-panel {grid-area:1/2;justify-self:end;padding:7px 9px;gap:9px}
    body[data-layout-proposal="top-right"] nav {grid-area:2/1}
    body[data-layout-proposal="top-right"] .header-actions {grid-area:2/2;justify-self:end}
    body[data-layout-proposal="same-row"] .app-header {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px 24px;padding-top:14px;padding-bottom:14px}
    body[data-layout-proposal="same-row"] .brand {grid-area:1/1}
    body[data-layout-proposal="same-row"] .header-actions {grid-area:1/2;justify-self:end}
    body[data-layout-proposal="same-row"] nav {grid-area:2/1;flex-wrap:nowrap}
    body[data-layout-proposal="same-row"] .connection-panel {grid-area:2/2;justify-self:end;flex-wrap:nowrap;padding:7px 9px;gap:9px}
    @media (max-width:1150px) {
      body[data-layout-proposal="same-row"] .app-header {column-gap:16px}
      body[data-layout-proposal="same-row"] #ports {width:200px}
      body[data-layout-proposal="same-row"] .connection-panel {gap:7px}
    }
    @media (orientation:portrait) {
      body[data-page="overview"][data-layout-proposal="top-right"] .content {height:calc(100dvh - var(--cabinet-diameter,min(100vw,56.25dvh)) - 142px)}
      body[data-page="overview"][data-layout-proposal="same-row"] .content {height:calc(100dvh - var(--cabinet-diameter,min(100vw,56.25dvh)) - 142px)}
    }
  `);
  try {
    for (const layout of ["left", "top-right", "same-row"]) {
      await js(`(() => {
        document.body.dataset.layoutProposal=${JSON.stringify(layout)};
        const panel=document.querySelector('.connection-panel');
        document.querySelector(${JSON.stringify(layout === "left" ? ".page-heading" : ".app-header")}).append(panel);
      })()`);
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
        for (const page of ["overview", "settings", "update"]) {
          await js(
            `document.querySelector('nav [data-page="${page}"]').click();window.scrollTo(0,0);document.querySelector('.content').scrollTop=0`,
          );
          await wait();
          const dimensions = await js(
            `({overflow:document.documentElement.scrollWidth>innerWidth, connection:document.querySelector('.connection-panel').getBoundingClientRect().toJSON()})`,
          );
          if (dimensions.overflow)
            throw Error(
              "Proposal overflows: " + layout + " " + orientation + " " + page,
            );
          if (layout === "same-row") {
            const aligned = await js(`(() => {
              const n=document.querySelector('nav').getBoundingClientRect(),p=document.querySelector('.connection-panel').getBoundingClientRect();
              return {delta:Math.abs(n.y+n.height/2-p.y-p.height/2),separated:n.right<p.left};
            })()`);
            if (aligned.delta > 1 || !aligned.separated)
              throw Error(
                "Navigation and connection overlap or are not aligned: " +
                  JSON.stringify(aligned),
              );
          }
          await fs.writeFile(
            path.join(
              temp,
              `arcdeck-layout-${layout}-${orientation}-${page}.png`,
            ),
            (
              await win.webContents.capturePage(undefined, {
                stayHidden: true,
                stayAwake: true,
              })
            ).toPNG(),
          );
        }
      }
    }
  } finally {
    await js(
      `delete document.body.dataset.layoutProposal;document.querySelector('.page-heading').append(document.querySelector('.connection-panel'));document.querySelector('nav [data-page="overview"]').click()`,
    );
    await win.webContents.removeInsertedCSS(css);
    win.webContents.send("window-state", { maximized: false, cabinet: null });
    win.webContents.setZoomFactor(1);
  }
}
module.exports = { captureLayouts };
