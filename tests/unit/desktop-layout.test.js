"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createLayout, applyLayout, requestProposal} = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/desktop-layout.js");

function fixture(overrides = {}) {
    const original = {};
    let focus = original;
    let watcher = null;
    const calls = [];
    const queries = [];
    const notices = [];
    const layout = createLayout({
        focused: () => focus, token: () => "ab".repeat(16),
        watch: (fn) => { watcher = fn; return () => { watcher = null; }; },
        request: (token, done) => {
            const query = {token, done, stopped: false};
            queries.push(query);
            return () => { query.stopped = true; };
        },
        apply: (window, action) => { calls.push([window, action]); return true; },
        changed() {}, report: (message) => notices.push(message), ...overrides,
    });
    function move(next) { focus = next; watcher?.(); }
    return {layout, original, queries, calls, move, notices};
}

test("OMNI-0114 only a second user activation applies a matching one-shot proposal", () => {
    const f = fixture();
    f.layout.activate();
    assert.equal(f.queries.length, 0);
    f.layout.sync("service");
    f.layout.activate();
    const [q] = f.queries;
    q.done({version: 1, contextToken: q.token, suggestion: "tile-left"});
    assert.equal(f.calls.length, 0);
    const offer = f.layout.offer();
    assert.match(offer.label, /Tile left/u);
    offer.confirm();
    offer.confirm();
    assert.deepEqual(f.calls, [[f.original, "tile-left"]]);
    q.done({version: 1, contextToken: q.token, suggestion: "maximize"});
    assert.equal(f.calls.length, 1);
});

test("focus, publisher and applet loss invalidate even a late callback", () => {
    for (const reason of ["focus", "publisher", "teardown"]) {
        const f = fixture();
        f.layout.sync("service");
        f.layout.activate();
        const [q] = f.queries;
        if (reason === "focus") { f.move({}); f.move(f.original); }
        if (reason === "publisher") { f.layout.sync("next"); }
        if (reason === "teardown") { f.layout.sync(null); }
        q.done({version: 1, contextToken: q.token, suggestion: "maximize"});
        assert.equal(q.stopped, true);
        assert.equal(f.calls.length, 0);
        assert.doesNotMatch(f.layout.label() || "", /Apply/u);
    }
});

test("malformed, reused or unbound proposals cannot name actions", () => {
    for (const value of [null, {}, {suggestion: "constructor"}, {version: 2},
        {version: 1, contextToken: "cd".repeat(16), suggestion: "keep"},
        {version: 1, contextToken: "ab".repeat(16), suggestion: "exec"}]) {
        const f = fixture();
        f.layout.sync("service");
        f.layout.activate();
        f.queries[0].done(value);
        assert.equal(f.calls.length, 0);
        assert.equal(f.notices.length, 1);
        assert.doesNotMatch(f.layout.label(), /Apply/u);
    }
});

test("a missing focused window refuses a new request", () => {
    const f = fixture();
    f.move(null);
    f.layout.sync("service");
    f.layout.activate();
    assert.equal(f.queries.length, 0);
    assert.equal(f.notices.length, 1);
});


test("Muffin adapters receive only the exact captured window and one of the five actions", () => {
    const effects = [];
    const next = {};
    const window = {
        can_maximize: () => true, maximize: (flags) => effects.push(flags),
        get_workspace: () => ({index: () => 0}), is_on_all_workspaces: () => false,
        change_workspace: (workspace) => effects.push(workspace),
    };
    const meta = {MotionDirection: {LEFT: -1, RIGHT: 1}, MaximizeFlags: {BOTH: 3}};
    const display = {push_tile: (target, dir) => effects.push([target, dir])};
    const manager = {n_workspaces: 2, get_workspace_by_index: (i) => i === 1 && next};
    const apply = (action) => applyLayout(window, action, display, manager, meta);
    for (const action of ["keep", "tile-left", "tile-right", "maximize", "move-next-workspace"]) {
        assert.equal(apply(action), true);
    }
    assert.deepEqual(effects, [[window, -1], [window, 1], 3, next]);
    manager.n_workspaces = 1;
    assert.equal(apply("move-next-workspace"), false);
    window.is_on_all_workspaces = () => true;
    assert.equal(apply("move-next-workspace"), false);
    window.can_maximize = () => false;
    assert.equal(apply("maximize"), false);
    assert.equal(apply("close"), false);
    assert.equal(effects.length, 4);
});

test("releasing an active helper interrupts its job and ignores invalid replies", () => {
    let finish;
    let interrupted = 0;
    let result = null;
    const token = "ab".repeat(16);
    const child = {
        send_signal: (s) => { assert.equal(s, 2); interrupted += 1; },
        communicate_utf8_async: (_data, _cancel, cb) => { finish = cb; },
        communicate_utf8_finish: () => [true, "{invalid"],
        get_successful: () => true,
    };
    const Gio = {SubprocessFlags: {STDOUT_PIPE: 4}, Subprocess: {new(argv, flags) {
        assert.deepEqual(argv, ["/client", "--json", "suggest-layout", token]);
        assert.equal(flags, 4);
        return child;
    }}};
    const stop = requestProposal({Gio}, "/client", token, (v) => { result = v; });
    stop();
    finish(child, {});
    assert.equal(result, null);
    stop();
    assert.equal(interrupted, 1);
    child.communicate_utf8_async = () => { throw new Error("pipe"); };
    assert.throws(() => requestProposal({Gio}, "/client", token, () => {}), /pipe/u);
    assert.equal(interrupted, 2);
});


test("clicking Cancel as the result arrives can only dismiss the suggestion", () => {
    const f = fixture();
    f.layout.sync("service");
    f.layout.activate();
    const [q] = f.queries;
    q.done({version: 1, contextToken: q.token, suggestion: "maximize"});
    const old = f.layout.offer();
    f.layout.activate();
    old.confirm();
    assert.deepEqual(f.calls, []);
    assert.equal(f.layout.offer(), null);
});


test("request and application failures are contained and the next request can start", () => {
    const broken = fixture({request() { throw new Error("unavailable"); }});
    broken.layout.sync("service");
    broken.layout.activate();
    assert.equal(broken.notices.length, 1);
    assert.equal(broken.layout.offer(), null);
    const f = fixture({apply: () => false});
    f.layout.sync("service");
    f.layout.activate();
    const [q] = f.queries;
    q.done({version: 1, contextToken: q.token, suggestion: "move-next-workspace"});
    f.layout.offer().confirm();
    assert.equal(f.notices.length, 1);
    assert.equal(f.layout.offer(), null);
});


test("Muffin rejection of a disappearing target consumes the proposal", () => {
    const f = fixture({apply() { throw new Error("window closed"); }});
    f.layout.sync("service");
    f.layout.activate();
    const [q] = f.queries;
    q.done({version: 1, contextToken: q.token, suggestion: "maximize"});
    const offer = f.layout.offer();
    assert.doesNotThrow(offer.confirm);
    offer.confirm();
    assert.equal(f.notices.length, 1);
    assert.equal(f.layout.offer(), null);
});
