# Revisioner

**A personal pull-request inbox for the GitHub Copilot desktop app.** Add PRs or let them automatically added when you're assigned as a reviewer. Open a PR's local review session from the queue and come back to the same context later. Arrange PRs in a board so you can see their dependencies.

The best usage is having a top coordinator session with Revisioner open, and every review will be a sub-session nested there. They will get automatically archived (see below).

## One queue, two views

**List** puts review state, check status, and time waiting together. Expand a PR's history for context, or move it to Ignore (local state).

![List view with four active pull requests, an expanded review history, and one PR each in Ignore and Closed](docs/screenshots/list.png)

**Board** lets you arrange the same PRs by dragging cards. Dashed arrows show dependencies, including across repositories. Your agent can identify and record these dependencies from chat.

![Board view with a dashed arrow pointing from the worker PR to the API compatibility PR](docs/screenshots/board.png)

## Install

You'll need a GitHub Copilot desktop app that supports canvas extensions. Use a local session with extensions allowed. Install the [GitHub CLI](https://cli.github.com/) (`gh`) and sign it in to the GitHub.com account whose queue you want to use: `gh auth login --hostname github.com`.

1. Install Revisioner from a git clone so you can update it later. In a terminal (macOS or Linux):

   ```bash
   EXT="${COPILOT_HOME:-$HOME/.copilot}/extensions"
   git clone --branch main https://github.com/pablonete/revisioner.git "$EXT/.revisioner-src"
   ln -s .revisioner-src/revisioner "$EXT/pr-review-queue"
   ```

   Then ask Copilot to **“reload extensions”**. The extension folder must be named `pr-review-queue`; that name is the extension's ID, and your queue data is keyed to it. The clone is hidden from extension discovery by its leading dot. Keep it on `main` and don't develop in it: whatever it has checked out is what runs.

   If you'd rather not keep a clone, ask in Copilot chat instead: **“Install the extension from `https://github.com/pablonete/revisioner/tree/main/revisioner` for my user, named `pr-review-queue`.”** This copies the current version, and you'll need to repeat it to update.
2. Ask **“Open Revisioner”**, then click **Refresh**. Revisioner discovers open PRs that directly request your review or are assigned to you, excluding your own PRs.
3. Use **Review** or **Resume** to open or focus the matching local Copilot session. If no session exists, the PR's repository must already be configured in Copilot before Revisioner can open one. You still decide what to submit on GitHub.

## Update

Updates are something you run, not something the extension does to itself. For a clone install:

```bash
git -C "${COPILOT_HOME:-$HOME/.copilot}/extensions/.revisioner-src" pull --ff-only
```

Then ask Copilot to **“reload extensions”**. For a copy install, repeat the chat install above with the same `pr-review-queue` name.

To move a copy install to a clone, move `~/.copilot/extensions/pr-review-queue` somewhere outside `extensions/` as a backup, then follow step 1. Your queue data is stored separately and is unaffected.

## Make it yours

- **Add a PR:** Ask Copilot to add any PR URL to your review queue. This is useful for PRs that don't formally request your review.
- **Record a dependency:** In the chat with Revisioner open, give Copilot both PR URLs and the reason one must land or deploy first, or ask Copilot to identify these dependencies for you.
- **Archive linked review sessions (optional):** Under **How this works**, enable **Automatically archive eligible linked local review sessions on refresh**. This is off by default and also applies to previously closed or merged PRs once enabled.

## Where your data goes

Revisioner reads GitHub.com through the authenticated `gh` CLI. It reads PR and review metadata, check results, timeline events, and relevant review replies; syncing does not write to GitHub. The canvas is served on loopback.

Your queue, history, notification state, linked session IDs, layout, dependencies, and archive preference are stored on this device in `$COPILOT_HOME/extension-data/pr-review-queue/queue.json` (`~/.copilot` is the default Copilot home). `PR_REVIEW_QUEUE_DATA_DIR` can point the extension process to a separate data directory.

See the [behavior specification](docs/spec.md) for the details.

## License

Revisioner is licensed under the [MIT License](LICENSE). Vendored assets retain their [Primer](primer-LICENSE) and [Octicons](octicons-LICENSE) MIT notices.
