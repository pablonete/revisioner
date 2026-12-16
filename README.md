# Revisioner

**A personal pull-request inbox for the GitHub Copilot desktop app.** See what needs a review, what changed since your last pass, and what can wait. Open a PR's local review session from the queue and come back to the same context later.

## One queue, two views

**List** puts review state, check status, and time waiting together. Expand a PR's history for context, or move it to Ignore without changing anything on GitHub.

![List view with four active pull requests, an expanded review history, and one PR each in Ignore and Closed](docs/screenshots/list.png)

**Canvas** lets you arrange the same PRs on a board. Drag cards, or focus one and use the arrow keys. The dashed arrow points from the worker change to its prerequisite: deploy the API that accepts both delivery event formats **before** the worker starts emitting the new format. The arrow documents rollout order; it doesn't enforce it.

![Canvas view with a dashed arrow pointing from the worker PR to the API compatibility PR](docs/screenshots/canvas.png)

Both screenshots show the shipped UI with fictional PRs. No real review queue was used.

## Install

You'll need a GitHub Copilot desktop app that supports canvas extensions and installing from GitHub folders. Use a local session with extensions allowed. Install the [GitHub CLI](https://cli.github.com/) (`gh`) and sign it in to the GitHub.com account whose queue you want to use: `gh auth login --hostname github.com`. No separate Node.js or npm install is needed to run the extension.

1. In Copilot chat, ask: **“Install the Revisioner canvas extension for my user from `https://github.com/pablonete/revisioner/tree/main/pr-review-queue`.”** Use the [extension folder URL](https://github.com/pablonete/revisioner/tree/main/pr-review-queue), not the repository homepage. User scope makes it available across local projects.
2. Ask **“Open the PR review queue canvas”**, then click **Refresh**. Revisioner discovers open PRs that directly request your review or are assigned to you, excluding your own PRs.
3. Use **Review** or **Resume** to open or focus the matching local Copilot session. If no session exists, the PR's repository must already be configured in Copilot before Revisioner can open one. You still decide what to submit on GitHub.

Already running an older copy of `pr-review-queue`? Use one installation at a time: duplicate copies declare the same canvas and tools. Keep any queue data separate from the installation files.

## Make it yours

- **Add a PR:** Ask Copilot to add a full GitHub.com PR URL to your review queue. This is useful for PRs that don't formally request your review.
- **Record a dependency:** In the chat with the canvas open, give Copilot both PR URLs and the reason one must land or deploy first. Ask it to preserve the board's other dependencies. The screenshot's example is a compatibility rollout: “The worker PR depends on the API PR because the API must accept both formats before the worker emits the new one.”
- **Schedule a refresh (optional):** Ask Copilot to create an hourly session automation in your queue chat. Have it call `pr_review_queue_sync`, follow any returned archive instructions subject to app safeguards, then send one notification covering new and priority re-review items, priority first. Have it call `pr_review_queue_acknowledge` only after that notification is delivered. Without a schedule, use the Refresh button.
- **Archive linked review sessions (optional):** Under **How this works**, enable **Automatically archive eligible linked local review sessions on refresh**. This is off by default and also applies to previously closed or merged PRs once enabled. Copilot verifies the PR and linked session and honors the app's ownership and worktree protections. Turning it off stops new archive requests; it doesn't restore sessions already archived.

## Where your data goes

Revisioner reads GitHub.com through the authenticated `gh` CLI. It reads PR and review metadata, check results, timeline events, and relevant review replies; syncing does not write to GitHub. The canvas is served on loopback. GitHub avatars, if shown, load from GitHub's avatar service.

Your queue, history, notification state, linked session IDs, layout, dependencies, and archive preference are stored on this device in `$COPILOT_HOME/extension-data/pr-review-queue/queue.json` (`~/.copilot` is the default Copilot home). `PR_REVIEW_QUEUE_DATA_DIR` can point the extension process to a separate data directory. Refresh refuses to use another GitHub login once a queue is associated with an account. Don't commit or share the data directory.

When you ask Copilot to add a PR, open a review session, record dependencies, or run the optional automation, the relevant PR and session details can appear in the Copilot conversation and tool results. Review and archive actions are handed off to the native Copilot app; they don't submit a GitHub review. Linked sessions are local, but the Copilot conversation is not a local-only data boundary.

See the [behavior specification](docs/spec.md) for the details.

## License

Revisioner is licensed under the [MIT License](LICENSE). Vendored assets retain their [Primer](primer-LICENSE) and [Octicons](octicons-LICENSE) MIT notices.
