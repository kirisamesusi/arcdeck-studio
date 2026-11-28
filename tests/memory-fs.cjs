"use strict";
// In-memory stand-in for the node:fs/promises calls Discovery makes for
// p1.ini / p2.ini, so binding tests never need a writable temp directory.
const path = require("node:path");

function memoryFs() {
  const files = new Map();
  const key = (p) => path.resolve(p);
  const fail = (code, p) => Object.assign(Error(`${code}: ${p}`), { code });
  return {
    files,
    async readFile(p) {
      if (!files.has(key(p))) throw fail("ENOENT", p);
      return files.get(key(p));
    },
    async writeFile(p, data, options = {}) {
      if (options.flag === "wx" && files.has(key(p))) throw fail("EEXIST", p);
      files.set(key(p), String(data));
    },
    async rename(from, to) {
      if (!files.has(key(from))) throw fail("ENOENT", from);
      files.set(key(to), files.get(key(from)));
      files.delete(key(from));
    },
    async rm(p, options = {}) {
      if (!files.delete(key(p)) && !options.force) throw fail("ENOENT", p);
    },
    async mkdir() {},
    async readdir(dir) {
      return [...files.keys()]
        .filter((f) => path.dirname(f) === key(dir))
        .map((f) => path.basename(f))
        .sort();
    },
  };
}

module.exports = { memoryFs };
