# A review stays open after publish; each submission is a publication

Publishing used to lock a review for good (`status = 'published'`). Every later pass on a PR then needed a new review on the same target. The published local comments also showed twice: as local rows and as the GitHub threads fetched for the PR.

A review now keeps going across rounds. Each GitHub submission is a `review_publication` row (GitHub review id, verdict, summary as posted, pin, time), added in migration 0053. The comments it sent point to it through `comment.publication_id`. NULL means not sent yet.

- **What publish sends.** Only comments with no publication (`is_publishable`). After a publish, the review's summary and verdict are cleared and its status goes back to `draft`. `review.published_at` keeps the time of the latest publication.
- **Sent comments are GitHub's.** They are read-only (`ensure_comment_editable`), they can't take local replies, and the diff hides them because their GitHub thread already shows them. The *Pub* comment filter still shows them, read-only. Comments folded into the review body (file, file-view, lost anchors) have no thread, but they are marked the same way.
- **Only a pending review locks.** `published_pending` still blocks edits until it is submitted (which records a publication) or discarded.
- **Opening a target reuses its latest review.** Several reviews per target are still possible, through the switcher, `cr new` and the "changes since" interdiff, but publishing no longer forces a new one.

Migration 0053 turns every existing `published` review into a draft. Each one gets a publication built from its stored fields, and its publishable comments (and their publishable replies) are marked sent.

## Considered Options

- Only a `comment.published_at` flag, overwriting `review.github_review_id` on each publish. Rejected: it loses the verdict and pin of earlier rounds.
- Keep `github_comment_id` as the sent marker. Rejected: it is captured on a best-effort basis, and only for inline comments.
- Force one review per target. Deferred: the switcher and the interdiff reviews still use several reviews.
