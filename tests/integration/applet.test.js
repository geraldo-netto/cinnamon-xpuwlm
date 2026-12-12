"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
    FakeActor,
    FakeMenu,
    FakeMenuManager,
    FakeSettings,
    createAtk,
    createSt,
} = require("../helpers/fakes.js");

const DEFAULTS = {
    "runtime-state-path": "~/.local/state/xpu-workload-manager/state.json",
};

const NOW = 1_700_000_000_000;

function snapshotDocument(overrides = {}) {
    return JSON.stringify({
        version: 1,
        generatedAt: NOW,
        devices: [{
            id: "gpu-renderD128",
            backend: "gpu",
            available: true,
            name: "AMD GPU",
            kind: "dri",
            vendor: "AMD",
            load: 40,
            reason: "",
        }],
        metrics: {queueDepth: 1, runningProfiles: 0},
        profiles: {},
        alerts: [],
        policy: {revision: 0, paused: false, profiles: {}},
        ...overrides,
    });
}

class FakeIcon {
    constructor() {
        this.size = null;
    }

    set_icon_size(size) {
        this.size = size;
    }

    get_icon_size() {
        return this.size;
    }
}

class FakeTextIconApplet {
    constructor(orientation, panelHeight, instanceId) {
        this.baseArguments = {orientation, panelHeight, instanceId};
        this.instance_id = instanceId;
        this.actor = new FakeActor();
        this.symbolicIconNames = [];
        this.label = null;
        this._applet_icon = new FakeIcon();
    }

    set_applet_icon_symbolic_name(name) {
        this.symbolicIconNames.push(name);
    }

    set_applet_label(label) {
        this.label = label;
    }

    // Cinnamon's own implementation, which spawns xlet-settings and never
    // places the window it asks for.
    configureApplet(tab) {
        this.configuredTabs = this.configuredTabs || [];
        this.configuredTabs.push(tab);
    }
}

const settingsConstructions = [];

class BoundSettings extends FakeSettings {
    constructor(owner, ...rest) {
        super(owner, DEFAULTS);
        settingsConstructions.push(rest);
    }
}

class FakeTooltip {
    constructor(actor, text) {
        this.actor = actor;
        this.text = text;
    }

    set_text(text) {
        this.text = text;
    }
}

class FakeMenuItem {
    constructor(text, options = {}) {
        this.label = {text: text || "", set_text(value) { this.text = value; }};
        this.actor = new FakeActor();
        this.options = options;
        this.signals = new Map();
        this.nextSignalId = 1;
    }

    connect(signal, callback) {
        const id = this.nextSignalId;
        this.nextSignalId += 1;
        this.signals.set(id, {signal, callback});
        return id;
    }

    destroy() { this.signals.clear(); this.actor.visible = false; }

    activate() {
        for (const entry of this.signals.values()) {
            if (entry.signal === "activate") {
                entry.callback(this);
            }
        }
    }
}

class FakeIconMenuItem extends FakeMenuItem {}

class FakeSeparator extends FakeMenuItem {}

class RecordingMenu extends FakeMenu {
    constructor() {
        super();
        this.items = [];
    }

    addMenuItem(item) {
        this.items.push(item);
    }
}

const iconPaths = [];
const notifications = [];
const spawned = [];
const timers = new Map();
let nextTimerId = 1;
let snapshotContents = snapshotDocument();
let snapshotError = null;
const idlers = new Map();

global.logWarning = () => {};

// Muffin's display, as far as this applet uses it: one signal, and a way to
// stop listening to it.
class FakeDisplay {
    constructor() {
        this.handlers = new Map();
        this.disconnected = [];
        this.nextHandler = 1;
    }

    connect(signal, callback) {
        const id = this.nextHandler;
        this.nextHandler += 1;
        this.handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this.disconnected.push(id);
        this.handlers.delete(id);
    }

    open(window) {
        for (const {signal, callback} of [...this.handlers.values()]) {
            if (signal === "window-created") {
                callback(this, window);
            }
        }
    }
}

function settingsWindow(overrides = {}) {
    return {
        get_wm_class: () => "Xlet-settings.py",
        signals: new Map(),
        connect(signal, callback) {
            const id = this.signals.size + 1;
            this.signals.set(id, {signal, callback});
            return id;
        },
        disconnect(id) {
            this.signals.delete(id);
        },
        // What the window manager does a moment after the window is created.
        placedByTheWindowManager(x, y) {
            this.frame = {x, y, width: 800, height: 632};
            for (const {signal, callback} of [...this.signals.values()]) {
                if (signal === "position-changed") {
                    callback(this);
                }
            }
        },
        frame: {x: 90, y: 90, width: 800, height: 632},
        get_frame_rect() {
            return this.frame;
        },
        get_work_area_current_monitor: () => ({x: 0, y: 0, width: 3840, height: 2120}),
        allows_move: () => true,
        move_frame(userOperation, x, y) {
            this.moved = {userOperation, x, y};
            this.frame = {...this.frame, x, y};
        },
        ...overrides,
    };
}

function runIdlers() {
    for (const [id, callback] of [...idlers.entries()]) {
        idlers.delete(id);
        callback();
    }
}

