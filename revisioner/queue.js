"use strict";

const $ = id => document.getElementById(id);
let current;
let rendered;
let busy = false;
let refreshing = false;
let reading = false;
let view = "list";
let drag;
let updateVersion = 0;
let openedSettings;
const openHistory = new Set();
const times = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const versionDates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

function node(tag, className = "", text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function link(text, href, className = "Link--inTextBlock") {
    try {
        const url = new URL(href);
        if (url.origin !== "https://github.com" || url.username || url.password) return node("span", className, text);
        const anchor = node("a", className, text);
        anchor.href = url.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        return anchor;
    } catch {
        return node("span", "", text);
    }
}

function showFeedback(text, error = false, id = "feedback") {
    const feedback = $(id);
    feedback.hidden = !text;
    feedback.className = error ? "flash flash-error" : "flash";
    feedback.textContent = text;
}

async function request(path, data) {
    const response = await fetch(path, data === undefined ? undefined : {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Queue-Action": "1" },
        body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The queue could not be updated.");
    return result;
}

function dateLabel(date) {
    const value = Date.parse(date);
    return Number.isNaN(value) ? "" : times.format(value);
}

function makeHistory(record) {
    const details = node("details", "pr-history color-fg-muted");
    details.open = openHistory.has(record.key);
    details.append(node("summary", "", `History (${record.history.length})`));
    const list = node("ul");
    for (const event of [...record.history].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
        const item = node("li");
        item.append(event.url ? link(event.label, event.url) : node("span", "", event.label));
        const time = node("time", "", dateLabel(event.at));
        time.dateTime = event.at;
        item.append(time);
        list.append(item);
    }
    details.append(list);
    details.addEventListener("toggle", () => {
        if (!details.isConnected) return;
        if (details.open) openHistory.add(record.key);
        else openHistory.delete(record.key);
    });
    return details;
}

function badge(text, modifier = "") {
    return node("span", `Label ${modifier}`.trim(), text);
}

const statusIcons = new Map([
    ["Approved by you", ["check", "success"]],
    ["Reviewed by you", ["square-fill", "accent"]],
    ["Approved by others", ["check", "success"]],
    ["Review required", ["square", "muted"]],
    ["Changes requested", ["pencil", "attention"]],
    ["Changed since your review", ["sync", "accent"]],
    ["Checks passed", ["check-circle-fill", "success"]],
    ["Required checks failing", ["x-circle-fill", "danger"]],
    ["Non-required checks failing", ["x-circle", "attention"]],
    ["Checks pending", ["circle", "muted"]],
    ["Checks failing; requirements unknown", ["question", "muted"]],
    ["Merge conflicts", ["alert-fill", "attention"]],
]);

function indicator(text, label, className = "") {
    const item = node("span", className, text);
    item.title = label;
    item.setAttribute("role", "img");
    item.setAttribute("aria-label", label);
    return item;
}

function octicon(icon, label, tone, className = "") {
    const item = indicator("", label, `queue-octicon${tone ? ` octicon-${tone}` : ""}${className ? ` ${className}` : ""}`);
    item.style.setProperty("--octicon-icon", `url("icons/${icon}-16.svg")`);
    return item;
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        const area = node("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        const copied = document.execCommand("copy");
        area.remove();
        if (!copied) throw new Error("Copy failed");
    }
}

function copyButton(record) {
    const text = `${record.title || record.key} #${record.key.split("#").pop()}`;
    const label = `Copy “${text}”`;
    const button = node("button", "pr-copy");
    button.type = "button";
    const icon = node("span", "queue-octicon");
    icon.setAttribute("aria-hidden", "true");
    const show = (name, title) => {
        icon.style.setProperty("--octicon-icon", `url("icons/${name}-16.svg")`);
        button.title = title;
        button.setAttribute("aria-label", title);
    };
    show("copy", label);
    button.append(icon);
    let reset;
    button.addEventListener("click", async () => {
        clearTimeout(reset);
        try {
            await copyText(text);
            show("check", "Copied");
            button.classList.add("is-copied");
        } catch {
            show("copy", "Couldn’t copy");
        }
        reset = setTimeout(() => {
            show("copy", label);
            button.classList.remove("is-copied");
        }, 1500);
    });
    return button;
}

function statusAndWait(record, section) {
    const cluster = node("div", "status-cluster");
    const statuses = record.status.split(" · ");
    const notReviewed = "Not reviewed by you at the current revision";
    if (section !== "closed" && !record.reviewed && !statuses.includes("Review required")) {
        cluster.append(octicon("square", notReviewed, "muted"));
    }
    for (const status of statuses) {
        if (["Open", "Merged", "Closed"].includes(status)) continue;
        const label = status === "Review required" ? `${status} · ${notReviewed}` : status;
        const [icon, tone] = statusIcons.get(status) || ["info", "muted"];
        cluster.append(octicon(icon, label, tone));
    }

    const wait = record.wait;
    const age = wait.match(/^(\d+)(d|h|m)\b/);
    if (age) {
        const label = `${section === "closed" ? "Wait at close" : "Waiting"}: ${wait}`;
        cluster.append(indicator(`${age[1]}${age[2] === "m" ? "min" : age[2]}`, label, "wait"));
    } else if (wait !== "—" && !wait.startsWith("Manually added") && !wait.startsWith("Not waiting")) {
        const ready = wait === "Ready for another look";
        cluster.append(octicon(ready ? "bell" : "question", wait, ready ? "accent" : "muted"));
    }
    return cluster;
}

function actions(record, section, tag = "td") {
    const cell = node(tag);
    const controls = node("div", "actions");
    const movable = record.state === "OPEN" && (section === "active" || section === "ignore");
    const variant = record.reviewSession ? "" : " btn-primary";
    const text = record.review.pending ? "Opening…" : record.reviewSession ? "Resume" : "Review";
    const review = node("button", `btn btn-sm${variant}${movable ? " review-main" : ""}`, text);
    review.type = "button";
    review.disabled = record.review.pending;
    review.setAttribute("aria-label", `${text} ${record.key}`);
    review.addEventListener("click", () => act("review", { url: record.url }, review));
    controls.append(review);
    if (movable) {
        const toActive = section === "ignore";
        const menu = node("details", "details-reset review-placement");
        const toggle = node("summary", `btn btn-sm${variant} review-placement-toggle`);
        toggle.setAttribute("aria-label", `Change queue placement for ${record.key}`);
        const chevron = octicon("chevron-down", "");
        chevron.setAttribute("aria-hidden", "true");
        toggle.append(chevron);
        const popover = node("div", "review-placement-options");
        const move = node("button", "btn btn-sm", toActive ? "Active" : "Ignore");
        move.type = "button";
        move.addEventListener("click", () => {
            menu.open = false;
            act("place", { url: record.url, placement: toActive ? "active" : "ignore" }, move);
        });
        menu.addEventListener("keydown", event => {
            if (event.key === "Escape" && menu.open) {
                menu.open = false;
                toggle.focus();
            }
        });
        popover.append(move);
        menu.append(toggle, popover);
        controls.append(menu);
    }
    cell.append(controls);
    return cell;
}

function prDetails(record, section, tag = "td") {
    const pr = node(tag);
    const title = node("span", "pr-title", record.title || record.key);
    const heading = node("div", "pr-heading");
    const kind = record.state === "MERGED" ? "merged" : record.state === "CLOSED" ? "closed"
        : record.draft ? "draft" : record.queued ? "queued" : "open";
    const [icon, label, tone] = {
        merged: ["git-merge", "Merged", "done"],
        closed: ["git-pull-request-closed", "Closed without merging", "danger"],
        draft: ["git-pull-request-draft", "Draft pull request", "muted"],
        queued: ["git-merge-queue", "In the merge queue", "attention"],
        open: ["git-pull-request", "Open pull request", "success"],
    }[kind];
    const date = section === "closed" ? dateLabel(record.closedAt) : "";
    heading.append(octicon(icon, date ? `${label} · ${date}` : label, tone, "pr-icon"), title);
    const keyLine = node("div", "pr-key");
    keyLine.append(link(record.key, record.url, "Link--secondary"), copyButton(record));
    pr.append(heading, keyLine);
    const since = record.state === "OPEN" && !record.reviewed && record.changedSinceReview && record.sinceReview;
    if (since?.url) {
        const text = since.forcePushed ? "Force-pushed since your review"
            : since.commits ? `${since.commits} new commit${since.commits === 1 ? "" : "s"} since your review`
                : "View changes since your review";
        const line = node("div", "pr-since");
        const anchor = link(text, since.url, "Link--secondary");
        anchor.title = since.forcePushed ? "Compare your reviewed commit with the current head on GitHub" : "Open only these changes on GitHub";
        line.append(anchor);
        pr.append(line);
    }
    if (record.priority) {
        const badges = node("div", "queue-badges");
        badges.append(badge("Priority re-review", "Label--accent"));
        pr.append(badges);
    }
    return pr;
}

function prAuthor(record, section, tag = "td") {
    const author = node(tag);
    const profile = node("span", "pr-author");
    const name = node("span", "pr-author-name", record.author?.label || "Unknown");
    name.title = name.textContent;
    profile.append(name);
    if (record.author?.avatarUrl?.startsWith("https://avatars.githubusercontent.com/")) {
        const avatar = node("img", "avatar circle");
        avatar.alt = "";
        avatar.width = avatar.height = 22;
        avatar.loading = "lazy";
        avatar.addEventListener("error", () => avatar.remove());
        avatar.src = record.author.avatarUrl;
        profile.prepend(avatar);
    }
    const line = node("div", "pr-author-line");
    line.append(node("span", "mobile-label color-fg-muted", "Author: "), profile,
        statusAndWait(record, section));
    author.append(line);
    return author;
}

function isReviewed(record, section) {
    return record.reviewed && !record.priority && section !== "closed";
}

function makeRow(record, section) {
    const row = node("tr", isReviewed(record, section) ? "is-reviewed" : "");
    const pr = prDetails(record, section);
    if (record.history.length) pr.append(makeHistory(record));
    row.append(pr, prAuthor(record, section), actions(record, section));
    return row;
}

function matchesFilter(record, filter) {
    return !filter || `${record.key} ${record.title ?? ""} ${record.author?.label ?? ""} ${record.status}`.toLowerCase().includes(filter);
}

function makeSection(records, section, filter) {
    const matches = records.filter(record => matchesFilter(record, filter));
    if (!matches.length) return node("p", "queue-empty color-fg-muted", filter ? "No matching pull requests." : "No pull requests in this section.");
    const table = node("table", "queue-table");
    table.setAttribute("aria-label", `${section[0].toUpperCase()}${section.slice(1)} pull requests`);
    const header = table.createTHead().insertRow();
    for (const label of ["Pull request", "Author", "Actions"]) {
        const th = node("th", "color-fg-muted", label);
        th.scope = "col";
        header.append(th);
    }
    const body = table.createTBody();
    body.append(...matches.map(record => makeRow(record, section)));
    return table;
}

function ago(date) {
    const seconds = Math.max(0, (Date.now() - Date.parse(date)) / 1000);
    if (seconds < 60) return "just now";
    for (const [unit, size] of [["day", 86400], ["h", 3600], ["min", 60]]) {
        if (seconds >= size) {
            const count = Math.floor(seconds / size);
            return unit === "day" ? `${count} ${count === 1 ? "day" : "days"} ago` : `${count} ${unit} ago`;
        }
    }
}

function renderRefreshed() {
    const label = $("refreshed");
    const button = $("refresh");
    const at = current?.lastSync;
    const active = refreshing || !!current?.refreshing;
    button.classList.toggle("is-refreshing", active);
    button.setAttribute("aria-busy", String(active));
    label.textContent = active ? "Refreshing from GitHub…" : at ? ago(at) : "Not refreshed yet";
    if (at) {
        label.dateTime = at;
        label.title = `Refreshed ${dateLabel(at)}`;
    } else {
        label.removeAttribute("datetime");
        label.removeAttribute("title");
    }
}

function render(state, force = false) {
    if (drag) return;
    current = state;
    const fingerprint = JSON.stringify(state);
    if (!force && rendered === fingerprint) return;
    rendered = fingerprint;
    $("settings-open").disabled = false;
    const versionLabel = $("extension-version");
    versionLabel.hidden = !state.version;
    versionLabel.textContent = state.version
        ? ` · v${state.version.version} · ${versionDates.format(new Date(state.version.date))}`
        : "";
    const filter = $("filter").value.trim().toLowerCase();
    renderRefreshed();
    $("warnings").hidden = !state.errors.length;
    $("warning-count").textContent = `GitHub returned partial results (${state.errors.length}). Some rows may be stale.`;
    $("warning-list").replaceChildren(...state.errors.map(error => node("li", "", error)));
    const active = state.sections.active.filter(record => record.priority || (!record.reviewed &&
        (record.changedSinceReview || record.direct || record.assigned || record.manual || (!record.liveAt && !!record.legacyWait))));
    for (const prefix of ["", "board-"]) {
        const pill = $(prefix + "active-wait");
        pill.textContent = active.length;
        pill.setAttribute("aria-label", `${active.length} waiting for your review`);
        $(prefix + "active-of").textContent = `of ${state.sections.active.length}`;
        for (const section of ["ignore", "closed"]) {
            $(prefix + section + "-count").textContent = state.sections[section].length;
        }
    }
    renderOrbs(state, active);
    if (view === "board") {
        renderBoard(state.sections, filter);
        return;
    }
    for (const [section, records] of Object.entries(state.sections)) {
        $(section).replaceChildren(makeSection(records, section, filter));
    }
}

const boardPositions = new WeakMap();
const cardGap = 12;
const svgNS = "http://www.w3.org/2000/svg";

function setCardPosition(card, x, y) {
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
}

function dependencyOrder(cards, edges) {
    const members = new Set(edges.flatMap(({ before, after }) => [before, after]));
    const ordered = [];
    const visited = new Set();
    function visit(key) {
        if (visited.has(key)) return;
        visited.add(key);
        for (const edge of edges) if (edge.after === key) visit(edge.before);
        ordered.push(key);
    }
    for (const card of cards) if (members.has(card.dataset.key)) visit(card.dataset.key);
    return ordered;
}

function drawDependencies() {
    const zone = $("board-active");
    const svg = zone.querySelector("svg");
    if (!svg) return;
    const cards = new Map([...zone.querySelectorAll(".queue-card:not(.queue-card-filtered)")].map(card => [card.dataset.key, card]));
    const paths = [];
    for (const { before, after } of current.canvasDependencies ?? []) {
        const from = cards.get(after);
        const to = cards.get(before);
        if (!from || !to) continue;
        const x1 = from.offsetLeft + from.offsetWidth / 2;
        const y1 = from.offsetTop + from.offsetHeight / 2;
        const x2 = to.offsetLeft + to.offsetWidth / 2;
        const y2 = to.offsetTop + to.offsetHeight / 2;
        const dx = x2 - x1;
        const dy = y2 - y1;
        // Clip the center-to-center segment to the two card borders.
        const edge = card => Math.min(card.offsetWidth / (2 * Math.abs(dx)), card.offsetHeight / (2 * Math.abs(dy)));
        const start = edge(from);
        const end = edge(to);
        if (start + end >= 1) continue;
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute("d", `M${x1 + dx * start},${y1 + dy * start} L${x2 - dx * end},${y2 - dy * end}`);
        path.setAttribute("marker-end", "url(#queue-dependency-arrow)");
        paths.push(path);
    }
    svg.querySelector("g").replaceChildren(...paths);
}

function dependencyLayer() {
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "queue-dependency-lines");
    svg.setAttribute("aria-hidden", "true");
    const marker = document.createElementNS(svgNS, "marker");
    for (const [name, value] of Object.entries({
        id: "queue-dependency-arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto",
    })) marker.setAttribute(name, value);
    const tip = document.createElementNS(svgNS, "path");
    tip.setAttribute("d", "M2 1 9 5 2 9");
    marker.append(tip);
    const defs = document.createElementNS(svgNS, "defs");
    defs.append(marker);
    svg.append(defs, document.createElementNS(svgNS, "g"));
    return svg;
}

function layoutBoard() {
    if (view !== "board" || drag || !$("board-active").clientWidth) return;
    const positions = [];
    const initialized = current?.canvasLayoutInitialized;
    const sizes = [...document.querySelectorAll(".queue-zone-cards")].map(zone => {
        if (zone.closest("details:not([open])")) return 0;
        const cards = [...zone.querySelectorAll(".queue-card")];
        const active = zone.id === "board-active";
        const width = cards[0]?.offsetWidth ?? 0;
        const columns = Math.max(1, Math.floor((zone.clientWidth + cardGap) / (width + cardGap)));
        const rowHeight = Math.max(0, ...cards.map(card => card.offsetHeight)) + cardGap;
        const here = new Set(cards.map(card => card.dataset.key));
        const chain = active && !initialized
            ? dependencyOrder(cards, (current.canvasDependencies ?? []).filter(({ before, after }) => here.has(before) && here.has(after)))
            : [];
        const laneRows = [0, 0];
        const occupied = cards.filter(card => boardPositions.get(card)).map(card => {
            const { x, y } = boardPositions.get(card);
            return { x: Math.min(zone.clientWidth - width, x), y, height: card.offsetHeight };
        });
        const arranged = chain.length ? [
            ...chain.map(key => cards.find(card => card.dataset.key === key)),
            ...cards.filter(card => !chain.includes(card.dataset.key)),
        ] : cards;
        let bottom = 0;
        arranged.forEach((card, index) => {
            const saved = boardPositions.get(card);
            const column = chain.length ? Number(!chain.includes(card.dataset.key)) : index % columns;
            let x = Math.min(zone.clientWidth - width, saved?.x ??
                (active ? column * (width + (chain.length ? 48 : cardGap)) : index % 5 * 10));
            let y = saved?.y ?? (active ? Math.floor(index / columns) * rowHeight : index * 28);
            if ((initialized || active && !chain.length) && !saved) {
                ({ x, y } = firstOpenSpace(occupied, zone.clientWidth, width, card.offsetHeight));
                occupied.push({ x, y, height: card.offsetHeight });
            } else if (chain.length && !saved) {
                do {
                    y = laneRows[column]++ * rowHeight;
                } while (occupied.some(box => Math.abs(x - box.x) < width + cardGap &&
                    y < box.y + box.height + cardGap && box.y < y + card.offsetHeight + cardGap));
            }
            if (!saved) {
                positions.push({ key: card.dataset.key, section: zone.id.slice("board-".length), x, y });
            }
            setCardPosition(card, x, y);
            bottom = Math.max(bottom, y + card.offsetHeight);
        });
        return active ? Math.max(260, Math.ceil(bottom / 120) * 120 + 120) : Math.max(160, bottom + 32);
    });
    const top = Math.max(sizes[0], sizes[1]);
    $("board-active").style.height = $("board-ignore").style.height = `${top}px`;
    $("board-closed").style.height = `${sizes[2]}px`;
    drawDependencies();
    return positions;
}

function firstOpenSpace(occupied, areaWidth, width, height) {
    const ys = [0, ...occupied.map(box => box.y + box.height + cardGap)].sort((a, b) => a - b);
    for (const y of ys) {
        const row = occupied.filter(box => y < box.y + box.height + cardGap && box.y < y + height + cardGap)
            .sort((a, b) => a.x - b.x);
        let x = 0;
        for (const box of row) {
            if (x + width + cardGap <= box.x) break;
            x = Math.max(x, box.x + width + cardGap);
        }
        if (x + width <= areaWidth) return { x, y };
    }
}

function makeCard(record, section, filter) {
    const card = node("article", `queue-card${isReviewed(record, section) ? " is-reviewed" : ""}`);
    card.dataset.key = record.key;
    card.tabIndex = 0;
    card.setAttribute("aria-label", record.title || record.key);
    card.setAttribute("aria-describedby", "board-hint");
    card.append(prDetails(record, section, "div"), prAuthor(record, section, "div"), actions(record, section, "div"));
    card.classList.toggle("queue-card-filtered", !matchesFilter(record, filter));
    const saved = record.canvasPositions?.[section];
    boardPositions.set(card, saved);
    if (saved) card.style.setProperty("--card-layer", saved.layer);

    const data = { url: record.url, section };
    const position = (x, y) => ({
        x: Math.max(0, Math.min(Math.round(x), card.parentElement.clientWidth - card.offsetWidth)),
        y: Math.max(0, Math.min(Math.round(y), card.parentElement.clientHeight - card.offsetHeight)),
    });
    const save = ({ x, y }) => {
        if (x !== card.offsetLeft || y !== card.offsetTop || !saved) act("position", { ...data, x, y }, card);
    };
    card.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !event.isPrimary || busy || drag ||
            event.target.closest("a, button, summary, input, select, textarea")) return;
        card.focus({ preventScroll: true });
        const b = card.getBoundingClientRect();
        drag = { card, id: event.pointerId, dx: event.clientX - b.left, dy: event.clientY - b.top,
            x: card.offsetLeft, y: card.offsetTop };
        card.setPointerCapture(event.pointerId);
        card.classList.add("queue-card-dragging");
    });
    const move = event => {
        const b = card.parentElement.getBoundingClientRect();
        return position(event.clientX - b.left - drag.dx, event.clientY - b.top - drag.dy);
    };
    const ownsDrag = event => drag?.card === card && drag.id === event.pointerId;
    card.addEventListener("pointermove", event => {
        if (!ownsDrag(event)) return;
        const { x, y } = move(event);
        setCardPosition(card, x, y);
        if (section === "active") drawDependencies();
    });
    const finish = (event, commit) => {
        if (!ownsDrag(event)) return;
        const end = commit ? move(event) : undefined;
        const { x, y } = drag;
        drag = undefined;
        card.classList.remove("queue-card-dragging");
        if (end && (end.x !== x || end.y !== y)) {
            setCardPosition(card, end.x, end.y);
            act("position", { ...data, ...end }, card);
        } else {
            setCardPosition(card, x, y);
        }
        if (section === "active") drawDependencies();
    };
    card.addEventListener("pointerup", event => finish(event, true));
    card.addEventListener("lostpointercapture", event => finish(event, false));
    card.addEventListener("keydown", event => {
        if (event.target !== card) return;
        const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!direction) return;
        event.preventDefault();
        if (busy || drag) return;
        const step = event.shiftKey ? 40 : 10;
        save(position(card.offsetLeft + direction[0] * step, card.offsetTop + direction[1] * step));
    });
    return card;
}

