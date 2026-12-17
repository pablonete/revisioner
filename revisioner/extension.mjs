/*!
 * MIT License notices for the standalone extension installation.
 *
 * Revisioner: Copyright (c) 2026 pablonete
 * Primer: Copyright (c) 2021 GitHub Inc.
 * Octicons: Copyright (c) 2025 GitHub Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { joinSession, createCanvas, CanvasError } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { createStore, logEvent, parsePR, saveCanvasDependencies, saveCanvasLayout, saveCanvasPosition, saveSettings, sectionOf, settingsOf, waitLabel } from "./store.mjs";
import { addManual, statusText, syncQueue } from "./github.mjs";
import { recordReviewResult, requestReview, reviewStatus } from "./review.mjs";
import { archiveResult, archiveWork, dispatchArchives } from "./archive.mjs";
import { readVersion } from "./version.mjs";

const store = createStore();
const version = await readFile(new URL("version.json", import.meta.url), "utf8").then(readVersion).catch(error => {
    if (error.code !== "ENOENT") console.warn(`Revisioner: ignoring version.json: ${error.message}`);
    return null;
});
const [declaration] = manifest.canvases;
const servers = new Map();
const assets = new Map([
    ["", ["queue.html", "text/html; charset=utf-8"]],
    ["queue.js", ["queue.js", "text/javascript; charset=utf-8"]],
    ["queue.css", ["queue.css", "text/css; charset=utf-8"]],
    ["primer.css", ["primer.css", "text/css; charset=utf-8"]],
]);
for (const name of [
    "git-pull-request", "git-pull-request-draft", "git-pull-request-closed", "git-merge-queue", "git-merge",
    "check", "check-circle-fill", "square-fill", "square", "pencil", "sync", "x-circle-fill",
    "x-circle", "circle", "question", "alert-fill", "history", "bell", "info", "chevron-down", "copy",
]) {
    const file = `icons/${name}-16.svg`;
    assets.set(file, [file, "image/svg+xml"]);
}
let inFlight;

function refresh() {
    inFlight ??= syncQueue(store).finally(() => { inFlight = undefined; });
    return inFlight;
}

function serialize(state) {
    const now = Date.now();
    const sections = { active: [], ignore: [], closed: [] };
    for (const record of Object.values(state.records)) {
        const { reviewRequest, watch, instructionsWired, ...summary } = record;
        sections[sectionOf(record, now)].push({
            ...summary, wait: waitLabel(record, now), status: statusText(record), review: reviewStatus(record, now),
        });
    }
    const byWait = (a, b) => Number(Boolean(b.priority)) - Number(Boolean(a.priority))
        || Number(a.reviewed) - Number(b.reviewed)
        || (Date.parse(a.waitSince) || Infinity) - (Date.parse(b.waitSince) || Infinity)
        || a.key.localeCompare(b.key);
    sections.active.sort(byWait);
    sections.ignore.sort(byWait);
    sections.closed.sort((a, b) => (Date.parse(b.closedAt) || 0) - (Date.parse(a.closedAt) || 0));
    return { login: state.login, sections, canvasDependencies: state.canvasDependencies ?? [],
        canvasLayoutInitialized: !!state.canvasLayoutInitialized,
        errors: state.errors, lastSync: state.lastSync, refreshing: !!inFlight, settings: settingsOf(state), version };
}

function place({ url, placement }) {
    const { key } = parsePR(url);
    if (!["active", "ignore", "auto"].includes(placement)) throw new Error("Invalid placement.");
    return store.update(state => {
        const record = state.records[key];
        if (!record || record.state !== "OPEN") throw new Error("Only tracked open PRs can be moved.");
        const next = placement === "auto" ? undefined : placement;
        if (record.placement !== next) {
            record.placement = next;
            logEvent(record, "placement", new Date().toISOString(),
                next === "active" ? "Pinned to Active" : next === "ignore" ? "Moved to Ignore" : "Restored automatic placement");
        }
    });
}

async function body(req, limit = 4096) {
    if (req.headers["content-type"] !== "application/json") throw new Error("Expected JSON.");
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw new Error("Request is too large.");
        chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
    return value;
}

function send(res, status, value) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(value));
}

async function startServer(session) {
    const root = `/${randomBytes(24).toString("hex")}/`;
    let host;
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; base-uri 'none'; form-action 'none'");
        if (req.headers.host !== host || !req.url?.startsWith(root)) return send(res, 404, { error: "Not found." });
        const [path] = req.url.slice(root.length).split("?");
        const asset = assets.get(path);
        try {
            if (req.method === "GET" && asset) {
                const [file, type] = asset;
                let data = await readFile(new URL(file, import.meta.url));
                if (path === "") data = data.toString().replace(/(href|src)="((?:primer|queue)\.(?:css|js))"/g, `$1="$2?v=${Date.now().toString(36)}"`);
                res.writeHead(200, { "Content-Type": type });
                return res.end(data);
            }
            if (req.method === "GET" && path === "state") return send(res, 200, serialize(await store.read()));
            if (req.method !== "POST" || req.headers["x-queue-action"] !== "1" ||
                (req.headers.origin && req.headers.origin !== `http://${host}`)) {
                return send(res, 403, { error: "Request not allowed." });
            }
            const input = await body(req, path === "layout" ? 1024 * 1024 : path === "dependencies" || path === "settings" ? 32768 : 4096);
            let result;
            if (path === "refresh") {
                await refresh();
                await dispatchArchives(store, session);
            } else if (path === "add") {
                result = await addManual(store, input.url);
                await dispatchArchives(store, session);
            } else if (path === "settings") {
                await saveSettings(store, input);
            } else if (path === "place") await place(input);
            else if (path === "position") await saveCanvasPosition(store, input);
            else if (path === "layout") await saveCanvasLayout(store, input);
            else if (path === "dependencies") await saveCanvasDependencies(store, input);
            else if (path === "review") await requestReview(store, session, input.url);
            else return send(res, 404, { error: "Not found." });
            return send(res, 200, { ...serialize(await store.read()), warnings: result?.warnings });
        } catch (error) {
            const message = error.path ? "The queue files could not be read or written." : error.message;
            return send(res, 400, { error: message });
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    host = `127.0.0.1:${server.address().port}`;
    return { server, url: `http://${host}${root}` };
}

const tools = {
    pr_review_queue_sync: async () => {
        const state = await refresh();
        const notifications = Object.values(state.notifications)
            .sort((a, b) => Number(b.type === "priority") - Number(a.type === "priority") || a.key.localeCompare(b.key))
            .map(event => {
                const record = state.records[event.key];
                return {
                    ...event,
                    reason: event.type === "priority" ? event.reason : statusText(record),
                    draft: record.draft,
                    section: sectionOf(record),
                    wait: waitLabel(record),
                };
            });
        return { lastSync: state.lastSync, errors: state.errors, notifications, ...archiveWork(state) };
    },
    pr_review_queue_add: async ({ url }) => {
        const result = await addManual(store, url);
        return { ...result, ...archiveWork(await store.read()) };
    },
    pr_review_queue_set_dependencies: async args => {
        await saveCanvasDependencies(store, args);
        return { saved: args.dependencies.length };
    },
    pr_review_queue_acknowledge: ({ ids }) => store.update(state => {
        const acknowledged = [];
        for (const id of ids) {
            if (!Object.hasOwn(state.notifications, id)) continue;
            const event = state.notifications[id];
            if (event.type === "priority") {
                const record = state.records[event.key];
                if (record?.watch && id === `watch:${record.key}:${record.watch.reviewId}`) record.watch.notified = true;
            }
            delete state.notifications[id];
            acknowledged.push(id);
        }
        return { acknowledged };
    }),
    pr_review_queue_review_result: args => recordReviewResult(store, args),
    pr_review_queue_archive_result: args => archiveResult(store, args),
};

await joinSession({
    tools: { definitions: manifest.tools.map(tool => ({
        ...tool,
        handler: async args => {
            try {
                return JSON.stringify(await tools[tool.name](args));
            } catch (error) {
                return { resultType: "failure", textResultForLlm: error.message };
            }
        },
    })) },
    canvases: { definitions: [createCanvas({
        ...declaration,
        actions: declaration.actions.map(action => ({
            ...action,
            handler: async () => {
                try {
                    const state = await store.read();
                    const { lastSync, sections, errors } = serialize(state);
                    return { lastSync, counts: Object.fromEntries(Object.entries(sections).map(([name, records]) => [name, records.length])),
                        errors, dependencies: (state.canvasDependencies ?? []).map(({ before, after, reason }) => ({
                            before: state.records[before].url, after: state.records[after].url, reason,
                        })) };
                } catch (error) {
                    throw new CanvasError("queue_unavailable", error.message);
                }
            },
        })),
        open: async ctx => {
            let entry = servers.get(ctx.instanceId);
            if (!entry) {
                entry = startServer(ctx.session);
                servers.set(ctx.instanceId, entry);
            }
            try {
                return { title: declaration.displayName, url: (await entry).url };
            } catch (error) {
                servers.delete(ctx.instanceId);
                throw error;
            }
        },
        onClose: async ctx => {
            const entry = servers.get(ctx.instanceId);
            servers.delete(ctx.instanceId);
            if (entry) {
                const { server } = await entry;
                await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
        },
    })] },
});
