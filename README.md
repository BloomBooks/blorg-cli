# blorg

An internal tool of the Bloom team for working with Bloom Library (bloomlibrary.org) from the
command line.

> **This is not a stable API.** Commands, options and output change without notice, and the tool
> may break. Do not write scripts against it. An AI agent that uses it runs `blorg help` each time
> to learn the commands it has today.

## Install

```
npm install -g @bloombooks/blorg
```

## Sign in

```
blorg login --library dev
```

This opens Bloom Library's sign-in page in your browser, the same one Bloom's Publish tab uses.
After you sign in, the page hands your session to `blorg`, which saves it in
`~/.blorg/<library>.json`. Commands then act as your account, with the permissions that account
has on Bloom Library. Every command names its library (`--library dev` or `--library production`);
there is no default.

## What it does

`blorg help` lists the commands. In short: `find` saves a list of books, `show` reads them, and
`set-field` changes one stored setting on every book in a list, such as `show.shellbook.user`
(the uploader's choice of whether the book page offers "Translate into your language!"). Every
change runs as a dry run first. A write to production waits until a person presses Approve on a
page that blorg opens in the browser, and saves a change record that `blorg undo` can reverse.
`DESIGN.md` explains the rules behind the commands.

## Tests

`npm test`. The tests run the CLI against a fake Parse server and never reach Bloom Library.

## Releases

Every merge to `master` runs the tests and publishes a new version to npm
(`.github/workflows/publish.yml`). Publishing uses npm trusted publishing, which has to be set up
for `@bloombooks/blorg` on npmjs.com before the first release can succeed.
