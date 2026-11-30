# Reviewer-owned device testing

Read this before every `reviewer-owned-black-box` run, including an existing-app LOOP selected for independent review. Do not use it for `user-device-acceptance`; that explicit branch uses `human-device-acceptance.md` and leaves physical-device testing to Mateus.

## Independence boundary

Satoru owns the review charter and verdict. A deterministic, non-model runner
owns device execution. Give Satoru the frozen contract, candidate revision,
runnable target, generic device vocabulary, and later the raw evidence. Do not
give Takumi's session, rationale, claimed root cause, or a builder-written
verdict. Builder tests may supplement the black-box pass but do not replace it.

Write the charter before opening candidate source. Use synthetic fixtures and
record its SHA-256 in the runner report and final packet. End Satoru's
charter-only turn before emulator execution. Keep the same charter and model
for all attempts in a run.

Satoru must not create, patch, commit, or debug app test drivers, GitHub Actions
workflows, emulator scripts, or CI fixtures. A missing maintained driver is an
environment blocker to fix outside the review session. Never leave Satoru
running while CI is queued, booting, executing, retrying, or downloading.

Before the charter turn, run typecheck, focused tests, export/bundle,
fixture-gate checks, and the maintained-runner compatibility preflight. The
baseline runner must already launch the current navigation shell and exercise
its stable sanity vocabulary. Feature candidates may add declarative synthetic
fixture data, accessibility selectors, and a frozen charter, but not rewrite CI
or the generic driver. If the runner targets an obsolete shell or needs new CI
or driver logic, classify `runner-infrastructure`, launch no Satoru charter or
evidence-analysis turn, and repair the reusable runner separately. Complete any
required rendered-design review before the verified runner-cap handoff; do not
end on a bare terminal blocker while that handoff can be delivered.
Before any local system-image download, run `scripts/check-emulator-host.mjs`.
An absent or inaccessible `/dev/kvm` means the host is not the local emulator
runner. Select the maintained GitHub-hosted runner or physical-phone fallback;
do not let a builder cycle through API levels under software acceleration.

## Execution order

1. Satoru writes the structured charter and exits.
2. The non-model runner confirms candidate revision, emulator identity,
   Expo/runtime version, synthetic fixture, and clean launch state.
3. The runner performs charter journeys and all eight sanity axes using the
   maintained ADB/UIAutomator/Maestro driver. Prefer accessibility IDs or
   content descriptions over screen coordinates.
4. When the charter has a `copyScope`, the runner visits every declared state,
   captures its visible strings and hierarchy, and repeats representative
   copy-heavy screens at a larger system font scale. Treat truncation, hidden
   actions, or text-induced layout breakage as product failures.
5. The runner captures ordered screenshots/video, UI hierarchy, device
   manifest, and logcat, then writes `attempt-N-device-run.json`.
6. Validate that report with `scripts/validate-device-run.mjs`. Launch Satoru's
   evidence-analysis turn only after validation succeeds.
7. Satoru checks the full evidence set for crashes, ANRs, frozen UI, stale
   state, duplicate actions, broken navigation, inaccessible controls, and
   silent errors. When copy is in scope, Satoru also checks comprehension,
   accuracy, voice, vocabulary consistency, recovery guidance, and rendered
   fit before inspecting source/tests to explain observed behaviour.

## Bounded runner policy

- For `targeted`, combine related acceptance checks into three to five journeys
  and cap total device execution at 15 minutes. For `full`, allow at most 12
  journeys and 25 minutes. In both modes, cap app launch at 90 seconds and each
  selector/action wait at 30 seconds.
- Run once. Retry once only for a classified `emulator-boot` failure.
  `runner-infrastructure` and `network-bootstrap` are deterministic stop
  conditions: preserve evidence and switch to the verified phone fallback.
- Never retry an assertion or product failure. Continue other independent
  journeys after a product failure when the app can be reset safely; block only
  journeys that truly depend on the failed state. The runner must collect a
  batch, not stop at the first issue.
- The maintained preflight must inject a synthetic failure, prove that the
  failing transaction stops at that assertion, and prove that a later independent
  journey still completes. Make this a deterministic harness test, not an emulator
  assumption. Start each independent journey
  from clean synthetic app data, while preserving state across relaunches that
  are part of a persistence assertion.
- Reset app-owned fixture state rather than repeatedly clearing a shared runtime
  container such as Expo Go. If an isolated journey cannot restore the runnable
  app shell, classify runner infrastructure and permit no product verdict.
- Treat accessibility nodes outside the current viewport as non-interactable.
  Scroll them into view, dump the hierarchy again, and only then calculate a
  tap or typing point. Clipped or inverted bounds must never be tapped. When
  restoration fails, record the final hierarchy and screenshot so a maintainer
  can identify the stale control without rerunning a model.
- When bootstrap fails, mark every dependent journey `blocked`; do not execute
  them and do not accumulate cascading timeouts.
- Upload evidence on failure, but make the CI job fail for `fail` or `blocked`.
  A green CI badge must mean the deterministic checks passed.
- Record `jobConclusion`, retry reason, limits, timestamps, charter hash, and
  candidate revision in the device-run report.
- Record the completed report with `node "$STATE_TOOL" runner-result` through the public entry point defined in `../SKILL.md`. Infrastructure
  classifications count as no RED and cannot launch Satoru evidence analysis.
- The default objective-level cap permits one retry for `emulator-boot` only.
  Any validated `runner-infrastructure` or `network-bootstrap` report stops
  automatic execution immediately. Do not launch another runner or reviewer
  unless the user explicitly repairs and resumes the same objective. Start the
  unchanged candidate's Expo Go preview, verify its manifest and launch bundle
  with `scripts/verify-expo-preview.mjs`, then call `runner-cap-handoff`. The
  only terminal user message is the `NOT DEVICE-REVIEWED` handoff containing
  that confirmed-live URL and physical-phone checklist.
- A deterministic path, hash, or configuration mistake may be corrected once
  without a model. If the generic driver, workflow, or emulator platform needs
  code, stop the feature run and treat that as separate infrastructure work.
  Never spend Takumi or Satoru tokens building or debugging the runner.
- GitHub-hosted emulators are ephemeral. Download and install the matching Expo
  Go APK inside every job. Pin the downloader version, let `npx --yes` fetch
  that exact package when it is not a locked dependency, and make the preflight
  assert the exact pinned command so a safety check cannot reject its own fix.

## Evidence boundary

A headless Android emulator can prove launch, navigation, permissions UI,
native lifecycle, persistence, network/error handling, and crash absence. It
does not automatically prove physical microphone acoustics, camera quality,
notifications on real hardware, biometric behaviour, or production service
quality. State those limitations and require a physical-device handoff when the
contract depends on them.

If no runner-controlled runtime is available, return a blocked journey, fail
the affected criterion, and provide one concrete environment fix. Never convert
builder-authored screenshots, an invalid runner report, or an artifact-upload
success into an independent pass.
