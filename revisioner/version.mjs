const semver = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const numeric = /^[0-9]+$/;

function parseVersion(source) {
    const { version, date } = JSON.parse(source) ?? {};
    const match = typeof version === "string" && semver.exec(version);
    const prerelease = match?.[4]?.split(".") ?? [];
    if (!match || match[0] !== version || prerelease.some(id => /^0[0-9]+$/.test(id))) {
        throw new Error("version.json must contain a valid SemVer version.");
    }
    const timestamp = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date) : null;
    if (!timestamp || Number.isNaN(timestamp.getTime()) || timestamp.toISOString().slice(0, 10) !== date) {
        throw new Error("version.json must contain a valid YYYY-MM-DD date.");
    }
    return { version, date, core: match.slice(1, 4), prerelease };
}

export function readVersion(source) {
    const { version, date } = parseVersion(source);
    return { version, date };
}

function compareIdentifiers(left, right) {
    const leftNumeric = numeric.test(left);
    const rightNumeric = numeric.test(right);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (leftNumeric && left.length !== right.length) return left.length - right.length;
    return left === right ? 0 : left < right ? -1 : 1;
}

function compareVersions(left, right) {
    for (let i = 0; i < left.core.length; i++) {
        const order = compareIdentifiers(left.core[i], right.core[i]);
        if (order) return order;
    }
    if (!left.prerelease.length || !right.prerelease.length) {
        return Number(!left.prerelease.length) - Number(!right.prerelease.length);
    }
    for (let i = 0; i < Math.min(left.prerelease.length, right.prerelease.length); i++) {
        const order = compareIdentifiers(left.prerelease[i], right.prerelease[i]);
        if (order) return order;
    }
    return left.prerelease.length - right.prerelease.length;
}

export function checkVersionBump(headSource, baseSource) {
    const head = parseVersion(headSource);
    if (baseSource === undefined) return;
    const base = parseVersion(baseSource);
    if (compareVersions(head, base) <= 0) {
        throw new Error(`Bump revisioner/version.json above ${base.version} (found ${head.version}).`);
    }
    if (head.date < base.date) {
        throw new Error(`revisioner/version.json date must be ${base.date} or later (found ${head.date}).`);
    }
}
