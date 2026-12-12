import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { startFakeParse } from "./fake-parse.mjs";

const BLORG = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "blorg.mjs");

const USERS = [
    { objectId: "M1", username: "mod@example.org", email: "mod@example.org", token: "r:mod", moderator: true },
    { objectId: "U1", username: "up@example.org", email: "up@example.org", token: "r:up" },
    { objectId: "U2", username: "other@example.org", email: "other@example.org", token: "r:other" },
];
const lang = (...codes) => codes.map((isoCode) => ({ isoCode }));
const BOOKS = [
    { objectId: "A", title: "Book A", tags: ["bookshelf:LZB-OtherLang-Cisena"], uploader: { objectId: "U1" }, langPointers: lang("seh", "pt"), show: { shellbook: { harvester: true }, pdf: { user: true } } },
    { objectId: "B", title: "Book B", tags: ["bookshelf:LZB-PT-Simple"], uploader: { objectId: "U1" }, langPointers: lang("pt"), show: { shellbook: { harvester: true } } },
    { objectId: "C", title: "Book C", tags: ["bookshelf:LZB-OtherLang-Cisena"], uploader: { objectId: "U2" }, langPointers: lang("seh"), show: { shellbook: { harvester: true, user: true } } },
    { objectId: "D", title: "Book D", tags: ["other"], uploader: { objectId: "U1" }, langPointers: lang("en"), inCirculation: false, show: { shellbook: { user: false } } },
    { objectId: "E", title: "Book E", tags: ["bookshelf:LZB-BeanBooks"], uploader: { objectId: "U1" }, langPointers: lang("en"), show: { shellbook: { exists: false } } },
];

let fake, home, cwd;
beforeEach(async () => {
    fake = await startFakeParse({ users: USERS, books: BOOKS });
    home = fs.mkdtempSync(path.join(os.tmpdir(), "blorg-home-"));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "blorg-work-"));
});
afterEach(async () => {
    await fake.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
});

function signIn(token) {
    fs.mkdirSync(path.join(home, ".blorg"), { recursive: true });
    fs.writeFileSync(path.join(home, ".blorg", "dev.json"), JSON.stringify({ sessionToken: token }));
}

/** Starts blorg; returns the child and a promise of { code, out, err, json }. */
function start(args) {
    const child = spawn(process.execPath, [BLORG, ...args], {
        cwd,
        env: { ...process.env, BLORG_TEST_PARSE_URL: fake.url, HOME: home, USERPROFILE: home },
    });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const done = new Promise((resolve) => child.on("close", (code) => {
        let json;
        try { json = JSON.parse(out); } catch { json = undefined; }
        let error;
        try { error = JSON.parse(err.slice(err.indexOf("{"))); } catch { error = undefined; }
        resolve({ code, out, err, json, error });
    }));
    return { child, done, stderr: () => err };
}
const run = (...args) => start(args).done;

async function waitFor(get, pattern) {
    for (let i = 0; i < 200; i++) {
        const m = get().match(pattern);
        if (m) return m;
        await sleep(25);
    }
    throw new Error(`never saw ${pattern} in: ${get()}`);
}

const writeList = (name, ids, library = "dev") =>
    fs.writeFileSync(path.join(cwd, name), JSON.stringify({ blorg: "book list", library, books: ids.map((recordId) => ({ recordId })) }));

// ---------- the command line ----------

test("a command without --library stops with exit code 2, because there is no default", async () => {
    const r = await run("find", "--in-circulation", "any", "--tag", "x");
    assert.equal(r.code, 2);
    assert.match(r.error.error, /There is no default/);
});

test("blorg help <command> prints the help, and so does --help after other options", async () => {
    const r = await run("help", "set-field");
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /CHANGING BOOKS/);
    const flag = await run("set-field", "--field", "x", "--help");
    assert.equal(flag.code, 0);
    assert.match(flag.out, /Do not write scripts against it/);
});

test("an option that the command does not take stops it with exit code 2, naming the options it takes", async () => {
    const r = await run("find", "--library", "dev", "--in-circulation", "any", "--tag", "x", "--field", "show.shellbook.user");
    assert.equal(r.code, 2);
    assert.match(r.error.error, /find takes: .*--tag-starts-with/);
});

