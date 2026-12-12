"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createWatch, openWatch} = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/publisher-watch.js");

test("only the requested live connection can confirm a snapshot", () => {
    const calls = [];
    let clock = 0;
    let changes = 0;
    const watch = createWatch((ready, closed) => {
        const observation = {ready, closed, stopped: false};
        calls.push(observation);
        return () => { observation.stopped = true; };
    }, () => { changes += 1; }, () => clock);
    assert.equal(watch.confirm("one"), false);
    calls[0].ready("other");
    assert.equal(watch.confirm("one"), false);
    calls[0].ready("one");
    assert.equal(watch.confirm("one"), true);
    assert.equal(watch.confirm("two"), false);
    assert.equal(calls[0].stopped, true);
    calls[0].closed();
    calls[0].ready("one");
    assert.equal(changes, 1);
    calls[1].ready("two");
    calls[1].closed();
    assert.equal(changes, 3);
    assert.equal(watch.confirm("two"), false);
    assert.equal(calls.length, 2);
    clock = 15000;
    watch.confirm("two");
    assert.equal(calls.length, 3);
    watch.stop();
    calls[2].ready("two");
    calls[2].closed();
    assert.equal(changes, 3);
});

test("launcher failure backs off and leaves the snapshot unconfirmed", () => {
    let calls = 0;
    const watch = createWatch(() => { calls += 1; throw new Error("unavailable"); },
        assert.fail, () => 1);
    assert.equal(watch.confirm("one"), false);
    assert.equal(watch.confirm("one"), false);
    assert.equal(calls, 1);
});

function gioWatch(failure) {
    const events = [];
    const child = {
        get_stdout_pipe: () => ({}),
        wait_async(_cancel, callback) { this.finish = callback; },
        wait_finish() { if (failure === "wait") { throw new Error("wait failed"); } },
        force_exit() { events.push("stop"); },
    };
    class DataInputStream {
        read_line_async(_priority, _cancel, callback) {
            if (failure === "arm") { throw new Error("cannot arm"); }
            child.line = () => callback(this, {});
        }
        read_line_finish_utf8() {
            if (failure === "decode") { throw new Error("bad bytes"); }
            return ["id"];
        }
    }
    const Gio = {
        SubprocessFlags: {STDIN_PIPE: 1, STDOUT_PIPE: 2},
        Subprocess: {new(argv, flags) {
            assert.deepEqual(argv, ["/test/xpuwlm", "watch-publisher"]);
            assert.equal(flags, 3);
            return child;
        }},
        Cancellable: class { cancel() { events.push("cancel"); } },
        DataInputStream,
    };
    return {start: () => openWatch({Gio, GLib: {PRIORITY_DEFAULT: 0}}, "/test/xpuwlm",
        (token) => events.push(token), () => events.push("closed")), events, child};
}

for (const failure of ["none", "decode", "wait"]) {
    test(`native watch releases its process and read on ${failure}`, () => {
        const {start, events, child} = gioWatch(failure);
        const stop = start();
        child.line();
        assert.equal(events.shift(), failure === "decode" ? null : "id");
        child.finish(child, {});
        assert.deepEqual(events.splice(0), failure === "wait"
            ? ["stop", "cancel", "closed"] : ["cancel", "closed"]);
        stop();
        assert.deepEqual(events, ["cancel", "stop"]);
    });
}
test("a failed native read registration releases the child", () => {
    const {start, events} = gioWatch("arm");
    assert.throws(start, /cannot arm/u);
    assert.deepEqual(events, ["cancel", "stop"]);
});

test("teardown during startup releases the process once its handle arrives", () => {
    let stops = 0;
    const watch = createWatch((ready) => {
        ready("id");
        return () => { stops += 1; };
    }, () => watch.stop(), () => 0);
    assert.equal(watch.confirm("id"), false);
    assert.equal(stops, 1);
});
