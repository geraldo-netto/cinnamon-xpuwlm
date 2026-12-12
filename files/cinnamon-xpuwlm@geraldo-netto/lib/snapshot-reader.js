"use strict";

const RuntimeContract = require("./runtime-contract.js");

// Reading the runtime's published snapshot, for the panel and nothing else.
//
// The helper no longer models the runtime — the Python client does, against
// the canonical schemas with a real schema engine. What survives here is the
// smallest read that can colour an icon and fill a five-line popup: open the
// file the service writes, bound it, parse it, and take the half-dozen fields
// the panel shows. Anything the panel does not draw is not read, not
// validated, and not mirrored.
//
// That is the whole reason this is short where the applet used to carry about
// 2,700 lines of hand-written contract mirrors: a reader that renders five
// fields needs to agree with the writer about five fields.
//
// Device load is deliberately not among them. A panel that reports the
// accelerator's instantaneous busy percentage answers "was it busy the moment
// I looked", which is not the question anyone is asking; the client's Health
// page keeps a minute of samples and shows the ninetieth percentile.

// No ceiling: the runtime dropped its own profile cap, so a snapshot can be
// larger than any number this file could have guessed, and refusing to read it
// would report a working runtime as absent — the failure the panel exists to
// tell apart from a real one.
const MAX_SNAPSHOT_BYTES = null;
// How often an idle runtime republishes its snapshot as proof of life:
// OmniTensor's `publish_loop.IDLE_PUBLISH_INTERVAL_S`, which a contract test
// holds this to. The one number the staleness margin is derived from.
const IDLE_HEARTBEAT_MS = 10000;
// The age fallback applies only to documents without a publisher identity.
// Bound documents are current while the matching invocation answers. Two idle
// heartbeats: one missed publish is a slow desk, two is a runtime that stopped
// (XTPU-0273). It was 15 seconds, five past one heartbeat, which a single
// late publish on a loaded machine could cross.
const STALE_AFTER_MS = 2 * IDLE_HEARTBEAT_MS;
// How often the panel reads, at the runtime's own pace (XTPU-0218). It read
// once a second whatever the runtime was doing, against a service that
// publishes every two seconds under load and every ten when idle. While the
// last reading had work in hand it reads at OmniTensor's
// `service.PUBLISH_INTERVAL_S` (a contract test holds this to it); otherwise
// four times per stale margin, so a stopped runtime is reported within a
// quarter of the margin of turning stale. New work on an idle desk is not
// left to this timer: `snapshot-watch.js` reads it when the file lands.
const LOADED_PUBLISH_SECONDS = 2;
const IDLE_POLL_SECONDS = STALE_AFTER_MS / 4 / 1000;
// The one contract number the panel does check. The canonical schema pins
// `version` to 1, and the deployment order is reader before writer, so a
// document announcing anything else is a runtime this panel is too old to
// read. Saying so is the point: an unrecognised document rendered field by
// field draws a healthy runtime with nothing queued, nothing running and
// nothing to review — the same picture as an idle desk.
const SNAPSHOT_VERSION = RuntimeContract.snapshotVersion;
const RUNTIME_STATE_PATH = RuntimeContract.snapshotPath;

const EMPTY_STATE = Object.freeze({
    runtime: "absent",
    detail: "",
    available: false,
    backend: null,
    reason: "",
    queued: 0,
    running: 0,
    // Unresolved `warning` and `critical` alerts: the ones that take the panel
    // over. Advisories are counted apart and shown without displacing the
    // paused or running state (XTPU-0274).
    attention: 0,
    advisories: 0,
    paused: false,
    // The model calibration in hand (omnitensor OMNI-0706), or null. It is
    // running work like any job — it holds a workload's GPU for as long as it
    // runs — so the panel says so, and names the workload.
    calibration: null,
    generatedAt: null,
    // The file the state was read from, expanded. Carried by the state rather
    // than asked of the applet because it is the answer to "which file", and
    // the state is what the panel draws that answer from.
    source: "",
});

function expandHome(environment, filename) {
    if (typeof filename !== "string" || !filename.startsWith("~/")) {
        return filename;
    }
    return `${environment.GLib.get_home_dir()}/${filename.slice(2)}`;
}

