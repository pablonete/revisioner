# Revisioner

**A personal pull-request inbox for the GitHub Copilot desktop app.** Add PRs or let them automatically added when you're assigned as a reviewer. Open a PR's local review session from the queue and come back to the same context later. Arrange PRs in a board so you can see their dependencies.

The best usage is having a top coordinator session with the canvas opened, and every review will be a sub-session nested there. They will get automatically archived (see below).

## One queue, two views

**List** puts review state, check status, and time waiting together. Expand a PR's history for context, or move it to Ignore (local state).

![List view with four active pull requests, an expanded review history, and one PR each in Ignore and Closed](docs/screenshots/list.png)

**Canvas** lets you arrange the same PRs on a board the way they make sense for you by dragging cards. See dependencies with dashed arrow points, specially useful between repos. These dependencies can be discovered and rendered by your agent in the chat.

![Canvas view with a dashed arrow pointing from the worker PR to the API compatibility PR](docs/screenshots/canvas.png)

## Install

You'll need a GitHub Copilot desktop app that supports canvas extensions. Use a local session with extensions allowed. Install the [GitHub CLI](https://cli.github.com/) (`gh`) and sign it in to the GitHub.com account whose queue you want to use: `gh auth login --hostname github.com`.

1. In Copilot chat, ask: **“Install the Revisioner canvas extension for my user from `https://github.com/pablonete/revisioner/tree/main/revisioner`.”** Use the [extension folder URL](https://github.com/pablonete/revisioner/tree/main/revisioner), not the repository homepage. User scope makes it available across local projects. If you have the old `pr-review-queue` extension installed, disable it before installing `revisioner`; the new installation uses the same saved queue.
2. Ask **“Open the PR review queue canvas”**, then click **Refresh**. Revisioner discovers open PRs that directly request your review or are assigned to you, excluding your own PRs.
3. Use **Review** or **Resume** to open or focus the matching local Copilot session. If no session exists, the PR's repository must already be configured in Copilot before Revisioner can open one. You still decide what to submit on GitHub.

## Make it yours

- **Add a PR:** Ask Copilot to add any PR URL to your review queue. This is useful for PRs that don't formally request your review.
- **Record a dependency:** In the chat with the canvas open, give Copilot both PR URLs and the reason one must land or deploy first, or ask Copilot to identify these dependencies for you.
- **Archive linked review sessions (optional):** Under **How this works**, enable **Automatically archive eligible linked local review sessions on refresh**. This is off by default and also applies to previously closed or merged PRs once enabled.

## Where your data goes

Revisioner reads GitHub.com through the authenticated `gh` CLI. It reads PR and review metadata, check results, timeline events, and relevant review replies; syncing does not write to GitHub. The canvas is served on loopback.

Your queue, history, notification state, linked session IDs, layout, dependencies, and archive preference are stored on this device in `$COPILOT_HOME/extension-data/pr-review-queue/queue.json` (`~/.copilot` is the default Copilot home). `PR_REVIEW_QUEUE_DATA_DIR` can point the extension process to a separate data directory.

See the [behavior specification](docs/spec.md) for the details.

## License

Revisioner is licensed under the [MIT License](LICENSE). Vendored assets retain their [Primer](primer-LICENSE) and [Octicons](octicons-LICENSE) MIT notices.
