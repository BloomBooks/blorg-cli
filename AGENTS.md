# blorg-cli

A command line for Bloom Library, written for AI agents. `DESIGN.md` explains its rules; `blorg help`
is the reference for the commands it has today.

## Issue tracker

This repo uses no issue tracker. Its branches carry no ticket id, and preflight skips the card
steps (the PR link and the test-ideas comment).

## Tests

`npm test` runs `test/*.test.mjs`. Each test starts the real CLI as a separate process against
`test/fake-parse.mjs`, a stand-in for Bloom Library's Parse server, with its own home folder.
Two environment variables exist only for the tests: `BLORG_TEST_PARSE_URL` points the dev library
at the fake server, and `BLORG_TEST_NO_BROWSER` stops blorg from opening a browser. A test never
reaches dev.bloomlibrary.org or bloomlibrary.org.
