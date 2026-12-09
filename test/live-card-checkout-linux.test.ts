// The card checkout's live check refuses on Linux (C11, the Linux rule): the payment act's live checks run on the Mac
// Studio only. It prints one plain line and exits 2 before it reads a flag, so it starts no browser and no display.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CHECK = fileURLToPath(new URL("./live/card-checkout/check.ts", import.meta.url));

test("the card checkout's live check refuses on Linux with one line that names the Mac Studio, whatever its flags", { skip: process.platform !== "linux" }, () => {
  for (const args of [[], ["--display", "171"], ["--provider-page", "https://pay.example.com/test"]]) {
    const r = spawnSync(process.execPath, [CHECK, ...args], { encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "card-checkout: the payment act's live checks run on the Mac Studio only, not on this box\n");
  }
});
