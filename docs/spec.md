# Revisioner specification

Revisioner is a personal pull request queue for GitHub.com. **List** is for scanning and triage. **Board** is for arranging the same PRs spatially and seeing dependencies. Neither view changes GitHub by itself.

## Shared behavior

- The header contains Refresh, the time since the last sync, a **List | Board** toggle, and a filter. The toggle sits immediately before the filter on the same line, even when the controls wrap below the title on a narrow panel.
- Status and wait indicators stay in a single horizontal row in both views, including compact Board cards.
- Refresh reads GitHub and updates the local queue. While a refresh is running, its icon animates and progress replaces the relative timestamp without shifting the list. Partial results show a warning; affected records may be stale.
- The case-insensitive filter matches title, repository, PR number, author, and status text. Filtering does not change placement, coordinates, or counts.
- **Active** shows a green pill for PRs waiting for the user, followed by `of N` for the total. **Ignore** and **Closed** show totals in neutral pills. Reviewed PRs can remain Active without counting as waiting.
- **How this works** opens an in-panel guide with numbered steps and a workflow diagram.
- **Settings** opens an in-panel dialog with custom review instructions, the **Storybook for UI PRs** option, and automatic session archiving. Changes apply when saved.
- The footer shows the installed version and date as plain text (for example, **v0.1.0 · Dec 17, 2026**). The extension reads `revisioner/version.json` at startup and sends it to the panel. If the file is missing, unreadable, or invalid, the footer omits the version and date.
- When newer commits need review, the PR links to the changes since the user's last reviewed revision on GitHub, even if the approval was dismissed: the PR's partial diff (`/pull/N/files/<reviewed>..<head>`), or a compare view when the branch was force-pushed. The row counts only PR commits and omits the count if the reviewed commit is outside the returned list. The link opens in the browser, not in a local review session.

## List

- **Active** is visible by default. **Ignore** and **Closed** are collapsible.
- Each row shows the PR title and state icon, a link and copy action, the author, review and check status, wait indicators when available, and review controls. Status and wait indicators are right-aligned on the author line. Drafts use the draft PR icon, not an extra badge.
- Expand **History** on a row to see recorded events. A current review strikes through the title unless the PR needs priority re-review.
- Active and Ignore sort priority re-reviews first, then unreviewed before reviewed, then oldest known wait first. Closed sorts newest closures first.

## Board

```text
+--------------------------------+------------+
| Active                         | Ignore     |
| Arrange PRs and dependencies   | Small cards|
+--------------------------------+------------+
| Closed: small cards                         |
+---------------------------------------------+
```

- Cards show the same information and actions as List, except History. Ignore and Closed use smaller cards and start as overlapping stacks.
- Drag from any non-interactive part of a card, or focus the card and use the arrow keys. Links and buttons retain their own actions. A card can move only inside its current area; dragging cannot change its queue status.
- Save the initial layout locally. Moving one card can bring it forward and overlap others, but never moves the other cards. Coordinates and stacking order are saved per PR and area.
- A newly placed card takes the highest available gap in its area without moving existing cards. A change in queue placement moves the PR to its new area and restores its saved position there, if one exists.
- Click the **Ignore** or **Closed** header to collapse the area. Closed shrinks to its header and count. Ignore becomes a narrow strip with a vertical label and a count pill. Expanding restores the cards without changing their saved positions.

### Dependencies

- The session agent can identify and record explicit prerequisites from PR descriptions, rollout instructions, or other evidence. Related PRs are not necessarily dependent. Dependencies describe the expected order; they do not enforce merge gates.
- In Active, a dashed straight line with an open arrowhead points **from the dependent PR to the prerequisite**. It connects the facing card edges and follows the cards when they move. Only connections between visible Active cards are drawn; there is no dependency text inside cards.
- When dependencies are known before initial placement, lay out the related Active PRs in prerequisite order, with unrelated PRs alongside them. Later dependency updates must not rearrange saved cards.

## Workflow

1. **Collect PRs.** Refresh discovers open PRs directly assigned to the signed-in user or requesting their review. To track another PR, ask in chat: `Add <GitHub PR URL> to my review queue`. Automatic discovery excludes the user's own PRs.
2. **Triage.** Use a PR's action menu to move it between Active and Ignore. An explicit placement overrides automatic placement for open PRs. An unreviewed request waiting more than seven days can move to Ignore automatically. A previously reviewed PR stays Active when new commits arrive without a fresh review request or assignment. After you review the new head, it stays Active and is struck through. Sync clears stale automatic Ignore placement for reviewed PRs without changing explicit placement. Closed and merged PRs always go to Closed.
3. **Review.** **Review** finds an existing local session for the exact PR or opens one if none exists and the repository is already configured. **Resume** uses the linked session. If the match is ambiguous, ask the user to choose; if the session is archived, ask the user to restore it. Opening a session does not submit a review or make changes to the PR. Send custom review instructions or **Storybook for UI PRs** when the verified session hasn't received the current settings; send a notice when clearing settings it previously received. Record delivery only when the coordinator confirms the message was accepted for that same session.
4. **Re-review when needed.** Keep the session available after the review. The queue checks whether the review applies to the current revision. New commits put an Active PR back in the waiting count until you review the new head. For a watched PR, a new revision, a renewed request, or an author reply can make it a priority re-review. When the review session reports a submitted review, refresh the queue.
5. **Optional archive on closure.** Automatic archiving is off until explicitly enabled in **Settings**. When enabled (including for previously closed PRs), verify the exact linked local session and confirm on GitHub that the PR is still closed or merged. Archive only if the coordinator is allowed to archive that session and doing so won't discard unrelated work. Record completion only after verifying the archived state. If verification or archiving fails, leave it pending.

### Scheduled refresh and notifications

An optional hourly session automation can refresh the same queue with no GitHub writes. When automatic archiving is enabled, it processes any returned archive requests before notifications. It sends one combined update for new PRs and priority re-reviews, with priority first. Acknowledge only successfully delivered notifications. Aging, placement changes, merges, closures, reopens, and routine archiving do not produce notifications.

## Local state and sharing

- Use the signed-in GitHub CLI account; a queue already associated with a different login must not refresh under the wrong account.
- Store queue data in `$COPILOT_HOME/extension-data/pr-review-queue/queue.json`, with `~/.copilot` as the default Copilot home. `PR_REVIEW_QUEUE_DATA_DIR` can override the data directory.
- Keep personal PR records, history, linked session IDs, notifications, coordinates, dependency data, and settings out of the extension folder and any shared package or gist. The extension folder contains only the implementation, assets, version metadata, and tests.

## Versioning

Every pull request that changes `revisioner/` must bump the SemVer version in `revisioner/version.json`: patch for fixes, minor for features, and major for changes that break saved queue data. The date uses `YYYY-MM-DD` and can stay the same or move forward. The PR check runs on every pull request and passes when the diff doesn't touch `revisioner/`. Otherwise it requires a valid version and date and compares them against the current tip of the base branch, using the base branch's validator. If the base has no version file yet, a valid first version passes. Rerun the check after another versioned PR merges, because an earlier green run was against an older base.