function renderBoard(sections, filter) {
    const focused = document.activeElement?.dataset.key;
    for (const [section, records] of Object.entries(sections)) {
        const zone = $("board-" + section);
        const ordered = [...records].sort((a, b) => (a.firstSeen ?? "").localeCompare(b.firstSeen ?? "") || a.key.localeCompare(b.key));
        zone.replaceChildren(...ordered.map(record => makeCard(record, section, filter)));
        if (section === "active" && current.canvasDependencies?.length) zone.prepend(dependencyLayer());
    }
    placeBoardCards();
    if (focused) {
        [...document.querySelectorAll(".queue-card")].find(card => card.dataset.key === focused)?.focus({ preventScroll: true });
    }
}

function placeBoardCards() {
    const positions = layoutBoard();
    if (positions?.length) {
        const snapshot = current;
        queueMicrotask(() => {
            if (snapshot === current && view === "board") act("layout", { positions });
        });
    }
}

function selectView(next) {
    if (drag || view === next) return;
    view = next;
    $("view-list").setAttribute("aria-pressed", String(next === "list"));
    $("view-board").setAttribute("aria-pressed", String(next === "board"));
    $("queue-list").hidden = next !== "list";
    $("queue-board").hidden = next !== "board";
    if (current) render(current, true);
}

