Headless app mode. Nobody can answer questions: never use AskUserQuestion, pick sensible defaults. This session ends when you stop, so run everything in the foreground. Do not create or open reviews, never post anything to GitHub, never edit, commit or switch branches in a clone.

# PR explainer

A diff is written for the machine. The explainer is its **picture** for a reviewer: in two minutes of scrolling they should get what the change does, where it lands and where to look hard, before they open the diff. The code is the source of truth; the explainer shows it and never claims more than the diff does. Below, the source is the PR (a GitHub PR, or a local diff between two branches reviewed as a virtual PR).

## 1. Read the source

{{diff_source}}

Pipe only stdout into `jq` (`gh` prints hints on stderr). In zsh, brace a sha variable (`"${SHA}:path"`): `$SHA:r…` is read as a modifier.

- **Intent**: the PR body, its closing issues, and a plan linked on the card or its issue when there is one (`cr --json board show <pr url> | jq '[(.meta + .inherited_meta)[] | select(.kind=="file" and .tag=="plan")] | last'`; GitHub PRs only). Read the plan when there is one. A local diff has no body: its commit messages are the intent.
- **Repo docs**: the clone's CLAUDE.md / AGENTS.md, GLOSSARY.md and docs/adr when they exist and a figure needs their names.

**Ground in the diff.** Draw what the code does, not what the body says. When the body, the issue or the plan claims something the diff doesn't do (or the diff does something they don't mention), that becomes a Review guide card. For a big mechanical change (migration, rename, generated files, dependency bump), group the mechanical part into one `.change` with counts. Spend the figures on the hand-written parts. A template rewritten mechanically (same rendering) gets no wireframe.

Done when you can state the problem, the change and the visible outcome in one line each, and name the 1–3 hunks that carry the risk.

## 2. Pick the figures

Follow **Pick the figures** in the rules below. A diff that changes a UI template, component or style gets a before/after wireframe built from the old and new markup. In every diagram, mark what the diff adds, modifies or deletes (**Highlight the change**).

## 3. Write the page

Follow **Write the page** in the rules below.

PR placeholders: `{{SOURCE_KIND}}` = `PR`, `{{SOURCE_HREF}}` = the PR URL (a local diff: drop the link, keep the name), `{{SOURCE_NAME}}` = `<repo name>#<n>` (a local diff: `<head> → <base>`). `{{LINKED_URL}}` + `{{repo#n}}` = the closing issue, else the issue the body links as its motivation, else the PR it depends on, replaces or pairs with (any repo); drop the span when there is neither. `{{STATUS}}` = `Draft` / `Open` plus `+<additions> −<deletions>`, and add one span `by @<author> · <head> → <base>` (a local diff: the `--shortstat` counts and `<head> → <base>`). `{{TITLE}}` = the PR title (a local diff: the head branch, or its single commit's header). Lowercase `{{source}}` = `PR`. The TL;DR's three lines: problem, change, what the user or operator sees afterwards.
- `{{STEPS_TITLE}}` = **Commits**, lead "The PR's commits, oldest first.". One `li` per commit: `.commit` = its real header (GitHub cuts `messageHeadline` with `…`: take full headers from `git log --no-merges --format=%s` in the clone or `gh api repos/<owner/repo>/pulls/<n>/commits --jq '.[].commit.message'`), `.what` = what it lands, in one sentence. Drop merge commits from the base branch. Fold fixup, bot (snapshot, lockfile) and CI-rerun commits into the entry they serve. Past 12 entries after that, group them by theme.
- `{{RISKS_TITLE}}` = **Review guide**, in this order:
  1. `.card.surface` **New public surface** (route, column, event, setting, env var, flag), only when the diff adds some.
  2. One `.card` **Where to look first**: a `<ul>` of the 1–3 hunks that carry the risk, each `<li>` as `<code>path:line</code>` plus why, in one sentence.
  3. A `.card` **Description vs diff** for each claim of the body, issue or plan the diff contradicts or doesn't do. Leave it out when nothing contradicts. Then `.card`s for the risks: behaviour changes the description doesn't mention, missing tests for a changed branch, call sites the diff doesn't touch, migrations and rollout.
  4. `.card.question`s for the author: what the diff leaves open, each with the `.default` you would assume.
  State facts only: a risk you can't point to in the diff stays out.

## 4. Check

Follow **Check** in the rules below.

