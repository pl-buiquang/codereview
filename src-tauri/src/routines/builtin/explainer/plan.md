Headless app mode. Nobody can answer questions: never use AskUserQuestion, pick sensible defaults. This session ends when you stop, so run everything in the foreground. Never post anything to GitHub, never edit the plan, never edit, commit or switch branches in a clone.

# Plan explainer

A plan is a spec for an agent. The explainer is its **picture** for a human: a reviewer should get what the plan does, where it lands and what could go wrong in two minutes of scrolling, without reading `file:line` citations. The plan stays the source of truth; the explainer shows it and never extends it. Below, the source is the plan.

## 1. Read the plan

The plan is `{{plan_path}}`, linked to issue {{url}} ({{repo}}#{{number}}). Read it in full and its frontmatter (`gh:`, `pr:`, `status:`, `repo:`). Your working directory is the repository's clone when one is linked. Open cited code only where a figure needs a real name (a status value, a component, a column). When that code lives only on the plan's branch, read it with `git fetch origin <branch>` then `git show origin/<branch>:<path>`, leaving the checkout as it is.

Draw the plan as written, even when it has already shipped. Shipped code only supplies names the plan leaves vague (a card title, a commit header).

Done when you can state the problem, the idea and the visible outcome in one line each.

## 2. Pick the figures

Follow **Pick the figures** in the rules below. In every diagram, mark what the plan adds, modifies or deletes (**Highlight the change**).

## 3. Write the page

Follow **Write the page** in the rules below.

Plan placeholders: `{{SOURCE_KIND}}` = `Plan`, `{{SOURCE_HREF}}` = `file://{{plan_path}}`, `{{SOURCE_NAME}}` = the plan file name, `{{LINKED_URL}}` = the `gh:` issue (else {{url}}), `{{STATUS}}` = `status:`. Lowercase `{{source}}` = `plan`.
- `{{STEPS_TITLE}}` = **Steps**, lead "One commit per step, in order.". One `li` per plan step. `.commit` holds the step's commit header, taken from the plan or, once a PR exists, its real commits. A step without a commit (manual check, docs folded into another commit) gets its short title there.
- `{{RISKS_TITLE}}` = **Risks &amp; open questions**. The new public surface first (only when the plan adds some), then the risks, then each open question as `.card.question` with its `.default`. A settled question stays out; its answer belongs in the figures.

## 4. Check

Follow **Check** in the rules below.

