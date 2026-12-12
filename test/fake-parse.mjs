// A small stand-in for Bloom Library's Parse server: just the requests blorg makes, over books
// held in memory, with Parse's permission rule for books (the uploader or a moderator may change one).
import http from "node:http";

function matches(book, where, users) {
    return Object.entries(where).every(([key, cond]) => {
        if (key === "$and") return cond.every((w) => matches(book, w, users));
        const value = book[key];
        if (key === "uploader") {
            const username = cond.$inQuery.where.username;
            return users.some((u) => u.objectId === book.uploader?.objectId && u.username === username);
        }
        if (key === "langPointers") return (book.langPointers ?? []).some((l) => l.isoCode === cond.$inQuery.where.isoCode);
        if (cond && typeof cond === "object" && "$in" in cond) return cond.$in.includes(value ?? null);
        if (cond && typeof cond === "object" && "$regex" in cond) {
            const re = new RegExp(cond.$regex, cond.$options ?? "");
            return Array.isArray(value) ? value.some((v) => re.test(v)) : re.test(value ?? "");
        }
        return Array.isArray(value) ? value.includes(cond) : value === cond;
    });
}

/**
 * Starts the fake server. `users` is [{ objectId, username, email, token, moderator }], `books` is
 * Parse book records ({ objectId, title, tags, show, uploader: { objectId }, inCirculation, langPointers }).
 * `refusePutFor` lists record ids whose change the server refuses, as Parse does when a permission
 * changed after the dry run. Resolves with { url, books, puts, close }; `puts` lists every successful PUT.
 */
export async function startFakeParse({ users, books, refusePutFor = [] }) {
    const state = { books: structuredClone(books), puts: [] };
    const byToken = (req) => users.find((u) => u.token === req.headers["x-parse-session-token"]);
    const withUploader = (b) => ({ ...b, uploader: b.uploader && { ...b.uploader, username: users.find((u) => u.objectId === b.uploader.objectId)?.username } });
    const send = (res, status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const server = http.createServer((req, res) => {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
            const url = new URL(req.url, "http://x");
            const p = url.pathname.replace(/^\/parse/, "");
            const body = raw ? JSON.parse(raw) : undefined;
            if (req.headers["x-parse-session-token"] && !byToken(req)) return send(res, 400, { code: 209, error: "Invalid session token" });
            if (req.method === "GET" && p === "/users/me") {
                const u = byToken(req);
                return u ? send(res, 200, { objectId: u.objectId, email: u.email, username: u.username }) : send(res, 400, { code: 209, error: "Invalid session token" });
            }
            if (req.method === "GET" && p === "/roles") {
                const where = JSON.parse(url.searchParams.get("where"));
                const u = users.find((x) => x.objectId === where.users.objectId);
                return send(res, 200, { results: u?.moderator ? [{ name: "moderator" }] : [] });
            }
            if (p === "/classes/books" && (req.method === "GET" || body?._method === "GET")) {
                // Like production, refuse a query address longer than about 1,100 characters.
                if (req.method === "GET" && req.url.length > 1100) return send(res, 404);
                const q = req.method === "GET" ? Object.fromEntries(url.searchParams) : body;
                const where = typeof q.where === "string" ? JSON.parse(q.where) : q.where;
                // A book marked `private` can be read only with a session, as with a restrictive ACL.
                const readable = state.books.filter((b) => !b.private || byToken(req));
                // Like MongoDB, records that tie on the order come back in no fixed order.
                const keys = (q.order ?? "").split(",").filter(Boolean);
                const sorted = readable.filter((b) => matches(b, where, users))
                    .map((b) => ({ b, tie: Math.random() }))
                    .sort((x, y) => {
                        for (const k of keys) { const a = String(x.b[k] ?? ""), c = String(y.b[k] ?? ""); if (a !== c) return a < c ? -1 : 1; }
                        return x.tie - y.tie;
                    })
                    .map((x) => x.b);
                const skip = Number(q.skip ?? 0), limit = Number(q.limit ?? 100);
                return send(res, 200, { results: sorted.slice(skip, skip + limit).map(withUploader) });
            }
            const m = p.match(/^\/classes\/books\/(\w+)$/);
            if (m) {
                const book = state.books.find((b) => b.objectId === m[1]);
                if (!book) return send(res, 404, { code: 101, error: "Object not found." });
                if (req.method === "GET") return send(res, 200, withUploader(book));
                if (req.method === "PUT") {
                    const u = byToken(req);
                    if (!u || (u.objectId !== book.uploader?.objectId && !u.moderator) || refusePutFor.includes(book.objectId)) return send(res, 400, { code: 101, error: "Object not found." });
                    book.show = body.show;
                    state.puts.push({ objectId: book.objectId, by: u.username, body });
                    return send(res, 200, { updatedAt: new Date().toISOString() });
                }
            }
            send(res, 404, { error: `fake-parse has no ${req.method} ${p}` });
        });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    return {
        url: `http://127.0.0.1:${server.address().port}/parse`,
        get books() { return state.books; },
        puts: state.puts,
        close: () => new Promise((r) => server.close(r)),
    };
}
