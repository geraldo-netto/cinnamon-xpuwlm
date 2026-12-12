"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {omnitensorRepository} = require("../helpers/sibling-repository.js");

// The applet mirrors the snapshot's *shape* by hand: six fields, read straight
// out of the published document without a schema engine. That is deliberate —
// the client validates, the panel draws — but it leaves the mirror ungated. A
// rename on the writer's side would not break anything loudly; it would leave
// the panel drawing "0 queued, 0 running, Nothing" on a busy runtime, which is
// indistinguishable from a healthy idle desk.
//
// So the fields the reader consumes are pinned against the canonical schema,
// the backend order against the runtime's own routing hierarchy, and the
// publisher identity against the service capabilities contract.
// Same skip-when-absent rule as the path gate: the sibling checkout is not a
// dependency, and an unavailable half is reported as unavailable, never as
// passing.

const repositoryRoot = path.resolve(__dirname, "../..");
const appletRoot = path.join(repositoryRoot, "files/cinnamon-xpuwlm@geraldo-netto");
const SnapshotReader = require(path.join(appletRoot, "lib/snapshot-reader.js"));

const omnitensor = omnitensorRepository();
const SKIP_REASON = omnitensor.skipReason;

function readServiceJson(relativePath) {
    return omnitensor.readJson(relativePath);
}

function readServiceText(relativePath) {
    return omnitensor.readText(relativePath);
}

const SCHEMA_PATH = "schemas/runtime-snapshot.schema.json";

// Every field `lib/snapshot-reader.js` reads out of the document, named by the
// path the schema declares it at. The list is checked against the reader as
// well as against the schema, so an entry that stops being read here is
// noticed rather than left pinning a field nobody draws.
const CONSUMED_FIELDS = [
    ["properties", "version"],
    ["properties", "generatedAt"],
    ["properties", "publisherInstance"],
    ["properties", "profiles", "additionalProperties", "properties", "reason"],
    ["properties", "policy", "properties", "profiles", "additionalProperties", "properties", "enabled"],
    ["properties", "devices", "items", "properties", "backend"],
    ["properties", "devices", "items", "properties", "available"],
    ["properties", "devices", "items", "properties", "reason"],
    ["properties", "metrics", "properties", "queueDepth"],
    ["properties", "metrics", "properties", "runningProfiles"],
    ["properties", "alerts", "items", "properties", "resolved"],
    ["properties", "policy", "properties", "paused"],
    ["properties", "calibrations", "properties", "active", "anyOf", "0", "properties", "workloadId"],
    ["properties", "calibrations", "properties", "active", "anyOf", "0", "properties", "state"],
    ["properties", "calibrations", "properties", "active", "anyOf", "0", "properties", "modelIndex"],
    ["properties", "calibrations", "properties", "active", "anyOf", "0", "properties", "modelCount"],
];

function declaredAt(schema, segments) {
    let node = schema;
    for (const segment of segments) {
        if (node === undefined || node === null || !Object.hasOwn(node, segment)) {
            return undefined;
        }
        node = node[segment];
    }
    return node;
}

test("every snapshot field the panel draws is declared by the canonical schema", (t) => {
    const schema = readServiceJson(SCHEMA_PATH);
    if (schema === null) {
        t.skip(SKIP_REASON);
        return;
    }
    for (const segments of CONSUMED_FIELDS) {
        assert.notEqual(
            declaredAt(schema, segments),
            undefined,
            `the runtime snapshot schema no longer declares ${segments.join(".")}, `
            + "which lib/snapshot-reader.js reads",
        );
    }
});

// The rules, not the prose around them. This used to ask `includes(field)` of
// the whole file: `version`, `reason`, `paused` and `generatedAt` are all
// written in that reader's own comments, so the read could be deleted and this
// gate would go on passing on the word left behind. A field is read by being
// reached for, so what is looked for is the reach.
function readerRules() {
    return fs.readFileSync(path.join(appletRoot, "lib/snapshot-reader.js"), "utf8")
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/^[ \t]*\/\/.*$/gmu, "");
}

test("the pinned field list is the list the reader actually reads", () => {
    const rules = readerRules();
    for (const segments of CONSUMED_FIELDS) {
        const field = segments.at(-1);
        assert.match(
            rules,
            new RegExp(`(?:\\.|["'])${field}\\b`, "u"),
            `lib/snapshot-reader.js no longer reads ${field}; drop it from this gate `
            + "or restore the read",
        );
    }
});

test("the panel's snapshot version is the version the schema pins", (t) => {
    const schema = readServiceJson(SCHEMA_PATH);
    if (schema === null) {
        t.skip(SKIP_REASON);
        return;
    }
    assert.equal(
        schema.properties.version.const,
        SnapshotReader.SNAPSHOT_VERSION,
        "the panel refuses every document the runtime publishes",
    );
});

