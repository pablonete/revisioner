import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { checkVersionBump, readVersion } from "./version.mjs";

const metadata = (version, date = "2026-12-17") => JSON.stringify({ version, date });

test("the installed extension includes well-formed version metadata", async () => {
    const source = await readFile(new URL("version.json", import.meta.url), "utf8");
    const version = readVersion(source);
    assert.deepEqual(JSON.parse(source), version);
});

test("the first version needs valid SemVer and a real ISO calendar date", () => {
    assert.doesNotThrow(() => checkVersionBump(metadata("0.1.0")));
    for (const version of ["", "v0.1.0", "00.1.0", "0.1.0-beta.01"]) {
        assert.throws(() => checkVersionBump(metadata(version)), /valid SemVer/);
    }
    for (const date of ["2026-2-01", "2026-02-29", "2026-04-31"]) {
        assert.throws(() => checkVersionBump(metadata("0.1.0", date)), /YYYY-MM-DD date/);
    }
});

test("a bump must increase SemVer precedence without moving the date backward", () => {
    const base = metadata("0.1.9");
    assert.doesNotThrow(() => checkVersionBump(metadata("0.1.10"), base));
    assert.doesNotThrow(() => checkVersionBump(metadata("0.2.0", "2026-12-18"), base));
    assert.throws(() => checkVersionBump(base, base), /Bump revisioner/);
    assert.throws(() => checkVersionBump(metadata("0.1.9+build.2"), base), /Bump revisioner/);
    assert.throws(() => checkVersionBump(metadata("0.1.8"), base), /Bump revisioner/);
    assert.throws(() => checkVersionBump(metadata("0.1.10", "2026-12-16"), base), /date must be/);
});

test("prerelease bumps follow SemVer ordering", () => {
    assert.doesNotThrow(() => checkVersionBump(metadata("0.2.0-rc.10"), metadata("0.2.0-rc.9")));
    assert.doesNotThrow(() => checkVersionBump(metadata("0.2.0"), metadata("0.2.0-rc.10")));
    assert.throws(() => checkVersionBump(metadata("0.2.0-rc.10"), metadata("0.2.0")), /Bump revisioner/);
});
