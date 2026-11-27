"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname,
  bin = path.join(dir, "bin");
fs.mkdirSync(bin, { recursive: true });
const csc = path.join(
  process.env.WINDIR || "C:\\Windows",
  "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
);
execFileSync(
  csc,
  [
    "/nologo",
    "/target:exe",
    "/platform:x64",
    "/optimize+",
    "/reference:System.Web.Extensions.dll",
    "/out:" + path.join(bin, "CurvaComHelper.exe"),
    path.join(dir, "CurvaComHelper.cs"),
    path.join(dir, "HelperTests.cs"),
  ],
  { stdio: "inherit", windowsHide: true },
);
execFileSync(path.join(bin, "CurvaComHelper.exe"), ["--self-test"], {
  stdio: "inherit",
  windowsHide: true,
});