// The panel refuses a document that omits a member its figures come out of,
// which is only safe while the runtime is obliged to publish that member. A
// demand for something the schema makes optional would report every runtime
// that legitimately leaves it out as malformed.
test("every member the panel demands is one the schema requires", (t) => {
    const schema = readServiceJson(SCHEMA_PATH);
    if (schema === null) {
        t.skip(SKIP_REASON);
        return;
    }
    for (const {name} of SnapshotReader.REQUIRED_MEMBERS) {
        assert.ok(
            schema.required.includes(name),
            `the panel refuses a snapshot without ${name}, which the schema does not require`,
        );
    }
    for (const name of SnapshotReader.REQUIRED_COUNTS) {
        assert.ok(
            schema.properties.metrics.required.includes(name),
            `the panel refuses a snapshot without metrics.${name}, `
            + "which the schema does not require",
        );
    }
});

// The panel names one device: the first available one in the runtime's own
// preference order. Ordering them differently here would label the desk with a
// device the scheduler would not have chosen.
test("the panel's backend order is the runtime's routing hierarchy", (t) => {
    const discovery = readServiceText("src/omnitensor/discovery.py");
    if (discovery === null) {
        t.skip(SKIP_REASON);
        return;
    }
    const match = /^BACKENDS = \((?<backends>[^)]*)\)$/mu.exec(discovery);
    assert.notEqual(match, null, "discovery.py no longer declares BACKENDS");
    const backends = [...match.groups.backends.matchAll(/"(?<name>[a-z]+)"/gu)]
        .map((entry) => entry.groups.name);
    assert.deepEqual(
        [...SnapshotReader.BACKEND_ORDER],
        backends,
        "the panel and the runtime disagree on which accelerator is preferred",
    );
});

// OMNI-0478. The active service publishes on change. Its authenticated reply
// and its snapshot must describe the same invocation, including at the age boundary.
test("only the originating live peer confirms a bound snapshot of any age", (t) => {
    const snapshot = readServiceJson(SCHEMA_PATH);
    const capabilities = readServiceJson("schemas/runtime-capabilities.schema.json");
    if (snapshot === null || capabilities === null) {
        t.skip(SKIP_REASON);
        return;
    }
    const token = "bc".repeat(16);
    for (const schema of [snapshot, capabilities]) {
        assert.match(token, new RegExp(schema.properties.publisherInstance.pattern, "u"));
    }
    const input = {
        version: 1, generatedAt: 1, publisherInstance: token, devices: [], profiles: {},
        metrics: {queueDepth: 0, runningProfiles: 0}, alerts: [], policy: {paused: false},
    };
    for (const now of [1, 15001, 86400001]) {
        assert.equal(SnapshotReader.stateFromDocument(input, now, (id) => id === token).runtime, "connected");
        assert.equal(SnapshotReader.stateFromDocument(input, now, () => false).runtime, "stale");
    }
});

// The runtime removed every ceiling on what a person is told back
// (omnitensor OMNI-0398): a joined multi-backend reason arrives whole, and
// this applet lays reasons into tooltips and accessible names, which wrap.
// Pinned so a future mirror of the schema cannot quietly reintroduce a
// bound the runtime no longer states (OMNI-0502).
test("the device reason declares no ceiling", () => {
    const schema = readServiceJson(SCHEMA_PATH);
    const reason = declaredAt(schema, [
        "properties", "devices", "items", "properties", "reason",
    ]);
    assert.ok(reason, "the schema declares the reason field");
    assert.equal(reason.maxLength, undefined);
});

// XTPU-0289: the panel shows a running calibration (omnitensor OMNI-0706).
// The block is optional — a runtime that cannot calibrate leaves it out — and
// `active` is null when nothing calibrates, so the reader must read both as
// "no calibration" rather than refusing the document. The words it reads as
// stopping must be words the runtime can publish.
test("the calibration the panel reads is optional, nullable, and in the schema's words", (t) => {
    const schema = readServiceJson(SCHEMA_PATH);
    if (schema === null) {
        t.skip(SKIP_REASON);
        return;
    }
    assert.equal(schema.required.includes("calibrations"), false);
    assert.equal(
        SnapshotReader.REQUIRED_MEMBERS.some(({name}) => name === "calibrations"),
        false,
    );
    const active = declaredAt(schema, ["properties", "calibrations", "properties", "active"]);
    assert.ok(active.anyOf.some((shape) => shape.type === "null"));
    const states = active.anyOf[0].properties.state.enum;
    for (const word of SnapshotReader.STOPPING_CALIBRATION) {
        assert.ok(states.includes(word), `the runtime never publishes calibration state ${word}`);
    }
    assert.ok(states.includes("running"));
    assert.deepEqual(
        [...active.anyOf[0].required].sort(),
        ["caseCount", "casesDone", "modelCount", "modelId", "modelIndex", "state", "workloadId"],
    );
});
