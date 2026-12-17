import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const defaultDirectory = process.env.PR_REVIEW_QUEUE_DATA_DIR ||
    join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "extension-data", "pr-review-queue");
const reviewAgeLimit = 7 * 24 * 60 * 60 * 1000;

export function parsePR(value) {
    const match = typeof value === "string" && value.trim().match(
        /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]+)\/pull\/([1-9]\d*)\/?$/i,
    );
    if (!match || [".", ".."].includes(match[2]) || !Number.isSafeInteger(Number(match[3]))) {
        throw new Error("Use a full github.com pull request URL.");
    }
    const [, owner, repo, number] = match;
    return {
        key: `${owner}/${repo}#${number}`.toLowerCase(),
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
        owner,
        repo,
        number: Number(number),
    };
}

export function newState(login = null) {
    return { version: 1, login, records: {}, notifications: {}, lastSync: null, errors: [] };
}

export function createStore(directory = defaultDirectory) {
    const data = `${directory}/queue.json`;
    const lock = `${directory}/.write-lock`;
    async function read() {
        let contents;
        try {
            contents = await readFile(data, "utf8");
        } catch (error) {
            if (error.code === "ENOENT") return newState();
            throw error;
        }
        const state = JSON.parse(contents);
        if (state?.version !== 1 || (state.login !== null && typeof state.login !== "string") || !state.records ||
            !state.notifications || !Array.isArray(state.errors)) {
            throw new Error("The queue file has an unsupported format. It was not overwritten.");
        }
        return state;
    }

    async function locked(work) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        for (let attempt = 0; ; attempt++) {
            try {
                await mkdir(lock, { mode: 0o700 });
                break;
            } catch (error) {
                if (error.code !== "EEXIST") throw error;
                if (attempt === 99) throw new Error("The queue is locked by another writer. Try again shortly.");
                await sleep(50);
            }
        }
        const temporary = `${data}.${randomUUID()}.tmp`;
        try {
            return await work(temporary);
        } finally {
            try {
                await rm(temporary, { force: true });
            } finally {
                await rmdir(lock);
            }
        }
    }

    async function save(state, temporary) {
        await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: "wx", mode: 0o600, flush: true });
        await rename(temporary, data);
    }

    function update(mutate) {
        return locked(async temporary => {
            const state = await read();
            const result = mutate(state);
            await save(state, temporary);
            return result;
        });
    }

    return { read, update };
}

export const reviewInstructionsLimit = 2000;

export function settingsOf(state) {
    return {
        autoArchive: state.autoArchive === true,
        reviewInstructions: typeof state.reviewInstructions === "string" ? state.reviewInstructions : "",
        storybookLinks: state.storybookLinks === true,
    };
}

export async function saveSettings(store, input) {
    const keys = Object.keys(input);
    const known = ["autoArchive", "reviewInstructions", "storybookLinks"];
    if (!keys.length || keys.some(key => !known.includes(key)) ||
        ("autoArchive" in input && typeof input.autoArchive !== "boolean") ||
        ("storybookLinks" in input && typeof input.storybookLinks !== "boolean") ||
        ("reviewInstructions" in input && typeof input.reviewInstructions !== "string")) {
        throw new Error("Invalid settings.");
    }
    const instructions = input.reviewInstructions?.trim();
    if (instructions !== undefined && instructions.length > reviewInstructionsLimit) {
        throw new Error(`Review instructions can be up to ${reviewInstructionsLimit} characters.`);
    }
    return store.update(state => {
        if ("autoArchive" in input) state.autoArchive = input.autoArchive;
        if ("storybookLinks" in input) state.storybookLinks = input.storybookLinks;
        if (instructions !== undefined) state.reviewInstructions = instructions;
        return settingsOf(state);
    });
}

export function sectionOf(record, now = Date.now()) {
    if (record.state === "MERGED" || record.state === "CLOSED") return "closed";
    if (record.placement) return record.placement;
    if (record.priority) return "active";
    if (record.reviewed) return record.baseSection === "ignore" ? "ignore" : "active";
    if (record.waitSince && now - Date.parse(record.waitSince) > reviewAgeLimit) return "ignore";
    if (record.baseSection === "ignore" && !record.waitSince) return "ignore";
    return "active";
}

function validateCanvasCoordinates(x, y) {
    if (![x, y].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000)) {
        throw new Error("Invalid board coordinates.");
    }
}

export function saveCanvasLayout(store, { positions }) {
    if (!Array.isArray(positions) || !positions.length) throw new Error("Expected board positions.");
    return store.update(state => {
        const now = Date.now();
        for (const { key, section, x, y } of positions) {
            validateCanvasCoordinates(x, y);
            const record = Object.hasOwn(state.records, key) && state.records[key];
            if (!record || sectionOf(record, now) !== section) continue;
            (record.canvasPositions ??= {})[section] ??= { x, y, layer: 0 };
        }
        state.canvasLayoutInitialized = true;
    });
}