const ORB_SLOTS = [[260, 140, 140], [110, 215, 85], [215, 310, 55], [345, 300, 48], [60, 95, 40], [130, 330, 30]];

function fillOrbs(id, classes) {
    $(id).replaceChildren(...classes.slice(0, ORB_SLOTS.length).map((name, i) => {
        const [cx, cy, r] = ORB_SLOTS[i];
        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("cx", cx);
        circle.setAttribute("cy", cy);
        circle.setAttribute("r", r);
        circle.setAttribute("class", name);
        return circle;
    }));
}

function renderOrbs(state, waiting) {
    const reviewed = state.sections.active.length - waiting.length;
    fillOrbs("orbs-waiting", waiting.map(() => "orb-waiting"));
    fillOrbs("orbs-reviewed", Array(Math.max(0, reviewed)).fill("orb-reviewed"));
    fillOrbs("orbs-closed", state.sections.closed.map(record => record.state === "MERGED" ? "orb-merged" : "orb-closed"));
    fillOrbs("orbs-ignore", state.sections.ignore.map(() => "orb-ignore"));
}

async function act(path, data, control) {
    if (busy || drag) return;
    const feedbackId = path === "settings" ? "settings-feedback" : "feedback";
    busy = true;
    updateVersion++;
    if (control && path !== "position") control.disabled = true;
    if (path === "refresh") {
        refreshing = true;
        renderRefreshed();
    }
    let ok = false;
    try {
        const updated = await request(path, data);
        ok = true;
        render(updated, true);
        if (updated.warnings?.length) showFeedback(updated.warnings.join(" "), true, feedbackId);
        else if (!$(feedbackId).hidden) showFeedback("", false, feedbackId);
    } catch (error) {
        if (path === "layout") rendered = undefined;
        else if (current) render(current, true);
        showFeedback(error.message, true, feedbackId);
    } finally {
        refreshing = false;
        if (control) control.disabled = false;
        busy = false;
        renderRefreshed();
    }
    return ok;
}

