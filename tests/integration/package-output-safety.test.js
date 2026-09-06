"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {createRequire} = require("node:module");
const test = require("node:test");
const vm = require("node:vm");

const Package = require("../../scripts/package-applet.js");
const script = require.resolve("../../scripts/package-applet.js");
const repository = path.resolve(__dirname, "../..");

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "xpuwlm-output-safety-"));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const project = path.join(root, "project");
    const payload = path.join(project, "files", Package.UUID);
    fs.cpSync(Package.payloadRoot, payload, {recursive: true});
    for (const name of Package.SPICE_METADATA_FILES) {
        fs.copyFileSync(path.join(repository, name), path.join(project, name));
    }
    // Execute the checked-in packager with its default roots in the fixture.
    // Keep its source filename so scoped V8 coverage measures these branches.
    const context = {
        require: createRequire(script), module: {exports: {}}, Buffer,
        __dirname: path.join(project, "scripts"),
    };
    vm.runInNewContext(fs.readFileSync(script, "utf8"), context, {filename: script});
    const checksums = Package.buildChecksums(payload);
    const metadata = Package.buildChecksums(project, Package.SPICE_METADATA_FILES);
    return {root, project, payload, packager: context.module.exports, assertSources() {
        assert.equal(Package.buildChecksums(payload), checksums);
        assert.equal(Package.buildChecksums(project, Package.SPICE_METADATA_FILES), metadata);
    }};
}

test("property: payload staging refuses source aliases, ancestors and descendants", (t) => {
    for (const relative of ["", "new/nested", ".."]) {
        const {root, payload, assertSources} = fixture(t);
        const alias = path.join(root, "alias");
        fs.symlinkSync(payload, alias);
        assert.throws(() => Package.stagePayload(payload, path.join(alias, relative)), /overlaps.*source/u);
        assertSources();
    }
});

test("Spice staging refuses aliases of its payload and metadata sources", (t) => {
    for (const destination of ["", "README.md", `files/${Package.UUID}`, `files/${Package.UUID}/new`]) {
        const {root, project, payload, assertSources} = fixture(t);
        const alias = path.join(root, "alias");
        fs.symlinkSync(project, alias);
        assert.throws(() => Package.stageSpiceRelease(project, payload, path.join(alias, destination)),
            /overlaps.*source/u);
        assertSources();
    }
});

test("stage, pack and spice reject a default dist that aliases the source files", (t) => {
    for (const command of ["stage", "pack", "spice"]) {
        const {project, packager, assertSources} = fixture(t);
        fs.symlinkSync("files", path.join(project, "dist"));
        assert.throws(() => packager.runCommand([command], () => {}), /overlaps.*source/u);
        assertSources();
        assert.deepEqual(fs.readdirSync(path.join(project, "files")), [Package.UUID]);
    }
});

const OUTPUT_ALIASES = [
    {name: Package.UUID, target: `files/${Package.UUID}`, commands: ["stage", "pack"]},
    {name: "spices", target: "files", commands: ["spice", "pack"]},
    {name: `spices/${Package.UUID}`, target: `files/${Package.UUID}`, commands: ["spice", "pack"]},
    {name: `${Package.UUID}.SHA256SUMS`, target: "README.md", commands: ["stage", "pack"]},
    {name: `${Package.UUID}.tar`, target: "README.md", commands: ["pack"]},
    {name: `${Package.UUID}.tar.sha256`, target: "README.md", commands: ["pack"]},
];

test("packaging preflights every output alias before changing any release artifact", (t) => {
    for (const {name, target, commands} of OUTPUT_ALIASES) {
        for (const command of commands) {
            const {project, packager, assertSources} = fixture(t);
            const dist = path.join(project, "dist");
            fs.mkdirSync(path.dirname(path.join(dist, name)), {recursive: true});
            const digest = path.join(dist, `${Package.UUID}.tar.sha256`);
            if (name !== path.basename(digest)) {
                fs.writeFileSync(digest, "previous release digest");
            }
            const alias = path.join(dist, name);
            fs.symlinkSync(path.join(project, target), alias);
            fs.chmodSync(dist, 0o700);
            const previousDigest = fs.readFileSync(digest, "utf8");
            const previousEntries = fs.readdirSync(dist).sort();

            assert.throws(() => packager.runCommand([command], () => {}), /overlaps.*source/u,
                `${command}: ${name}`);
            assertSources();
            assert.equal(fs.lstatSync(alias).isSymbolicLink(), true);
            assert.equal(fs.readFileSync(digest, "utf8"), previousDigest);
            assert.deepEqual(fs.readdirSync(dist).sort(), previousEntries);
            assert.equal(fs.statSync(dist).mode & 0o777, 0o700);
        }
    }
});

test("packaging allows safe symlinked ancestors and similarly prefixed sibling destinations", (t) => {
    for (const command of ["stage", "pack", "spice"]) {
        const {root, project, payload, packager, assertSources} = fixture(t);
        const sibling = `${payload}-output`;
        fs.mkdirSync(sibling);
        const alias = path.join(root, "alias");
        fs.symlinkSync(sibling, alias);
        const dist = path.join(alias, "new", "nested");
        assert.equal(packager.runCommand([command], () => {}, dist), 0);
        const staged = command === "spice"
            ? path.join(dist, "spices", Package.UUID, "files", Package.UUID)
            : path.join(dist, Package.UUID);
        assert.equal(Package.buildChecksums(staged), Package.buildChecksums(payload));
        assert.equal(fs.existsSync(path.join(project, "dist")), false);
        assertSources();
    }
});

test("an unresolvable output ancestor fails without modifying source files", (t) => {
    const {root, payload, assertSources} = fixture(t);
    const loop = path.join(root, "loop");
    fs.symlinkSync("loop", loop);
    assert.throws(() => Package.stagePayload(payload, path.join(loop, "nested")), {code: "ELOOP"});
    assertSources();
});
