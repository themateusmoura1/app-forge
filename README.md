# AppForge

AppForge is the workflow my agents use to build phone apps. One agent builds, a different agent reviews, and nothing counts as done until the reviewer passes it.

I built it because a single agent grading its own work kept telling me things were finished when they weren't. Splitting the builder from the reviewer fixed most of that.

It runs as a skill inside OpenClaw, my self-hosted agent setup.

## How a request flows

Every request is routed one of two ways.

FAST is for small, reversible fixes in one flow of an existing app. The planner makes the smallest patch, runs the narrowest check and closes the run. No extra agents.

LOOP is for a new app, a redesign, anything touching security, payments or user data, or when I ask for an independent review. It runs like this:

1. Aiko, the planner, writes a contract with acceptance criteria and starts the run.
2. Takumi, the builder, works in an isolated lane. It can't grade its own work or read the reviewer's sessions.
3. Satoru, the reviewer, gets the contract and the finished build and nothing about how it was made. It checks the rendered screens against design gates, then tests on an emulator, and writes a verdict.
4. A RED verdict goes back to Takumi as a review packet. A GREEN closes the run, or I test it on my own phone if I asked for that.

The state tool won't accept a verdict that only claims to come from the reviewer. It checks the actual reviewer session and the SHA-256 of what was reviewed. It also tracks token budgets, so a run stops at a ceiling instead of looping forever.

## What's here

`SKILL.md` is the procedure the planner follows. `references/` holds the flow, the design gates, the review packet format and the device testing rules. `scripts/` holds the state tool (`appforge.mjs`), the preview, emulator and provenance checks, and their tests.

## Run the tests

```bash
node --test scripts/*.test.mjs
```

The scripts expect Linux. Two tests shell out to a fake OpenClaw binary and fail on Windows.

## Settings

Paths and targets come from environment variables: `APPFORGE_LOGICAL_ROOT`, `APPFORGE_VOLUME_ROOT`, `APPFORGE_TOPIC_ID`, `APPFORGE_UPDATE_TARGET` and `OPENCLAW_BIN`. See `references/forge-config.md`.

Apps built with it include [Natsu Cards](https://github.com/themateusmoura1/natsu-cards) and [Yohaku](https://github.com/themateusmoura1/yohaku).