test("names that every JavaScript object has are not accepted as fields or values", async () => {
    signIn("r:up");
    const value = await run("set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook.user", "--value", "constructor", "--dry-run");
    assert.equal(value.code, 2);
    const field = await run("show", "--library", "dev", "--record-id", "A", "--fields", "toString");
    assert.equal(field.code, 2);
});

test("set-field refuses to run without exactly one of --dry-run and --write", async () => {
    signIn("r:up");
    const neither = await run("set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook.user", "--value", "false");
    assert.equal(neither.code, 2);
    const both = await run("set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook.user", "--value", "false", "--dry-run", "--write");
    assert.equal(both.code, 2);
});

test("set-field refuses a field that does not name which stored entry to change, and a value it does not know", async () => {
    signIn("r:up");
    const field = await run("set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook", "--value", "false", "--dry-run");
    assert.equal(field.code, 2);
    assert.match(field.error.error, /show\.shellbook\.user/);
    const harvester = await run("set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook.harvester", "--value", "false", "--dry-run");
    assert.equal(harvester.code, 2);
    const value = await run("set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook.user", "--value", "hidden", "--dry-run");
    assert.equal(value.code, 2);
    assert.match(value.error.error, /true, false, remove/);
});

// ---------- finding ----------

test("find combines a tag prefix with leaving out books whose languages are exactly a given set", async () => {
    const r = await run("find", "--library", "dev", "--in-circulation", "any", "--tag-starts-with", "bookshelf:LZB", "--exclude-languages-exactly", "pt", "--save-list", "list.json");
    assert.equal(r.code, 0);
    assert.deepEqual(r.json.books.map((b) => b.recordId).sort(), ["A", "C", "E"]);
    const list = JSON.parse(fs.readFileSync(path.join(cwd, "list.json"), "utf8"));
    assert.equal(list.blorg, "book list");
    assert.equal(list.library, "dev");
    assert.deepEqual(list.books.map((b) => b.recordId).sort(), ["A", "C", "E"]);
});

test("find returns every match exactly once when more than one page of records share a title", async () => {
    const same = Array.from({ length: 1100 }, (_, i) => ({ objectId: `S${String(i).padStart(5, "0")}`, title: "Same title", tags: ["many"], uploader: { objectId: "U1" }, show: {} }));
    await fake.close();
    fake = await startFakeParse({ users: USERS, books: same });
    const r = await run("find", "--library", "dev", "--in-circulation", "any", "--tag", "many");
    assert.equal(r.code, 0, r.err);
    assert.equal(r.json.count, 1100);
    assert.equal(new Set(r.json.books.map((b) => b.recordId)).size, 1100);
});

test("reads carry the saved sign-in, so a record that only signed-in accounts may read is found", async () => {
    await fake.close();
    fake = await startFakeParse({ users: USERS, books: [...BOOKS, { objectId: "P", title: "Private", tags: ["p"], uploader: { objectId: "U1" }, private: true, show: {} }] });
    assert.equal((await run("show", "--library", "dev", "--record-id", "P")).json.books[0].missing, true);
    signIn("r:up");
    assert.equal((await run("show", "--library", "dev", "--record-id", "P")).json.books[0].title, "Private");
});

test("find needs a filter, and does not overwrite a list file unless asked", async () => {
    assert.equal((await run("find", "--library", "dev", "--in-circulation", "any")).code, 2);
    assert.equal((await run("find", "--library", "dev", "--in-circulation", "any", "--tag", "other", "--save-list", "l.json")).code, 0);
    const again = await run("find", "--library", "dev", "--in-circulation", "any", "--tag", "other", "--save-list", "l.json");
    assert.equal(again.code, 1);
    assert.match(again.error.error, /already exists/);
    assert.equal((await run("find", "--library", "dev", "--in-circulation", "any", "--tag", "other", "--save-list", "l.json", "--overwrite")).code, 0);
});

test("find --in-circulation decides whether records that the site no longer shows are included", async () => {
    const no = await run("find", "--library", "dev", "--in-circulation", "no", "--uploader-email", "up@example.org");
    assert.deepEqual(no.json.books.map((b) => b.recordId), ["D"]);
    const yes = await run("find", "--library", "dev", "--in-circulation", "yes", "--uploader-email", "up@example.org");
    assert.deepEqual(yes.json.books.map((b) => b.recordId).sort(), ["A", "B", "E"]);
});

