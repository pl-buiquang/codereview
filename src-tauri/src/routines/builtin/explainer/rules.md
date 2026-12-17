## Explainer rules

The **source** is what the page explains: a plan or a PR. The sections above say what the source is, how to read it, what goes in the `{{STEPS_TITLE}}` and `{{RISKS_TITLE}}` sections and what the header shows. Everything else is here.

Assets: `{{assets}}` (`template.html`, `check.mjs`). The page goes to `{{output}}`; it is the only file you may write, besides the screenshots in `{{shots}}`. The app links it and shows it once you stop: do not run `cr board meta add`, do not open it.

### Pick the figures

Choose 2–4 figures for **How it works**, each driven by a signal in the source:

| Signal in the source | Figure |
|---|---|
| New or changed statuses, lifecycle | mermaid `stateDiagram-v2` |
| Actor ↔ service calls (operator, browser, API, S3, queue) | mermaid `sequenceDiagram` |
| Services, buckets, queues, repos involved | mermaid `flowchart` with `subgraph`s (architecture) |
| New tables, columns, relations | mermaid `erDiagram` |
| Template, page, button, modal, badge changes, or a visible change in rendered output (PDF, image, email, generated docx) | before/after `.wire-window` wireframe of the output |
| Flags or config combinations that pick a behaviour | decision `flowchart` |
| Rules that propagate over time (deps, holds, retries, waves) | `.stepper` walkthrough, 4–8 frames |
| An operator's or user's journey through screens | user-flow `flowchart` |

Plus the **Big picture** (before → after, always) and the fixed sections. UI changes always get a wireframe. A source with no UI and no time-based rule still gets two figures.

Done when each chosen figure answers a question a reviewer would ask, and no two figures answer the same one.

### Write the page

Copy `{{assets}}/template.html` to `{{output}}`, overwriting it on rerun. Replace every `{{…}}` and every sample block. The sections are fixed, in this order: TL;DR, Big picture, How it works, What changes, `{{STEPS_TITLE}}`, `{{RISKS_TITLE}}`. `{{TITLE}}` is the source's title, `{{YYYY-MM-DD}}` today's date. Header placeholders: `{{SOURCE_KIND}}` (`Plan` / `PR`), `{{SOURCE_HREF}}`, `{{SOURCE_NAME}}`, `{{LINKED_URL}}` + `{{repo#n}}` (the issue or PR), `{{STATUS}}`; lowercase `{{source}}` in prose is `plan` / `PR`. Each header `span` shows source data only: drop the ones the source has nothing for. Delete every sample block you don't use (an unchosen stepper, wireframe or mermaid figure).

