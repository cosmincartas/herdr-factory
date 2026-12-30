// The Setup tab of a project: its name, its root workspace, where its issues come from, and Remove.
// `view` is the screen (main.js): it holds the state and carries the actions out.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { mainRemote, mismatch } from "./projects.js";
import { errorLine, heading, warnLine } from "./run-ui.js";
import { button, field, tilde } from "./ui.js";

const KINDS = [["github", "GitHub repositories"], ["jira", "Jira projects"]];

const section = (t, title) => v_flex().flex_none().gap(6)
  .child(heading(t, title).flex_none());

function root(view, t, project) {
  const found = view.store.seen.get(project.root), remote = found?.repo ? mainRemote(found.repo.remotes) : null;
  return section(t, "Root workspace")
    .child(h_flex().flex_none().gap(8).items_center()
      .child(v_flex().flex_1().min_w(0)
        .child(div().id("root-folder").truncate().child(tilde(project.root)))
        .child((found?.problem ? errorLine(t, found.why, true)
          : div().truncate().text_color(t.muted).child(!found ? "Looking…" : remote ? `${remote.name}  ${remote.url}` : "No remote.")).id("root-remote").text_size(12)))
      .child(button(t, "root-change", "Change…", (_e, cx) => view.choose(cx))))
    .when(!!view.choosing, (el) => el.child(view.choices(t)));
}

function sources(view, t, project, [kind, title]) {
  return section(t, title)
    .children(project[kind].map((name) => h_flex().id(`${kind}-${name}`).flex_none().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().child(name))
      .child(button(t, `${kind}-remove-${name}`, "Remove", (_e, cx) => view.drop(kind, name, cx)))))
    .child(h_flex().flex_none().gap(8).items_center()
      .child(field(t, `${kind}-field`, view.fields[kind], view.editing === kind))
      .child(button(t, `${kind}-add`, "Add", (_e, cx) => view.submit(kind, cx))));
}

function warning(view, t, project) {
  const repo = view.store.seen.get(project.root)?.repo;
  if (!repo || !mismatch(project.github, repo.remotes)) return null;
  const remotes = repo.remotes.map((r) => `${r.name} (${r.url})`).join(", ");
  return warnLine(t, `None of the GitHub repositories (${project.github.join(", ")}) matches a remote of the root: ${remotes || "it has no remotes"}.`)
    .id("warning").flex_none().p(10).rounded(8).border(1).border_color(t.border).text_size(12);
}

function removal(view, t, project) {
  if (!view.removing) return h_flex().flex_none().child(button(t, "remove", "Remove project", (_e, cx) => view.askRemove(cx)));
  return v_flex().id("remove-question").flex_none().gap(8).p(10).rounded(8).border(1).border_color(t.border)
    .child(div().text_size(15).child(`Remove "${project.name}"? The Factory only forgets it: no folder, space or login is touched.`))
    .child(h_flex().flex_none().gap(8)
      .child(button(t, "remove-yes", "Remove", (_e, cx) => view.removeProject(cx)))
      .child(button(t, "remove-no", "Keep", (_e, cx) => view.keepProject(cx), true)));
}

/** A project of another machine: what it is made of. Only that machine's own Factory changes it. */
function farSetup(t, project) {
  const line = (text) => div().text_size(12).text_color(t.muted).child(text);
  return v_flex().id("setup").flex_1().min_h(0).gap(18).py(14).overflow_y_scrollbar()
    .child(div().id("setup-far").flex_none().text_color(t.muted).child(`This project is on ${project.machine}. Change it in the Factory there.`))
    .child(section(t, "Root workspace").child(div().id("root-folder").truncate().child(project.root)))
    .children(KINDS.map(([kind, title]) => section(t, title).children(project[kind].length ? project[kind].map((name) => div().id(`${kind}-${name}`).truncate().child(name)) : [line("None.")])));
}

export function setup(view, t, project) {
  if (project.machine) return farSetup(t, project);
  const warn = warning(view, t, project);
  return v_flex().id("setup").flex_1().min_h(0).gap(18).py(14).overflow_y_scrollbar()
    .child(section(t, "Name").child(h_flex().flex_none().gap(8).items_center()
      .child(field(t, "name-field", view.fields.name, view.editing === "name"))
      .child(button(t, "rename", "Rename", (_e, cx) => view.submit("name", cx)))))
    .child(root(view, t, project))
    .when(!!warn, (el) => el.child(warn))
    .children(KINDS.map((kind) => sources(view, t, project, kind)))
    .child(removal(view, t, project));
}
