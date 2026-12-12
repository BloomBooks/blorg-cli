#!/usr/bin/env node
// blorg: an internal Bloom team tool for Bloom Library, written for AI agents. See DESIGN.md.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { parseArgs } from "node:util";

const LIBRARIES = {
    production: { url: "https://server.bloomlibrary.org/parse", appId: "R6qNTeumQXjJCMutAJYAwPtip1qBulkFyLefkCE5", site: "https://bloomlibrary.org" },
    dev: { url: "https://dev-server.bloomlibrary.org/parse", appId: "yrXftBF6mbAuVu3fO6LnhCJiHxZPIdE7gl1DUVGR", site: "https://dev.bloomlibrary.org" },
};
// The tests point the dev library at a fake Parse server (test/fake-parse.mjs).
if (process.env.BLORG_TEST_PARSE_URL) LIBRARIES.dev = { ...LIBRARIES.dev, url: process.env.BLORG_TEST_PARSE_URL };
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const HELP = `blorg: an internal Bloom team tool for Bloom Library (bloomlibrary.org), written for AI agents.

WARNING: its commands, options and output change without notice. Do not write scripts against it.
An agent using it runs \`blorg help\` each time to learn the commands it has today.

Every command needs --library dev or --library production. There is no default.
Output is JSON on stdout. Errors are JSON on stderr, with "error" and "whatToDo".
Exit codes: 0 did everything asked; 1 stopped before changing any book; 2 the command line was wrong;
3 changed some books and failed on others (the change record lists which).

Words:
  record id          the id in a book's Bloom Library address, bloomlibrary.org/book/<record id>.
  book list file     a JSON file that \`find --save-list\` writes. It names its library and holds record ids.
  change record      a JSON file that a write saves: each book's value before and after the change.

SIGNING IN
  blorg login  --library <dev|production> [--no-open]
      Opens Bloom Library's sign-in page in the browser (the one Bloom's Publish tab uses) and saves
      the session in ~/.blorg/<library>.json. With --no-open it only prints the address to open.
  blorg whoami --library <dev|production>
  blorg logout --library <dev|production>

FINDING BOOKS
  blorg find --library <dev|production> --in-circulation <yes|no|any> <filters> [--save-list <file>] [--overwrite]
      Lists the records that match ALL the filters. At least one filter is required. Filters:
        --uploader-email <email>    the record's uploader has this email
        --tag <tag>                 the record's tags include this tag exactly (repeat: must have every one)
        --language-code <code>      the record's languages include this code, e.g. seh (repeat: every one)
        --branding <name>           the record's branding project is exactly this, e.g. Little-Zebra
        --title-contains <text>     the record's title contains this text, ignoring case
        --tag-starts-with <text>    one of the record's tags starts with this text, e.g. bookshelf:LZB-OtherLang-
      And this one removes records from what the filters matched:
        --exclude-languages-exactly <codes>   leave out records whose languages are exactly this
                                    comma-separated set, e.g. "en" or "en,pt" (repeat for more sets)
        --record-id <id>            this record (repeat to add records)
      --in-circulation yes: only records the site shows; no: only records it no longer shows; any: both.

READING BOOKS
  blorg show --library <dev|production> (--list <book list file> | --record-id <id> ...) [--fields <names>|all]
      Reads each record from the server now. Default fields: title,show.shellbook.
  blorg fields
      Lists every field that show prints, and which ones set-field can change, with their values.

CHANGING BOOKS
  blorg set-field --library <dev|production> (--list <book list file> | --record-id <id> ...)
                  --field <name> --value <value>
                  (--dry-run | --write --expect-plan <planId> --save-change-record <file>)
      --field is the stored field to change, such as show.shellbook.user. The record keeps the
      uploader's choice (.user) and a moderator's choice (.librarian) for each button separately,
      and the command changes only the one named. Run \`blorg fields\` for every field, its values,
      who may change it, and which entry wins.
      Example: hide "Translate into your language!" as the uploader's choice:
        blorg set-field --library dev --list books.json --field show.shellbook.user --value false --dry-run
  blorg undo      --library <dev|production> --change-record <file>
                  (--dry-run | --write --expect-plan <planId> --save-change-record <file>)

  Always run --dry-run first. It reads every book and reports, per book, the value now, the value
  the change would store, and whether the button or setting that people see would change.
  --write then needs --expect-plan, the "planId" the dry run printed, which names exactly which books
  would change and how. If the changes would be different when the write starts, nothing is changed.
  --save-change-record is required; undo uses it.

  A person approves every write to production. The agent runs the dry run, tells the person in
  chat what it found, then runs the --write itself. blorg opens a page in the person's browser that
  lists every change, and waits (up to 30 minutes) until they press Approve or Cancel. Only Approve
  changes anything; the command then prints the outcome as usual. Never ask the person to run a
  command themselves.
  While it waits and writes, blorg prints lines to stderr that start with APPROVED, CANCELLED or
  PROGRESS. Start the --write so that each of those lines reaches you as it happens (for example,
  stream stderr through a filter for those words into a watch that notifies you), and tell the
  person in chat as soon as APPROVED or CANCELLED arrives, without waiting for the command to end.
  --require-approval applies the same approval to dev, to try it out. With --no-open, blorg only
  prints the approval page's address, for whoever will open it.`;