// A path this panel can turn into one place on disk, or a refusal saying so.
//
// `expandHome` knows exactly one shape, and everything else used to go on to
// `Gio.File.new_for_path` unchanged. Gio resolves a relative path against the
// process's working directory — Cinnamon's, which is neither the person's
// shell nor anywhere they can predict — so `state.json` and a bare `~` were
// looked for somewhere nobody chose and drawn as "The runtime is not running",
// with the popup naming the string that was typed rather than the file that
// was opened. Measured under real Gio: both answer `absent`. A configuration
// mistake wearing the costume of an absent service is exactly what the popup's
// Snapshot line exists to prevent, so a path that names no one place is
// refused as one rather than looked for in a place nobody meant.
const UNRESOLVED_PATH_DETAIL = "The runtime snapshot path must start with / or ~/";

function resolvePath(environment, filename) {
    const target = expandHome(environment, filename);
    if (typeof target === "string" && target.startsWith("/")) {
        return {target, refusal: null};
    }
    return {
        target: String(target),
        refusal: failed("unreadable", UNRESOLVED_PATH_DETAIL),
    };
}

function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value) {
    return Number.isInteger(value) && value >= 0;
}

// The members a version-1 document has to carry for the figures the panel
// draws to mean anything, and the type each of them has to be. Every one is
// `required` in the canonical schema, and a contract gate holds this list to
// that so the panel cannot come to demand something the runtime may omit.
//
// This is the other half of the version check. Absent was read as zero
// everywhere it mattered: a document publishing no `metrics` at all, or a
// `queueDepth` the writer renamed or started quoting, drew a healthy runtime
// with nothing queued, nothing running and nothing to review — which is
// exactly what an idle desk looks like, and exactly the picture refusing an
// unknown version exists to prevent.
const REQUIRED_MEMBERS = Object.freeze([
    {kind: "an array", name: "devices", accepts: Array.isArray},
    {kind: "an object", name: "metrics", accepts: isRecord},
    {kind: "an array", name: "alerts", accepts: Array.isArray},
    {kind: "an object", name: "policy", accepts: isRecord},
]);
const REQUIRED_COUNTS = Object.freeze(["queueDepth", "runningProfiles"]);

// The first member the panel cannot read, named as the sentence the popup
// shows, or null when the document carries them all.
function unreadableMember(document) {
    for (const {accepts, kind, name} of REQUIRED_MEMBERS) {
        if (document[name] === undefined) {
            return `The runtime snapshot publishes no ${name}`;
        }
        if (!accepts(document[name])) {
            return `The runtime snapshot's ${name} is not ${kind}`;
        }
    }
    for (const name of REQUIRED_COUNTS) {
        const count = document.metrics[name];
        if (count === undefined) {
            return `The runtime snapshot publishes no metrics.${name}`;
        }
        if (!isCount(count)) {
            return `The runtime snapshot's metrics.${name} is not a count`;
        }
    }
    return null;
}

// The device the panel speaks for: the runtime orders backends gpu > npu >
// tpu and never schedules onto a CPU, so the first available device in that
// order is the one the label names.
const BACKEND_ORDER = Object.freeze(["gpu", "npu", "tpu"]);

function primaryDevice(devices) {
    const usable = devices.filter((device) => isRecord(device));
    for (const backend of BACKEND_ORDER) {
        const available = usable.find(
            (device) => device.backend === backend && device.available === true,
        );
        if (available) {
            return available;
        }
    }
    return usable.find((device) => device.available === true) || usable[0] || null;
}

// The severities that ask a person to look now. An advisory is worth seeing
// but not worth hiding a hold or a running job behind.
const ATTENTION_SEVERITIES = Object.freeze(["warning", "critical"]);

function unresolvedAlerts(alerts, severities) {
    return alerts.filter(
        (alert) => isRecord(alert) && alert.resolved !== true && severities(alert.severity),
    ).length;
}

// A runtime word rather than an exception: every failure to read is a state
// the panel has to draw, so each one is named instead of thrown.
function failed(runtime, detail) {
    return Object.freeze({...EMPTY_STATE, runtime, detail});
}

function deviceFields(device) {
    if (!isRecord(device)) {
        return {available: false, backend: null, reason: ""};
    }
    return {
        available: device.available === true,
        backend: typeof device.backend === "string" ? device.backend : null,
        reason: typeof device.reason === "string" ? device.reason : "",
    };
}

function pollSeconds(state) {
    const working = state.running > 0 || state.queued > 0 || state.calibration !== null;
    const busy = state.runtime === "connected" && working;
    return busy ? LOADED_PUBLISH_SECONDS : IDLE_POLL_SECONDS;
}

function isStale(generatedAt, nowMs) {
    return nowMs - generatedAt > STALE_AFTER_MS;
}

// The schema's own rule for `generatedAt`: an integer from 1. Anything else is
// a document whose age cannot be judged, and a document whose age cannot be
// judged cannot be drawn as live — a file a stopped runtime left behind would
// otherwise read as connected for the rest of the session (XTPU-0244).
function usableTimestamp(value) {
    return Number.isInteger(value) && value >= 1 ? value : null;
}

