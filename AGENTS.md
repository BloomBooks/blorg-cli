# blorg-cli

A command line for Bloom Library, written for AI agents. `DESIGN.md` explains its rules; `blorg help`
is the reference for the commands it has today.

## Issue tracker

This repo uses no issue tracker. Its branches carry no ticket id, and preflight skips the card
steps (the PR link and the test-ideas comment).

## Tests

`npm test` runs `test/*.test.mjs`. Each test starts the real CLI as a separate process against
`test/fake-parse.mjs`, a stand-in for Bloom Library's Parse server, with its own home folder.
The environment variable `BLORG_TEST_PARSE_URL` exists only for the tests: it points the dev
library at the fake server. Tests pass `--no-open`, so no browser opens. A test never reaches
dev.bloomlibrary.org or bloomlibrary.org.
