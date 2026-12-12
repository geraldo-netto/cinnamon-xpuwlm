"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {clientRepository} = require("../helpers/sibling-repository.js");

// The installer reads the generated runtime contract from the installed applet.
const repositoryRoot = path.resolve(__dirname, "../..");
const UUID = "cinnamon-xpuwlm@geraldo-netto";
const appletRoot = path.join(repositoryRoot, "files", UUID);
const READER_RELATIVE_PATH = "lib/runtime-contract.js";
const SnapshotReader = require(path.join(appletRoot, "lib/snapshot-reader.js"));

const client = clientRepository();
const SKIP_REASON = client.skipReason;

const DECLARATION = /"snapshotVersion"\s*:\s*(\d+)\s*[,}]/u;

function readerSource() {
    return fs.readFileSync(path.join(appletRoot, READER_RELATIVE_PATH), "utf8");
}

test("the pinned snapshot version is declared where a reader can find it", () => {
    const found = DECLARATION.exec(readerSource());
    assert.ok(
        found,
        `${READER_RELATIVE_PATH} must declare the generated snapshotVersion`,
    );
    // And the literal is the value the module exports: a declaration the
    // installer can read but the panel does not use would report a version
    // nothing draws with.
    assert.equal(Number(found[1]), SnapshotReader.SNAPSHOT_VERSION);
});

test("the installer's own path and pattern still resolve this payload", (t) => {
    const installer = client.readText("src/xpuwlm/runtime/installation.py");
    if (installer === null) {
        t.skip(SKIP_REASON);
        return;
    }

    // Read from the installer rather than restated, so a change to either side
    // of this agreement is what fails rather than a copy of it kept here.
    const appletReader = /APPLET_READER\s*=\s*\(?\s*"([^"]+)"/u.exec(installer);
    assert.ok(appletReader, "the installer no longer names an applet reader path");
    assert.equal(
        appletReader[1].endsWith(`/${UUID}/${READER_RELATIVE_PATH}`),
        true,
        `the installer reads ${appletReader[1]}, which this payload does not install`,
    );

    const pinned = /PINNED_VERSION\s*=\s*re\.compile\(\s*r'([^']+)'/u.exec(installer);
    assert.ok(pinned, "the installer no longer compiles a pinned-version pattern");
    const found = new RegExp(pinned[1], "u").exec(readerSource());
    assert.ok(found, `the installer's pattern ${pinned[1]} finds no version in this payload`);
    assert.equal(Number(found[1]), SnapshotReader.SNAPSHOT_VERSION);
});
