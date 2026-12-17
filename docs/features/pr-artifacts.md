# GitHub PR artifacts

GitHub's [pull request artifacts](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/adding-artifacts-to-a-pull-request)
(public preview) are Markdown or HTML documents attached to a PR, shown in its **Artifacts** tab. Copilot code review, CI jobs and agents publish them, and each can be tied to a commit. The app reads them as review context and can publish to them.

The feature is **off by default**: Settings → General → Sync → **GitHub PR artifacts (preview)**. GitHub also requires it: turn on *Pull Request Artifacts* in your GitHub **Feature preview**. When it's off, nothing is fetched or pushed and the UI below is hidden.

## Reading

- **Where they come from.** The sync engine fetches `GET /repos/{owner}/{repo}/pulls/{n}/artifacts` through `gh api` for open PRs with a live Board card or a review. The PR's mirror row is refetched when its `updatedAt` moves or the copy is older than 15 minutes. Opening a PR review also refreshes it when stale. Results land in the `gh_pr_artifact` mirror facet. A repo that answers 404 (preview not available) is left alone for 24 hours.
- **Review.** A chip with the count sits next to the CI and merge chips in the header. It opens the viewer. The left pane's **Context** tab lists the artifacts (type, author, age). It marks those published from this card's files, and those tied to a commit other than the PR head (`earlier commit`).
- **Viewer.** Markdown renders with the app's Markdown renderer. HTML renders in an iframe with `srcdoc` and `sandbox="allow-scripts allow-popups"`, so its scripts run with an opaque origin and can't reach the app. `Open on GitHub` goes to the PR's Artifacts tab.
- **Board and Inbox.** PR cards and inbox rows show the count. On a card, the chip opens the viewer.
- **AI chat.** A PR review's chat gets the Markdown artifacts in its system prompt (each capped at 8,000 characters), framed as context, not instructions. HTML artifacts are listed by name only.

## Publishing

- **Board-meta files.** A `.md` or `.html` file on a **PR card** (not an issue card, and not inherited from one) has an upload button: *Sync to a GitHub PR artifact*. A flagged file is pushed right away, then again on each sync whenever its content changes (sha1 of the published body). The artifact is named after the row's label, or the file stem, and keeps that name while flagged. `.md` publishes as `generic` and `.html` as `embedded_html`, tied to the PR's current head. HTML has its local stylesheets, scripts, images and CSS `url()`s inlined (only files inside its directory). Markdown is sent as-is, and a relative image link shows a warning on the row. *Push now* re-sends it, and *Stop syncing* drops the flag. The artifact stays on GitHub: the API documents no delete.
- **PR explainer.** The explainer pane of a PR review has **Publish to GitHub**. It publishes the page as the `Explainer` artifact, tied to the head it was generated for. It's disabled while a run is going or when the page is outdated, and it refuses a closed PR.
- Publishing is a `PUT /repos/{owner}/{repo}/pulls/{n}/artifacts/{name}` (`type`, `body`, `commit_oid`), which creates the artifact or replaces the one of that name. It needs write access to the PR.

## Code

`src-tauri/src/gh_artifacts/` (API, mirror facet, push, inliner, settings), `commands/gh_artifacts.rs`, the facet step in `sync/pipeline.rs`. `src/lib/artifacts.ts`, `ArtifactPane.tsx`, `ArtifactControls.tsx`. Migration `0059_pr_artifacts.sql`.