// ---------- reading ----------

test("show reports whether each button shows and which stored entry decides it", async () => {
    const r = await run("show", "--library", "dev", "--record-id", "A", "--record-id", "C", "--record-id", "D", "--record-id", "E", "--record-id", "Z");
    const byId = Object.fromEntries(r.json.books.map((b) => [b.recordId, b]));
    assert.deepEqual([byId.A["show.shellbook"].shown, byId.A["show.shellbook"].decidedBy], [true, "show.shellbook.harvester"]);
    assert.deepEqual([byId.C["show.shellbook"].shown, byId.C["show.shellbook"].decidedBy], [true, "show.shellbook.user"]);
    assert.deepEqual([byId.D["show.shellbook"].shown, byId.D["show.shellbook"].decidedBy], [false, "show.shellbook.user"]);
    assert.equal(byId.E["show.shellbook"].shown, false);
    assert.equal(byId.Z.missing, true);
});

test("show reads a long list of books, which production would refuse as one query address", async () => {
    const many = Array.from({ length: 70 }, (_, i) => ({ objectId: `X${String(i).padStart(9, "0")}`, title: `Extra ${i}`, tags: [], uploader: { objectId: "U1" }, show: {} }));
    await fake.close();
    fake = await startFakeParse({ users: USERS, books: [...BOOKS, ...many] });
    writeList("many.json", many.map((b) => b.objectId));
    const r = await run("show", "--library", "dev", "--list", "many.json");
    assert.equal(r.code, 0, r.err);
    assert.equal(r.json.books.filter((b) => !b.missing).length, 70);
});

// ---------- changing ----------

test("a dry run lets the uploader change their own book, refuses someone else's, and changes nothing", async () => {
    signIn("r:up");
    writeList("l.json", ["A", "C", "D"]);
    const r = await run("set-field", "--library", "dev", "--list", "l.json", "--field", "show.shellbook.user", "--value", "false", "--dry-run");
    assert.equal(r.code, 0, r.err);
    const byId = Object.fromEntries(r.json.books.map((b) => [b.recordId, b]));
    assert.equal(byId.A.status, "will-change");
    assert.equal(byId.A.buttonShownAfter, false);
    assert.equal(byId.C.status, "cannot-change");
    assert.equal(byId.D.status, "already-as-asked");
    assert.deepEqual(r.json.counts, { willChange: 1, alreadyAsAsked: 1, cannotChange: 1, stillNotAsAskedAfterChange: 0 });
    assert.equal(fake.puts.length, 0);
});

test("only a moderator may change a moderator's entry, and the dry run warns when the uploader's entry still decides", async () => {
    signIn("r:up");
    const up = await run("set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook.librarian", "--value", "false", "--dry-run");
    assert.equal(up.json.books[0].status, "cannot-change");
    signIn("r:mod");
    const mod = await run("set-field", "--library", "dev", "--record-id", "C", "--field", "show.shellbook.librarian", "--value", "false", "--dry-run");
    const c = mod.json.books[0];
    assert.equal(c.status, "will-change");
    assert.equal(c.buttonShownAfter, true);
    assert.match(c.warning, /show\.shellbook\.user decides/);
    assert.equal(mod.json.counts.stillNotAsAskedAfterChange, 1);
});

test("a moderator may change the uploader's entry on someone else's book, and the dry run names the uploader", async () => {
    signIn("r:mod");
    const r = await run("set-field", "--library", "dev", "--record-id", "C", "--field", "show.shellbook.user", "--value", "false", "--dry-run");
    assert.equal(r.json.books[0].status, "will-change");
    assert.equal(r.json.books[0].uploader, "other@example.org");
});

