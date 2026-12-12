"use strict";

const LABELS = new Map([
    ["keep", "Keep current layout"], ["tile-left", "Tile left"],
    ["tile-right", "Tile right"], ["maximize", "Maximize"],
    ["move-next-workspace", "Move to next workspace"],
]);

function proposalFor(value, token) {
    if (value?.version !== 1 || value.contextToken !== token || Object.keys(value).length !== 3) {
        return null;
    }
    return LABELS.has(value.suggestion) ? value.suggestion : null;
}

// Each pending request owns a window object, a focus subscription and one client process.
// Releasing the request revokes its callbacks before disconnecting either source.
function createLayout(ports) {
    let publisher = null;
    let pending = null;

    function clear() {
        const old = pending;
        pending = null;
        if (old) {
            try {
                old.unwatch?.();
            } finally {
                old.stop?.();
            }
        }
        ports.changed();
    }

    function sync(identity) {
        if (publisher !== identity) {
            publisher = identity;
            clear();
        }
    }

    function received(owner, value) {
        if (pending !== owner) {
            return;
        }
        owner.stop = null; // The process finished before delivering this callback.
        owner.action = proposalFor(value, owner.token);
        if (!owner.action || ports.focused() !== owner.window) {
            clear();
            ports.report("No current layout proposal is available.");
            return;
        }
        owner.offer = {
            label: `Apply suggestion: ${LABELS.get(owner.action)}`,
            confirm: () => confirm(owner),
        };
        ports.changed();
    }

    function begin(window) {
        const owner = {window, token: ports.token(), action: null, stop: null, unwatch: null};
        pending = owner;
        try {
            owner.unwatch = ports.watch(() => {
                if (pending === owner && ports.focused() !== window) {
                    clear();
                }
            });
            owner.stop = ports.request(owner.token, (value) => received(owner, value));
        } catch {
            clear();
            ports.report("Could not request a layout proposal.");
            return;
        }
        ports.changed();
    }

    function confirm(owner) {
        if (pending !== owner) {
            return;
        }
        clear();
        if (ports.focused() !== owner.window) {
            return;
        }
        try {
            if (ports.apply(owner.window, owner.action)) {
                return;
            }
        } catch {
            // A compositor can reject a window which is already unmanaging.
        }
        ports.report("This layout action is unavailable for the focused window.");
    }

    function activate() {
        if (!publisher) {
            return;
        }
        const window = ports.focused();
        if (pending) {
            clear(); // This button only requests or dismisses. It never applies a proposal.
        } else if (window) {
            begin(window);
        } else {
            ports.report("Focus a window before requesting a layout suggestion.");
        }
    }

    function label() {
        if (!publisher) {
            return null;
        }
        if (!pending) {
            return "Suggest layout for focused window";
        }
        return pending.action ? "Dismiss layout suggestion" : "Cancel layout request";
    }
    return {sync, activate, label, offer: () => pending?.offer || null};
}

function applyLayout(window, action, display, workspaces, meta) {
    switch (action) {
        case "keep":
            return true;
        case "maximize":
            if (!window.can_maximize()) {
                return false;
            }
            window.maximize(meta.MaximizeFlags.BOTH);
            return true;
        case "tile-left":
        case "tile-right":
            display.push_tile(window, action === "tile-left" ? meta.MotionDirection.LEFT : meta.MotionDirection.RIGHT);
            return true;
        case "move-next-workspace":
            return moveToNext(window, workspaces);
        default:
            return false;
    }
}

function moveToNext(window, workspaces) {
    const current = window.get_workspace();
    if (!current || window.is_on_all_workspaces()) {
        return false;
    }
    const next = current.index() + 1;
    if (next >= workspaces.n_workspaces) {
        return false;
    }
    window.change_workspace(workspaces.get_workspace_by_index(next));
    return true;
}

function requestProposal(environment, command, token, done) {
    const {Gio} = environment;
    const child = Gio.Subprocess.new([command, "--json", "suggest-layout", token], Gio.SubprocessFlags.STDOUT_PIPE);
    let running = true;
    function stop() {
        if (running) {
            child.send_signal(2); // xpuwlm's interrupt handler cancels the submitted job.
        }
    }
    try {
        child.communicate_utf8_async(null, null, (process, result) => {
            running = false;
            let value = null;
            try {
                const [, output] = process.communicate_utf8_finish(result);
                if (process.get_successful()) {
                    value = JSON.parse(output);
                }
            } catch {
                // Refused or lost peer. The controller discards this proposal.
            }
            done(value);
        });
    } catch (error) {
        stop();
        throw error;
    }
    return stop;
}

module.exports = {applyLayout, createLayout, requestProposal};
