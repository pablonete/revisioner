import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ensureRecord, logEvent, parsePR, waitLabel } from "./store.mjs";

const exec = promisify(execFile);
const stamp = date => Date.parse(date) || 0;
const page = "per_page=100";
const pull = pr => `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`;
const timeline = pr => `repos/${pr.owner}/${pr.repo}/issues/${pr.number}/timeline?${page}`;
const fields = `
    id state closedAt mergedAt title isDraft headRefOid mergeStateStatus reviewDecision
    mergeQueueEntry { id }
    author { login url avatarUrl(size:48) __typename }
    assignees(first:100) { nodes { login } }
    reviewRequests(first:100) { pageInfo { hasNextPage endCursor } nodes { requestedReviewer { ... on User { login } } } }
    reviews(author:$login,last:20,states:[APPROVED,CHANGES_REQUESTED,COMMENTED,DISMISSED]) {
        pageInfo { hasPreviousPage }
        nodes { url submittedAt state commit { oid } }
    }
    commits(last:1) { nodes { commit { oid statusCheckRollup { state } } } }
    reviewCommits: commits(last:100) { nodes { commit { oid } } }
`;

async function gh(path, ...args) {
    const options = {
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_PAGER: "cat" },
        maxBuffer: 16 * 1024 * 1024,
        timeout: 25000,
    };
    for (const command of ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh"]) {
        try {
            const result = await exec(command, ["api", "--hostname", "github.com", path, ...args], options);
            return JSON.parse(result.stdout);
        } catch (error) {
            if (error.code === "ENOENT") continue;
            if (error.killed) throw new Error("GitHub request timed out.");
            const reason = error.stderr?.match(/HTTP \d{3}/)?.[0];
            throw new Error(reason ? `GitHub returned ${reason}.` : "GitHub request failed.");
        }
    }
    throw new Error("GitHub CLI (gh) was not found.");
}

async function graphql(query, variables) {
    const args = ["-f", `query=${query}`];
    for (const [key, val] of Object.entries(variables)) {
        args.push(typeof val === "number" ? "-F" : "-f", `${key}=${val}`);
    }
    const result = await gh("graphql", ...args);
    if (result.errors?.length || !result.data) throw new Error("GitHub could not verify the requested PR data.");
    return result.data;
}

const pages = async endpoint => (await gh(endpoint, "--paginate", "--slurp")).flat();
const loginIs = (actor, login) => actor?.login?.toLowerCase() === login.toLowerCase();

export async function identity(login) {
    const user = await gh("user");
    if (typeof user?.login !== "string" || !user.login) throw new Error("GitHub CLI could not identify the signed-in github.com user.");
    if (login && !loginIs(user, login)) {
        throw new Error(`This queue belongs to @${login}. Sign GitHub CLI in to that github.com account before refreshing.`);
    }
    return user.login;
}

async function search(login, qualifier) {
    const results = await gh(`search/issues?${page}`, "--method", "GET", "--paginate", "--slurp",
        "-f", `q=is:open is:pr ${qualifier}:${login} -author:${login}`);
    const items = results.flatMap(result => result.items);
    if (!results.length || results.some(result => result.incomplete_results) || items.length < results[0].total_count) {
        throw new Error("GitHub returned incomplete search results.");
    }
    return items.map(item => parsePR(item.html_url));
}

