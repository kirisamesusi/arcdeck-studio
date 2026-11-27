"use strict";
// Builds the COM/port helper (ArcDeckPortHelper.exe, formerly CurvaComHelper)
// with the .NET Framework compiler shipped in Windows, then runs its self-test.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname,
  bin = path.join(dir, "bin"),
  exe = path.join(bin, "ArcDeckPortHelper.exe");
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
    "/out:" + exe,
    path.join(dir, "ArcDeckPortHelper.cs"),
    path.join(dir, "HelperTests.cs"),
  ],
  { stdio: "inherit", windowsHide: true },
);
execFileSync(exe, ["--self-test"], {
  stdio: "inherit",
  windowsHide: true,
});
