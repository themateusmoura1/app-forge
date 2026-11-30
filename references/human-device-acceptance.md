# Existing-app physical-device acceptance

Use this path only when Mateus explicitly requests physical-phone acceptance.
The default existing-app LOOP uses independent reviewer-owned black-box review.
The goal here is a reliable phone handoff, not a second automated device-review system. This branch replaces reviewer-owned device testing, not the independent rendered-UI gate.

## Required handoff

1. Run the focused type, unit, integration, and identity checks that cover the
   changed behaviour and directly connected state. Before physical-device work
   or `human-test-handoff`, require the exact candidate's independent rendered-UI
   GREEN under [design-gates.md](design-gates.md). Do not create a device charter
   or launch automated device testing for this branch.
2. Start a fresh Expo Go tunnel from the exact candidate revision. Run
   `scripts/verify-expo-preview.mjs` immediately before handoff so the manifest
   and Android launch bundle return HTTP 200 and a fresh report is written
   under `appforge/reviews/`. Never reuse a URL merely because it remains in
   `progress.json`.
3. Create three to five numbered checks in plain language. Each check must name
   an action and its expected visible result. Cover:
   - the main changed journey;
   - its most important failure, denial, empty, or recovery state;
   - persistence after closing and reopening when data or lifecycle changed;
   - changed copy, layout, or navigation when relevant;
   - a physical capability such as microphone or camera when relevant.
4. Call `node "$STATE_TOOL" human-test-handoff` through the public entry point defined in `../SKILL.md`, with the verified preview, exact Git SHA,
   `--preview-verification-file`, automated evidence, and JSON checklist. This moves the run to
   `awaiting_user_test` and stops further agents, emulator jobs, and retries.

## Delivery routing

Send the full live URL and numbered checklist to the originating user conversation, even when the candidate is `UNREVIEWED` or the automated path ended at a runner, reviewer, provider, or infrastructure limit. The dedicated LOOP topic receives stage updates only; it may say that the handoff is ready, but it must not be the sole location of the test URL.

The worker returns the verified URL, candidate revision, evidence label, expiry, and checklist to the foreground planner. The planner delivers that packet through the originating conversation and remains responsible for receiving `passed` or the failed checklist number.

## Origin-chat wording

Say exactly what is true:

- the automated checks passed;
- the VPS emulator was intentionally skipped for this existing-app update;
- the rendered-UI gate passed, but the candidate remains `UNREVIEWED` for device
  behaviour until Mateus tests it on his phone;
- no agent or emulator is running while AppForge waits;
- Mateus can reply `passed` or name the failed checklist number.

Do not call this state blocked, do not ask for a "missing decision," and do not
say a stale tunnel is live. Expo tunnel addresses are temporary. If the user
cannot connect, verify the endpoint, create a fresh address, and resend the
complete checklist.

## After the reply

- `passed`: record the configured success as met, close the run, and stop.
- Failed numbered check: preserve the exact report and any screenshot, start a
  fresh scoped correction, and regenerate the relevant checklist. Do not add an
  emulator or Satoru device-review lane unless Mateus requests independent
  device review; refresh the required rendered-UI gate for a changed candidate.
- New unrelated request: obtain explicit approval to archive the waiting run,
  then create a new route; never overwrite the pending acceptance state.
