// herdr-factory: clone of Herdr's sheet-tabs. + opens factory-new-menu (it has
// Claude (ACP)). A space with a factory run also gets the Run and Issue panels, and the strip above
// the terminals: a hidden block may not have started, so it can't show itself. The same goes for the
// band above Changes that hands a plain space to the factory. The Factory button, before the panels',
// opens the Factory screen (mods/factory) over the whole window. install.js asks to run install.sh when
// that mod, or New space's, isn't linked.

import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { spaces, panes, checking, exec, run, openOverlay, theme, window, shared, setShared, layout, layoutOptions, settings, nextCommand } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "../../shared/ui/sidebar.ts";
import { offeredPanels, planNode, planPanel, wantsStrip } from "./panels.js";
import { canHandOver, placeOf, runOf } from "../../shared/runs/state.ts";
import { join, runsKnown, runsNow } from "../../shared/runs/store.ts";
import { command, note, openFactory } from "./install.js";

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;
// `width`: its button with a label. Without one a button takes ICON_WIDTH.
const PANELS = {
  run: { label: "Run", icon: "mods/factory-tabs/run.svg", width: 54 },
  issue: { label: "Issue", icon: "mods/factory-tabs/issue.svg", width: 60 },
  files: { label: "Files", icon: "mods/files/file.svg", width: 64 },
  changes: { label: "Changes", icon: "mods/changes/changes.svg", width: 86 },
};
const FACTORY = { label: "Factory", icon: "mods/factory-tabs/factory.svg", width: 82 }; // opens a screen, not a panel
const ICON_WIDTH = 32;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

/** Whether the runs of a space's machine are listed yet. */
const known = space => runsNow() !== null && runsKnown(space?.machine);

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

// The runs whose Run tab has opened by itself, oldest first.
function openedRuns() {
  try {
    const ids = JSON.parse(localStorage.getItem("runs.opened") ?? "[]");
    if (Array.isArray(ids)) return ids;
  } catch {}
  return [];
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.inGit = new Map(); // folder -> whether git knows it, as last asked
    this.asking = null; // the folder asked for since the band was last out of the question
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    // The only block that always shows: with the sidebar hidden it is what announces blocked agents.
    if (checking()) return;
    join(cx);
    cx.spawn(note);
    cx.spawn(async () => { for (;;) await command(await nextCommand()); });
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // Opens, closes and remembers the space's panel; panels.js decides.
  syncPanel(space, foundRun, panel, body, offered, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body), opened = openedRuns();
    const plan = planPanel({
      space: space.id, before: this.space, now, stored: savedPanels()[space.id], loaded: known(space), run: foundRun, offered, opened,
      waiting: Boolean(this.pending) && this.pending.want !== now, dropped: this.dropped,
    });
    this.space = plan.space;
    this.dropped = plan.dropped;
    if (!plan.waiting) this.pending = null;
    if (plan.opened && !checking()) localStorage.setItem("runs.opened", JSON.stringify([...opened, plan.opened].slice(-100)));
    if (plan.save !== undefined) this.savePanel(space.id, plan.save);
    if (plan.show !== undefined) this.showPanel(plan.show, cx);
  }

  // Shows the run strip in spaces with a run. → whether it shows now.
  syncStrip(strip, space, foundRun) {
    if (!strip) return false;
    const option = layoutOptions().run_strip, shown = !strip.hidden;
    const { asked, send } = planNode({ want: wantsStrip({ loaded: known(space), run: foundRun, option }), shown, asked: this.stripAsked });
    this.stripAsked = asked;
    if (send !== undefined) run(send ? "layout.show" : "layout.hide", { id: strip.id });
    return shown && option !== "tab"; // layout() doesn't tell what an option hides
  }

  // Shows the band above Changes in a plain space that the factory can take over.
  syncHand(band, space, allSpaces, panel, body, cx) {
    if (!band) return;
    const free = shownPanel(panel, body) === "changes" && canHandOver(space, runsNow(), allSpaces);
    const folder = free ? placeOf(space, panes()) : null;
    if (folder !== this.asking) {
      this.asking = folder;
      if (folder) this.askGit(folder, cx);
    }
    // Until git has answered it stays away: it may never show elsewhere.
    const { asked, send } = planNode({ want: free && this.inGit.get(folder) === true, shown: !band.hidden, asked: this.handAsked });
    this.handAsked = asked;
    if (send !== undefined) run(send ? "layout.show" : "layout.hide", { id: band.id });
  }

  askGit(folder, cx) {
    if (checking()) return;
    cx.spawn(async cx => {
      const r = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: folder, timeout: 10000 }).catch(() => null);
      this.inGit.set(folder, r?.code === 0 && r.stdout.trim() === "true");
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const allSpaces = spaces(), space = allSpaces.find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    const foundRun = space ? runOf(space, runsNow(), allSpaces) : null;
    const offered = offeredPanels(foundRun, shared("workspace.panels") ?? ["files", "changes"], (body?.children ?? []).map(child => child.id));
    const buttons = Object.keys(PANELS).filter(id => offered.includes(id));
    const stripShows = this.syncStrip(findNode(root, "run-strip"), space, foundRun);
    this.syncHand(findNode(root, "panel-hand"), space, allSpaces, panel, body, cx);
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = buttons.reduce((sum, id) => sum + PANELS[id].width, FACTORY.width);
    const iconWidths = (buttons.length + 1) * ICON_WIDTH;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet. Not when the
    // run strip lies between them.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = stripShows ? null : (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/factory-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(0)))
        .when(c.active && !compact, el => el.child(foot("right").right(0)));
    };
    this.syncPanel(space, foundRun, panel, body, offered, cx);
    const rightButton = (id, { label, icon }, on, action) => h_flex().id(id).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
      .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
      .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
      .on_click(action).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
    const factoryButton = () => rightButton("factory", FACTORY, false, (_e, cx) => cx.spawn(openFactory));
    const panelButton = id => {
      const on = panel && !panel.hidden && body?.active === id;
      return rightButton(`panel-${id}`, PANELS[id], on, (_e, cx) => this.choosePanel(space, on ? null : id, cx));
    };
    const windowIcon = name => svg(`mods/factory-tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map(item)))
        .when(shown.length > 0, el => el.child(Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(6).left(0).right(0).h(9))))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "factory-new-menu", kind: "popup", width: 250, height: 543 }))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(panelIcons, el => el.child(factoryButton()).children(buttons.map(panelButton)))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
