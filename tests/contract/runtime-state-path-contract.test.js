"use strict";

const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {omnitensorRepository} = require("../helpers/sibling-repository.js");

const RuntimeContract = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/runtime-contract.js");
const SHARED_SNAPSHOT_PATH = RuntimeContract.snapshotPath;
const SERVICE_OVERRIDE = RuntimeContract.snapshotEnvironment;

const repositoryRoot = path.resolve(__dirname, "../..");
const appletRoot = path.join(repositoryRoot, "files/cinnamon-xpuwlm@geraldo-netto");

function readText(...segments) {
    return fs.readFileSync(path.join(...segments), "utf8");
}

const service = omnitensorRepository();

test("the applet defaults to the agreed runtime snapshot path", () => {
    const settings = JSON.parse(readText(appletRoot, "settings-schema.json"));
    assert.equal(settings["runtime-state-path"].default, SHARED_SNAPSHOT_PATH);
    assert.equal(
        readText(repositoryRoot, "docs/applet.md").includes(SHARED_SNAPSHOT_PATH.slice(2)),
        true,
        "the documented path must match the shipped default",
    );
});

test("the applet documents both names an operator has to change to move the file", () => {
    const documentation = readText(repositoryRoot, "docs/applet.md");
    assert.equal(
        documentation.includes(SERVICE_OVERRIDE),
        true,
        `docs/applet.md must name ${SERVICE_OVERRIDE}, the only way to move the service side`,
    );
    assert.equal(
        documentation.includes("runtime-state-path"),
        true,
        "docs/applet.md must name the applet setting that has to match it",
    );
});

// An operator installing the service reads the service's own guide, not the
// applet's. Documenting the two-sided edit only here left the variable
// discoverable exclusively from the side that cannot set it.
test("the service installation guide names the variable that moves the file", (t) => {
    const guide = "docs/installation.md";
    const text = service.readText(guide);
    if (text === null) {
        t.skip(service.skipReason);
        return;
    }
    assert.equal(
        text.includes(SERVICE_OVERRIDE),
        true,
        `${guide} must name ${SERVICE_OVERRIDE}, not only the file it defaults to`,
    );
    assert.equal(
        text.includes("runtime-state-path"),
        true,
        `${guide} must name the applet setting that has to be changed with it`,
    );
});

test("the packaged reader contract matches the canonical exporter byte for byte", (t) => {
    if (service.resolve("src/omnitensor/client_contract.py") === null) {
        t.skip(service.skipReason);
        return;
    }
    const generated = execFileSync("python3", ["-m", "omnitensor.client_contract"], {
        encoding: "utf8",
        env: {...process.env, PYTHONPATH: path.join(service.root, "src")},
    });
    assert.equal(readText(appletRoot, "lib/runtime-contract.js"), generated);
});

test("the idle heartbeat the stale margin is built on is the runtime's own (XTPU-0273)", (t) => {
    if (service.resolve("src/omnitensor/publish_loop.py") === null) {
        t.skip(service.skipReason);
        return;
    }
    const SnapshotReader = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/snapshot-reader.js");
    const seconds = execFileSync(
        "python3",
        ["-c", "from omnitensor.publish_loop import IDLE_PUBLISH_INTERVAL_S as s; print(s)"],
        {encoding: "utf8", env: {...process.env, PYTHONPATH: path.join(service.root, "src")}},
    );
    assert.equal(SnapshotReader.IDLE_HEARTBEAT_MS, Number(seconds) * 1000);
});

test("the loaded pace the panel polls at is the runtime's own publish interval (XTPU-0218)", (t) => {
    if (service.resolve("src/omnitensor/service.py") === null) {
        t.skip(service.skipReason);
        return;
    }
    const Reader = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/snapshot-reader.js");
    const source = readText(service.root, "src/omnitensor/service.py");
    const match = /^PUBLISH_INTERVAL_S = (?<seconds>[0-9.]+)$/mu.exec(source);

    assert.notEqual(match, null, "service.py no longer declares PUBLISH_INTERVAL_S");
    assert.equal(Reader.LOADED_PUBLISH_SECONDS, Number(match.groups.seconds));
});
