# Repository instructions

These rules apply to the entire repository.

## Finding tracking

- Whenever any finding is discovered, add or update an entry in the root `TODO.md` before reporting or acting on it.
- Findings include bugs, security concerns, UX/UI issues, performance problems, missing tests, regressions, compatibility risks, and technical debt.
- Do not create duplicate entries. Update the existing row when the same finding changes.
- Move findings that cannot progress without external input, hardware, credentials, or a dependency into `Blocked / Deferred`; move them back to `Open` when they become actionable.
- Once a finding is fully resolved and verified, remove its row automatically instead of retaining completed work in `TODO.md`. Include the removal in the same scoped commit as the resolution; when no companion changes remain, commit the removal as a scoped documentation change.
- A row is removed only when the work is genuinely finished. When an item is implemented only in part, keep its row and add to the description exactly what is still missing, naming the specific remainder rather than calling it partial. A row deleted after half the work silently loses the rest: nothing records it and nobody finds it again. Work that the resolution newly reveals is a new row with a new id, not a note appended to the old one.
- Move findings intentionally rejected or not planned to `Rejected / Won't fix`; never mix them into `Open`. Record the concise rationale in the description instead of removing the row.
- Use stable sequential IDs in the form `XTPU-0001`.
- Keep root `TODO.md` limited to `# TODO` and exactly three sections in this order: `## Open`, `## Blocked / Deferred`, and `## Rejected / Won't fix`.
- Use only `open` or `in_progress` in `Open`, and keep only work implementable now there.
- Use only `blocked` or `deferred` in `Blocked / Deferred`.
- Use only `rejected` or `wont_fix` in `Rejected / Won't fix`.
- Use lowercase status, severity, and effort values. Use only severity values `critical`, `high`, `medium`, `low` and effort values `xs`, `s`, `m`, `l`, `xl`; use `—` when a value is missing.
- Keep descriptions concise, actionable, and specific.
- Preserve this exact schema for all three tables:

  `| id | status | severity | effort | description |`

## Software design and architecture

- All new and materially changed code must follow SOLID principles, domain-driven design (DDD), and idiomatic best practices for its language, framework, and ecosystem.
- Keep domain logic independent from UI, persistence, transport, infrastructure, and framework concerns. Dependencies must point toward the domain and application core.
- Keep contracts and interfaces separate from concrete implementations at every architectural boundary. Consumers must depend on injected abstractions, never implementation details; if the correct boundary or degree of decoupling is ambiguous, stop and ask the user before introducing coupling.
- Define bounded contexts and use consistent domain language. Apply entities, value objects, aggregates, repositories, domain services, and domain events where the domain requires them.
- Keep modules cohesive, responsibilities narrow, interfaces explicit, dependencies injected at boundaries, and side effects isolated.
- Follow language-native conventions for formatting, static analysis, typing, error handling, resource management, concurrency, security, testing, packaging, and public APIs.
- Keep architecture proportional to the problem. Add layers and abstractions only when they enforce a concrete domain boundary or maintenance need.
- Record unavoidable architectural compromises and technical debt in `TODO.md`.
- Do not add compatibility shims: no deprecated aliases, forwarding or re-export modules, old-name fallbacks, legacy-format readers or migrations, or version branches kept only so old callers, data, or configuration keep working. Change every caller and break the old contract instead.

## Implementation and fix quality gates

- Whenever implementing or fixing code, add or update all of the following:
  - unit and integration tests appropriate to the changed behavior;
  - regression tests whenever the change fixes or prevents a reproducible defect;
  - fuzz or property-based coverage for changed input boundaries and state transitions.
- **Mutation tests are never written or run here.** The maintainer creates and executes
  them by hand. `npm test` chains `test:mutation:scoped`, so it is not the assistant's
  gate; `npm run test:ci` is the same chain without the mutation campaign and is what an
  assistant runs. Never author a mutation test, never invoke a mutation runner, and never
  substitute a hand-written "mutation audit" for one.
- Achieve at least 80% coverage for every changed or added function or method, regardless of programming language. Aggregate file or project coverage does not replace this per-function requirement.
- Unless the user explicitly requests a long or full suite, run only tests and quality gates scoped to the changed behavior; do not run complete repository suites by default.
- Parallelize independent scoped tests and gates whenever safe, provided their temporary files and coverage data cannot collide.
- A user may explicitly waive one or more named local quality gates for the current scoped commit. A waiver is one-time: stop or skip only the named gates, never report them as passing, and disclose the waiver and partial result in the commit message and final handoff. All remaining applicable gates must still pass.
- If required tooling is missing or a quality gate cannot run, record the blocker in `TODO.md`; do not treat the implementation or fix as complete.

## UX and UI

- For every UX/UI design or change, review and apply all relevant principles published at <https://lawsofux.com/>.
- Use familiar platform conventions, progressive disclosure, clear hierarchy, meaningful grouping, accessible contrast, readable typography, sufficiently large targets, visible focus, keyboard access, screen-reader labels, and explicit feedback states.
- Do not rely on aesthetics or color alone to communicate meaning.
- Validate UX/UI behavior at the supported sizes, themes, scale factors, input methods, loading states, empty states, error states, and recovery states.
- Record every UX/UI audit finding in `TODO.md`.

## Git

- Never push automatically. Push only when the user explicitly requests it.
- After an implementation or fix passes every applicable local test, regression, fuzz, and per-function coverage gate, commit the scoped changes automatically. Mutation coverage is not among them; it is the maintainer's, and waiting on it would block every commit indefinitely. A gate explicitly waived under the one-time rule above does not prevent that scoped commit.
- Do not commit a failing, incomplete, or blocked implementation or fix.
- Do not stage or commit unrelated user changes.
- Use concise Conventional Commit messages.
- Never add AI or assistant co-author trailers. Commit messages must contain no `Co-Authored-By` line naming Claude or any other assistant, and no generated-by attribution.
