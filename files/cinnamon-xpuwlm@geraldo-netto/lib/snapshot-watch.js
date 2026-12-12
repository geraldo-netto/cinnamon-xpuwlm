"use strict";

// Watching the snapshot's directory, so a new publish is read when it lands
// (XTPU-0218).
//
// The panel's timer runs at the runtime's pace (`snapshot-reader.js`
// `pollSeconds`): every two seconds while work is in hand, every five when
// idle. A slower idle timer alone would leave a job started on an idle desk
// off the panel for up to five seconds. The runtime publishes by renaming a
// finished file into place, and that rename is watched here; the timer stays
// as the staleness check, because a runtime that stops publishing produces no
// file event at all.

function splitPath(target) {
    const slash = target.lastIndexOf("/");
    return {directory: target.slice(0, slash) || "/", name: target.slice(slash + 1)};
}

// One directory monitor, reporting only events about the snapshot's own name.
// Moves are watched as such so the runtime's rename-into-place arrives as one
// event naming the file, rather than a delete and a create of a temporary.
function openSnapshotMonitor(environment, target, changed) {
    const {Gio} = environment;
    const {directory, name} = splitPath(target);
    const monitor = Gio.File.new_for_path(directory).monitor_directory(
        Gio.FileMonitorFlags.WATCH_MOVES,
        null,
    );
    const named = (file) => file !== null && file !== undefined && file.get_basename() === name;
    const handler = monitor.connect("changed", (_monitor, file, other) => {
        if (named(file) || named(other)) {
            changed();
        }
    });
    return () => {
        monitor.disconnect(handler);
        monitor.cancel();
    };
}

// The watch follows the path the panel reads. A path that cannot be watched
// leaves the timer doing all the work, which is slower and still correct; it is
// tried again on the next read, and said once per path rather than once a tick.
function createSnapshotWatch(open, changed, logger) {
    let watched = null;
    let stop = null;
    let warned = null;
    function release() {
        const old = stop;
        stop = null;
        old?.();
    }
    return {
        watch(target) {
            if (target === watched) {
                return;
            }
            release();
            try {
                stop = open(target, changed);
                watched = target;
            } catch (error) {
                watched = null;
                if (warned !== target) {
                    warned = target;
                    logger?.warn(`cannot watch ${target} for new snapshots; polling only: ${error}`);
                }
            }
        },
        stop() {
            release();
            watched = null;
        },
    };
}

module.exports = {
    createSnapshotWatch,
    openSnapshotMonitor,
};