global.display = new FakeDisplay();
global.imports = {
    byteArray: {toString: (value) => String(value)},
    gi: {
        Atk: createAtk(),
        Gio: {
            IOErrorEnum: {NOT_FOUND: 1},
            File: {
                // The panel's only read is the asynchronous one. This double
                // answers within the call that arms it, so a refresh is drawn
                // in the same turn and the tests below stay sequential.
                new_for_path() {
                    const file = {
                        load_contents_async(_cancellable, callback) {
                            callback(file, null);
                        },
                        load_contents_finish() {
                            if (snapshotError) {
                                throw snapshotError;
                            }
                            return [true, snapshotContents];
                        },
                    };
                    return file;
                },
            },
        },
        GLib: {
            get_home_dir: () => "/home/tester",
            FileTest: {IS_EXECUTABLE: 8},
            file_test: () => false,
        },
        Gtk: {
            IconTheme: {
                get_default: () => ({
                    get_search_path: () => iconPaths.slice(),
                    append_search_path: (candidate) => iconPaths.push(candidate),
                    set_search_path(candidates) {
                        iconPaths.length = 0;
                        iconPaths.push(...candidates);
                    },
                }),
            },
        },
        St: {...createSt()},
    },
    mainloop: {
        timeout_add_seconds(seconds, callback) {
            const id = nextTimerId;
            nextTimerId += 1;
            timers.set(id, {seconds, callback});
            return id;
        },
        idle_add(callback) {
            const id = nextTimerId;
            nextTimerId += 1;
            idlers.set(id, callback);
            return id;
        },
        timeout_add(milliseconds, callback) {
            const id = nextTimerId;
            nextTimerId += 1;
            timers.set(id, {milliseconds, callback});
            return id;
        },
        source_remove: (id) => timers.delete(id),
    },
    misc: {util: {spawnCommandLineAsync: (command) => spawned.push(command)}},
    ui: {
        applet: {TextIconApplet: FakeTextIconApplet, AppletPopupMenu: RecordingMenu},
        main: {notify: (summary, body) => notifications.push({summary, body})},
        popupMenu: {
            PopupMenuManager: FakeMenuManager,
            PopupMenuItem: FakeMenuItem,
            PopupIconMenuItem: FakeIconMenuItem,
            PopupSeparatorMenuItem: FakeSeparator,
        },
        settings: {AppletSettings: BoundSettings},
        tooltips: {PanelItemTooltip: FakeTooltip},
    },
};

const AppletModule = require("../../files/cinnamon-xpuwlm@geraldo-netto/applet.js");
const SnapshotReaderModule = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/snapshot-reader.js");

// The snapshot's directory watch, as the applet uses it: the paths it was
// pointed at, and a way to deliver the file event the runtime's publish makes.
function recordingWatch() {
    const watch = {
        watched: [],
        stopped: 0,
        watch(target) {
            if (watch.watched.at(-1) !== target) {
                watch.watched.push(target);
            }
        },
        stop() {
            watch.stopped += 1;
        },
    };
    return watch;
}

function build(overrides = {}) {
    return new AppletModule.XpuWorkloadApplet(
        {uuid: AppletModule.UUID, "max-instances": 1, path: "/applets/xpuwlm"},
        "top",
        28,
        "instance-1",
        {now: () => NOW, snapshotWatch: recordingWatch(), ...overrides},
    );
}

test("the panel draws the runtime's own status the moment it is built", () => {
    snapshotError = null;
    snapshotContents = snapshotDocument();

    const applet = build();

    assert.equal(applet.symbolicIconNames.at(-1), "xpuwlm-status-online-symbolic");
    assert.equal(applet._tooltip.text, "XPU Workload Manager — online, 1 queued");
    applet.on_applet_removed_from_panel();
});

test("a panel change after removal draws nothing into destroyed actors", () => {
    // Cinnamon broadcasts height and icon-size changes to every applet the
    // panel still holds, including one it is in the middle of removing.
    snapshotError = null;
    snapshotContents = snapshotDocument();
    const applet = build();
    applet.on_applet_removed_from_panel();
    const drawn = applet.symbolicIconNames.length;
    const iconSize = applet._applet_icon.get_icon_size();

    applet.on_panel_height_changed();
    applet.on_panel_icon_size_changed(48);

    assert.equal(applet.symbolicIconNames.length, drawn);
    assert.equal(applet._applet_icon.get_icon_size(), iconSize);
});

test("teardown stops holding the presentation it destroyed", () => {
    const applet = build();
    const menu = applet.menu;

    applet.on_applet_removed_from_panel();

    assert.equal(applet.menu, null);
    assert.equal(applet.menuManager, null);
    assert.equal(applet._tooltip, null);
    assert.deepEqual(applet._lineItems, []);
    assert.equal(menu.destroyed, true);
});

test("a click delivered after removal toggles nothing", () => {
    const applet = build();
    const menu = applet.menu;
    applet.on_applet_removed_from_panel();
    const toggles = menu.toggleCount;

    assert.equal(applet.on_applet_clicked(), false);
    assert.equal(applet._launch(), false);
    assert.equal(menu.toggleCount, toggles);
});

test("the panel writes nothing beside its icon", () => {
    const applet = build();

    applet.refresh();

    assert.equal(applet.label, null, "the applet must never set a panel label");
    assert.match(applet.actor.accessibleName, /XPU Workload Manager, online/u);
    applet.on_applet_removed_from_panel();
});