// The calibration in hand, from the snapshot's `calibrations` block.
//
// The block is optional — a runtime that cannot calibrate leaves it out — so
// its absence is no calibration rather than a malformed document, and so is
// an `active` that names no workload. Which model of how many is carried for
// the popup; the case count is left to the client, where it is drawn as
// progress, because a panel line rewritten on every case is noise.
const STOPPING_CALIBRATION = Object.freeze(["cancelling", "stopping"]);

function activeCalibration(document) {
    const active = isRecord(document.calibrations) ? document.calibrations.active : null;
    if (!isRecord(active) || typeof active.workloadId !== "string" || active.workloadId === "") {
        return null;
    }
    return Object.freeze({
        workloadId: active.workloadId,
        stopping: STOPPING_CALIBRATION.includes(active.state),
        modelIndex: isCount(active.modelIndex) ? active.modelIndex : 0,
        modelCount: isCount(active.modelCount) ? active.modelCount : 0,
    });
}

// The figures the panel draws, from a document already known to be one
// this panel can read. Absent is not zero anywhere: a field the runtime did
// not publish falls back to the empty state's value rather than to a figure
// the panel would then show as fact.
function connectedState(document, generatedAt) {
    // A hold is the runtime's own state, not a window's: the service enforces
    // it with or without a client attached, so the panel reads it from the
    // snapshot's required policy rather than inferring it from an empty queue.
    return Object.freeze({
        runtime: "connected",
        detail: "",
        ...deviceFields(primaryDevice(document.devices)),
        queued: document.metrics.queueDepth,
        running: document.metrics.runningProfiles,
        attention: unresolvedAlerts(document.alerts, (severity) => ATTENTION_SEVERITIES.includes(severity)),
        advisories: unresolvedAlerts(document.alerts, (severity) => severity === "advisory"),
        paused: document.policy.paused === true,
        calibration: activeCalibration(document),
        generatedAt,
    });
}

// The version as it was published, not as it prints. A template renders the
// string `"1"` and the number 1 as the same character, so a writer that quoted
// its version number produced "snapshot version 1, not 1": a mismatch report
// that names no mismatch, in the one line `docs/deployment.md` tells an
// installer to read to find out which half of a half-finished upgrade is
// behind. A document with no version at all said "version undefined", which
// names a JavaScript value rather than a fact about the runtime.
function versionMismatch(value) {
    if (value === undefined) {
        return "The runtime publishes a snapshot with no version, and this panel "
            + `reads version ${SNAPSHOT_VERSION}`;
    }
    const quoted = JSON.stringify(value);
    const shown = quoted === undefined ? String(value) : quoted;
    return `The runtime publishes snapshot version ${shown}, not ${SNAPSHOT_VERSION}`;
}

// The envelope, and only the envelope: is this a document, is it a version
// this panel reads, does it carry the members the figures come out of, and is
// it recent enough to believe. Each answer is a runtime word the panel can
// draw; the figures are read once all four pass.
function connectedLayoutState(document, generatedAt, token) {
    const state = connectedState(document, generatedAt);
    const profile = document.profiles?.["desktop-context"];
    const policy = document.policy.profiles?.["desktop-context"];
    if (!state.paused && profile?.reason === "serving" && policy?.enabled === true) {
        return Object.freeze({...state, layoutPublisher: token});
    }
    return state;
}

function boundState(document, generatedAt, confirmPublisher) {
    const token = document.publisherInstance;
    if (typeof token !== "string" || token.length !== 32 || !/^[a-f0-9]+$/u.test(token)) {
        return failed("malformed", "The runtime publisher identity is invalid");
    }
    if (confirmPublisher(token)) {
        return connectedLayoutState(document, generatedAt, token);
    }
    return Object.freeze({...EMPTY_STATE, runtime: "stale", detail: "No matching live publisher", generatedAt});
}

function stateFromDocument(document, nowMs, confirmPublisher = () => false) {
    if (!isRecord(document)) {
        return failed("malformed", "The runtime snapshot is not an object");
    }
    if (document.version !== SNAPSHOT_VERSION) {
        return failed("malformed", versionMismatch(document.version));
    }
    const unreadable = unreadableMember(document);
    if (unreadable !== null) {
        return failed("malformed", unreadable);
    }
    const generatedAt = usableTimestamp(document.generatedAt);
    if (generatedAt === null) {
        return failed("malformed", "The runtime snapshot publishes no usable timestamp");
    }
    if ("publisherInstance" in document) {
        return boundState(document, generatedAt, confirmPublisher);
    }
    if (isStale(generatedAt, nowMs)) {
        return Object.freeze({
            ...EMPTY_STATE,
            runtime: "stale",
            detail: "The runtime stopped publishing",
            generatedAt,
        });
    }
    return connectedState(document, generatedAt);
}

