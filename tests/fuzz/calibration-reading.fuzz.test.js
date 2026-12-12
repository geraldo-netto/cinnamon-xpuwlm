"use strict";

// XTPU-0289: whatever a runtime publishes as `calibrations`, the panel reads a
// calibration or none, never throws, and never draws a value it did not check.

const assert = require("node:assert/strict");
const test = require("node:test");

const PanelStatus = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/panel-status.js");
const Reader = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/snapshot-reader.js");

function nextRandom(state) {
    return ((state * 1664525) + 1013904223) >>> 0;
}

const WORDS = ["running", "cancelling", "stopping", "", "paused", null];

function randomValue(next, depth = 0) {
    switch (next() % (depth > 2 ? 6 : 8)) {
        case 0: return null;
        case 1: return undefined;
        case 2: return (next() % 7) - 2;
        case 3: return WORDS[next() % WORDS.length];
        case 4: return `w${next() % 5}`;
        case 5: return next() % 2 === 0;
        case 6: return [randomValue(next, depth + 1)];
        default: return randomActive(next, depth + 1);
    }
}

function randomActive(next, depth) {
    const active = {};
    for (const key of ["workloadId", "state", "modelIndex", "modelCount", "casesDone", "caseCount"]) {
        if (next() % 4 !== 0) {
            active[key] = randomValue(next, depth);
        }
    }
    return active;
}

test("property: any calibrations block reads as a checked calibration or none", () => {
    let state = 0xCA11B;
    const next = () => {
        state = nextRandom(state);
        return state;
    };
    for (let round = 0; round < 500; round += 1) {
        const calibrations = next() % 5 === 0
            ? randomValue(next)
            : {active: next() % 3 === 0 ? randomValue(next) : randomActive(next, 0)};
        const read = Reader.activeCalibration({calibrations});
        if (read === null) {
            continue;
        }
        assert.equal(typeof read.workloadId, "string");
        assert.notEqual(read.workloadId, "");
        assert.ok(Number.isInteger(read.modelIndex) && read.modelIndex >= 0);
        assert.ok(Number.isInteger(read.modelCount) && read.modelCount >= 0);
        assert.equal(typeof read.stopping, "boolean");
        const text = PanelStatus.calibrationText(read);
        assert.match(text, new RegExp(read.workloadId, "u"));
        assert.doesNotMatch(text, /undefined|null|NaN|%[sd]/u);
    }
});