Writing rules:
- **Grounded**: every box, state, label and wireframe element maps to something the source names. Mermaid node labels are human words ("Release page", "S3 evidence bucket"). Code refs go in the figure's `details.refs` fold or the `.change small` line.
- **Highlight the change** in every diagram, so a reader sees what the source adds without reading labels. The template's CSS colours these from the theme tokens (light and dark):
  - `flowchart`: `A[Label]:::new`, `:::changed`, `:::removed`; untouched context nodes `:::ctx`. A subgraph takes `class <subgraph id> new` (or `changed`). A new edge is `==>` (drawn green); a removed edge gets `linkStyle <n> stroke:#dc2626,stroke-dasharray:4`.
  - `stateDiagram-v2`: `class S1,S2 new` (or `changed` / `removed`) on its own line.
  - `sequenceDiagram`: wrap new messages in `rect rgba(34,197,94,.14)` … `end`, changed ones in `rect rgba(245,158,11,.16)` … `end` (mermaid's `rect` takes no CSS variables).
  - `erDiagram` ignores classes: name the new tables and columns in the caption.
  - Big picture: Before marks what goes away (`removed`) and keeps the rest `ctx`; After marks what arrives (`new` / `changed`, `==>` for the new path) and keeps the same `ctx` nodes, so the two columns line up.
  - Mark against existing context: a diagram where every node is `new` says nothing. When a whole component is new, show the existing pieces it plugs into as plain or `ctx` nodes.
  - Under each highlighted diagram, before the `figcaption`, a `.legend` with only the chips it uses (`new changed removed ctx path`; `ctx` reads "unchanged", `path` reads "new path").
- Every figure has a `figcaption` starting with `<strong>Notice:</strong>` and one sentence saying what to look at.
- Wireframes: show only the area that changes, plus enough context to locate it. Mark new elements `.added`, modified `.changed`, removed `.removed`. Put these on elements inside the window, never on the `.wire-window` itself: its `overflow:hidden` clips the tag (a brand-new page is new by its title). Use `.wire-modal-backdrop` inside the window for dialogs, `.wire-note` for annotations. A figure can stack several `.compare` rows and full-width `.wire-window`s (a brand-new page has no "before": give it one full-width window).
- Stepper: nodes are `.node[data-id]` laid out in `.stage` (wrap columns in `.vstack` for branches). Each frame sets `nodes: {id: "<state> [focus]"}` with states `pending ready running waiting done held stale forced skipped failed ok warn danger`. Give each node one state, plus `focus` on the node that just changed (`held` = waiting on a dependency, dashed). The caption says what just happened and why, in one sentence (inline `<code>` allowed). Frames are linear: show an alternative branch (Keep vs Rerun) in the last caption, or as a second stepper when both branches matter.
- **What changes**: one `.change` per component or file group. Use the `kind` tags `new`, `edit` and `surface` (new public surface: route, column, event, setting).
- `{{STEPS_TITLE}}`: an `ol.timeline`, one `li` per entry, with `.commit` holding the commit header and `.what` what lands. The sections above say where the entries come from. A grouped entry lists its headers in `.commit`, one per line with `<br/>`.
- `{{RISKS_TITLE}}`: `.cards` with the new public surface first (`.card.surface`, only when the source adds some), then `.card`s, then `.card.question`s with their `.default`. The sections above say what each card holds.
- Mermaid, per diagram type:
  - `flowchart`: quote node labels that contain `()/:#;` (`A["Run now (comment)"]`).
  - `sequenceDiagram`: aliases stay unquoted (`participant R as Force-start route`), messages break on `;`, and `Note` boxes clip long lines, so split them with `<br/>` every few words.
  - `stateDiagram-v2`: transition text after `:` can't be quoted, so write it without `:`, `(` or `)`.
  - Everywhere: a label starting with `+ `, `- `, `* ` or `1. ` renders as a markdown list ("Unsupported markdown: list"): reword it. `<br/>` for line breaks, labels and subgraph titles about four words (long ones get clipped or shrink the whole chart). Inside a `.compare` column a chart has half the width: prefer `flowchart LR` with few nodes there. Pinned CDN imports only (mermaid is wired). When a custom figure truly needs d3, add `https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm` in a module script.

### Check

When `{{assets}}/node_modules/playwright` is missing, run `npm install --prefix {{assets}}` first; if the check then reports a missing browser, run `npx --prefix {{assets}} playwright install chromium`. Then:

```sh
node {{assets}}/check.mjs {{output}} {{shots}}
```

It renders light and dark, then reports console errors, broken mermaid blocks, unfilled `{{…}}`, diagrams shrunk below 50% of their natural size and figures overflowing horizontally. It also warns (without failing) about diagrams with no highlight: fix each one, or keep it only when the figure shows context with nothing new in it. It writes one full-page screenshot per scheme plus one per figure (`<name>-<scheme>-fig<N>.png`) in `{{shots}}`. Read the per-figure shots; the full page is too shrunk to judge labels. `ok` proves the page renders, not that it reads: overlapping subgraphs and clipped labels only show in the screenshots. It also writes `<name>.static.html` next to the page: the same page with each diagram drawn as SVG (light and dark) and the mermaid script removed. That copy is what gets published as a GitHub PR artifact, whose sandbox blocks the mermaid CDN; leave it.

Done when both schemes print `ok`, nothing overflows, and you have read the per-figure screenshots of the final run: labels are legible and unclipped, subgraphs don't overlap, wireframes look like the screen they stand for, and the stepper's first frame makes sense on its own. When the check cannot run at all (no `node`, no network for the install), say so in your final message and stop with the page written.

### Hand over

Finish with at most 5 lines: the figures chosen (one line each) and the check result.