export function saveCanvasPosition(store, { url, section, x, y }) {
    const { key } = parsePR(url);
    validateCanvasCoordinates(x, y);
    return store.update(state => {
        const record = state.records[key];
        if (!record || sectionOf(record) !== section) {
            throw new Error("The PR is no longer in this board area. Refresh the queue before moving it.");
        }
        const layer = Object.values(state.records).reduce(
            (highest, item) => Math.max(highest, item.canvasPositions?.[section]?.layer ?? 0), 0);
        (record.canvasPositions ??= {})[section] = { x, y, layer: layer + 1 };
    });
}

export function saveCanvasDependencies(store, { dependencies }) {
    if (!Array.isArray(dependencies) || dependencies.length > 40) throw new Error("Invalid board dependencies.");
    return store.update(state => {
        const graph = new Map();
        const edges = dependencies.map(({ before, after, reason }) => {
            before = parsePR(before).key;
            after = parsePR(after).key;
            if (!state.records[before] || !state.records[after] || typeof reason !== "string" ||
                !reason.trim() || reason.length > 300 || graph.get(before)?.includes(after)) {
                throw new Error("Each dependency needs two tracked PRs and an explanation.");
            }
            if (!graph.has(before)) graph.set(before, []);
            graph.get(before).push(after);
            return { before, after, reason: reason.trim() };
        });
        const visiting = new Set();
        const visited = new Set();
        function visit(key) {
            if (visiting.has(key)) throw new Error("Board dependencies cannot form a cycle.");
            if (visited.has(key)) return;
            visiting.add(key);
            for (const next of graph.get(key) ?? []) visit(next);
            visiting.delete(key);
            visited.add(key);
        }
        for (const key of graph.keys()) visit(key);
        state.canvasDependencies = edges;
    });
}

export function waitLabel(record, now = Date.now()) {
    if (sectionOf(record, now) === "closed") return record.closedWait || record.legacyWait || "—";
    if (record.priority && (record.reviewed || !record.waitSince)) return "Ready for another look";
    if (record.reviewed) return "Not waiting on you";
    if (!record.waitSince) {
        if (!record.liveAt && record.legacyWait) return record.legacyWait;
        if (record.direct || record.assigned) return "Request time unknown";
        return record.manual ? "Manually added" : "Not waiting on you";
    }
    const minutes = Math.max(0, Math.floor((now - Date.parse(record.waitSince)) / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor(minutes / 60) % 24;
    const age = days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
    return record.waitKind === "assignment" ? `${age} · assigned` : age;
}

export function logEvent(record, kind, at, label, url = undefined, id = undefined) {
    record.history ??= [];
    if (id && record.history.some(event => event.id === id)) return;
    record.history.push({ kind, at, label, url, id });
}

export function ensureRecord(state, url) {
    const pr = parsePR(url);
    return state.records[pr.key] ??= { ...pr, history: [], firstSeen: new Date().toISOString() };
}

function splitRow(line) {
    return line.slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll("\\|", "|"));
}

export function importMarkdown(markdown, state, now) {
    let section = "active";
    let imported = 0;
    const overrides = new Map(Array.from(markdown.matchAll(
        /<!-- review-queue-placement: ([\w./-]+#\d+) (active|ignore) -->/g,
    ), ([, key, placement]) => [key.toLowerCase(), placement]));
    for (const line of markdown.split(/\r?\n/)) {
        if (line === "## Ignore") section = "ignore";
        if (line === "## Closed") section = "closed";
        if (!line.startsWith("|") || !line.endsWith("|")) continue;
        const [pr, author, summary, wait] = splitRow(line);
        const match = pr.match(/\[[^\]]+\]\((https:\/\/github\.com\/[^)\s]+\/pull\/\d+)\)(?:\s+—\s+(.+?))?(?:~~)?$/);
        if (!match || !author || !summary || !wait) continue;
        const parsed = parsePR(match[1]);
        if (state.records[parsed.key]) continue;
        const record = ensureRecord(state, parsed.url);
        const profile = author.match(/^\[([^\]]+)\]\((https:\/\/github\.com\/[^)\s]+)\)$/);
        Object.assign(record, {
            title: match[2] || `${parsed.owner}/${parsed.repo} #${parsed.number}`,
            author: profile ? { label: profile[1], url: profile[2] } : { label: author },
            state: section === "closed" ? (/\bMerged\b/.test(summary) ? "MERGED" : "CLOSED") : "OPEN",
            baseSection: section,
            placement: overrides.get(parsed.key),
            draft: pr.includes("**DRAFT**"),
            manual: /manually added/i.test(`${summary} ${wait}`),
            reviewed: pr.startsWith("~~"),
            legacySummary: summary.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replaceAll("**", "").replaceAll("`", ""),
            legacyWait: wait,
            firstSeen: now,
        });
        logEvent(record, "import", now, `Imported from Markdown · ${section}; ${summary}; ${wait}`);
        const review = summary.match(/https:\/\/github\.com\/[^)\s]+#pullrequestreview-\d+/);
        if (review) logEvent(record, "review", now, "Review recorded in the Markdown queue", review[0], review[0]);
        imported++;
    }
    return imported;
}