export async function readPR(pr, login) {
    const vars = { owner: pr.owner, repo: pr.repo, number: pr.number, login };
    const data = await graphql(`query($owner:String!,$repo:String!,$number:Int!,$login:String!) {
        repository(owner:$owner,name:$repo) { pullRequest(number:$number) { ${fields} } }
    }`, vars);
    const p = data.repository?.pullRequest;
    if (!p) throw new Error("Pull request is unavailable.");
    const info = {
        ...p,
        assigned: p.assignees.nodes.some(actor => loginIs(actor, login)),
        direct: false,
        checkCommit: p.commits.nodes[0]?.commit,
        reviews: p.reviews.nodes.filter(r => r.submittedAt),
    };
    if (p.state !== "OPEN") return info;
    let requests = p.reviewRequests;
    while (true) {
        info.direct = requests.nodes.some(node => loginIs(node.requestedReviewer, login));
        if (info.direct || !requests.pageInfo.hasNextPage) break;
        const next = await graphql(`query($owner:String!,$repo:String!,$number:Int!,$cursor:String!) {
            repository(owner:$owner,name:$repo) { pullRequest(number:$number) {
                reviewRequests(first:100,after:$cursor) { pageInfo { hasNextPage endCursor } nodes { requestedReviewer { ... on User { login } } } }
            } }
        }`, { owner: pr.owner, repo: pr.repo, number: pr.number, cursor: requests.pageInfo.endCursor });
        requests = next.repository.pullRequest.reviewRequests;
    }
    if (p.reviews.pageInfo.hasPreviousPage) {
        info.reviews = (await pages(`${pull(pr)}/reviews?${page}`))
            .filter(r => loginIs(r.user, login) && r.state !== "PENDING" && r.submitted_at)
            .map(r => ({ url: r.html_url, submittedAt: r.submitted_at, state: r.state, commit: { oid: r.commit_id } }));
    }
    return info;
}

const failedRollup = state => state === "FAILURE" || state === "ERROR";
const pendingRollup = state => state === "PENDING" || state === "EXPECTED";

export function checkStatus(rollup, checks) {
    if (rollup === "SUCCESS") return "SUCCESS";
    if (!failedRollup(rollup) && !pendingRollup(rollup)) return undefined;
    if (!checks) return failedRollup(rollup) ? "UNCLASSIFIED_FAILURE" : "PENDING";

    const failures = checks.filter(check => check.__typename === "CheckRun"
        ? check.status === "COMPLETED" && check.conclusion && !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(check.conclusion)
        : failedRollup(check.state));
    if (failures.some(check => check.isRequired === true)) return "REQUIRED_FAILURE";
    if (failures.some(check => check.isRequired !== false) || (failedRollup(rollup) && !failures.length)) {
        return "UNCLASSIFIED_FAILURE";
    }
    if (pendingRollup(rollup) || checks.some(check => check.__typename === "CheckRun"
        ? check.status !== "COMPLETED" : pendingRollup(check.state))) return "PENDING";
    return "OPTIONAL_FAILURE";
}

async function checkContexts(pr, info) {
    const checks = [];
    let cursor;
    do {
        const data = await graphql(`query($owner:String!,$repo:String!,$oid:GitObjectID!,$pr:ID!,$cursor:String) {
            repository(owner:$owner,name:$repo) { object(oid:$oid) { ... on Commit {
                statusCheckRollup { contexts(first:100,after:$cursor) {
                    pageInfo { hasNextPage endCursor }
                    nodes {
                        __typename
                        ... on CheckRun { status conclusion isRequired(pullRequestId:$pr) }
                        ... on StatusContext { state isRequired(pullRequestId:$pr) }
                    }
                } }
            } } }
        }`, { owner: pr.owner, repo: pr.repo, oid: info.checkCommit.oid, pr: info.id, ...(cursor ? { cursor } : {}) });
        const contexts = data.repository?.object?.statusCheckRollup?.contexts;
        if (!contexts || (contexts.pageInfo.hasNextPage && !contexts.pageInfo.endCursor)) {
            throw new Error("GitHub did not return the full check context.");
        }
        checks.push(...contexts.nodes.filter(Boolean));
        cursor = contexts.pageInfo.hasNextPage ? contexts.pageInfo.endCursor : undefined;
    } while (cursor);
    return checks;
}

export function lastReviewOf(info) {
    return info.reviews.filter(r => r.commit?.oid)
        .sort((a, b) => stamp(b.submittedAt) - stamp(a.submittedAt))[0];
}

