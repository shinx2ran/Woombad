# <Project name>

<!-- Copy this file to the project's root folder as CLAUDE.md and fill in every <...>.
     The session and most agents read it, so the more precise it is, the less they have to search.
     Delete these comment lines and any section that doesn't apply. -->

<One line: what the app does and who uses it.>
<!-- Example: Store system for Toko Indo HPL: sales, inventory, purchasing, stock opname and reports. The cashier uses it all day. -->

## Stack

- Language / framework: <e.g. Flutter 3, Next.js, Python 3.12>
- Database: <e.g. Supabase (Postgres), project ref abcd1234efgh. Write the ref here so nothing lands in another app's database>
- Runs on: <e.g. Android phone at the store, web browser>

## Commands

- Install: `<command>`
- Run locally: `<command>`
- Test: `<command>`  <!-- test-runner uses this -->
- Tests use: <no database / a test database / the live database>  <!-- agents never run tests that use the live database -->
- Build: `<command>`
- Lint / type-check: `<command>`

## Throwaway tests for reviewers

<!-- The breaker agent proves a problem with a short test. This section saves it from working out the setup each time. Delete it if the project has no tests. -->

- Where they go: `<e.g. tests/tmp_<name>.test.ts>`
- Start from: <the imports and setup a new test file needs, or one short test file to copy>
- Run one file: `<command>`
- See its output: <e.g. add `--reporter=verbose`, or where the log is written>
- Clean up: delete only the files you created, by name

## Where things are

| Folder | What's in it |
|---|---|
| `<path>` | <...> |
| `<path>` | <...> |

## Sensitive areas

- **Money and stock logic** (the main session reads every changed line): `<paths>`
- **Database schema and migrations** (main session or db-agent only): `<e.g. supabase/migrations/>`
- **Login, permissions, security policies** (main session only; database policies also db-agent): `<paths>`
- **Never read or print:** `.env`, `<other secret files>`

## Project rules

- Money: <e.g. amounts are whole rupiah stored as integers; round only at the final total>
- Stock: <e.g. stock changes only through a transaction record, never by editing the quantity directly>
- UI text: <e.g. Bahasa Indonesia>
- Dates: <e.g. DD/MM/YYYY on screen, ISO in the database>

## Branches and deploys

- Default branch: `<e.g. main>`
- Merging to it starts: <e.g. a GitHub Pages deploy, an Android APK build, nothing>
- This project's own git rules, if any: <e.g. none>

## Done means

- <e.g. tests pass, the app builds, and one manual check of the screen that changed>