const FIELDS = {
    title: { description: "The book's title.", changeable: false },
    tags: { description: "The record's tags, such as bookshelf:LZB-OtherLang-Cisena.", changeable: false },
    uploader: { description: "The email of the account that uploaded the record.", changeable: false },
    languages: { description: "The language codes of the book.", changeable: false },
    branding: { description: "The book's branding project.", changeable: false },
    license: { description: "The book's license, such as cc-by.", changeable: false },
    "in-circulation": { description: "Whether the site shows the record.", changeable: false },
};

// The book page's download and read buttons. Each is stored in the record as show.<name>, which
// holds up to three entries: user (the uploader's choice), librarian (a moderator's choice) and
// harvester (the harvester's). The site shows the button when the first entry present, in that
// order, is true; with none, it shows it unless harvester is false (ArtifactVisibilitySettings.decision
// in BloomLibrary2). exists: false means there is no file, and the button never shows.
const BUTTONS = {
    shellbook: "\"Translate into your language!\" / \"Download into Bloom Editor\"",
    pdf: "\"Download PDF\"",
    epub: "\"Download ePUB\"",
    bloomReader: "\"Download BloomPUB for Bloom Reader or BloomPub Viewer\"",
    readOnline: "\"READ\" (read the book online)",
};
const ENTRY_RULES = {
    user: "The uploader's choice. The account must be the book's uploader, or a moderator (for example, acting at the uploader's request). It wins over librarian and harvester.",
    librarian: "A moderator's choice. The account must be a moderator. It wins over harvester, but user wins over it.",
};
for (const [name, label] of Object.entries(BUTTONS)) {
    FIELDS[`show.${name}`] = { description: `Whether the book page shows the ${label} button, which entry decides it, and every entry that is stored.`, changeable: false };
    for (const [entry, rule] of Object.entries(ENTRY_RULES))
        FIELDS[`show.${name}.${entry}`] = { description: `For the ${label} button: ${rule}`, changeable: true, values: { true: "Store true: show the button.", false: "Store false: hide the button.", remove: "Remove this entry, so the other entries decide." } };
    FIELDS[`show.${name}.harvester`] = { description: `For the ${label} button: the harvester's choice. Only the harvester sets it.`, changeable: false };
}
const DEFAULT_SHOW_FIELDS = ["title", "show.shellbook"];

// ---------- command line ----------

class UsageError extends Error {}
class StopError extends Error {
    constructor(error, whatToDo) { super(error); this.whatToDo = whatToDo; }
}

const argv = process.argv.slice(2);
const command = argv[0];
// The options each command accepts; any other option is an error, so a mistyped or misplaced
// option never passes silently.
const WRITE_OPTIONS = ["dry-run", "write", "expect-plan", "save-change-record", "overwrite", "require-approval", "no-open"];
const COMMAND_OPTIONS = {
    fields: [],
    login: ["library", "no-open"],
    whoami: ["library"],
    logout: ["library"],
    find: ["library", "in-circulation", "uploader-email", "tag", "language-code", "branding", "title-contains", "record-id", "tag-starts-with", "exclude-languages-exactly", "save-list", "overwrite"],
    show: ["library", "list", "record-id", "fields"],
    "set-field": ["library", "list", "record-id", "field", "value", ...WRITE_OPTIONS],
    undo: ["library", "change-record", ...WRITE_OPTIONS],
};
const FLAGS = new Set(["no-open", "overwrite", "dry-run", "write", "require-approval"]);
const options = {}; // "--name" -> array of values (flags: [true])
function readOptions() {
    if (!Object.hasOwn(COMMAND_OPTIONS, command)) throw new UsageError(`Unknown command: ${command}. Run: blorg help`);
    const allowed = COMMAND_OPTIONS[command];
    let values;
    try {
        ({ values } = parseArgs({ args: argv.slice(1), strict: true, allowPositionals: false,
            options: Object.fromEntries(allowed.map((n) => [n, FLAGS.has(n) ? { type: "boolean" } : { type: "string", multiple: true }])) }));
    } catch (e) {
        throw new UsageError(`${e.message.replace(/\.?$/, ".")} ${command} takes: ${allowed.map((n) => `--${n}`).join(", ") || "no options"}.`);
    }
    for (const [name, v] of Object.entries(values)) options[`--${name}`] = Array.isArray(v) ? v : [v];
}
const one = (name) => {
    const v = options[name];
    if (v && v.length > 1) throw new UsageError(`${name} may be given only once.`);
    return v?.[0];
};
const many = (name) => options[name] ?? [];
const has = (name) => !!options[name];

function out(result) { process.stdout.write(JSON.stringify(result, null, 2) + "\n"); }
function fail(code, error, whatToDo) {
    process.stderr.write(JSON.stringify({ error, whatToDo }, null, 2) + "\n");
    // exitCode rather than exit(), so that output still being written to a pipe is not cut off.
    process.exitCode = code;
}

// ---------- library, sign-in ----------