test("a runtime that is not running is drawn as unavailable, and says why", () => {
    snapshotError = Object.assign(new Error("gone"), {code: 1});

    const applet = build();

    assert.equal(applet.symbolicIconNames.at(-1), "xpuwlm-status-unavailable-symbolic");
    assert.match(applet._tooltip.text, /not running/u);
    snapshotError = null;
    applet.on_applet_removed_from_panel();
});

test("a runtime holding every workload draws the paused shape", () => {
    snapshotError = null;
    snapshotContents = snapshotDocument({policy: {revision: 3, paused: true, profiles: {}}});

    const applet = build();

    assert.equal(applet.symbolicIconNames.at(-1), "xpuwlm-status-paused-symbolic");
    assert.equal(applet._tooltip.text, "XPU Workload Manager — paused, 1 queued");
    snapshotContents = snapshotDocument();
    applet.on_applet_removed_from_panel();
});

test("the popup lists the runtime's state above the way into the client", () => {
    snapshotContents = snapshotDocument();
    const applet = build();

    const texts = applet.menu.items
        .filter((item) => item.label && typeof item.label.text === "string")
        .map((item) => item.label.text);

    assert.equal(texts.some((text) => text.startsWith("Runtime:")), true);
    assert.equal(texts.at(-1), "Open XPU Workload Manager");
    applet.on_applet_removed_from_panel();
});