/** The plan id that a change command's dry run prints. `args` stop before --dry-run. */
async function planIdOf(args) {
    const dry = await run(...args, "--dry-run");
    assert.equal(dry.code, 0, dry.err);
    return dry.json.planId;
}
/** Runs a change command's dry run, then the write with the dry run's plan id. */
async function dryThenWrite(args, record = "rec.json") {
    return run(...args, "--write", "--expect-plan", await planIdOf(args), "--save-change-record", record);
}
const hideA = ["set-field", "--library", "dev", "--record-id", "A", "--field", "show.shellbook.user", "--value", "false"];
const hideList = ["set-field", "--library", "dev", "--list", "l.json", "--field", "show.shellbook.user", "--value", "false"];

test("a write stops before changing anything when its plan id is not the dry run's", async () => {
    signIn("r:up");
    const r = await run(...hideA, "--write", "--expect-plan", "000000000000", "--save-change-record", "rec.json");
    assert.equal(r.code, 1);
    assert.match(r.error.error, /not the ones the dry run showed/);
    assert.equal(fake.puts.length, 0);
    assert.equal(fs.existsSync(path.join(cwd, "rec.json")), false);
});

test("a write refuses when different books would change, even if their number is the same", async () => {
    signIn("r:up");
    writeList("l.json", ["A", "B"]);
    fake.books.find((b) => b.objectId === "B").show.shellbook.user = false;
    const dry = await run(...hideList, "--dry-run");
    assert.deepEqual(dry.json.books.filter((b) => b.status === "will-change").map((b) => b.recordId), ["A"]);
    fake.books.find((b) => b.objectId === "A").show.shellbook.user = false;
    delete fake.books.find((b) => b.objectId === "B").show.shellbook.user;
    const r = await run(...hideList, "--write", "--expect-plan", dry.json.planId, "--save-change-record", "rec.json");
    assert.equal(r.code, 1);
    assert.equal(fake.puts.length, 0);
});

test("a write changes only the named entry, keeps the rest of show, and saves a change record", async () => {
    signIn("r:up");
    const r = await dryThenWrite(hideA);
    assert.equal(r.code, 0, r.err);
    assert.equal(fake.puts.length, 1);
    assert.deepEqual(fake.puts[0].body.show, { shellbook: { harvester: true, user: false }, pdf: { user: true } });
    const rec = JSON.parse(fs.readFileSync(path.join(cwd, "rec.json"), "utf8"));
    assert.equal(rec.complete, true);
    assert.deepEqual(rec.books.map((b) => [b.recordId, b.field, b.before, b.after, b.status]), [["A", "show.shellbook.user", null, false, "changed"]]);
});

test("a write can change a book that only signed-in accounts may read", async () => {
    await fake.close();
    fake = await startFakeParse({ users: USERS, books: [{ objectId: "P", title: "Private", tags: [], uploader: { objectId: "U1" }, private: true, show: { shellbook: { harvester: true } } }] });
    signIn("r:up");
    const r = await dryThenWrite(["set-field", "--library", "dev", "--record-id", "P", "--field", "show.shellbook.user", "--value", "false"]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(fake.puts.map((p) => p.objectId), ["P"]);
});

test("a write goes on past a book that Parse refuses, records it as failed, and ends with exit code 3", async () => {
    await fake.close();
    fake = await startFakeParse({ users: USERS, books: BOOKS, refusePutFor: ["A"] });
    signIn("r:up");
    writeList("l.json", ["A", "B"]);
    const r = await dryThenWrite(hideList);
    assert.equal(r.code, 3, r.err);
    const rec = JSON.parse(fs.readFileSync(path.join(cwd, "rec.json"), "utf8"));
    const byId = Object.fromEntries(rec.books.map((b) => [b.recordId, b]));
    assert.equal(byId.A.status, "failed");
    assert.match(byId.A.error, /400/);
    assert.equal(byId.B.status, "changed");
    assert.deepEqual(fake.puts.map((p) => p.objectId), ["B"]);
});

test("when every change fails, nothing changed, so the exit code is 1", async () => {
    await fake.close();
    fake = await startFakeParse({ users: USERS, books: BOOKS, refusePutFor: ["A"] });
    signIn("r:up");
    const r = await dryThenWrite(hideA);
    assert.equal(r.code, 1, r.err);
    assert.equal(fake.puts.length, 0);
});

test("a long JSON result reaches a pipe whole, even when the command ends with a failure exit code", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ objectId: `L${String(i).padStart(4, "0")}`, title: `${"A book with a very long title. ".repeat(60)}Number ${i}`, tags: ["long"], uploader: { objectId: "U1" }, show: { shellbook: { harvester: true } } }));
    await fake.close();
    fake = await startFakeParse({ users: USERS, books: many, refusePutFor: ["L0000"] });
    signIn("r:up");
    await run("find", "--library", "dev", "--in-circulation", "any", "--tag", "long", "--save-list", "l.json");
    const r = await dryThenWrite(hideList);
    assert.equal(r.code, 3, r.err);
    assert.ok(r.out.length > 70000, `only ${r.out.length} characters of output`);
    assert.equal(r.json.books.length, 40);
});

