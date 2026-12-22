import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createStore, ensureRecord, importMarkdown, newState, parsePR, saveCanvasDependencies, saveCanvasLayout, saveCanvasPosition, saveSettings, sectionOf, settingsOf } from "./store.mjs";
import { recordReviewResult, requestReview, reviewStatus, storybookInstruction } from "./review.mjs";
import { checkStatus, lastReviewOf, mergePRSnapshot, sinceReviewLink, statusText } from "./github.mjs";
import { archiveRequests, archiveResult, archiveWork, dispatchArchives } from "./archive.mjs";

const url = "https://github.com/example/widgets/pull/42";
const { key } = parsePR(url);

test("initial and new canvas placements never overwrite existing coordinates", async t => {
    const dir = await mkdtemp(join(tmpdir(), "review-queue-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const store = createStore(dir);
    const other = "https://github.com/example/widgets/pull/43";
    const draft = { key, section: "active", x: 0, y: 100 };
    await store.update(state => { ensureRecord(state, url).state = "OPEN"; });
    await saveCanvasLayout(store, { positions: [draft] });
    await saveCanvasPosition(store, { url, section: "active", x: 20, y: 40 });
    await store.update(state => { ensureRecord(state, other).state = "OPEN"; });
    const next = { ...draft, key: parsePR(other).key, x: 320, y: 0 };
    await saveCanvasLayout(store, { positions: [draft, next] });
    const state = await createStore(dir).read();
    assert.equal(state.canvasLayoutInitialized, true);
    assert.deepEqual(state.records[key].canvasPositions.active, { x: 20, y: 40, layer: 1 });
    assert.deepEqual(state.records[next.key].canvasPositions.active, { x: 320, y: 0, layer: 0 });
});

test("canvas dependencies persist with their direction and reject cycles without overwriting", async t => {
    const dir = await mkdtemp(join(tmpdir(), "review-queue-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const store = createStore(dir);
    const other = "https://github.com/example/widgets/pull/43";
    await store.update(state => {
        ensureRecord(state, url);
        ensureRecord(state, other);
    });
    const edge = { before: url, after: other, reason: "Deploy the consumer first." };
    await saveCanvasDependencies(store, { dependencies: [edge] });
    await assert.rejects(saveCanvasDependencies(store, {
        dependencies: [edge, { ...edge, before: other, after: url }],
    }), /cannot form a cycle/);
    assert.deepEqual((await createStore(dir).read()).canvasDependencies,
        [{ before: key, after: parsePR(other).key, reason: edge.reason }]);
});

test("canvas positions survive reloads and follow the PR's queue area", async t => {
    const dir = await mkdtemp(join(tmpdir(), "review-queue-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const store = createStore(dir);
    const other = "https://github.com/example/widgets/pull/43";
    await store.update(state => {
        ensureRecord(state, url).state = "OPEN";
        ensureRecord(state, other).state = "OPEN";
    });
    const active = { url, section: "active", x: 24, y: 30 };
    await saveCanvasPosition(store, active);
    await saveCanvasPosition(store, { ...active, url: other });
    await store.update(state => { state.records[key].state = "MERGED"; });
    await assert.rejects(saveCanvasPosition(store, active), /no longer in this board area/);
    await assert.rejects(async () => saveCanvasPosition(store, { ...active, x: -1 }), /Invalid board coordinates/);
    await saveCanvasPosition(store, { url, section: "closed", x: 8, y: 10 });
    const { records } = await createStore(dir).read();
    assert.deepEqual(records[key].canvasPositions, {
        active: { x: 24, y: 30, layer: 1 }, closed: { x: 8, y: 10, layer: 1 },
    });
    assert.deepEqual(records[parsePR(other).key].canvasPositions.active, { x: 24, y: 30, layer: 2 });
});

test("check colors distinguish required failures, optional failures, and work in progress", () => {
    const optional = { __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE", isRequired: false };
    const required = { __typename: "StatusContext", state: "ERROR", isRequired: true };
    const running = { __typename: "CheckRun", status: "IN_PROGRESS", isRequired: true };
    assert.equal(checkStatus("FAILURE", [optional]), "OPTIONAL_FAILURE");
    assert.equal(checkStatus("FAILURE", [optional, running]), "PENDING");
    assert.equal(checkStatus("PENDING", [optional, required, running]), "REQUIRED_FAILURE");
    assert.equal(checkStatus("FAILURE"), "UNCLASSIFIED_FAILURE");
    assert.equal(checkStatus("SUCCESS"), "SUCCESS");
});

async function localStore(t) {
    const dir = await mkdtemp(join(tmpdir(), "review-queue-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return createStore(dir);
}

test("archiving requires opt-in and requests only eligible closed sessions once", async t => {
    const store = await localStore(t);
    const sessionId = "00000000-0000-4000-8000-000000000001";
    await store.update(state => Object.assign(ensureRecord(state, url), { state: "OPEN", reviewSession: sessionId, liveAt: new Date().toISOString() }));
    await assert.rejects(archiveResult(store, { url, sessionId }), /changed/);
    await store.update(state => { state.records[key].state = "MERGED"; });
    const sent = [];
    const session = { send: async value => sent.push(value) };
    assert.deepEqual(archiveWork(await store.read()), { archiveRequests: [] });
    await dispatchArchives(store, session);
    await store.update(state => { state.autoArchive = true; state.records[key].state = "OPEN"; });
    assert.deepEqual(archiveRequests(await store.read()), []);
    await store.update(state => { state.records[key].state = "MERGED"; });
    const pending = archiveWork(await store.read());
    assert.deepEqual(pending.archiveRequests, [{ url, sessionId }]);
    assert.match(pending.archiveInstructions, /Verify|verify/);
    await dispatchArchives(store, session);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].prompt.includes(sessionId));
    await assert.rejects(archiveResult(store, { url, sessionId: "wrong" }), /changed/);
    await store.update(state => { state.autoArchive = false; });
    assert.deepEqual(archiveWork(await store.read()), { archiveRequests: [] });
    await dispatchArchives(store, session);
    await archiveResult(store, { url, sessionId });
    await store.update(state => { state.autoArchive = true; });
    await dispatchArchives(store, session);
    assert.equal(sent.length, 1);
    assert.deepEqual(archiveRequests(await store.read()), []);
});
test("manual placement beats exactly seven days and survives closure/reopen", () => {
    const opened = Date.parse("2026-03-01T10:00:00Z");
    const sevenDays = 7 * 86400000;
    const record = { state: "OPEN", waitSince: new Date(opened).toISOString() };
    assert.equal(sectionOf(record, opened + sevenDays), "active");
    assert.equal(sectionOf(record, opened + sevenDays + 1), "ignore");
    record.placement = "active";
    assert.equal(sectionOf(record, opened + sevenDays + 1), "active");
    record.state = "MERGED";
    assert.equal(sectionOf(record, opened + sevenDays + 1), "closed");
    record.state = "OPEN";
    assert.equal(sectionOf(record, opened + sevenDays + 1), "active");
});

test("Markdown migration is case-insensitively idempotent and keeps draft and placement", () => {
    const md = `<!-- review-queue-placement: Example/Widgets#42 active -->
## Ignore
| 🚧 **DRAFT** · [example/widgets#42](${url}) — Build widgets | [@author](https://github.com/author) | Checks passed | 9d |
`;
    const state = newState();
    assert.equal(importMarkdown(md, state, "2026-03-12T10:00:00Z"), 1);
    assert.equal(importMarkdown(md, state, "2026-03-13T10:00:00Z"), 0);
    assert.ok(state.records[key].draft);
    assert.equal(state.records[key].title, "Build widgets");
    assert.equal(sectionOf(state.records[key]), "active");
});

test("concurrent writers preserve each other's records and a failed mutation leaves the old state", async t => {
    const store = await localStore(t);
    await Promise.all([1, 2, 3].map(n => store.update(state => ensureRecord(state, `https://github.com/example/widgets/pull/${n}`))));
    await assert.rejects(store.update(state => { delete state.records["example/widgets#2"]; throw new Error("failed"); }), /failed/);
    await store.update(state => { ensureRecord(state, url).placement = "active"; });
    const saved = await store.read();
    assert.equal(Object.keys(saved.records).length, 4);
    assert.equal(saved.records[key].placement, "active");
});

test("review click waits for the matching handoff before showing Resume and reuses its verified session", async t => {
    const store = await localStore(t);
    await store.update(state => ensureRecord(state, url));
    const sent = [];
    const shown = [];
    const session = { sessionId: "coordinator-1", send: async ({ prompt, displayPrompt }) => { sent.push(prompt); shown.push(displayPrompt); } };
    await Promise.all([requestReview(store, session, url), requestReview(store, session, url)]);
    let record = (await store.read()).records[key];
    assert.equal(sent.length, 1);
    assert.equal(shown[0], "Opening review session for example/widgets#42…");
    assert.ok(sent[0].includes("send one short message to coordinator session coordinator-1"));
    assert.ok(reviewStatus(record).pending);
    assert.equal(record.reviewSession, undefined);
    const { request } = record.reviewRequest;
    await assert.rejects(recordReviewResult(store, { url, request, outcome: "opened" }), /Invalid/);
    const sessionId = "00000000-0000-4000-8000-000000000001";
    await recordReviewResult(store, { url, request, outcome: "opened", sessionId });
    record = (await store.read()).records[key];
    assert.equal(record.reviewSession, sessionId);
    assert.deepEqual(reviewStatus(record), {});
    await requestReview(store, session, url.toUpperCase());
    assert.ok(sent[1].includes(sessionId));
    assert.ok(!sent[1].includes("use open_pr_session"));
    assert.ok(!sent[1].includes("coordinator session"));
    await assert.rejects(recordReviewResult(store, { url, request, outcome: "opened", sessionId }), /no longer matches/);
});

test("new commits since your review link to the partial PR diff, or a compare after a force-push", () => {
    const pr = parsePR(url);
    assert.deepEqual(sinceReviewLink(pr, "aaa", "bbb", "ahead", ["old", "aaa", "bbb"]),
        { from: "aaa", to: "bbb", commits: 1, url: "https://github.com/example/widgets/pull/42/files/aaa..bbb" });
    assert.deepEqual(sinceReviewLink(pr, "aaa", "bbb", "ahead", ["bbb"]),
        { from: "aaa", to: "bbb", commits: undefined, url: "https://github.com/example/widgets/pull/42/files/aaa..bbb" });
    assert.deepEqual(sinceReviewLink(pr, "aaa", "bbb", "diverged", ["bbb"]),
        { from: "aaa", to: "bbb", forcePushed: true, url: "https://github.com/example/widgets/compare/aaa..bbb" });
    assert.equal(sinceReviewLink(pr, "aaa", "bbb", "identical", []), undefined);
});

test("the last reviewed commit remains the comparison baseline when approval is dismissed", () => {
    const reviews = [
        { submittedAt: "2026-03-01T10:00:00Z", state: "COMMENTED", commit: { oid: "aaa" } },
        { submittedAt: "2026-03-01T11:00:00Z", state: "DISMISSED", commit: { oid: "bbb" } },
    ];
    assert.equal(lastReviewOf({ reviews }).commit.oid, "bbb");
});

function mergeReviewSnapshot(state, headRefOid, reviews, now, direct = false) {
    mergePRSnapshot(state, parsePR(url), { state: "OPEN", headRefOid, reviews, direct }, {}, now, true);
    return state.records[key];
}

const commentOnA = {
    submittedAt: "2026-03-01T10:00:00Z", state: "COMMENTED", commit: { oid: "aaa" }, url: `${url}#pullrequestreview-1`,
};
const approvalOnB = {
    submittedAt: "2026-03-02T10:00:00Z", state: "APPROVED", commit: { oid: "bbb" }, url: `${url}#pullrequestreview-2`,
};

test("a reviewed PR stays active after an unrequested push and is marked reviewed again on approval", () => {
    const state = newState();
    state.login = "reviewer";
    mergeReviewSnapshot(state, "aaa", [], "2026-03-01T09:00:00Z", true);
    mergeReviewSnapshot(state, "aaa", [commentOnA], commentOnA.submittedAt);

    const record = mergeReviewSnapshot(state, "bbb", [commentOnA], "2026-03-02T09:00:00Z");
    assert.equal(sectionOf(record), "active");
    assert.equal(record.reviewed, false);
    assert.equal(statusText(record), "Changed since your review");

    mergeReviewSnapshot(state, "bbb", [commentOnA, approvalOnB], approvalOnB.submittedAt);
    assert.equal(sectionOf(record), "active");
    assert.equal(record.reviewed, true);
    assert.equal(statusText(record), "Approved by you");
});

test("sync clears stale automatic Ignore but preserves explicit Ignore", () => {
    for (const placement of [undefined, "ignore"]) {
        const state = newState();
        state.login = "reviewer";
        const record = Object.assign(ensureRecord(state, url), { baseSection: "ignore", placement });
        mergeReviewSnapshot(state, "bbb", [approvalOnB], approvalOnB.submittedAt);
        assert.equal(record.baseSection, undefined);
        assert.equal(record.placement, placement);
        assert.equal(sectionOf(record), placement ?? "active");
    }
});

test("a saved review event repairs automatic Ignore even without a live review", () => {
    const state = newState();
    state.login = "reviewer";
    const md = `## Ignore
| [example/widgets#42](${url}) | @author | [Reviewed](${commentOnA.url}) | 9d |
`;
    importMarkdown(md, state, commentOnA.submittedAt);
    const record = mergeReviewSnapshot(state, "bbb", [], approvalOnB.submittedAt);
    assert.equal(sectionOf(record), "active");
    assert.equal(record.reviewed, false);
});

test("settings keep the saved archive preference and validate review instructions", async t => {
    const store = await localStore(t);
    await store.update(state => { state.autoArchive = true; });
    assert.deepEqual(settingsOf(await store.read()), { autoArchive: true, reviewInstructions: "", storybookLinks: false });
    await saveSettings(store, { reviewInstructions: "  Focus on accessibility.  ", storybookLinks: true });
    assert.deepEqual(settingsOf(await store.read()), { autoArchive: true, reviewInstructions: "Focus on accessibility.", storybookLinks: true });
    await assert.rejects(saveSettings(store, { reviewInstructions: "x".repeat(2001) }), /up to 2000/);
    await assert.rejects(saveSettings(store, { autoArchive: "yes" }), /Invalid settings/);
    await assert.rejects(saveSettings(store, { other: true }), /Invalid settings/);
    assert.equal((await store.read()).autoArchive, true);
});

test("review settings reach the review session once per change and only after a confirmed delivery", async t => {
    const store = await localStore(t);
    await store.update(state => ensureRecord(state, url));
    const sent = [];
    const session = { sessionId: "coordinator-1", send: async ({ prompt }) => sent.push(prompt) };
    const sessionId = "00000000-0000-4000-8000-000000000001";
    const click = async (delivered = true, resolvedSessionId = sessionId) => {
        await requestReview(store, session, url);
        const { request } = (await store.read()).records[key].reviewRequest;
        return recordReviewResult(store, { url, request, outcome: "opened", sessionId: resolvedSessionId,
            ...(sent.at(-1).includes("instructionsDelivered") ? { instructionsDelivered: delivered } : {}) });
    };
    await click();
    assert.ok(!sent[0].includes("Revisioner review settings"));
    await saveSettings(store, { reviewInstructions: "Check \"error\" states.", storybookLinks: true });
    assert.deepEqual(await click(false), { key, outcome: "opened", instructionsDelivered: false });
    const message = JSON.stringify(`Custom review instructions from the user:\nCheck "error" states.\n\nUI PRs: ${storybookInstruction}`);
    assert.ok(sent[1].includes(message.slice(1, -1)));
    assert.ok(sent[1].includes("send_session_message"));
    assert.deepEqual(await click(), { key, outcome: "opened", instructionsDelivered: true });
    await click(false);
    assert.ok(sent[3].includes(`verified session ID is in ${JSON.stringify([sessionId])}`));
    const replacement = "00000000-0000-4000-8000-000000000002";
    assert.deepEqual(await click(true, replacement), { key, outcome: "opened", instructionsDelivered: true });
    assert.ok(sent[4].includes(`verified session ID is in ${JSON.stringify([sessionId])}`) && sent[4].includes(message.slice(1, -1)));
    await click(false, sessionId);
    assert.ok(sent[5].includes(`verified session ID is in ${JSON.stringify([sessionId, replacement])}`));
    await saveSettings(store, { reviewInstructions: "", storybookLinks: false });
    await click(true, replacement);
    assert.ok(sent[6].includes("no longer apply") && !sent[6].includes("verified session ID is in"));
    await click(true, sessionId);
    assert.ok(sent[7].includes("no longer apply") && sent[7].includes(`verified session ID is in ${JSON.stringify([replacement])}`));
    await click(false, sessionId);
    assert.ok(sent[8].includes(`verified session ID is in ${JSON.stringify([replacement, sessionId])}`));
    await assert.rejects(recordReviewResult(store, { url, request: (await store.read()).records[key].reviewRequest.request,
        outcome: "unavailable", instructionsDelivered: true }), /Invalid/);
});

test("restoring settings after an unconfirmed change still sends the restored settings", async t => {
    const store = await localStore(t);
    await store.update(state => ensureRecord(state, url));
    const sent = [];
    const session = { sessionId: "coordinator-1", send: async ({ prompt }) => sent.push(prompt) };
    const sessionId = "00000000-0000-4000-8000-000000000001";
    await saveSettings(store, { storybookLinks: true });
    await requestReview(store, session, url);
    const { request } = (await store.read()).records[key].reviewRequest;
    await recordReviewResult(store, { url, request, outcome: "opened", sessionId, instructionsDelivered: true });
    await saveSettings(store, { storybookLinks: false });
    await requestReview(store, session, url);
    await store.update(state => { state.records[key].reviewRequest.at = "2026-03-01T10:00:00Z"; });
    await saveSettings(store, { storybookLinks: true });
    await requestReview(store, session, url);
    assert.ok(sent[2].includes(storybookInstruction));
    assert.ok(!sent[2].includes("verified session ID is in"));
});

test("review settings are sent on the first Review click before any session is linked", async t => {
    const store = await localStore(t);
    await store.update(state => ensureRecord(state, url));
    await saveSettings(store, { storybookLinks: true });
    const sent = [];
    await requestReview(store, { sessionId: "coordinator-1", send: async ({ prompt }) => sent.push(prompt) }, url);
    assert.ok(sent[0].includes("use open_pr_session") && sent[0].includes("Revisioner review settings"));
    const { request } = (await store.read()).records[key].reviewRequest;
    assert.deepEqual(await recordReviewResult(store, { url, request, outcome: "unconfigured", instructionsDelivered: false }),
        { key, outcome: "unconfigured", instructionsDelivered: false });
});
