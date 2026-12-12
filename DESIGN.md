# blorg command line: design

The readers of this command line are AI agents. Every choice below prefers an output that cannot be
misread over a short command. An agent does not mind typing a long option name; it does mind an
option whose meaning it has to guess.

## Rules that every command follows

1. **No defaults that decide where or whether a change happens.** Every command takes
   `--library dev` or `--library production`, with no default. Every command that changes books takes
   exactly one of `--dry-run` or `--write`; with neither, it stops with an error that says to choose.
2. **Every input is a named option.** There are no positional arguments after the command name, and
   no option accepts two kinds of value (a file or an id). Option names are whole words.
3. **Output is JSON on stdout.** Each result carries `library`, `account` (the signed-in email),
   `dryRun` where it applies, and a `summary` sentence in plain English. Errors go to stderr as JSON
   with `error` (what went wrong) and `whatToDo` (the next step).
4. **Exit codes mean one thing each:**
   - 0: the command did everything it was asked.
   - 1: the command stopped before changing any book.
   - 2: the command line was wrong (unknown option, missing `--library`, both `--dry-run` and `--write`).
   - 3: the command changed some books and failed on others. The change record lists which.
5. **No hidden state except the sign-in.** Lists of books and records of changes are files named on
   the command line. A command never overwrites an existing file unless given `--overwrite`.
6. **`blorg help`** (also `blorg help <command>` and `--help` anywhere) prints the full reference, with examples, and starts with
   the warning that the commands change without notice and that an agent reads `help` each time.

## Words the commands use

- **record id**: the id in a book's Bloom Library address, `bloomlibrary.org/book/<record id>`. Bloom
  Library keeps one record per upload.
- **book instance id**: the id that Bloom gives a book, kept in its `meta.json`. Two records can share
  one (a translation made by copying a book folder keeps the original's id), so a command never uses
  it to choose a record.
- **book list file**: a JSON file that `find` writes. It names its library and holds record ids.

## Commands

### Signing in

```
blorg login  --library dev
blorg whoami --library dev
blorg logout --library dev
```

`whoami` prints the account and whether it is a moderator on that library.

### Finding books: `find`

```
blorg find --library production --tag bookshelf:LZB-OtherLang-Shona --save-list shona.json
```

Filters, all exact, combined with AND; a filter given twice must match both values:

| Option | Matches records whose |
|---|---|
| `--tag <tag>` | tags include this tag, exactly |
| `--uploader-email <email>` | uploader has this email |
| `--language-code <code>` | languages include this code (e.g. `seh`) |
| `--branding <name>` | branding project is this name (e.g. `Little-Zebra`) |
| `--title-contains <text>` | title contains this text, ignoring case |
| `--record-id <id>` | record id is this one (repeatable: each adds one record) |
| `--tag-starts-with <text>` | tags include one that starts with this text (e.g. `bookshelf:LZB`) |
| `--in-circulation yes\|no\|any` | required: whether to include records that the site no longer shows |

`--exclude-languages-exactly <codes>` then leaves out the records whose languages are exactly that
comma-separated set (`en`, or `en,pt`); give it once per set.

`find` refuses to run with no filter. It prints the count and, for each record, its id, title, uploader, languages,
matching tags and whether the site shows it, and
`--save-list <file>` writes the book list file. The filters are deliberately not the site's search
box: that search also matches words loosely, and an agent needs to know exactly which records a
filter takes.

The book list file:

```json
{
  "blorg": "book list",
  "library": "production",
  "madeBy": "john@example.org",
  "madeAt": "2026-12-11T20:15:00Z",
  "filters": { "tag": ["bookshelf:LZB-OtherLang-Shona"], "inCirculation": "any" },
  "count": 1,
  "books": [{ "recordId": "ZRnFEm5mVD", "title": "Kucenjera kwa Sulo", "uploader": "intern@littlezebrabooks.com",
              "languages": "nyu", "tags": ["bookshelf:LZB-OtherLang-Shona"], "inCirculation": true }]
}
```

### Reading books: `show` and `fields`

```
blorg show --library production --list shona.json --fields title,tags,show.shellbook
blorg show --library production --record-id ZRnFEm5mVD --fields all
blorg fields
```

`show` reads each record from the server at the moment it runs. `fields` lists every field that
`show` can print, which of them a command can change, and the values each one takes.

### Changing books

Each command takes the books as `--list <book list file>` or as one or more `--record-id <id>`,
never both.

```
blorg set-field  --library production --list shona.json --field show.shellbook.user --value false --dry-run
```

`--dry-run` reads every book and prints, per book, the current value, the value it would set, and
whether it would change, then the counts: would change, already as asked, could not be changed
(with the reason, such as "this account is neither the uploader nor a moderator").

`--write` does the same, then changes each book: it reads the book again just before the change,
refuses a book whose entry changed since the dry run, and changes only the named entry. It also needs:

- `--expect-plan <planId>`: the plan id that the dry run printed. It names exactly which books
  would change, which entry, and from what to what. If the changes would differ now, the command
  stops before changing anything and says so.
- `--save-change-record <file>`: where to keep, per book, the value before and after. The command
  refuses to write without it.

`blorg undo --library … --change-record <file> (--dry-run | --write --expect-plan <planId> --save-change-record <file>)` puts back
the old values, skipping (and listing) any book whose value someone has changed since.

## A person approves every write to production

The agent runs the dry run, tells the person in chat what it found, and then runs the `--write`
itself; it never asks the person to run a command. For production (and for dev with
`--require-approval`), blorg serves a page on `127.0.0.1` at an address with a random secret in it,
opens it in the browser, and waits up to 30 minutes. The page lists every book that will change,
with the stored value before and after, whether the button will show afterward, the uploader, and
any warning. Nothing changes until the person presses Approve; Cancel ends the command with exit
code 1. After Approve the page shows each book's outcome.

So that the agent can tell the person at once, blorg prints lines to stderr that start with
`APPROVED` or `CANCELLED` when the person presses a button, and `PROGRESS` every 50 books and at the
end. The agent starts the write so that those lines reach it as they happen.

## Settings with more than one choice

Each button on the book page is stored as `show.<button>` (`shellbook`, `pdf`, `epub`,
`bloomReader`, `readOnline`), which keeps separate entries from the uploader (`user`), a moderator
(`librarian`) and the harvester (`harvester`). The site lets `user` win, then `librarian`, then
`harvester` (`ArtifactVisibilitySettings.decision` in BloomLibrary2).

`set-field` changes one stored entry, named in full: `--field show.shellbook.user`. It never picks
an entry for you. `show.<button>.user` may be changed by the uploader or by a moderator (for example,
at the uploader's request); `show.<button>.librarian` only by a moderator; `harvester` by neither.
Values are `true`, `false` and `remove`. The dry run reports, per book, whether the button will be
shown afterward and which entry decides it, and warns where the entry it stores will not decide.
`undo` restores the same entry the change wrote.
