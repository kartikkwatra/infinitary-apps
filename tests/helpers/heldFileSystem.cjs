"use strict";

/**
 * Node's `fs` as a thread sees a file the system holds or reads slowly,
 * for `src/core/tasks/handoverFiles.test.ts`: opening a file whose name
 * starts with `held-` waits until its thread ends, as macOS's privacy
 * question holds an open() until someone answers it, and each read of a
 * file whose name starts with `slow-` waits 40 ms, as a slow disk does.
 * Every other call is Node's own.
 *
 * It is plain CommonJS because the keep's thread loads it with `require`
 * from evaluated source, which reads no TypeScript.
 */

const fs = require("node:fs");
const path = require("node:path");

const SLOW_READ_MS = 40;
const never = new Int32Array(new SharedArrayBuffer(4));
const slow = new Set();

module.exports = {
  ...fs,
  openSync(file, ...rest) {
    const name = path.basename(file);
    if (name.startsWith("held-")) Atomics.wait(never, 0, 0);
    const fd = fs.openSync(file, ...rest);
    if (name.startsWith("slow-")) slow.add(fd);
    return fd;
  },
  readSync(fd, ...rest) {
    if (slow.has(fd)) Atomics.wait(never, 0, 0, SLOW_READ_MS);
    return fs.readSync(fd, ...rest);
  },
  closeSync(fd) {
    slow.delete(fd);
    return fs.closeSync(fd);
  },
};
