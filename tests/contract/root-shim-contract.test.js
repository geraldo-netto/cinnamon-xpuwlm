"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const Package = require("../../scripts/package-applet.js");

// Cinnamon resolves a nested CommonJS import from the applet root rather than
// from the importing file's directory, so a module in lib/ that another module
// in lib/ requires needs a same-name shim at the root. The runtime contract needs this bridge:
// the snapshot reader imports its generated contract. The shims are derived from the require graph
// rather than listed, so this gate keeps them exact as the tree shrinks. A
// root module that only re-exports lib/ for some other caller is not allowed.

function rootJavaScript() {
    return fs.readdirSync(Package.payloadRoot, {withFileTypes: true})
        .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
        .map((entry) => entry.name)
        .filter((name) => name !== "applet.js")
        .sort(Package.compareText);
}

function shimSource(basename) {
    return [
        "\"use strict\";",
        "",
        "// Cinnamon resolves nested CommonJS imports from the applet root.",
        `module.exports = require("./lib/${basename}");`,
        "",
    ].join("\n");
}

test("root shim inventory is exactly the production bridges", () => {
    const graph = Package.productionRequireGraph(Package.payloadRoot);
    assert.deepEqual(rootJavaScript(), [...graph.rootShims].sort(Package.compareText));
});

test("the snapshot reader imports its generated contract through the Cinnamon root", () => {
    const graph = Package.productionRequireGraph(Package.payloadRoot);
    assert.deepEqual([...graph.rootShims], ["runtime-contract.js"]);
    assert.deepEqual(rootJavaScript(), ["runtime-contract.js"]);
});

test("every maintained root shim has exact role bytes and its same-name target", {
    skip: process.env.XPUWLM_MUTATION_RUN === "1"
        ? "Stryker instruments the production shim bytes"
        : false,
}, () => {
    const graph = Package.productionRequireGraph(Package.payloadRoot);
    for (const basename of graph.rootShims) {
        const shimPath = path.join(Package.payloadRoot, basename);
        const targetPath = path.join(Package.payloadRoot, "lib", basename);
        assert.equal(fs.lstatSync(shimPath).isFile(), true, basename);
        assert.equal(fs.lstatSync(targetPath).isFile(), true, `lib/${basename}`);
        assert.equal(fs.readFileSync(shimPath, "utf8"), shimSource(basename), basename);
        assert.deepEqual(Package.sourceRequires(fs.readFileSync(shimPath, "utf8"), basename), [
            `./lib/${basename}`,
        ]);
    }
});
