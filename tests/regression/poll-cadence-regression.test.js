"use strict";

// XTPU-0218 replaced a fixed one-second poll, and its regression test pinned
// that default. What is pinned now is the cadence the owner decided: the
// runtime's loaded publish interval while work is in hand, and an idle period
// well inside the stale margin, with no interval setting to drift from them.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const APPLET_ROOT = path.resolve(__dirname, "../../files/cinnamon-xpuwlm@geraldo-netto");
const Reader = require(path.join(APPLET_ROOT, "lib/snapshot-reader.js"));

function state(overrides) {
    return {...Reader.EMPTY_STATE, runtime: "connected", ...overrides};
}

test("regression: work in hand is read at the runtime's two-second publish pace", () => {
    assert.equal(Reader.pollSeconds(state({running: 1})), 2);
    assert.equal(Reader.pollSeconds(state({queued: 3})), 2);
});

test("regression: a running calibration is work in hand too (XTPU-0289)", () => {
    const calibration = {workloadId: "file-organizer", stopping: false, modelIndex: 1, modelCount: 2};

    assert.equal(Reader.pollSeconds(state({calibration})), 2);
    assert.equal(Reader.pollSeconds({...Reader.EMPTY_STATE, calibration}), 5);
});

test("regression: an idle or absent runtime is read every five seconds", () => {
    assert.equal(Reader.pollSeconds(state({})), 5);
    assert.equal(Reader.pollSeconds({...Reader.EMPTY_STATE, queued: 4}), 5);
    assert.ok(Reader.IDLE_POLL_SECONDS * 1000 < Reader.STALE_AFTER_MS / 2);
});

test("regression: no refresh interval setting ships to drift from the cadence", () => {
    const schema = JSON.parse(fs.readFileSync(path.join(APPLET_ROOT, "settings-schema.json"), "utf8"));

    assert.equal(Object.hasOwn(schema, "refresh-interval"), false);
});
