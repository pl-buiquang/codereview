# Review screen

The review screen shows the diff of a GitHub PR or a local "virtual PR" (two branches), lets you comment on it, and tracks a verdict. Everything autosaves.

## Diff viewer

- **Split / unified.** Toggle in the review header. The initial mode comes from Settings (`defaultViewType`, default split).
- **Word-level highlighting.** Settings > "Highlight intra-line changes" (`markEdits`). Off by default. Even when on, it is skipped for files with more than 2000 changed lines.
- **Expand context.** Collapsed gaps between hunks, above the first hunk and below the last hunk have expanders: reveal 20 lines at a time, or the whole gap. The surrounding source is fetched on first use. Expansion past the file top or bottom is clamped (`leadingExpandRange` / `trailingExpandRange` in `src/lib/diff.ts`).
- **Large diffs.** A file with more changed lines (added + deleted) than Settings > "Max diff lines per file" (`largeDiffMaxLines`, default 3000, minimum 100) is not rendered. It shows a notice with an "Open in VSCode" button; "View file" is disabled and find-in-diff skips it.
- **File tree.** The left pane has `Files`, `Comments` and (PR reviews only) `Context` tabs. Files are grouped into a directory tree in diff order; single-child directory chains collapse into one node (`src/components`). The Comments tab lists threads with open/resolved filters. The Context tab shows the linked board card's metadata (plan files, links, notes, Claude sessions). Hide or show the pane with `b`.
- **Viewed.** Each file header has a checkbox that collapses the file. It is stored per review and still works on published reviews.
- **Go to definition.** Hold `⌘/Ctrl` and hover an identifier: it is underlined when a declaration exists. Click it to jump (see [Go to definition](#go-to-definition)).
- **Blame mode.** The header's "Blame" button (or `Shift+B`) adds a blame column. It switches the diff to unified, and turning it off restores the previous layout; picking Split also turns it off. Context and added lines are blamed at the review head, removed lines at the base. The first line of each run of one commit shows its age, author, subject, PR number (parsed from a `(#123)` or `Merge pull request #123` subject, or matched to a mirrored PR head) and a commit icon. The other lines show a bar tinted by age. Click a blame cell to open the file at that commit. The PR number opens it on GitHub (`⌘/Ctrl`-click opens it as a review), and the commit icon opens the repository graph at that commit. Blame is only fetched while the mode is on. It needs a local clone; remote-only reviews disable it. The mode is per tab and not saved.
- **File history.** The "View file" button has a menu with "File history": the commits that touched the file (`git log --follow`, 100 per page), from the review head back. Click one to open the file at that commit, read-only and with blame on. The file pane and the file-at-commit view have their own Blame and File history buttons. Each move between blame and history versions is a step in the global Back / Forward history (`⌘/Alt + ←/→`, mouse side buttons), and those views have ‹ › buttons for it.
- **Find.** `⌘/Ctrl + F` opens "Find in diff", or "Find in file" while the file pane is open (it searches that file only). `Enter` / `Shift+Enter` go to the next / previous match, `Esc` closes.

## Go to definition

Holding `⌘/Ctrl` over a word in the diff underlines it **only if a declaration of it exists** in the pinned commit (LEFT = base, RIGHT = head); the first `⌘/Ctrl` press is enough to start looking. `⌘/Ctrl + click` opens a popover at the pointer right away (with a spinner while the lookup runs):

- one declaration, and its line is in the diff: the view scrolls to that line and flashes it, no popover;
- otherwise the popover lists up to 10 declarations with a snippet, "Go to line" (line is in the diff), "View file" (the file pane, scrolled to the declaration) and "Open" (VSCode, in the chat worktree, at that line). The clicked file comes first, then the other files in the diff.

The same works inside the file pane (head side): one declaration opens straight in the pane.

A jump is a step in the app's Back/Forward history (`⌘←` / `⌘→`, mouse side buttons): Back returns to the scroll position (and closed file pane) you jumped from, Forward to where the jump landed (`src/lib/navHistory.ts`, `recordJump`).

It needs a local clone that has the commit; PRs without one find nothing.

**How it works** (`src-tauri/src/definitions/`). No language server and no index, so cost does not grow with the repo or the number of open reviews, and nothing is kept between lookups:

1. one loose `git grep -l` lists the files containing something shaped like a declaration of the word;
2. the first 30 of them (clicked file, then files in the diff, then the rest) are read in one `git cat-file --batch` and parsed with tree-sitter, keeping only declarations *named* the word. Hits in comments and strings fall away;
3. languages without a grammar use a strict one-line `git grep -n` instead.

At most 2 lookups run at once; a hover lookup is dropped as soon as a newer one starts. Files over 512 KB are skipped. On a 1,500-file Ruby repo a lookup takes 60–120 ms.

### Supported languages

| Language | Extensions | Mode |
|---|---|---|
| Ruby | `rb`, `rake` (`erb` as a starting point) | tree-sitter |
| Python | `py`, `pyi` | tree-sitter |
| Rust | `rs` | tree-sitter |
| TypeScript / JavaScript | `ts`, `tsx`, `mts`, `cts`, `js`, `jsx`, `mjs`, `cjs` | tree-sitter |
| TypeScript / JavaScript (single-file components) | `vue`, `svelte` | grep only |
| C# | `cs` | tree-sitter |
| Go | `go` | grep only |
| Java / Kotlin / Scala / Swift / PHP / Dart | `java`, `kt`, `kts`, `scala`, `swift`, `php`, `dart` | grep only |
| C / C++ | `c`, `h`, `cpp`, `cc`, `hpp`, `cxx` | grep only |

Any other file type finds nothing. A unit test checks that this table lists every extension of the registry.

### Adding a language

Everything is declared in `src-tauri/src/definitions/languages.rs` (`LANGUAGES`).

- **Grep only (quick).** Add a `Language` entry: `extensions`, `grep_globs` (pathspecs to search) and an `exact` function returning ERE patterns that match a one-line declaration of `sym`. Add a case to the `grep_only_languages_and_unknown_files` test.
- **Tree-sitter (precise).**
  1. `cargo add tree-sitter-<lang>` in `src-tauri`.
  2. Write `src-tauri/src/definitions/queries/<lang>.scm`: a pattern per kind of declaration, capturing the declared identifier as `@name` and the whole declaration as `@definition.<kind>`. Look at the existing queries; `tree-sitter parse` or a unit test in `tags.rs` shows the node names.
  3. Add a `Parser` (`grammar`, `query`, `extensions`) to the language's `parsers`, plus `parsed_globs` and a `shortlist` function: loose ERE patterns that every declaration of `sym` matches (false positives are fine, misses are not).
  4. Add a case to `src-tauri/src/definitions/tags.rs` tests. `every_registered_query_compiles` catches queries that do not fit the grammar.
- Update the table above.

## Comments

Click a diff line to comment. Shift-click a second line on the same side to comment on a range. A comment is anchored by `(file, side, line)`, with `side` being `LEFT` (old) or `RIGHT` (new), plus `start_line` for ranges.

| Kind | How | Published as |
|---|---|---|
| Inline | Click a line (or `c` on the line cursor) | Inline GitHub review comment |
| Multi-line | Shift-click a second line | Inline comment with a start line |
| Whole-file | "Comment on file" in the file header | Folded into the review body under "File-level comments" |
| File view | "View file" opens the full head-side file in a slide-out pane; comment on any line, including lines outside the diff | Folded into the review body (`origin = file_view`) |

"View file" is disabled for deleted, binary and too-large files. Exports also keep whole-file and file-view comments, labelled "(whole file)" and "(file view)".

### Suggested changes

Write a fenced block with the `suggestion` info string; GitHub renders it as a suggested change.

````
```suggestion
replacement line(s)
```
````

For a RIGHT-side selection or comment, the composer shows "± Insert suggestion", which prefills the block with the current line(s). It is hidden for LEFT-side comments, whole-file and file-view comments, outdated comments, and lines that are not in the loaded diff text.

### Threads

- Local threads are laid out like GitHub threads: the tag pill, the publish toggle (accent plane = published, grey = local), the badges and Write/Preview sit top left, **Resolve** and delete top right, and a row under the thread holds **Reply…** and **Send to chat**, plus **My voice** on AI comments ([AI notes and tags](focus-and-ai.md#ai-notes-and-tags)).
- Reply to any root comment (one level of replies). Replies fold under their root on export and publish.
- "Resolve" / "Unresolve" on a comment thread. Resolved threads collapse to a one-line "Resolved" bar; click it to expand, "Hide resolved thread" to collapse again. Resolving collapses and unresolving expands.
- The file header shows "N comments, M resolved".
- Threads fetched from GitHub render separately and can be resolved from here; replies to them are drafts you publish with "Publish N draft replies".

## Staleness and "Update review"

Each review pins its own `base_sha` / `head_sha` ([ADR 0001](../adr/0001-pin-lives-on-review.md)). Reopening or refreshing the PR never moves an existing review.

- When the branch moves past the pin, the header shows a "new commits" badge. On a draft, **Update review** moves the pin to the latest commits and re-anchors the comments. A comment on a line the diff rewrote or moved is looked up by its text in the new revision (trimmed lines, plus up to 3 lines of context; a unique best match only, never a lone `}` or blank line). A toast reports how many moved (and how many of those were found by content) and how many could not follow (marked outdated). A review pending on GitHub never moves.
- A comment anchored to a SHA its side has since moved past gets an `outdated · <sha>` badge, and the header shows "outdated comments".
- Review actions menu > **Re-anchor comments** moves comments onto the review's commits and clears the badges (drafts only).

## Other

- **Track on board.** For a PR that isn't on the Board (never tracked, or discarded), the review actions menu offers **Track on board**.
- **One open review per target.** Opening a PR or virtual PR from anywhere (Board, Inbox, Conversations, command palette, repository view, deep links, `cr create`) resumes its latest review (draft or pending on GitHub). A new review is created only when the target has none.
- **Review switcher.** A target can have several reviews (for example one per kind of pass). The header switcher appears only when there is more than one.
- **Stack navigation.** On a PR in a GitHub native stack, ‹ / › after `#N` open the review of the nearest open PR below / above it (found or created). If that review is already open in a tab, it switches to it; otherwise it replaces the current tab. Turn off *Stack navigation replaces the current tab* in Settings → Review defaults to open it in its own tab instead. They read the mirror, so they show at once when the stack is known; the header's PR fetch also mirrors the stack's other PRs, so they fill in when it lands. An end of the stack has no arrow.
- **Autosave.** There is no save button. Comment text saves 400 ms after you stop typing; other edits hit the database as you make them.
- **Publishing keeps the review open.** Comments a publish sent are read-only and hidden (see [Publishing](github.md#publishing)); everything else stays editable for the next round. A review that is pending on GitHub must be submitted or discarded before editing. Viewed-file state, panel widths and sidebar state still change.
- Export, import and clipboard: see [Import and export](import-export.md).

## Keyboard shortcuts

Defaults from `SHORTCUT_ACTIONS` in `src/lib/shortcuts.ts`. Every one can be rebound in [Settings → Shortcuts](settings.md#shortcuts), and the `?` overlay shows your current keys.

| Keys | Action |
|---|---|
| `⌘/Ctrl + P` | Quick access — search reviews |
| `⌘/Ctrl + W` | Close current tab (app menu, fixed) |
| `Ctrl + PageUp` / `Ctrl + PageDown` | Previous / next tab |
| `⌘/Alt + ←` / `⌘/Alt + →` | Navigate back / forward |
| `]` / `[` | Next / previous file |
| `n` / `p` | Next / previous comment thread |
| `j` / `k` | Move line cursor down / up (active file) |
| `c` | Comment on the focused line |
| `b` | Toggle file list sidebar |
| `t` | Jump to file |
| `Space` | Expand / collapse PR details |
| `'` | Toggle chat panel |
| `⌘/Ctrl + F` | Find in the diff |
| `?` | Toggle shortcut help |
| `Shift + B` | Toggle blame mode (diff, file pane, repository graph diff) |
| `Esc` | Close find / help / composer / line cursor (fixed) |

Notes:

- Global shortcuts are dispatched in `src/App.tsx`, review ones in `ReviewView.tsx`, and stack previous / next (no default) in `StackNav.tsx`. The back/forward modifier is `⌘` on macOS and `Alt` elsewhere. Mouse side buttons 3 / 4 also go back / forward.
- Single-key shortcuts do not fire while typing in an input, textarea or editable field.

## Where it lives

- `src/components/ReviewView.tsx`: header, diff rendering, expanders, composer, threads, export modal.
- `src/components/FileJumpList.tsx`: left pane (file tree, comment list, Context tab).
- `src/components/FileViewPane.tsx`: full-file slide-out pane.
- `src/lib/blame.ts`, `src/components/BlameGutter.tsx`, `FileHistoryList.tsx`, `CommitFileView.tsx`, `ViewFileButton.tsx`, `CommitLinks.tsx`: blame mode and file history. Backend in `src-tauri/src/graph/blame.rs` and `src-tauri/src/commands/blame.rs`.
- `src/components/ReviewSwitcher.tsx`: switching between reviews of one target.
- `src/components/ContextPane.tsx`: board-card context tab.
- `src/lib/diff.ts`: parsing, tokenizing, expand ranges, suggestion fences, large-diff check.
- `src/lib/staleness.ts`: outdated-comment check.
- `src/lib/shortcuts.ts`: shortcut actions, defaults and key matching; `src/lib/keyboard.ts`: cursor and thread helpers.
- `src-tauri/src/commands/review.rs`: review/comment commands, `ensure_draft` locking, publish payload.