test("saving the change record leaves alone a file of the person's beside it", async () => {
    signIn("r:up");
    fs.writeFileSync(path.join(cwd, "rec.json.tmp"), "kept");
    const r = await dryThenWrite(hideA);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.readFileSync(path.join(cwd, "rec.json.tmp"), "utf8"), "kept");
    assert.deepEqual(fs.readdirSync(cwd).filter((f) => f.includes("blorg-tmp")), []);
});

test("a book named twice is changed once", async () => {
    signIn("r:up");
    const r = await dryThenWrite(["set-field", "--library", "dev", "--record-id", "A", "--record-id", "A", "--field", "show.shellbook.user", "--value", "false"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(fake.puts.length, 1);
});

test("a change record path that cannot be written stops the write before any book changes", async () => {
    signIn("r:up");
    const r = await dryThenWrite(hideA, path.join("no-such-folder", "rec.json"));
    assert.equal(r.code, 1);
    assert.match(r.error.error, /Cannot write the change record/);
    assert.equal(fake.puts.length, 0);
});

test("undo puts the old value back, and leaves alone a book that someone changed since", async () => {
    signIn("r:up");
    writeList("l.json", ["A", "B"]);
    const w = await dryThenWrite(hideList);
    assert.equal(w.code, 0, w.err);
    fake.books.find((b) => b.objectId === "B").show.shellbook.user = true; // someone else's later change
    const dry = await run("undo", "--library", "dev", "--change-record", "rec.json", "--dry-run");
    const byId = Object.fromEntries(dry.json.books.map((b) => [b.recordId, b]));
    assert.equal(byId.A.status, "will-change");
    assert.equal(byId.A.after, null);
    assert.equal(byId.B.status, "cannot-change");
    const u = await run("undo", "--library", "dev", "--change-record", "rec.json", "--write", "--expect-plan", dry.json.planId, "--save-change-record", "undo.json");
    assert.equal(u.code, 0, u.err);
    assert.deepEqual(fake.books.find((b) => b.objectId === "A").show.shellbook, { harvester: true });
    assert.equal(fake.books.find((b) => b.objectId === "B").show.shellbook.user, true);
});

test("undo also checks a book that a stopped run left marked as writing", async () => {
    signIn("r:up");
    fake.books.find((b) => b.objectId === "A").show.shellbook.user = false; // the write reached Parse before the run stopped
    fs.writeFileSync(path.join(cwd, "rec.json"), JSON.stringify({ blorg: "change record", library: "dev", complete: false, books: [
        { recordId: "A", title: "Book A", field: "show.shellbook.user", before: null, after: false, status: "writing" },
    ] }));
    const dry = await run("undo", "--library", "dev", "--change-record", "rec.json", "--dry-run");
    assert.equal(dry.json.books[0].status, "will-change");
    assert.equal(dry.json.books[0].after, null);
});

test("a book list file made on another library is refused", async () => {
    signIn("r:up");
    writeList("prod.json", ["A"], "production");
    const r = await run("set-field", "--library", "dev", "--list", "prod.json", "--field", "show.shellbook.user", "--value", "false", "--dry-run");
    assert.equal(r.code, 1);
    assert.match(r.error.error, /was made on production/);
});

// ---------- approval in the browser ----------

async function startApprovalWrite() {
    signIn("r:up");
    const p = start([...hideA, "--write", "--expect-plan", await planIdOf(hideA), "--save-change-record", "rec.json", "--require-approval", "--no-open"]);
    const [, url] = await waitFor(p.stderr, /Waiting for approval in the browser: (\S+)/);
    return { ...p, url };
}

test("with approval required, nothing changes until the person presses Approve, and then the page shows the outcome", async () => {
    const p = await startApprovalWrite();
    const page = await (await fetch(p.url)).text();
    assert.match(page, /Book A/);
    assert.match(page, /show\.shellbook\.user/);
    assert.equal(fake.puts.length, 0);
    const reply = await (await fetch(`${p.url}/approve`, { method: "POST" })).json();
    assert.match(reply.summary, /changed 1 book/);
    const r = await p.done;
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /^APPROVED/m);
    assert.match(r.err, /^PROGRESS: all 1 book\(s\) done, 0 failed/m);
    assert.equal(fake.puts.length, 1);
    assert.equal(r.json.approvedInBrowser, true);
});

test("a sign-in saved while the approval page waits does not change which account makes the changes", async () => {
    const p = await startApprovalWrite();
    signIn("r:other"); // another terminal signs in as someone else
    await fetch(`${p.url}/approve`, { method: "POST" });
    const r = await p.done;
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(fake.puts.map((x) => x.by), ["up@example.org"]);
});

test("a change record that another run saved while the approval page waited is not overwritten", async () => {
    const p = await startApprovalWrite();
    fs.writeFileSync(path.join(cwd, "rec.json"), "another run's record");
    await fetch(`${p.url}/approve`, { method: "POST" });
    const r = await p.done;
    assert.equal(r.code, 1);
    assert.match(r.err, /already exists/);
    assert.equal(fake.puts.length, 0);
    assert.equal(fs.readFileSync(path.join(cwd, "rec.json"), "utf8"), "another run's record");
});

test("Cancel on the approval page changes nothing and ends with exit code 1", async () => {
    const p = await startApprovalWrite();
    await fetch(`${p.url}/cancel`, { method: "POST" });
    const r = await p.done;
    assert.equal(r.code, 1);
    assert.match(r.err, /^CANCELLED/m);
    assert.equal(fake.puts.length, 0);
    assert.equal(fs.existsSync(path.join(cwd, "rec.json")), false);
});

test("the approval page answers only at its own secret address", async () => {
    const p = await startApprovalWrite();
    const origin = new URL(p.url).origin;
    assert.equal((await fetch(`${origin}/wrong/approve`, { method: "POST" })).status, 404);
    assert.equal((await fetch(`${origin}/`)).status, 404);
    assert.equal(fake.puts.length, 0);
    await fetch(`${p.url}/cancel`, { method: "POST" });
    await p.done;
});

// ---------- signing in ----------

test("login saves the session that the site posts to it, answering the browser's preflight first", async () => {
    const p = start(["login", "--library", "dev", "--no-open"]);
    const [, port] = await waitFor(p.stderr, /login-for-editor\?port=(\d+)/);
    const preflight = await fetch(`http://localhost:${port}/bloom/api/external/login`, { method: "OPTIONS", headers: { Origin: "https://dev.bloomlibrary.org" } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://dev.bloomlibrary.org");
    assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");
    const forged = await fetch(`http://localhost:${port}/bloom/api/external/login`, { method: "POST", headers: { "Content-Type": "text/plain", Origin: "https://evil.example" }, body: JSON.stringify({ sessionToken: "r:other", email: "other@example.org", userId: "U2" }) });
    assert.equal(forged.status, 403);
    const posted = await fetch(`http://localhost:${port}/bloom/api/external/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://dev.bloomlibrary.org" }, body: JSON.stringify({ sessionToken: "r:mod", email: "mod@example.org", userId: "M1" }) });
    assert.equal(posted.status, 200);
    const r = await p.done;
    assert.equal(r.code, 0, r.err);
    assert.equal(r.json.accountIsModerator, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, ".blorg", "dev.json"), "utf8")).sessionToken, "r:mod");
    const who = await run("whoami", "--library", "dev");
    assert.equal(who.json.account, "mod@example.org");
});

test("a saved sign-in that Parse no longer accepts asks for login again", async () => {
    signIn("r:expired");
    const r = await run("whoami", "--library", "dev");
    assert.equal(r.code, 1);
    assert.match(r.error.error, /no longer works/);
    assert.match(r.error.whatToDo, /blorg login --library dev/);
});