test("choosing the action starts the client and closes the menu", () => {
    spawned.length = 0;
    const applet = build();
    const open = applet.menu.items.at(-1);

    open.activate();

    assert.equal(spawned.length, 1);
    assert.match(spawned[0], /xpuwlm' ui$/u);
    assert.equal(applet.menu.closeCount, 1);
    applet.on_applet_removed_from_panel();
});

test("a client that cannot be started is reported rather than silently missing", () => {
    notifications.length = 0;
    const applet = build({launcher: {launch: () => false}});

    applet.menu.items.at(-1).activate();

    assert.equal(notifications.length, 1);
    assert.match(notifications[0].body, /Is xpuwlm installed\?/u);
    applet.on_applet_removed_from_panel();
});

test("with work queued the timer runs at the runtime's loaded pace and stops with the applet", () => {
    snapshotError = null;
    snapshotContents = snapshotDocument();
    const before = timers.size;
    const applet = build();
    assert.equal(timers.size, before + 1);
    const timer = [...timers.values()].at(-1);
    assert.equal(timer.seconds, 2);

    assert.equal(timer.callback(), true, "a repeating timer must keep itself alive");

    applet.on_applet_removed_from_panel();
    assert.equal(timers.size, before);
});

// XTPU-0218: the panel read once a second whatever the runtime was doing.
test("an idle desk is polled more slowly, well inside the stale margin", () => {
    snapshotError = null;
    snapshotContents = snapshotDocument({metrics: {queueDepth: 0, runningProfiles: 0}});
    const applet = build();
    const timer = [...timers.values()].at(-1);

    assert.equal(timer.seconds, 5);
    assert.ok(timer.seconds * 1000 * 4 <= SnapshotReaderModule.STALE_AFTER_MS);
    applet.on_applet_removed_from_panel();
});

test("work arriving on an idle desk re-arms the timer at the loaded pace, and back", () => {
    snapshotError = null;
    snapshotContents = snapshotDocument({metrics: {queueDepth: 0, runningProfiles: 0}});
    const applet = build();
    const idle = [...timers.keys()].at(-1);

    snapshotContents = snapshotDocument({metrics: {queueDepth: 0, runningProfiles: 1}});
    applet.refresh();
    const busyId = [...timers.keys()].at(-1);
    assert.equal(timers.has(idle), false, "the idle timer was replaced, not doubled");
    assert.equal(timers.get(busyId).seconds, 2);

    applet.refresh();
    assert.equal([...timers.keys()].at(-1), busyId, "an unchanged pace leaves the timer alone");

    snapshotContents = snapshotDocument({metrics: {queueDepth: 0, runningProfiles: 0}});
    applet.refresh();
    assert.equal(timers.get([...timers.keys()].at(-1)).seconds, 5);
    applet.on_applet_removed_from_panel();
});

test("the snapshot's directory is watched at the path read, and released with the applet", () => {
    snapshotError = null;
    snapshotContents = snapshotDocument();
    const watch = recordingWatch();
    const applet = build({snapshotWatch: watch});

    assert.deepEqual(watch.watched, ["/home/tester/.local/state/xpu-workload-manager/state.json"]);
    applet._runtimeStatePath = "/run/other/state.json";
    applet.refresh();
    assert.deepEqual(watch.watched.at(-1), "/run/other/state.json");

    applet.on_applet_removed_from_panel();
    assert.equal(watch.stopped, 1);
});

test("an applet in a short panel sizes its icon to the panel it was given", () => {
    const applet = new AppletModule.XpuWorkloadApplet(
        {uuid: AppletModule.UUID, "max-instances": 1, path: "/applets/xpuwlm"},
        "top",
        20,
        "instance-short",
        {now: () => NOW},
    );

    // Before Cinnamon reports anything: the size the applet holds until then
    // is the icon module's default, and it is the panel's height that bounds
    // it. A 20-pixel panel drew a 32-pixel glyph from construction.
    assert.equal(applet._applet_icon.size, 20);

    applet.on_panel_icon_size_changed(16);

    assert.equal(applet._applet_icon.size, 20);
    applet.on_applet_removed_from_panel();
});

test("the icon size is applied on every status change, not only at startup", () => {
    const applet = build();

    // 28, not the module's 32: `build()` is a 28-pixel panel, and the default
    // is the size nobody asked for.
    assert.equal(applet._applet_icon.size, 28);

    applet.on_panel_icon_size_changed(44);
    assert.equal(applet._applet_icon.size, 44);

    // Setting a symbolic name replaces the actor's size, so a status change
    // has to re-apply it or the icon silently shrinks back.
    applet._applet_icon.size = 16;
    applet._panelIconStatus = null;
    applet.refresh();
    assert.equal(applet._applet_icon.size, 44);
    applet.on_applet_removed_from_panel();
});

test("the payload's icons are registered once, so the theme can find them", () => {
    // Without this the panel asks Cinnamon for an icon name the theme has
    // never heard of; appending twice would grow the search path on reload.
    iconPaths.length = 0;
    const first = build();
    const second = build();

    assert.deepEqual(iconPaths, ["/applets/xpuwlm/icons"]);
    first.on_applet_removed_from_panel();
    second.on_applet_removed_from_panel();
});

test("clicking the applet toggles its popup", () => {
    const applet = build();

    applet.on_applet_clicked();

    assert.equal(applet.menu.toggleCount, 1);
    applet.on_applet_removed_from_panel();
});

test("an applet whose icon actor cannot be sized says so instead of throwing", () => {
    // Cinnamon's private icon actor is not part of the applet API: a shell
    // that moves it must cost the size, not the panel presence.
    const applet = build();
    const real = applet._applet_icon;
    applet._applet_icon = null;
    assert.equal(applet._applyPanelIconSize(32), false);
    applet._applet_icon = {};
    assert.equal(applet._applyPanelIconSize(32), false);

    applet._applet_icon = real;
    assert.equal(applet._applyPanelIconSize(30), true);
    assert.equal(real.size, 30);
    applet.on_applet_removed_from_panel();
});

test("the actor carries exactly one status class, across a panel height change", () => {
    // The height change forgets the drawn status to force a redraw. If it also
    // forgot which class is on the actor, a status that changed in between
    // would leave two colours on one icon and let stylesheet order pick.
    snapshotError = null;
    snapshotContents = snapshotDocument();
    const applet = build();
    const statusClasses = () => [...applet.actor.styleClasses]
        .filter((name) => name.startsWith("xpuwlm-panel-"));

    assert.deepEqual(statusClasses(), ["xpuwlm-panel-online"]);

    applet.on_panel_height_changed();
    snapshotError = Object.assign(new Error("gone"), {code: 1});
    applet.refresh();

    assert.deepEqual(statusClasses(), ["xpuwlm-panel-unavailable"]);
    snapshotError = null;
    applet.on_applet_removed_from_panel();
});

test("the popup has an item for every line the model can produce", () => {
    const PanelStatus = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/panel-status.js");
    const applet = build();

    assert.equal(applet._lineItems.length, PanelStatus.MAX_POPUP_LINES);
    applet.on_applet_removed_from_panel();
});

test("a panel height change redraws the icon rather than leaving a stale one", () => {
    const applet = build();
    const drawn = applet.symbolicIconNames.length;

    applet.on_panel_height_changed();

    assert.equal(applet.symbolicIconNames.length, drawn + 1);
    applet.on_applet_removed_from_panel();
});

// Cinnamon's AppletSettings is (xlet, uuid, instanceId). A fourth argument is
// discarded by the constructor, so passing one only misleads the reader about
// what settings needs.
test("the settings object is built with the three arguments Cinnamon accepts", () => {
    settingsConstructions.length = 0;

    const applet = build();

    assert.deepEqual(settingsConstructions, [[AppletModule.UUID, AppletModule.UUID]]);
    applet.on_applet_removed_from_panel();
});

test("an overridden settings object is used instead of building one", () => {
    settingsConstructions.length = 0;
    const bound = [];
    const settings = {bind: (key) => bound.push(key)};

    const applet = build({settings});

    assert.equal(applet.settings, settings);
    assert.deepEqual(bound, ["runtime-state-path"]);
    assert.deepEqual(settingsConstructions, []);
    applet.on_applet_removed_from_panel();
});

test("a single-instance applet binds its settings under the UUID", () => {
    assert.equal(
        AppletModule.settingsInstanceId({"max-instances": 1}, "instance-9"),
        AppletModule.UUID,
    );
    assert.equal(AppletModule.settingsInstanceId({"max-instances": 2}, "instance-9"), "instance-9");
});

test("a settings binding failure tears the applet down instead of leaving a timer", () => {
    const before = timers.size;
    assert.throws(() => build({
        settings: {
            bind() {
                throw new Error("settings unavailable");
            },
        },
    }), /settings unavailable/u);
    assert.equal(timers.size, before);
});

test("the default environment reads through GJS rather than through Node", () => {
    const environment = AppletModule.defaultEnvironment();
    assert.equal(typeof environment.decode, "function");
    assert.equal(environment.GLib.get_home_dir(), "/home/tester");
    assert.equal(AppletModule.defaultLogger().warn("noted"), undefined);
});

// Teardown is reachable twice — the constructor releases what it built when
// construction fails, and Cinnamon calls back when the applet leaves the panel
// — and the second pass must not finalize a binding or destroy a menu again.
test("an applet removed from the panel twice releases its presentation once", () => {
    const counts = {finalized: 0, removed: 0, menuDestroyed: 0, tooltipDestroyed: 0};
    const menu = new RecordingMenu();
    menu.destroy = () => {
        counts.menuDestroyed += 1;
    };
    const applet = build({
        settings: {
            bind() {},
            finalize() {
                counts.finalized += 1;
            },
        },
        menu,
        menuManager: {
            addMenu() {},
            removeMenu() {
                counts.removed += 1;
            },
        },
        tooltip: {
            set_text() {},
            destroy() {
                counts.tooltipDestroyed += 1;
            },
        },
    });

    assert.equal(applet._teardown(), true);
    assert.equal(applet._teardown(), false);
    applet.on_applet_removed_from_panel();

    assert.deepEqual(counts, {
        finalized: 1,
        removed: 1,
        menuDestroyed: 1,
        tooltipDestroyed: 1,
    });
});

test("a destroyed applet neither refreshes nor re-arms its timer", () => {
    const applet = build();
    applet.on_applet_removed_from_panel();
    const drawn = applet.symbolicIconNames.length;
    const running = timers.size;

    applet.refresh();
    applet._startTimer();

    assert.equal(applet.symbolicIconNames.length, drawn);
    assert.equal(timers.size, running);
});

test("a missing runtime-state-path falls back to the published default", () => {
    const applet = build();
    applet._runtimeStatePath = "";

    applet.refresh();

    assert.equal(applet._state.runtime, "connected");
    applet.on_applet_removed_from_panel();
});

test("main returns a live applet", () => {
    const applet = AppletModule.main(
        {uuid: AppletModule.UUID, "max-instances": 1},
        "top",
        28,
        "instance-main",
    );

    assert.equal(applet instanceof AppletModule.XpuWorkloadApplet, true);
    applet.on_applet_removed_from_panel();
});

test("Configure… centres the settings window Cinnamon opens", () => {
    // Cinnamon spawns xlet-settings with a size and no position, so the window
    // manager drops it in a corner while the applet sits in the panel.
    const applet = build();
    const display = new FakeDisplay();
    const window = settingsWindow();

    applet._placeSettingsWindow(display, global.imports.mainloop);
    display.open(window);
    runIdlers();

    assert.deepEqual(window.moved, {userOperation: true, x: 1520, y: 744});
    applet.on_applet_removed_from_panel();
});

test("Configure… still asks Cinnamon to open its own settings window", () => {
    const applet = build();

    applet.configureApplet(2);

    assert.deepEqual(applet.configuredTabs, [2]);
    applet.on_applet_removed_from_panel();
});

test("Configure\u2026 after removal arms nothing on the session's display", () => {
    // The context menu can be activated on an applet the panel has already
    // removed, and this is the one entry point that would answer by connecting
    // a fresh handler to `global.display` — which outlives every applet, and
    // which the placer's own cancel has already run for.
    const applet = build();
    applet.on_applet_removed_from_panel();
    const handlers = global.display.handlers.size;

    assert.equal(applet.configureApplet(1), false);

    assert.equal(global.display.handlers.size, handlers);
    assert.equal(applet.configuredTabs, undefined);
});

test("another application's window opening is not moved", () => {
    const applet = build();
    const display = new FakeDisplay();
    const window = settingsWindow({get_wm_class: () => "Google-chrome"});

    applet._placeSettingsWindow(display, global.imports.mainloop);
    display.open(window);
    runIdlers();

    assert.equal(window.moved, undefined);
    assert.deepEqual(display.disconnected, []);
    applet.on_applet_removed_from_panel();
});

test("the applet stops listening once it has placed one window", () => {
    const applet = build();
    const display = new FakeDisplay();

    applet._placeSettingsWindow(display, global.imports.mainloop);
    display.open(settingsWindow());
    runIdlers();

    assert.equal(display.handlers.size, 0);
    assert.equal(display.disconnected.length, 1);
    applet.on_applet_removed_from_panel();
});

test("a settings window that never opens is not waited for forever", () => {
    // A spawn that failed, or a Cinnamon that stopped using xlet-settings.
    const applet = build();
    const display = new FakeDisplay();

    applet._placeSettingsWindow(display, global.imports.mainloop);
    const [waiting] = [...timers.values()].filter((timer) => timer.seconds >= 1).slice(-1);
    waiting.callback();

    assert.equal(display.handlers.size, 0);
    applet.on_applet_removed_from_panel();
});

test("a window that cannot be placed costs the placement, not the settings window", () => {
    const applet = build();
    const display = new FakeDisplay();
    const window = settingsWindow({
        move_frame() {
            throw new Error("the window manager said no");
        },
    });

    applet._placeSettingsWindow(display, global.imports.mainloop);
    display.open(window);

    assert.doesNotThrow(runIdlers);
    applet.on_applet_removed_from_panel();
});

test("a shell that publishes no display is left alone", () => {
    const applet = build();

    assert.equal(applet._placeSettingsWindow(null, global.imports.mainloop), false);
    assert.equal(applet._placeSettingsWindow({}, global.imports.mainloop), false);
    applet.on_applet_removed_from_panel();
});

test("a window the manager places after the first idle turn is still centred", () => {
    // The measured race: the window manager places a new window itself, and
    // that landed either side of the idle depending on how long the settings
    // process took to start. Centred once, left in the corner once.
    const applet = build();
    const display = new FakeDisplay();
    const window = settingsWindow();

    applet._placeSettingsWindow(display, global.imports.mainloop);
    display.open(window);
    runIdlers();
    window.placedByTheWindowManager(50, 50);
    // The correction is queued, not made inside the signal: a move made while
    // the window manager is still placing the window is silently discarded.
    assert.deepEqual(window.get_frame_rect(), {x: 50, y: 50, width: 800, height: 632});
    runIdlers();

    assert.deepEqual(window.moved, {userOperation: true, x: 1520, y: 744});
    applet.on_applet_removed_from_panel();
});

test("the applet stops correcting the window once it has settled", () => {
    const applet = build();
    const display = new FakeDisplay();
    const window = settingsWindow();

    applet._placeSettingsWindow(display, global.imports.mainloop);
    display.open(window);
    runIdlers();
    const settling = [...timers.values()].filter((timer) => timer.milliseconds).slice(-1)[0];
    settling.callback();
    window.placedByTheWindowManager(50, 50);
    runIdlers();

    // Released: a window the person moves a second later is theirs.
    assert.deepEqual(window.get_frame_rect(), {x: 50, y: 50, width: 800, height: 632});
    applet.on_applet_removed_from_panel();
});

test("a window that cannot report signals is still placed once", () => {
    const applet = build();
    const display = new FakeDisplay();
    const window = settingsWindow({connect: undefined, disconnect: undefined});

    applet._placeSettingsWindow(display, global.imports.mainloop);
    display.open(window);
    runIdlers();

    assert.deepEqual(window.moved, {userOperation: true, x: 1520, y: 744});
    applet.on_applet_removed_from_panel();
});

// The panel reads the snapshot without blocking the compositor thread, so the
// state arrives on a callback that outlives the turn which asked for it.
function deferredEnvironment(contents) {
    const pending = [];
    const file = {
        load_contents_async(_cancellable, callback) {
            pending.push((answer = contents) => callback(file, {answer}));
        },
        load_contents_finish: (result) => [true, result.answer],
    };
    const paths = [];
    return {
        paths,
        pending,
        environment: {
            GLib: {get_home_dir: () => "/home/tester"},
            Gio: {
                IOErrorEnum: {NOT_FOUND: 1},
                File: {
                    new_for_path(target) {
                        paths.push(target);
                        return file;
                    },
                },
            },
            decode: (value) => String(value),
        },
    };
}

test("a tick that finds the previous read outstanding is dropped, not queued", () => {
    const {pending, environment} = deferredEnvironment(snapshotDocument());
    const applet = build({environment});

    assert.equal(pending.length, 1, "construction asks for the snapshot without waiting");
    assert.equal(applet._state.runtime, "absent");

    applet.refresh();
    assert.equal(pending.length, 1, "a second read must not be started beside the first");

    pending.pop()();
    assert.equal(applet._state.runtime, "connected");

    applet.refresh();
    assert.equal(pending.length, 1, "the next tick reads again once the last one landed");
    pending.pop()();
    applet.on_applet_removed_from_panel();
});

// `_reading` is lowered by the answer and by nothing else, so a read whose
// callback never arrives had every later tick dropped as "a read is already in
// flight" and the panel went on drawing its last picture for the rest of the
// session — a stopped runtime shown as "online, 1 queued" indefinitely.
test("a read that never answers is drawn rather than waited on in silence", () => {
    const SnapshotReader = require(
        "../../files/cinnamon-xpuwlm@geraldo-netto/lib/snapshot-reader.js",
    );
    const PanelStatus = require("../../files/cinnamon-xpuwlm@geraldo-netto/lib/panel-status.js");
    const {pending, environment} = deferredEnvironment(snapshotDocument());
    let clock = NOW;
    const applet = build({environment, now: () => clock});

    pending.pop()();
    assert.equal(applet._state.runtime, "connected");

    applet.refresh();
    assert.equal(pending.length, 1, "the read the panel is now waiting on");

    clock += SnapshotReader.STALE_AFTER_MS;
    assert.equal(applet.refresh(), false, "a wait inside the staleness window is not a fault");
    assert.equal(applet._state.runtime, "connected");

    clock += 8000;
    const waited = (SnapshotReader.STALE_AFTER_MS + 8000) / 1000;
    assert.equal(applet.refresh(), true);
    assert.equal(applet._state.runtime, "unreadable");
    assert.equal(
        applet._tooltip.text,
        `XPU Workload Manager — The runtime snapshot has not answered in ${waited} seconds`,
    );
    assert.equal(pending.length, 1, "the read is still the mainloop's, and still the only one");
    // And the popup names the file it is stuck on, resolved, like every other
    // failure that got far enough to have one.
    assert.deepEqual(
        PanelStatus.popupLines(applet._state).find((line) => line.label === "Snapshot"),
        {
            label: "Snapshot",
            value: "/home/tester/.local/state/xpu-workload-manager/state.json",
        },
    );

    // And the answer, if it ever comes, is still the one drawn — judged
    // against the clock of the turn it arrived in, which by now is the stale
    // margin and eight seconds past a snapshot that was fresh when the read was
    // asked for.
    pending.pop()();
    assert.equal(applet._state.runtime, "stale");
    applet.on_applet_removed_from_panel();
});

// Counted before this guard existed: ten thousand ticks of an unchanged
// snapshot issued one tooltip write, one accessible-name write and five popup
// label writes each, into St labels whose `set_text` has no equality check of
// its own — seven Pango layouts discarded and rebuilt every second on an idle
// desk, five of them inside a popup that is closed.
test("a tick that changes nothing writes nothing", () => {
    snapshotError = null;
    snapshotContents = snapshotDocument();
    const applet = build();
    let writes = 0;
    applet._tooltip.set_text = () => {
        writes += 1;
    };
    applet.actor.set_accessible_name = () => {
        writes += 1;
    };
    for (const item of applet._lineItems) {
        item.label.set_text = () => {
            writes += 1;
        };
    }

    applet.refresh();
    applet.refresh();
    assert.equal(writes, 0, "an unchanged snapshot is not redrawn");

    // A figure that moves is still drawn, and only what moved is written: the
    // tooltip, the accessible name and the Queued line say a different thing
    // now; the other four popup lines do not.
    snapshotContents = snapshotDocument({metrics: {queueDepth: 9, runningProfiles: 0}});
    applet.refresh();
    assert.equal(writes, 3);
    applet.on_applet_removed_from_panel();
});

test("a snapshot that lands after the applet was removed is not drawn", () => {
    const {pending, environment} = deferredEnvironment(snapshotDocument());
    const applet = build({environment});
    applet.on_applet_removed_from_panel();
    const drawn = applet.symbolicIconNames.length;
    assert.equal(applet._reading, false, "teardown retires the outstanding request");

    pending.pop()();

    assert.equal(applet._state.runtime, "absent");
    assert.equal(applet.symbolicIconNames.length, drawn);
});

test("a corrected snapshot path supersedes a stalled read immediately", () => {
    const {paths, pending, environment} = deferredEnvironment(snapshotDocument());
    const applet = build({environment});

    assert.deepEqual(paths, ["/home/tester/.local/state/xpu-workload-manager/state.json"]);

    applet._runtimeStatePath = "/tmp/elsewhere/state.json";
    applet.settings.bindings.get("runtime-state-path").callback();
    assert.equal(pending.length, 2, "the corrected path does not wait for the old read");
    assert.equal(paths.at(-1), "/tmp/elsewhere/state.json");

    pending.shift()();

    assert.equal(applet._state.runtime, "absent", "the previous file's answer is not drawn");
    assert.equal(applet._reading, true, "the old callback cannot retire the replacement read");
    applet.refresh();
    assert.equal(paths.length, 2, "ticks still deduplicate reads for the current path");

    pending.pop()();

    assert.equal(applet._state.runtime, "connected");
    assert.equal(applet._state.source, "/tmp/elsewhere/state.json");
    applet.on_applet_removed_from_panel();
});

test("property: only the latest snapshot request wins in every completion order", () => {
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (const order of orders) {
        const {paths, pending, environment} = deferredEnvironment(snapshotDocument());
        const applet = build({environment});
        const original = applet._runtimeStatePath;
        for (const target of ["/replacement.json", original]) {
            applet._runtimeStatePath = target;
            applet.settings.bindings.get("runtime-state-path").callback();
        }
        assert.equal(paths.length, 3, "returning to the original path starts a new request");
        let latestArrived = false;
        for (const index of order) {
            pending[index](snapshotDocument({metrics: {queueDepth: index + 1, runningProfiles: 0}}));
            latestArrived ||= index === 2;
            assert.equal(applet._state.queued, latestArrived ? 3 : 0, `completion order ${order}`);
            assert.equal(applet._reading, !latestArrived);
        }
        applet.on_applet_removed_from_panel();
    }
});

test("a path changed without a settings notification is refreshed when the read arrives", () => {
    const {paths, pending, environment} = deferredEnvironment(snapshotDocument());
    const applet = build({environment});
    applet._runtimeStatePath = "/replacement.json";
    pending.shift()();
    assert.equal(paths.at(-1), "/replacement.json");
    assert.equal(applet._state.runtime, "absent");
    pending.shift()();
    assert.equal(applet._state.source, "/replacement.json");
    applet.on_applet_removed_from_panel();
});

// The theme an applet appends to is `Gtk.IconTheme.get_default()`: the
// session's, which outlives every applet that ever touched it.
test("the icons directory leaves the session's icon theme with the applet", () => {
    iconPaths.length = 0;
    iconPaths.push("/usr/share/icons");
    const applet = build();

    assert.deepEqual(iconPaths, ["/usr/share/icons", "/applets/xpuwlm/icons"]);

    applet.on_applet_removed_from_panel();

    assert.deepEqual(iconPaths, ["/usr/share/icons"], "and nothing else goes with it");
});

test("an applet that appended nothing takes nothing back", () => {
    iconPaths.length = 0;
    iconPaths.push("/applets/xpuwlm/icons");
    const applet = build();

    applet.on_applet_removed_from_panel();

    assert.deepEqual(iconPaths, ["/applets/xpuwlm/icons"]);
});

test("an icon theme that cannot be told its search path is left alone", () => {
    const appended = [];
    const iconTheme = {
        get_search_path: () => appended.slice(),
        append_search_path: (candidate) => appended.push(candidate),
    };
    const applet = build({iconTheme});

    applet.on_applet_removed_from_panel();

    assert.deepEqual(appended, ["/applets/xpuwlm/icons"]);
});

// Teardown is the one place an applet gives back what it took from a session
// that outlives it: the icon theme's search path, the settings binding, the
// menu manager's signals, the tooltip's mainloop timers. Written as a run of
// bare statements it gave back everything up to the first release that threw
// and stranded the rest for the life of the session.
test("one release that fails at teardown does not strand the rest", () => {
    const warnings = [];
    // Owned by this applet and no other: the registration only appends an
    // entry that is absent, so a path an earlier applet still holds would be
    // released by that one rather than by this teardown.
    iconPaths.length = 0;
    const counts = {finalized: 0, menuDestroyed: 0, tooltipDestroyed: 0};
    const menu = new RecordingMenu();
    menu.destroy = () => {
        counts.menuDestroyed += 1;
    };
    const applet = build({
        logger: {warn: (message) => warnings.push(message)},
        settingsPlacer: {
            awaitWindow: () => true,
            cancel() {
                throw new Error("the display handler is already gone");
            },
        },
        settings: {
            bind() {},
            finalize() {
                counts.finalized += 1;
            },
        },
        menu,
        tooltip: {
            set_text() {},
            destroy() {
                counts.tooltipDestroyed += 1;
            },
        },
    });
    assert.equal(iconPaths.includes("/applets/xpuwlm/icons"), true);

    applet.on_applet_removed_from_panel();

    // The search path is what leaves with the uninstall, so it is the release
    // a stranded teardown costs the session for good.
    assert.equal(iconPaths.includes("/applets/xpuwlm/icons"), false);
    assert.deepEqual(counts, {finalized: 1, menuDestroyed: 1, tooltipDestroyed: 1});
    assert.equal(applet.menu, null);
    assert.equal(applet._tooltip, null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /the settings-window placer/u);
});

// The same shape one level down: the presentation's three releases are three
// objects, and a menu that refuses to be destroyed used to keep the tooltip's
// mainloop timers armed and leave every reference in place.
test("a menu that refuses to be destroyed still releases the tooltip", () => {
    const warnings = [];
    const menu = new RecordingMenu();
    menu.destroy = () => {
        throw new Error("already destroyed");
    };
    let tooltipDestroyed = 0;
    const applet = build({
        logger: {warn: (message) => warnings.push(message)},
        menu,
        tooltip: {
            set_text() {},
            destroy() {
                tooltipDestroyed += 1;
            },
        },
    });

    applet.on_applet_removed_from_panel();

    assert.equal(tooltipDestroyed, 1);
    assert.equal(applet.menuManager, null);
    assert.deepEqual(applet._drawnLines, []);
    assert.equal(warnings.some((message) => /the popup menu/u.test(message)), true);
});

// `_stopTimer` is what normally removes the refresh source, and a removal that
// fails is exactly when a source is left behind. A source that goes on calling
// into a destroyed applet once a second holds the applet and everything it
// points at reachable for the rest of the session, so it retires itself.
test("a refresh source that outlives teardown retires itself", () => {
    const applet = build();
    const [{callback}] = [...timers.values()].slice(-1);

    assert.equal(callback(), true, "a live applet keeps its own timer");
    applet.on_applet_removed_from_panel();

    assert.equal(callback(), false, "a destroyed applet's timer must not be re-armed");
});


test("a layout proposal needs a second menu activation for the same window", () => {
    const token = "ac".repeat(16);
    let finish;
    let applied = 0;
    const target = {can_maximize: () => true, maximize() { applied += 1; }};
    const gio = global.imports.gi.Gio;
    const child = {
        communicate_utf8_async: (_input, _cancel, callback) => { finish = callback; },
        communicate_utf8_finish: () => [true, JSON.stringify({version: 1, contextToken: token, suggestion: "maximize"})],
        get_successful: () => true,
    };
    const previous = {...gio};
    const display = global.display;
    const glib = global.imports.gi.GLib;
    const oldToken = glib.uuid_string_random;
    glib.uuid_string_random = () => token;
    global.display = Object.assign(new FakeDisplay(), {get_focus_window: () => target});
    global.imports.gi.Meta = {MaximizeFlags: {BOTH: 3}};
    Object.assign(gio, {Subprocess: {new: () => child}, SubprocessFlags: {STDOUT_PIPE: 4}});
    snapshotContents = snapshotDocument();
    const applet = build();
    try {
        applet._state = {...applet._state, layoutPublisher: "c".repeat(32)};
        applet._render();
        const item = applet.menu.items.at(-1);
        item.activate();
        assert.equal(item.label.text, "Cancel layout request");
        finish(child, {});
        assert.equal(item.label.text, "Dismiss layout suggestion");
        const approval = applet.menu.items.at(-1);
        assert.equal(approval.label.text, "Apply suggestion: Maximize");
        assert.equal(applied, 0);
        approval.activate();
        assert.equal(applied, 1);
        global.display.get_focus_window = () => null;
        item.activate();
        assert.equal(notifications.at(-1).summary, "Desktop layout");
        assert.match(notifications.at(-1).body, /Focus a window/u);
        applet._layout.sync(null);
        assert.equal(item.actor.visible, false);
        global.display.get_focus_window = () => target;
        applet._layout.sync("next");
        item.activate();
        finish(child, {});
        const old = applet._approvalItem;
        applet.on_applet_removed_from_panel();
        assert.equal(applet._shownOffer, null);
        assert.equal(applet._approvalItem, null);
        old.activate();
        assert.equal(applied, 1);
    } finally {
        applet.on_applet_removed_from_panel();
        delete gio.Subprocess;
        delete gio.SubprocessFlags;
        Object.assign(gio, previous);
        glib.uuid_string_random = oldToken;
        global.display = display;
        delete global.imports.gi.Meta;
    }
});