export function sinceReviewLink(pr, from, to, status, commits) {
    if (status === "ahead") {
        const index = commits.indexOf(from);
        const count = index < 0 || commits.at(-1) !== to ? undefined : commits.length - index - 1;
        return { from, to, commits: count, url: `https://github.com/${pr.owner}/${pr.repo}/pull/${pr.number}/files/${from}..${to}` };
    }
    if (status === "diverged" || status === "behind") {
        return { from, to, forcePushed: true, url: `https://github.com/${pr.owner}/${pr.repo}/compare/${from}..${to}` };
    }
    return undefined;
}

async function sinceReview(pr, info, cached) {
    const from = lastReviewOf(info)?.commit.oid;
    const to = info.headRefOid;
    if (info.state !== "OPEN" || !from || !to || from === to) return undefined;
    const status = cached?.from === from && cached.to === to
        ? (cached.forcePushed ? "diverged" : "ahead")
        : (await gh(`repos/${pr.owner}/${pr.repo}/compare/${from}...${to}?per_page=1`)).status;
    return sinceReviewLink(pr, from, to, status, info.reviewCommits.nodes.map(node => node.commit.oid));
}

async function details(pr, info, login, watch, cachedSince) {
    const errors = [];
    let since;
    try {
        since = await sinceReview(pr, info, cachedSince);
    } catch (error) { errors.push(`${pr.key} changes since review: ${error.message}`); }
    const rollup = info.checkCommit?.statusCheckRollup?.state;
    let ci = checkStatus(rollup);
    if (info.state === "OPEN" && (failedRollup(rollup) || pendingRollup(rollup))) {
        try {
            ci = checkStatus(rollup, await checkContexts(pr, info));
        } catch (error) { errors.push(`${pr.key} check requirements: ${error.message}`); }
    }
    let events;
    let replies;
    if (info.state === "OPEN" && (info.direct || info.assigned || watch)) {
        try {
            const items = await pages(timeline(pr));
            events = items.filter(e => ["review_requested", "review_request_removed"].includes(e.event)
                ? loginIs(e.requested_reviewer, login)
                : ["assigned", "unassigned"].includes(e.event) && loginIs(e.assignee, login));
            events.sort((a, b) => stamp(a.created_at) - stamp(b.created_at));
        } catch (error) { errors.push(`${pr.key} timeline: ${error.message}`); }
    }
    if (watch && !watch.notified && info.state === "OPEN" && !info.isDraft &&
        !info.reviews.some(r => stamp(r.submittedAt) > stamp(watch.baselineAt))) {
        try {
            const comments = await pages(`${pull(pr)}/comments?${page}`);
            const roots = new Set(comments.filter(c => c.pull_request_review_id === watch.reviewId).map(c => c.id));
            replies = comments.filter(c => roots.has(c.in_reply_to_id) && loginIs(c.user, watch.author) &&
                stamp(c.created_at) > stamp(watch.baselineAt));
        } catch (error) { errors.push(`${pr.key} review replies: ${error.message}`); }
    }
    return { ci, events, replies, errors, since };
}

function authorInfo(author) {
    if (!author) return { label: "Unknown author" };
    return {
        label: author.__typename === "Bot" ? `${author.login} [bot]` : `@${author.login}`,
        url: author.url,
        avatarUrl: author.avatarUrl,
    };
}

export function statusText(record) {
    if (!record.liveAt) return record.legacySummary || "Waiting for first sync";
    if (record.state !== "OPEN") return record.state === "MERGED" ? "Merged" : "Closed";
    const statuses = [];
    if (record.reviewed) statuses.push(record.reviewState === "APPROVED" ? "Approved by you" : "Reviewed by you");
    else if (record.reviewDecision === "APPROVED") statuses.push("Approved by others");
    else if (record.reviewDecision === "REVIEW_REQUIRED") statuses.push("Review required");
    else if (record.reviewDecision === "CHANGES_REQUESTED") statuses.push("Changes requested");
    if (!record.reviewed && record.changedSinceReview) statuses.push("Changed since your review");
    if (record.ci === "SUCCESS") statuses.push("Checks passed");
    else if (record.ci === "REQUIRED_FAILURE") statuses.push("Required checks failing");
    else if (record.ci === "OPTIONAL_FAILURE") statuses.push("Non-required checks failing");
    else if (record.ci === "UNCLASSIFIED_FAILURE" || failedRollup(record.ci)) statuses.push("Checks failing; requirements unknown");
    else if (["PENDING", "EXPECTED"].includes(record.ci)) statuses.push("Checks pending");
    if (record.mergeState === "DIRTY") statuses.push("Merge conflicts");
    return statuses.join(" · ") || "Open";
}