// A read that was asked for and never answered.
//
// The panel drops a tick that finds the previous read still outstanding, so a
// read that never completes is not a slow panel but a stopped one: it goes on
// drawing the last picture it had for the rest of the session. Staleness
// cannot catch that — `generatedAt` is judged when bytes arrive, and no bytes
// ever arrive — so the wait itself is the fact, and the elapsed time is named
// because a number that keeps growing is how a person tells this apart from a
// panel that has simply stopped.
function unansweredRead(waitedMs) {
    const seconds = Math.max(1, Math.round(waitedMs / 1000));
    return failed(
        "unreadable",
        `The runtime snapshot has not answered in ${seconds} seconds`,
    );
}

// The ceiling is off by default rather than deleted: a caller that sets one is
// still held to it, so re-imposing a bound is a one-line change.
function tooLargeFor(contents, ceiling) {
    if (ceiling === null || contents.length <= ceiling) {
        return null;
    }
    return failed("malformed", "The runtime snapshot is larger than the panel reads");
}

// The refusals a desk actually meets, each answered with a sentence.
//
// Not-found is the ordinary one — the service is not running — and is reported
// as absence rather than as a failure someone should act on. The rest are the
// ones a person can fix and could not read, and they are the same mistake seen
// four ways: a state file owned by another account, and a `runtime-state-path`
// that names a directory, that runs through a file — `…/state.json/state.json`,
// an ordinary typo, measured as "Not a directory" — or that loops through a
// symbolic link. Each of the four used to be
// answered by interpolating the platform's own error into the tooltip, so the
// panel said "Gio.IOErrorEnum: Error opening file /home/…/state.json:
// Permission denied" where a sentence belongs. Anything else keeps the raw
// error, because a refusal nobody predicted is better shown than renamed.
const READ_REFUSALS = Object.freeze([
    {code: "NOT_FOUND", detail: "The runtime is not running", runtime: "absent"},
    {
        code: "PERMISSION_DENIED",
        detail: "The runtime snapshot cannot be read: permission denied",
        runtime: "unreadable",
    },
    {
        code: "IS_DIRECTORY",
        detail: "The runtime snapshot path names a directory, not a file",
        runtime: "unreadable",
    },
    {
        code: "NOT_DIRECTORY",
        detail: "The runtime snapshot path leads through a file, not a directory",
        runtime: "unreadable",
    },
    {
        code: "TOO_MANY_LINKS",
        detail: "The runtime snapshot path is a loop of symbolic links",
        runtime: "unreadable",
    },
]);

// `environment` carries GLib and Gio so this stays testable off a desktop:
// the applet passes the real ones, a test passes doubles.
// Asked through `matches` where the platform offers it: a bare `code`
// comparison says nothing about which error domain raised it, so any domain
// whose first enumerated value happens to be 1 would be drawn as a runtime
// that is simply not running. A platform whose IO domain does not enumerate
// the code at all matches nothing, rather than matching every error with no
// code of its own.
function matchesCode(environment, error, code) {
    const errors = environment.Gio.IOErrorEnum;
    if (errors === undefined || !error || errors[code] === undefined) {
        return false;
    }
    if (typeof error.matches === "function") {
        return error.matches(errors, errors[code]) === true;
    }
    return error.code === errors[code];
}

function refusalFor(environment, error) {
    return READ_REFUSALS.find((refusal) => matchesCode(environment, error, refusal.code)) || null;
}

// The moment the document is judged against, asked for where it is judged.
// A read handed a number was judged against the clock of the turn that asked
// for it, not the turn its bytes arrived in — so a load the disk stalled on
// was reported fresher than it was, which is backwards for the one check that
// exists to notice that publishing stopped. A function is read at parse time;
// a number is still accepted, because a caller that means one fixed instant —
// a test — is saying so.
function resolveNow(clock) {
    return typeof clock === "function" ? clock() : clock;
}

// One document, from bytes to a runtime word.
function stateFromContents(environment, ok, contents, clock, confirmPublisher) {
    if (!ok) {
        return failed("unreadable", "The runtime snapshot could not be read");
    }
    const oversized = tooLargeFor(contents, MAX_SNAPSHOT_BYTES);
    if (oversized !== null) {
        return oversized;
    }
    let document;
    try {
        document = JSON.parse(environment.decode(contents));
    } catch (error) {
        return failed("malformed", `The runtime snapshot is not valid JSON: ${error}`);
    }
    return stateFromDocument(document, resolveNow(clock), confirmPublisher);
}

