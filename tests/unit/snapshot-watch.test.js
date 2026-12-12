"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const Cadence = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/snapshot-watch.js");

function fakeGio() {
    const made = [];
    const Gio = {
        FileMonitorFlags: {WATCH_MOVES: 8},
        File: {
            new_for_path(directory) {
                return {
                    monitor_directory(flags, cancellable) {
                        const monitor = {
                            directory, flags, cancellable, handlers: new Map(), cancelled: false,
                            connect(signal, handler) {
                                monitor.handlers.set(signal, handler);
                                return 7;
                            },
                            disconnect(id) {
                                monitor.disconnected = id;
                            },
                            cancel() {
                                monitor.cancelled = true;
                            },
                        };
                        made.push(monitor);
                        return monitor;
                    },
                };
            },
        },
    };
    return {Gio, made};
}

const named = (name) => ({get_basename: () => name});

test("the snapshot's directory is watched for moves, and only its own name counts", () => {
    const {Gio, made} = fakeGio();
    let changed = 0;
    const stop = Cadence.openSnapshotMonitor({Gio}, "/home/t/.local/state/x/state.json", () => {
        changed += 1;
    });
    const [monitor] = made;
    const fire = monitor.handlers.get("changed");

    assert.equal(monitor.directory, "/home/t/.local/state/x");
    assert.equal(monitor.flags, Gio.FileMonitorFlags.WATCH_MOVES);
    fire(monitor, named("state.json.tmp"), null);
    assert.equal(changed, 0);
    fire(monitor, named("state.json.tmp"), named("state.json"));
    fire(monitor, named("state.json"), undefined);
    assert.equal(changed, 2);

    stop();
    assert.deepEqual([monitor.disconnected, monitor.cancelled], [7, true]);
});

test("a file at the root is watched in the root", () => {
    const {Gio, made} = fakeGio();
    Cadence.openSnapshotMonitor({Gio}, "/state.json", () => {});

    assert.equal(made[0].directory, "/");
});

test("the watch follows the path, re-arming only when it changes", () => {
    const opened = [];
    const stopped = [];
    const watch = Cadence.createSnapshotWatch((target) => {
        opened.push(target);
        return () => stopped.push(target);
    }, () => {}, null);

    watch.watch("/a/state.json");
    watch.watch("/a/state.json");
    watch.watch("/b/state.json");
    watch.stop();
    watch.stop();

    assert.deepEqual(opened, ["/a/state.json", "/b/state.json"]);
    assert.deepEqual(stopped, ["/a/state.json", "/b/state.json"]);
});

test("a path that cannot be watched leaves polling, says so once, and is retried", () => {
    const warnings = [];
    let attempts = 0;
    const watch = Cadence.createSnapshotWatch(() => {
        attempts += 1;
        if (attempts < 3) {
            throw new Error("no inotify");
        }
        return () => {};
    }, () => {}, {warn: (message) => warnings.push(message)});

    watch.watch("/a/state.json");
    watch.watch("/a/state.json");
    watch.watch("/a/state.json");
    watch.watch("/a/state.json");

    assert.equal(attempts, 3, "retried until it took, then left alone");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /cannot watch \/a\/state\.json .*polling only/u);
});
