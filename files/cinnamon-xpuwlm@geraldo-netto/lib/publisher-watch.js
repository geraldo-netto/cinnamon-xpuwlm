"use strict";

function openWatch(environment, command, ready, closed) {
    const {Gio, GLib} = environment;
    const flags = Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE;
    const child = Gio.Subprocess.new([command, "watch-publisher"], flags);
    const cancel = new Gio.Cancellable();
    let input;
    try {
        input = new Gio.DataInputStream({base_stream: child.get_stdout_pipe()});
        input.read_line_async(GLib.PRIORITY_DEFAULT, cancel, (stream, result) => {
            try {
                const [line] = stream.read_line_finish_utf8(result);
                ready(line);
            } catch {
                ready(null);
            }
        });
        child.wait_async(null, (process, result) => {
            try {
                process.wait_finish(result);
            } catch {
                // Losing the process watch also invalidates the identity.
                child.force_exit();
            } finally {
                cancel.cancel();
                closed();
            }
        });
    } catch (error) {
        cancel.cancel();
        child.force_exit();
        throw error;
    }
    return () => {
        cancel.cancel();
        child.force_exit();
    };
}

function createWatch(start, changed, now) {
    let current = null;
    let requested = null;
    let retryAt = 0;
    function stop() {
        const old = current;
        current = null;
        old?.stop?.();
    }
    function begin(token) {
        stop();
        requested = token;
        const observation = {live: false, stop: null};
        current = observation;
        try {
            observation.stop = start((identity) => {
                if (current === observation && identity === token) {
                    observation.live = true;
                    changed();
                }
            }, () => {
                if (current === observation) {
                    current = null;
                    retryAt = now() + 15000;
                    if (observation.live) {
                        changed();
                    }
                }
            });
            if (current !== observation) {
                observation.stop();
            }
        } catch {
            current = null;
            retryAt = now() + 15000;
        }
    }
    function confirm(token) {
        if (requested !== token || (current === null && now() >= retryAt)) {
            begin(token);
        }
        return current?.live === true;
    }
    return {confirm, stop};
}

module.exports = {createWatch, openWatch};