function fillSettings() {
    const settings = openedSettings = current.settings;
    $("auto-archive").checked = settings.autoArchive;
    $("storybook-links").checked = settings.storybookLinks;
    $("review-instructions").value = settings.reviewInstructions;
}

async function load() {
    if (busy || drag || reading || document.hidden) return;
    reading = true;
    const version = updateVersion;
    try {
        const next = await request("state");
        if (!busy && version === updateVersion) render(next);
    } catch (error) {
        showFeedback(`Could not load the queue: ${error.message}`, true);
    } finally {
        reading = false;
    }
}

$("how-open").addEventListener("click", () => $("how").showModal());
$("settings-open").addEventListener("click", () => {
    fillSettings();
    showFeedback("", false, "settings-feedback");
    $("settings").showModal();
});
$("settings-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || drag) {
        showFeedback("The queue is busy. Try again shortly.", true, "settings-feedback");
        return;
    }
    const edits = {
        autoArchive: $("auto-archive").checked,
        storybookLinks: $("storybook-links").checked,
        reviewInstructions: $("review-instructions").value,
    };
    const changes = Object.fromEntries(Object.entries(edits).filter(([key, value]) => value !== openedSettings[key]));
    if (!Object.keys(changes).length || await act("settings", changes, $("settings-save"))) $("settings").close();
});
for (const [dialog, ...closers] of [["how", "how-close"], ["settings", "settings-close", "settings-cancel"]]) {
    for (const closer of closers) $(closer).addEventListener("click", () => $(dialog).close());
    if (dialog !== "how") continue;
    $(dialog).addEventListener("click", event => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) event.currentTarget.close();
    });
}
$("filter").addEventListener("input", () => { if (current) render(current, true); });
$("view-list").addEventListener("click", () => selectView("list"));
$("view-board").addEventListener("click", () => selectView("board"));
for (const zone of document.querySelectorAll("details.queue-zone")) {
    zone.addEventListener("toggle", () => {
        if (current && view === "board") placeBoardCards();
    });
}
const boardResize = new ResizeObserver(layoutBoard);
boardResize.observe(document.querySelector(".queue-board-scroll"), { box: "border-box" });
$("refresh").addEventListener("click", event => act("refresh", {}, event.currentTarget));
document.addEventListener("visibilitychange", load);
document.addEventListener("click", event => {
    for (const menu of document.querySelectorAll(".review-placement[open]")) {
        if (!menu.contains(event.target)) menu.open = false;
    }
});
window.addEventListener("focus", load);
let tick = 0;
setInterval(() => {
    tick = (tick + 1) % 10;
    if (current) renderRefreshed();
    if (!tick || current?.refreshing || (current && Object.values(current.sections).some(records => records.some(r => r.review.pending)))) load();
}, 3000);
load();