let which, lib;
function needLibrary() {
    which = one("--library");
    if (!which) throw new UsageError("--library dev or --library production is required. There is no default.");
    lib = LIBRARIES[which];
    if (!lib) throw new UsageError(`--library must be dev or production, not "${which}".`);
}
const sessionFile = () => path.join(os.homedir(), ".blorg", `${which}.json`);
// Read once per command, so that a `blorg login` in another terminal while this command waits for
// approval cannot change which account its writes are made as.
let sessionRead = false, savedSession;
const readSession = () => {
    if (!sessionRead) {
        sessionRead = true;
        try { savedSession = JSON.parse(fs.readFileSync(sessionFile(), "utf8")); } catch { savedSession = undefined; }
    }
    return savedSession;
};
function needSession() {
    const s = readSession();
    if (!s) throw new StopError(`Not signed in to ${which}.`, `Run: blorg login --library ${which}`);
    return s;
}

// Every request carries the saved sign-in when there is one, so that records which only their
// uploader or a moderator may read are found and changed. `login` passes the token it just received.
async function parse(method, apiPath, { token = readSession()?.sessionToken, body } = {}) {
    const headers = { "X-Parse-Application-Id": lib.appId };
    if (token) headers["X-Parse-Session-Token"] = token;
    if (body) headers["Content-Type"] = "application/json";
    const r = await fetch(lib.url + apiPath, { method, headers, body: body && JSON.stringify(body) });
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch {
        throw new StopError(`${method} ${apiPath}: the server answered ${r.status} with ${text ? "a reply that is not JSON" : "an empty reply"}.`, "Run the same command again.");
    }
    if (j.code === 209) throw new StopError("The saved sign-in no longer works.", `Run: blorg login --library ${which}`);
    if (!r.ok) throw new StopError(`${method} ${apiPath}: ${r.status} ${JSON.stringify(j)}`, "Read the error; if it says the account may not change the book, the account must be the uploader or a moderator.");
    return j;
}

async function account(session) {
    const me = await parse("GET", "/users/me", { token: session.sessionToken });
    const where = encodeURIComponent(JSON.stringify({ name: "moderator", users: { __type: "Pointer", className: "_User", objectId: me.objectId } }));
    const roles = await parse("GET", `/roles?where=${where}`, { token: session.sessionToken });
    return { email: me.email, userId: me.objectId, moderator: roles.results.length > 0 };
}

// Every page blorg opens has its address printed first, so --no-open leaves the opening to whoever reads it.
function openBrowser(url) {
    if (has("--no-open")) return;
    const [cmd, cmdArgs] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
        : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
    spawn(cmd, cmdArgs, { detached: true, stdio: "ignore" }).unref();
}

function receiveSession() {
    return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            // <site>/login-for-editor posts to localhost from another origin, so answer the
            // browser's preflight the way Bloom's own server does (RequestInfo.cs).
            res.setHeader("Access-Control-Allow-Origin", lib.site);
            res.setHeader("Access-Control-Allow-Headers", "*");
            res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
            res.setHeader("Access-Control-Allow-Private-Network", "true");
            if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
            // Only the library's own site may hand over a session. Another web page could otherwise
            // post a session of its choosing as text/plain, which the browser sends without a preflight.
            if (req.headers.origin !== lib.site) { res.writeHead(403).end(); return; }
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => {
                if (req.method === "POST" && req.url === "/bloom/api/external/bringToFront") { res.writeHead(200).end(); return; }
                if (req.method !== "POST" || req.url !== "/bloom/api/external/login") { res.writeHead(404).end(); return; }
                let data;
                try { data = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
                if (!data.sessionToken || !data.email) { res.writeHead(400).end(); return; }
                res.writeHead(200).end();
                clearTimeout(timer);
                closeAfter(res, server);
                resolve({ sessionToken: data.sessionToken, email: data.email });
            });
        });
        const timer = setTimeout(() => { server.close(); server.closeAllConnections(); reject(new StopError("No sign-in arrived within 5 minutes.", `Run: blorg login --library ${which}`)); }, LOGIN_TIMEOUT_MS).unref();
        server.on("error", reject);
        server.listen(0, "localhost", () => {
            const url = `${lib.site}/login-for-editor?port=${server.address().port}`;
            process.stderr.write(`Sign in to ${which} Bloom Library in the browser: ${url}\n`);
            openBrowser(url);
        });
    });
}

// ---------- books ----------

const BOOK_KEYS = "title,tags,show,uploader,inCirculation,brandingProjectName,license,langPointers,harvestState";

async function queryBooks(where) {
    const results = [];
    for (let skip = 0; ; skip += 1000) {
        // Production answers a query address longer than about 1,100 characters with an empty 404,
        // so the query goes in the body of a POST that Parse treats as a GET. The order ends with
        // objectId because many records share a title, and pages taken with skip over an order
        // with ties can repeat or miss records.
        const page = await parse("POST", "/classes/books", { body: { _method: "GET", where, limit: 1000, skip, order: "title,objectId", keys: `${BOOK_KEYS},uploader.username,langPointers.isoCode`, include: "uploader,langPointers" } });
        results.push(...page.results);
        if (page.results.length < 1000) return results;
    }
}

// Reads the books in the order given, each once (a book named twice would be planned twice, and its
// second change would fail). A record id with no record comes back as { objectId, missing: true }.
async function readBooks(recordIds) {
    const ids = [...new Set(recordIds)];
    const byId = new Map((await queryBooks({ objectId: { $in: ids } })).map((b) => [b.objectId, b]));
    return ids.map((id) => byId.get(id) ?? { objectId: id, missing: true });
}