function notification(state, record, id, type, reason, url, now) {
    state.notifications[id] ??= { id, key: record.key, type, reason, url, createdAt: now };
}

export function mergePRSnapshot(state, pr, info, extra, now, discovered, notify = true) {
    const old = state.records[pr.key];
    const own = loginIs(info.author, state.login);
    const currentReview = info.reviews.filter(r => r.commit?.oid === info.headRefOid && r.state !== "DISMISSED")
        .sort((a, b) => stamp(b.submittedAt) - stamp(a.submittedAt))[0];
    const eligible = info.state === "OPEN" && !own && (info.direct || info.assigned) && !currentReview;
    if (!old && (!discovered || !eligible)) return;
    const record = old ?? ensureRecord(state, pr.url);
    if (record.liveAt && stamp(record.liveAt) > stamp(now)) return;
    const priorState = record.state;
    if (priorState !== info.state) {
        const label = { MERGED: "Merged", CLOSED: "Closed without merging", OPEN: "Reopened" }[info.state];
        if (priorState || info.state !== "OPEN") logEvent(record, "state", info.closedAt ?? now, label);
        if (info.state !== "OPEN") {
            record.closedWait = waitLabel(record, stamp(info.closedAt ?? now));
        } else {
            delete record.closedWait;
            delete record.sessionArchive;
        }
    }
    const reviewed = Boolean(currentReview);
    const lastReview = lastReviewOf(info);
    const whenReview = extra.events?.filter(e => e.event.startsWith("review_")).at(-1);
    const whenAssign = extra.events?.filter(e => ["assigned", "unassigned"].includes(e.event)).at(-1);
    const waitKind = info.direct ? "request" : info.assigned ? "assignment" : undefined;
    const start = info.direct && whenReview?.event === "review_requested" ? whenReview.created_at
        : !info.direct && info.assigned && whenAssign?.event === "assigned" ? whenAssign.created_at : undefined;
    Object.assign(record, {
        title: info.title, author: info.author ? authorInfo(info.author) : record.author ?? authorInfo(), state: info.state,
        draft: info.isDraft, queued: Boolean(info.mergeQueueEntry), head: info.headRefOid, direct: info.direct, assigned: info.assigned, reviewed,
        reviewState: currentReview?.state, changedSinceReview: Boolean(lastReview && lastReview.commit.oid !== info.headRefOid),
        closedAt: info.closedAt, mergedAt: info.mergedAt,
        reviewDecision: info.reviewDecision, mergeState: info.mergeStateStatus, ci: extra.ci, sinceReview: extra.since, liveAt: now,
    });
    if (extra.events || !waitKind || record.waitKind !== waitKind) {
        record.waitKind = waitKind;
        record.waitSince = start;
    }
    const hasReviewed = info.reviews.length > 0 || record.history.some(event => event.kind === "review");
    if (record.state === "OPEN" && !waitKind && !record.manual && !hasReviewed && !record.watch) {
        record.baseSection = "ignore";
    } else if (record.baseSection === "ignore" && (record.waitSince || (record.state === "OPEN" && hasReviewed))) {
        delete record.baseSection;
    }
    if (start) logEvent(record, waitKind, start, waitKind === "request" ? "Review requested from you" : "Assigned to you", undefined, `${waitKind}:${start}`);
    for (const r of info.reviews) {
        const label = `Your review: ${r.state.toLowerCase().replaceAll("_", " ")}${r.commit?.oid ? ` · ${r.commit.oid.slice(0, 8)}` : ""}`;
        const imported = record.history.find(event => event.id === r.url && event.label === "Review recorded in the Markdown queue");
        if (imported) Object.assign(imported, { at: r.submittedAt, label });
        else logEvent(record, "review", r.submittedAt, label, r.url, r.url);
    }
    if (!old) {
        logEvent(record, "queue", now, "Added to queue from GitHub");
        if (notify) notification(state, record, `new:${pr.key}`, "new", statusText(record), record.url, now);
    }
    const watch = record.watch;
    const finished = watch && (info.state !== "OPEN" || info.reviews.some(r => stamp(r.submittedAt) > stamp(watch.baselineAt)));
    if (finished) {
        record.priority = false;
        delete state.notifications[`watch:${record.key}:${watch.reviewId}`];
    } else if (watch && !info.isDraft) {
        const reply = extra.replies?.at(0);
        const newRequest = info.direct && whenReview?.event === "review_requested" &&
            stamp(whenReview.created_at) > stamp(watch.baselineAt);
        const reason = info.headRefOid !== watch.head ? `New revision ${info.headRefOid.slice(0, 8)}`
            : reply ? "The author replied to your review" : newRequest ? "Your review was requested again" : undefined;
        if (reason) {
            record.priority = true;
            if (!watch.notified) {
                notification(state, record, `watch:${record.key}:${watch.reviewId}`, "priority", reason, reply?.html_url ?? record.url, now);
            }
        }
    } else if (watch && info.isDraft) {
        record.priority = false;
        delete state.notifications[`watch:${record.key}:${watch.reviewId}`];
    }
    if (!eligible) delete state.notifications[`new:${pr.key}`];
}

