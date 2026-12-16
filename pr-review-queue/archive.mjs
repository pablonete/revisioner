import { logEvent, parsePR } from "./store.mjs";

export function archiveRequests(state) {
    if (state.autoArchive !== true) return [];
    return Object.values(state.records).filter(record =>
        ["MERGED", "CLOSED"].includes(record.state) && record.liveAt && record.reviewSession &&
        record.sessionArchive?.sessionId !== record.reviewSession
    ).map(record => ({ url: record.url, sessionId: record.reviewSession }));
}

export async function archiveResult(store, { url, sessionId }) {
    const { key } = parsePR(url);
    return store.update(state => {
        const record = state.records[key];
        if (!record || !["MERGED", "CLOSED"].includes(record.state) || record.reviewSession !== sessionId) {
            throw new Error("The PR or linked session changed; refresh before recording archiving.");
        }
        if (record.sessionArchive?.sessionId !== sessionId) {
            record.sessionArchive = { sessionId, at: new Date().toISOString() };
            logEvent(record, "session", record.sessionArchive.at, "Archived local review session after PR closure");
        }
        return { key, archived: true };
    });
}

const archiveInstructions = `Automatic session archiving is enabled in the local queue settings. For each archiveRequests item, verify the exact PR identity and local session with get_session, and verify on GitHub that the PR remains closed or merged before using archive_session. Resolve an obsolete ID to its returned canonical ID. Never archive a different PR's session. Use archive_session only for a session this conversation can archive; do not bypass ownership, confirmation, or worktree safety protections. Do not discard unrelated work. If it is already archived, do not archive again. After verifying archived state with get_session, call pr_review_queue_archive_result with the item's original url and sessionId. If any verification or archiving fails, leave it pending, report the error in the tool result/context, and do not claim success. Do not send routine user-facing archiving notifications.`;

export function archiveWork(state) {
    const requests = archiveRequests(state);
    return { archiveRequests: requests, ...(requests.length ? { archiveInstructions } : {}) };
}

export async function dispatchArchives(store, session) {
    const { archiveRequests: requests } = archiveWork(await store.read());
    if (!requests.length) return;
    await session.send({ prompt: `${archiveInstructions}\narchiveRequests: ${JSON.stringify(requests)}` });
}