// What the site shows for one button, given its stored entries (ArtifactVisibilitySettings.decision).
function buttonState(s, name) {
    let shown, decidedBy;
    if (s.exists === false) { shown = false; decidedBy = "exists (there is no file)"; }
    else if (s.user !== undefined) { shown = s.user; decidedBy = `show.${name}.user`; }
    else if (s.librarian !== undefined) { shown = s.librarian; decidedBy = `show.${name}.librarian`; }
    else if (s.harvester !== undefined) { shown = s.harvester !== false; decidedBy = `show.${name}.harvester`; }
    else { shown = true; decidedBy = "no entry (shown by default)"; }
    return { shown, decidedBy, stored: s };
}

function fieldValue(book, field) {
    switch (field) {
        case "title": return book.title;
        case "tags": return book.tags ?? [];
        case "uploader": return book.uploader?.username ?? null;
        case "languages": return (book.langPointers ?? []).map((l) => l.isoCode);
        case "branding": return book.brandingProjectName ?? null;
        case "license": return book.license ?? null;
        case "in-circulation": return book.inCirculation !== false;
    }
    const [, name, entry] = field.split(".");
    return entry ? (book.show?.[name]?.[entry] ?? null) : buttonState(book.show?.[name] ?? {}, name);
}

function bookChoice() {
    const ids = many("--record-id");
    const list = one("--list");
    if (list && ids.length) throw new UsageError("Give the books as --list or as --record-id, not both.");
    if (!list && !ids.length) throw new UsageError("Give the books as --list <book list file> or as one or more --record-id <id>.");
    if (ids.length) return { recordIds: ids, from: { recordIds: ids } };
    const file = readBlorgFile(list, "book list", "Make one with: blorg find ... --save-list <file>");
    return { recordIds: file.books.map((b) => b.recordId), from: { list: path.resolve(list) } };
}

// Reads a file that blorg wrote (a book list or a change record) and checks that it is that kind
// of file and was made on the library this command is for.
function readBlorgFile(file, kind, whereToGetOne) {
    let content;
    try { content = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new StopError(`Cannot read the ${kind} file ${file}: ${e.message}`, whereToGetOne); }
    if (content.blorg !== kind) throw new StopError(`${file} is not a ${kind} file.`, whereToGetOne);
    if (content.library !== which) throw new StopError(`${file} was made on ${content.library}, but this command is for ${which}.`, `Use --library ${content.library}, or make one on ${which}.`);
    return content;
}

function refuseExisting(file) {
    if (fs.existsSync(file) && !has("--overwrite")) throw new StopError(`${file} already exists.`, "Choose another file name, or add --overwrite.");
}

function writeNewFile(file, content) {
    refuseExisting(file);
    writeJsonWhole(file, content);
}

// Writes JSON by replacing the file in one step, so that a reader, or a run that stops partway,
// never finds it half written.
function writeJsonWhole(file, content, indent = 2) {
    // A temporary name of blorg's own, so that no file the person keeps beside it is overwritten.
    const temp = `${file}.${crypto.randomUUID()}.blorg-tmp`;
    fs.writeFileSync(temp, JSON.stringify(content, null, indent) + "\n");
    fs.renameSync(temp, file);
}

const willChange = (plans) => plans.filter((p) => p.status === "will-change");

// Stops a local server once the response in hand has been sent, closing the browser's kept-alive
// connections too, so that blorg can exit.
function closeAfter(res, server) {
    res.on("finish", () => server.closeAllConnections());
    server.close();
}

function title(book) { return (book.title ?? "").replace(/\s+/g, " ").trim(); }

// ---------- changes ----------

// Works out, for one book, what set-field would store in `field` (show.<button>.<user|librarian>)
// and whether people would then see the button. `value` is "true", "false" or "remove".
function planChange(book, field, value, me) {
    if (book.missing) return { recordId: book.objectId, status: "cannot-change", reason: "No record with this id on this library." };
    const [, name, entry] = field.split(".");
    const isUploader = book.uploader?.objectId === me.userId;
    const stored = { ...(book.show?.[name] ?? {}) };
    const now = buttonState(stored, name);
    const base = { recordId: book.objectId, title: title(book), field, buttonShownNow: now.shown, decidedByNow: now.decidedBy };
    if (entry === "librarian" && !me.moderator) return { ...base, status: "cannot-change", reason: `${field} can be changed only by a moderator, and this account is not one.` };
    if (entry === "user" && !isUploader && !me.moderator) return { ...base, status: "cannot-change", reason: `${field} can be changed only by the book's uploader or a moderator.` };
    if (entry === "user" && !isUploader) base.uploader = book.uploader?.username ?? null;
    const before = stored[entry] ?? null;
    const after = value === "remove" ? null : value === "true";
    if (after === null) delete stored[entry]; else stored[entry] = after;
    const then = buttonState(stored, name);
    const plan = {
        ...base,
        status: before === after ? "already-as-asked" : "will-change",
        before, after,
        buttonShownAfter: then.shown,
        decidedByAfter: then.decidedBy,
    };
    if (after !== null && then.shown !== after) plan.warning = `The button will still be ${then.shown ? "shown" : "hidden"}, because ${then.decidedBy} decides.`;
    return plan;
}

