# md-preview

A pane that shows a Markdown file rendered, beside the terminals, and reloads it when the file
changes (a folder watch on this computer, and a read every 3 s, which also covers remote spaces
and Git-ignored folders).

`herdr-explorer` opens it: the eye on a `.md`, `.markdown` or `.mdx` row, or `p` on one.
There is one preview per tab: previewing another file in the same tab switches the open pane to
it. Close it like any pane.

It opens with

```js
run("pane.split", { direction: "right", mod: "md-preview", props: { tab, file, on } })
```

and follows the shared value `md-preview.show` (`{ [tab]: { file, on, at } }`): the newest
request for its own tab wins over its props, so a restored pane shows the last file previewed
there. Without `tab` in its props, it shows `file` only.

## Limits

- Rendering is Herdr's `TextView.markdown`: headings, lists, tables, code, quotes, links.
  Bold and italic don't show, and images and ```mermaid blocks are not drawn.
- No keyboard scrolling: scroll with the mouse or touchpad.