async function mapLimited(items, run) {
    let index = 0;
    const results = [];
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
        while (index < items.length) {
            const i = index++;
            results[i] = await run(items[i]);
        }
    }));
    return results;
}

export async function syncQueue(store) {
    const initial = await store.read();
    const login = await identity(initial.login);
    const now = new Date().toISOString();
    const errors = [];
    const searchResults = await Promise.allSettled(["user-review-requested", "assignee"].map(q => search(login, q)));
    const found = new Map();
    for (const [index, result] of searchResults.entries()) {
        if (result.status === "rejected") errors.push(`${index === 0 ? "Review request" : "Assignment"} search: ${result.reason.message}`);
        else for (const pr of result.value) found.set(pr.key, pr);
    }
    const tracked = new Map(Object.values(initial.records).map(r => [r.key, parsePR(r.url)]));
    for (const [key, pr] of found) tracked.set(key, pr);
    const results = await mapLimited([...tracked.values()], async pr => {
        try {
            const info = await readPR(pr, login);
            const extra = await details(pr, info, login, initial.records[pr.key]?.watch, initial.records[pr.key]?.sinceReview);
            return { pr, info, extra };
        } catch (error) {
            return { pr, error: `${pr.key}: ${error.message}` };
        }
    });
    await store.update(state => {
        if (state.login && !loginIs({ login: state.login }, login)) throw new Error("The queue account changed; refresh again.");
        state.login ??= login;
        for (const result of results) {
            if (result.error) {
                errors.push(result.error);
                continue;
            }
            errors.push(...result.extra.errors);
            mergePRSnapshot(state, result.pr, result.info, result.extra, now, found.has(result.pr.key));
        }
        if (!state.lastSync || stamp(state.lastSync) <= stamp(now)) {
            state.lastSync = now;
            state.errors = errors;
        }
    });
    return store.read();
}

export async function addManual(store, url) {
    const pr = parsePR(url);
    const initial = await store.read();
    const login = await identity(initial.login);
    const info = await readPR(pr, login);
    const extra = await details(pr, info, login, undefined, initial.records[pr.key]?.sinceReview);
    const now = new Date().toISOString();
    return store.update(state => {
        if (state.login && !loginIs({ login: state.login }, login)) throw new Error("The queue account changed; try again.");
        state.login ??= login;
        const record = ensureRecord(state, pr.url);
        if (!record.manual) logEvent(record, "queue", now, "Manually added");
        record.manual = true;
        mergePRSnapshot(state, pr, info, extra, now, false, false);
        return { key: pr.key, warnings: extra.errors };
    });
}