function stateFromError(environment, error) {
    const refusal = refusalFor(environment, error);
    return refusal === null
        ? failed("unreadable", `The runtime snapshot could not be read: ${error}`)
        : failed(refusal.runtime, refusal.detail);
}

// The path is attached where the read happens rather than threaded through
// every judgement it passes: which file was read is a fact about the read, not
// about the document, and one place to attach it is one place for it to be
// right. The popup names it, because a `runtime-state-path` that disagrees
// with the service's own is a configuration mistake wearing the costume of an
// absent service, and the path is what tells the two apart.
function readFrom(state, target) {
    return Object.freeze({...state, source: target});
}

// The panel reads this file on every tick, and the applet runs on Cinnamon's
// compositor thread: a blocking read there stalls the whole desktop for as
// long as the disk takes, and the document has no ceiling — the plugin
// telemetry list, the kernel histograms and the policy profiles all grow with
// the host. So the bytes arrive from
// the asynchronous form and the parse happens on its callback.
//
// `deliver` is called exactly once, with a state, whatever happened; the state
// machine already has a word for every failure. The return value says whether
// the read was handed to the mainloop (true) or was answered without arming
// one (false): a path that names no file, or one Gio refuses before a read
// can be armed. Every supported Cinnamon (6.0–6.6) ships
// a Gio with `load_contents_async`, so there is no blocking form to fall back
// to.
// "Exactly once" made structural rather than promised. The consumer of a state
// is the panel, and drawing can throw — a destroyed actor, a tooltip already
// gone — so a delivery is not a call that always returns. Wrapped in the
// error handling around the read it would be caught as though the *read* had
// failed, delivering a second, invented state after the real one; the panel
// would then latch onto an "unreadable" runtime it never saw.
function deliverOnce(deliver) {
    let delivered = false;
    return (state) => {
        if (delivered) {
            return false;
        }
        delivered = true;
        deliver(state);
        return true;
    };
}

function readSnapshotAsync(environment, filename, clock, deliverState, confirmPublisher) {
    let target = filename;
    let file;
    const deliver = deliverOnce((state) => deliverState(readFrom(state, target)));
    try {
        const resolved = resolvePath(environment, filename);
        target = resolved.target;
        if (resolved.refusal !== null) {
            deliver(resolved.refusal);
            return false;
        }
        file = environment.Gio.File.new_for_path(target);
    } catch (error) {
        deliver(stateFromError(environment, error));
        return false;
    }
    // Arming the read can fail as loudly as finishing it — a path Gio refuses
    // outright, a mainloop that is gone — and a throw here used to escape
    // without ever calling `deliver`. The applet holds a latch while a read is
    // outstanding and only drops it when the state arrives, so one such throw
    // froze the panel on its last picture for the rest of the session. Every
    // exit from this function delivers exactly one state.
    try {
        file.load_contents_async(null, (source, result) => {
            let state;
            try {
                const [ok, contents] = (source || file).load_contents_finish(result);
                state = stateFromContents(environment, ok, contents, clock, confirmPublisher);
            } catch (error) {
                state = stateFromError(environment, error);
            }
            deliver(state);
        });
    } catch (error) {
        deliver(stateFromError(environment, error));
        return false;
    }
    return true;
}

module.exports = {
    ATTENTION_SEVERITIES,
    BACKEND_ORDER,
    STOPPING_CALIBRATION,
    activeCalibration,
    connectedState,
    deviceFields,
    EMPTY_STATE,
    IDLE_HEARTBEAT_MS,
    IDLE_POLL_SECONDS,
    LOADED_PUBLISH_SECONDS,
    MAX_SNAPSHOT_BYTES,
    READ_REFUSALS,
    REQUIRED_COUNTS,
    REQUIRED_MEMBERS,
    RUNTIME_STATE_PATH,
    SNAPSHOT_VERSION,
    STALE_AFTER_MS,
    UNRESOLVED_PATH_DETAIL,
    expandHome,
    matchesCode,
    pollSeconds,
    primaryDevice,
    readFrom,
    readSnapshotAsync,
    refusalFor,
    resolveNow,
    resolvePath,
    stateFromContents,
    stateFromError,
    stateFromDocument,
    tooLargeFor,
    unansweredRead,
    unreadableMember,
    versionMismatch,
};
