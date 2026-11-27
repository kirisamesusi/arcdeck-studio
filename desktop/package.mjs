import { packager } from "@electron/packager";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
execFileSync(process.execPath, ["native/build.cjs"], {
  stdio: "inherit",
  windowsHide: true,
});
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version;
const paths = await packager({
  dir: ".",
  name: "ArcDeckStudio",
  platform: "win32",
  arch: "x64",
  out: "../release/desktop-" + version,
  overwrite: true,
  prune: true,
  asar: { unpack: "**/*.node" },
  ignore: [/^\/package\.mjs$/, /^\/native$/],
  win32metadata: {
    CompanyName: "ArcDeck DIY",
    FileDescription: "ArcDeck Studio",
    ProductName: "ArcDeck Studio",
  },
});
for (const dir of paths) {
  await fs.copyFile(
    "native/bin/ArcDeckPortHelper.exe",
    path.join(dir, "resources/ArcDeckPortHelper.exe"),
  );
  await fs.copyFile(
    "native/bin/ArcDeckDiscover.exe",
    path.join(dir, "resources/ArcDeckDiscover.exe"),
  );
  await fs.copyFile("../LICENSE", path.join(dir, "ArcDeckStudio-LICENSE.txt"));
  await fs.copyFile("../THIRD_PARTY.md", path.join(dir, "THIRD_PARTY.md"));
  await fs.copyFile("开始使用.md", path.join(dir, "开始使用.md"));
  await fs.copyFile(
    "../docs/ARCDECK_ALPHA12.md",
    path.join(dir, "开发预览.md"),
  );
  await fs.cp("../licenses/fonts", path.join(dir, "licenses/fonts"), {
    recursive: true,
  });
}
console.log(paths.join("\n"));