function counts(plans) {
    const c = { willChange: 0, alreadyAsAsked: 0, cannotChange: 0, stillNotAsAskedAfterChange: 0 };
    for (const p of plans) {
        if (p.status === "will-change") c.willChange++;
        else if (p.status === "already-as-asked") c.alreadyAsAsked++;
        else c.cannotChange++;
        if (p.warning) c.stillNotAsAskedAfterChange++;
    }
    return c;
}

const APPROVAL_TIMEOUT_MS = 30 * 60 * 1000;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

function approvalPage(c, description, plans, accountEmail, token) {
    const rows = plans.filter((p) => p.status === "will-change").map((p) => `
      <tr${p.warning ? ' class="warn"' : ""}>
        <td><a href="${esc(lib.site)}/book/${esc(p.recordId)}" target="_blank">${esc(p.title)}</a><div class="id">${esc(p.recordId)}</div></td>
        <td>${esc(p.uploader ?? "this account")}</td>
        <td><code>${esc(p.field)}</code><div><code>${esc(JSON.stringify(p.before))}</code> &rarr; <code>${esc(JSON.stringify(p.after))}</code></div></td>
        <td>${p.buttonShownNow ? "shown" : "hidden"} &rarr; <b>${p.buttonShownAfter ? "shown" : "hidden"}</b>${p.warning ? `<div class="warning">${esc(p.warning)}</div>` : ""}</td>
      </tr>`).join("");
    const skipped = plans.filter((p) => p.status !== "will-change").map((p) => `<li>${esc(p.title ?? p.recordId)}: ${esc(p.status === "already-as-asked" ? "already as asked" : p.reason)}</li>`).join("");
    const prod = which === "production";
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Approve ${c.willChange} change(s) on ${esc(which)} Bloom Library</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; color: #1c1c1c; background: #f6f6f4; }
  :root { --accent: ${prod ? "#b3261e" : "#2f5d8a"}; }
  header { padding: 18px 28px; color: #fff; background: var(--accent); }
  header h1 { margin: 0; font-size: 21px; } header p { margin: 4px 0 0; opacity: .92; }
  main { padding: 20px 28px 120px; max-width: 1100px; }
  .what { background: #fff; border: 1px solid #ddd; border-radius: 8px; padding: 12px 16px; }
  table { border-collapse: collapse; width: 100%; margin-top: 16px; background: #fff; border: 1px solid #ddd; }
  th, td { text-align: left; vertical-align: top; padding: 9px 12px; border-bottom: 1px solid #e6e6e6; }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #666; }
  .id { color: #777; font-size: 12px; } code { font-size: 13px; }
  tr.warn { background: #fff6e0; } .warning { color: #8a5300; font-weight: 600; margin-top: 4px; }
  footer { position: fixed; left: 0; right: 0; bottom: 0; background: #fff; border-top: 1px solid #ccc; padding: 14px 28px; display: flex; gap: 12px; align-items: center; }
  button { font: inherit; font-weight: 600; padding: 10px 22px; border-radius: 6px; border: 1px solid #888; background: #fff; cursor: pointer; transition: transform .05s, filter .1s; }
  button:active { transform: translateY(1px); filter: brightness(.9); }
  button:disabled { opacity: .45; cursor: progress; }
  #approve { background: var(--accent); color: #fff; border-color: transparent; }
  #status { margin-left: 8px; font-weight: 600; }
  .done td:last-child { font-weight: 600; } .failed { color: #b3261e; }
</style></head><body>
<header><h1>Approve ${c.willChange} change(s) on ${prod ? "PRODUCTION" : "dev"} Bloom Library</h1>
<p>${esc(lib.site)} &middot; as ${esc(accountEmail)} &middot; nothing has changed yet</p></header>
<main>
  <div class="what">${esc(description)}</div>
  ${c.stillNotAsAskedAfterChange ? `<p class="warning">On ${c.stillNotAsAskedAfterChange} book(s), what people see will still differ from what was asked. Those rows are highlighted.</p>` : ""}
  <table id="changes"><thead><tr><th>Book</th><th>Uploaded by</th><th>Stored value</th><th>Button on the book page</th></tr></thead><tbody>${rows}</tbody></table>
  ${skipped ? `<p>Left alone:</p><ul>${skipped}</ul>` : ""}
</main>
<footer>
  <button id="approve">Approve: change ${c.willChange} book(s)</button>
  <button id="cancel">Cancel</button>
  <span id="status"></span>
</footer>
<script>
  const approve = document.getElementById("approve"), cancel = document.getElementById("cancel"), status = document.getElementById("status");
  async function answer(choice) {
    approve.disabled = cancel.disabled = true;
    status.textContent = choice === "approve" ? "Changing the books…" : "Cancelling…";
    try {
      const r = await fetch("/${token}/" + choice, { method: "POST" });
      const j = await r.json();
      status.textContent = j.summary;
      status.className = j.failed ? "failed" : "";
      if (j.books) {
        const tbody = document.querySelector("#changes tbody");
        tbody.innerHTML = "";
        for (const b of j.books) {
          const tr = document.createElement("tr");
          tr.className = "done";
          tr.innerHTML = "<td></td><td></td><td></td><td></td>";
          tr.children[0].textContent = b.title;
          tr.children[2].textContent = b.field + ": " + JSON.stringify(b.before) + " → " + JSON.stringify(b.after);
          tr.children[3].textContent = b.status === "changed" ? "changed" : "FAILED: " + b.error;
          if (b.status !== "changed") tr.children[3].className = "failed";
          tbody.appendChild(tr);
        }
      }
    } catch (e) {
      status.textContent = "Lost contact with blorg; check the agent's report before trying again.";
      status.className = "failed";
    }
  }
  approve.onclick = () => answer("approve");
  cancel.onclick = () => answer("cancel");
</script></body></html>`;
}

// Shows every change in a local web page and waits for the person to press Approve or Cancel.
// On Approve, runs `apply` and shows its outcome on the page. Resolves with apply's result;
// throws a StopError on Cancel or when no answer comes.
async function approveInBrowser(c, description, plans, accountEmail, apply) {
    const token = crypto.randomBytes(18).toString("hex");
    return new Promise((resolve, reject) => {
        let answered = false;
        const server = http.createServer(async (req, res) => {
            if (req.method === "GET" && req.url === `/${token}`) {
                res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(approvalPage(c, description, plans, accountEmail, token));
                return;
            }
            const choice = req.method === "POST" && !answered && { [`/${token}/approve`]: "approve", [`/${token}/cancel`]: "cancel" }[req.url];
            if (!choice) { res.writeHead(404).end(); return; }
            answered = true;
            clearTimeout(timer);
            process.stderr.write(choice === "approve"
                ? `APPROVED in the browser at ${new Date().toLocaleTimeString()}; changing ${c.willChange} book(s) on ${which} now.\n`
                : `CANCELLED in the browser at ${new Date().toLocaleTimeString()}; nothing will change.\n`);
            const reply = (body) => { res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body)); closeAfter(res, server); };
            if (choice === "cancel") {
                reply({ summary: "Cancelled. Nothing was changed. You can close this page." });
                reject(new StopError("The person pressed Cancel on the approval page. Nothing was changed.", "Ask the person in chat what they want changed instead."));
                return;
            }
            try {
                const result = await apply();
                reply({ summary: `${result.summary} You can close this page.`, failed: result.failed, books: result.record.books });
                resolve(result);
            } catch (e) {
                reply({ summary: `Stopped: ${e.message}`, failed: 1 });
                reject(e);
            }
        });
        const timer = setTimeout(() => { server.close(); server.closeAllConnections(); reject(new StopError("Nobody answered the approval page within 30 minutes. Nothing was changed.", "Ask the person in chat whether they still want the change, then run the --write again.")); }, APPROVAL_TIMEOUT_MS).unref();
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const url = `http://127.0.0.1:${server.address().port}/${token}`;
            process.stderr.write(`Waiting for approval in the browser: ${url}\n`);
            openBrowser(url);
        });
    });
}

// Changes each planned book. The change record in `recordFile` lists each book as "writing" before
// its change is sent, and is saved by replacing the file whole, so that if the run stops at any
// point the record is readable and names every book that may have changed; undo checks each one.
async function applyPlans(plans, me, recordFile, recordBase) {
    const record = { blorg: "change record", library: which, account: me.email, madeAt: new Date().toISOString(), ...recordBase, complete: false, books: [] };
    // Saved compactly while the write runs (the file is rewritten once per book), readably at the end.
    const save = () => writeJsonWhole(recordFile, record, record.complete ? 2 : 0);
    // The record is first saved before any book changes, so that a path that cannot be written
    // stops the command while nothing has changed. The path is checked again because another run
    // may have saved a record there while this one waited for approval.
    refuseExisting(recordFile);
    try { save(); }
    catch (e) { throw new StopError(`Cannot write the change record ${recordFile}: ${e.message}. Nothing was changed.`, "Give --save-change-record a path in a folder that exists and can be written."); }
    let failed = 0;
    const todo = willChange(plans);
    for (const [i, p] of todo.entries()) {
        if (i > 0 && i % 50 === 0) process.stderr.write(`PROGRESS: ${i} of ${todo.length} book(s) done, ${failed} failed.\n`);
        // Each save also records the outcome of the book before, so one save per book is enough.
        const line = { recordId: p.recordId, title: p.title, field: p.field, before: p.before, after: p.after, status: "writing" };
        record.books.push(line);
        save();
        try {
            // Read the book again just before changing it, and send the whole show object as the
            // site does. So a button change that someone else saves on this book between this read
            // and the PUT is lost; the gap is one round trip, and the site's own control has the
            // same gap. Parse's dot-notation update of one entry is not used: on dev it replaced
            // the whole show.<button> object with the value. Parse has no "write only if unchanged".
            const [, name, entry] = p.field.split(".");
            const fresh = await parse("GET", `/classes/books/${p.recordId}?keys=show`);
            const show = fresh.show ?? {};
            show[name] = { ...show[name] };
            const current = show[name][entry] ?? null;
            if (current !== p.before) throw new Error(`${p.field} changed since the dry run (now ${JSON.stringify(current)}).`);
            if (p.after === null) delete show[name][entry]; else show[name][entry] = p.after;
            await parse("PUT", `/classes/books/${p.recordId}`, { body: { show, updateSource: "libraryUserControl" } });
            line.status = "changed";
        } catch (e) {
            failed++;
            line.status = "failed";
            line.error = e.message;
        }
    }
    record.complete = true;
    save();
    process.stderr.write(`PROGRESS: all ${todo.length} book(s) done, ${failed} failed.\n`);
    return { record, failed };
}

// Names the exact set of changes a plan would make: which books, which entry, from what to what.
// A write must repeat the dry run's plan id, so it cannot change other books than the dry run showed.
function planId(plans) {
    const changes = willChange(plans).map((p) => [p.recordId, p.field, p.before, p.after]).sort();
    return crypto.createHash("sha256").update(JSON.stringify(changes)).digest("hex").slice(0, 12);
}

async function changeCommand(makePlans, describe, recordBase) {
    const dry = has("--dry-run"), write = has("--write");
    if (dry === write) throw new UsageError("Give exactly one of --dry-run or --write. Run --dry-run first.");
    if (write && (!one("--expect-plan") || !one("--save-change-record")))
        throw new UsageError("--write needs --expect-plan <the planId from the dry run> and --save-change-record <file>.");
    const session = needSession();
    const me = await account(session);
    const plans = await makePlans(me);
    const c = counts(plans);
    const id = planId(plans);
    const result = { library: which, account: me.email, accountIsModerator: me.moderator, dryRun: dry, change: describe, planId: id, counts: c };
    if (dry) {
        out({ ...result, summary: `Dry run on ${which}: ${c.willChange} book(s) would change, ${c.alreadyAsAsked} already as asked, ${c.cannotChange} cannot be changed${c.stillNotAsAskedAfterChange ? `, and on ${c.stillNotAsAskedAfterChange} the result people see would still differ from what was asked (see "warning")` : ""}. Nothing was changed. To make these changes, run the same command with --write --expect-plan ${id} --save-change-record <file>.`, books: plans });
        return;
    }
    if (one("--expect-plan") !== id) throw new StopError(`The changes this write would make are not the ones the dry run showed (plan ${id} now, ${one("--expect-plan")} expected; ${c.willChange} book(s) would change now). Nothing was changed.`, "Run the dry run again, look at what moved, and use its planId.");
    const recordFile = one("--save-change-record");
    // Checked here too, so that a person is not asked to approve a write that would then stop.
    refuseExisting(recordFile);
    const apply = async () => {
        const { record, failed } = await applyPlans(plans, me, recordFile, recordBase);
        return { record, failed, summary: `On ${which}: changed ${c.willChange - failed} book(s), failed on ${failed}.` };
    };
    const needsApproval = which === "production" || has("--require-approval");
    if (needsApproval) process.stderr.write(`This write waits until a person presses Approve or Cancel on a page that blorg opens in the browser.\n`);
    const { record, failed, summary } = needsApproval ? await approveInBrowser(c, describe, plans, me.email, apply) : await apply();
    out({ ...result, approvedInBrowser: needsApproval, summary: `${summary} The change record is ${path.resolve(recordFile)}.`, changeRecord: path.resolve(recordFile), books: record.books });
    // Exit code 3 means some books changed and others failed; when every one failed, nothing changed.
    if (failed) process.exitCode = failed === c.willChange ? 1 : 3;
}

// ---------- commands ----------

const signedIn = (me) => ({ library: which, account: me.email, accountIsModerator: me.moderator, summary: `Signed in to ${which} as ${me.email}${me.moderator ? ", a moderator" : ""}.` });

async function main() {
    if (!command || command === "help" || argv.includes("--help")) { console.log(HELP); return; }
    readOptions();
    if (command === "fields") { out({ fields: FIELDS }); return; }
    needLibrary();
    switch (command) {
        case "login": {
            const received = await receiveSession();
            const me = await account(received);
            fs.mkdirSync(path.dirname(sessionFile()), { recursive: true });
            fs.writeFileSync(sessionFile(), JSON.stringify(received, null, 2), { mode: 0o600 });
            out(signedIn(me));
            return;
        }
        case "whoami":
            out(signedIn(await account(needSession())));
            return;
        case "logout":
            fs.rmSync(sessionFile(), { force: true });
            out({ library: which, summary: `Signed out of ${which}.` });
            return;
        case "find": {
            const circ = one("--in-circulation");
            if (!["yes", "no", "any"].includes(circ)) throw new UsageError("--in-circulation yes, no or any is required.");
            const and = [];
            for (const t of many("--tag")) and.push({ tags: t });
            for (const code of many("--language-code")) and.push({ langPointers: { $inQuery: { where: { isoCode: code }, className: "language" } } });
            const email = one("--uploader-email");
            if (email) and.push({ uploader: { $inQuery: { where: { username: email }, className: "_User" } } });
            const branding = one("--branding");
            if (branding) and.push({ brandingProjectName: branding });
            const text = one("--title-contains");
            const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); // a regular expression that matches s exactly
            if (text) and.push({ title: { $regex: literal(text), $options: "i" } });
            const ids = many("--record-id");
            if (ids.length) and.push({ objectId: { $in: ids } });
            const prefix = one("--tag-starts-with");
            if (prefix) and.push({ tags: { $regex: "^" + literal(prefix) } });
            if (!and.length) throw new UsageError("find needs at least one filter. See blorg help.");
            if (circ === "yes") and.push({ inCirculation: { $in: [true, null] } });
            if (circ === "no") and.push({ inCirculation: false });
            // Each --exclude-languages-exactly value is a comma-separated set of codes, e.g. "en" or "en,pt".
            const excludeSets = many("--exclude-languages-exactly").map((v) => v.split(",").map((s) => s.trim()).filter(Boolean).sort().join(","));
            const matched = await queryBooks(and.length === 1 ? and[0] : { $and: and });
            const languageSet = (b) => [...new Set((b.langPointers ?? []).map((l) => l.isoCode))].sort().join(",");
            const books = matched.filter((b) => !excludeSets.includes(languageSet(b)));
            const filters = { tag: many("--tag"), tagStartsWith: prefix ?? null, languageCode: many("--language-code"), excludeLanguagesExactly: excludeSets, uploaderEmail: email ?? null, branding: branding ?? null, titleContains: text ?? null, recordId: ids, inCirculation: circ };
            const session = readSession();
            const listed = books.map((b) => ({ recordId: b.objectId, title: title(b), uploader: b.uploader?.username ?? null, languages: languageSet(b), tags: (b.tags ?? []).filter((t) => !prefix || t.startsWith(prefix)), inCirculation: b.inCirculation !== false }));
            const saveTo = one("--save-list");
            if (saveTo) writeNewFile(saveTo, { blorg: "book list", library: which, madeBy: session?.email ?? null, madeAt: new Date().toISOString(), filters, count: listed.length, books: listed });
            out({ library: which, filters, count: listed.length, summary: `Found ${listed.length} record(s) on ${which}${saveTo ? `; saved the list in ${path.resolve(saveTo)}` : "; no list saved (use --save-list <file>)"}.`, savedList: saveTo ? path.resolve(saveTo) : null, books: listed });
            return;
        }
        case "show": {
            const { recordIds } = bookChoice();
            const asked = one("--fields");
            const fields = !asked ? DEFAULT_SHOW_FIELDS : asked === "all" ? Object.keys(FIELDS) : asked.split(",");
            const unknown = fields.filter((f) => !Object.hasOwn(FIELDS, f));
            if (unknown.length) throw new UsageError(`Unknown field(s): ${unknown.join(", ")}. Run: blorg fields`);
            const books = await readBooks(recordIds);
            out({ library: which, count: books.length, summary: `Read ${books.length} record(s) from ${which} just now.`, books: books.map((b) => b.missing ? { recordId: b.objectId, missing: true } : { recordId: b.objectId, ...Object.fromEntries(fields.map((f) => [f, fieldValue(b, f)])) }) });
            return;
        }
        case "set-field": {
            const field = one("--field"), value = one("--value");
            if (!field || !Object.hasOwn(FIELDS, field)) throw new UsageError(`--field must be a field name from \`blorg fields\`${field ? `; "${field}" is not one` : ""}.`);
            if (!FIELDS[field].changeable) throw new UsageError(`${field} cannot be changed by set-field. The fields it can change: ${Object.keys(FIELDS).filter((f) => FIELDS[f].changeable).join(", ")}.`);
            if (!Object.hasOwn(FIELDS[field].values, value ?? "")) throw new UsageError(`--value for ${field} must be one of: ${Object.keys(FIELDS[field].values).join(", ")}.`);
            const { recordIds, from } = bookChoice();
            await changeCommand(async (me) => (await readBooks(recordIds)).map((b) => planChange(b, field, value, me)),
                `Set ${field} to ${value}. ${FIELDS[field].description}`, { command: "set-field", field, value, books_from: from });
            return;
        }
        case "undo": {
            const file = one("--change-record");
            if (!file) throw new UsageError("--change-record <file> is required.");
            const rec = readBlorgFile(file, "change record", "Give the change record file that a --write saved.");
            // Every book that may have changed, including one still marked "writing" by a run that stopped.
            const changed = rec.books.filter((b) => b.status !== "failed");
            await changeCommand(async (me) => {
                const books = await readBooks(changed.map((b) => b.recordId));
                return books.map((book, i) => {
                    const r = changed[i];
                    const field = r.field;
                    if (book.missing) return { recordId: r.recordId, status: "cannot-change", reason: "No record with this id on this library." };
                    const [, name, entry] = field.split(".");
                    const now = book.show?.[name]?.[entry] ?? null;
                    if (now !== r.after) return { recordId: r.recordId, title: r.title, field, status: "cannot-change", reason: `Someone changed ${field} after the recorded change (now ${JSON.stringify(now)}), so undo leaves it alone.` };
                    return planChange(book, field, r.before === null ? "remove" : String(r.before), me);
                });
            }, `Undo the changes in ${path.resolve(file)}`, { command: "undo", undoes: path.resolve(file) });
            return;
        }
    }
}

try {
    await main();
} catch (e) {
    if (e instanceof UsageError) fail(2, e.message, "Run: blorg help");
    else if (e instanceof StopError) fail(1, e.message, e.whatToDo);
    else fail(1, e.message, "This is a fault in blorg; report it.");
}
