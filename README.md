# UnwallDB

> A fast, modern, genuinely free desktop database client for MySQL, PostgreSQL, SQLite and MongoDB — with built-in Excel (.xlsx) import/export and an optional AI SQL assistant. No paywalls.

UnwallDB puts everyday database work in one app: browse and edit data, write SQL, design tables, move data between servers and keep backups. It is built with Electron, React 19 and TypeScript, with a Windows 11 Fluent-style UI.

## Features

- Connections over TCP or SSH tunnel; saved passwords are encrypted with Electron `safeStorage`, or with a machine-derived AES key when that is unavailable
- Data grid with virtual scrolling, in-place editing, date/time picker, filters and sorting
- SQL editor with syntax highlighting, autocomplete, multiple result sets and EXPLAIN
- Table designer with live DDL preview
- Import (CSV, TXT, JSON, XML, XLS, XLSX; pick the worksheet of an Excel file) and Export (also SQL and HTML), Dump & Restore, Data Transfer and Structure / Data Sync
- ER diagram, data dictionary and column profiling
- Optional AI SQL assistant (OpenAI-compatible endpoints or a local Ollama model)

## AI assistant and your data

The AI assistant is optional. UnwallDB works without it, and nothing is sent until you choose a provider and model and use the assistant.

A request can contain:

- **Table structure:** table, column and index names, column types, keys and approximate row counts. Column comments, default values and enum values are left out. The app does not read rows from your tables to send them.
- **What you give it:** your question, the SQL you ask about, database error messages, the query plan and earlier turns of the conversation.

The second group **can contain real data**, for example a name or an ID written in a `WHERE` clause. Passwords are masked and row values in error messages are redacted on a best-effort basis, but do not rely on this to remove personal data. Use **Preview Payload** to see what will be sent, or a local model (Ollama on your own machine) to keep requests on your computer.

You are responsible for following your organisation's data policy and the data protection laws that apply to you, such as Thailand's PDPA, before using an AI provider.

## Update check

A few seconds after it starts, and when you press **Check for Updates** in About, UnwallDB asks GitHub for the latest release of this project. The request carries the app's version and nothing about your computer or databases; as with any web request, GitHub sees your IP address. UnwallDB never downloads or installs an update by itself.

## Requirements

- **Node.js 24 or newer** (SQLite support uses the built-in `node:sqlite` module)
- npm

## Getting started

```bash
npm install
npm run dev        # start the app with the Vite dev server
```

Other commands:

```bash
npm run build      # type-check and build into dist/
npm start          # run the built app
npm run typecheck  # TypeScript only
npm test           # run the test suite (Vitest)
```

## Tests

`npm test` runs unit and integration tests. SQLite tests use temporary databases and need nothing else.

Tests against real MySQL, PostgreSQL or MongoDB servers are skipped unless you point them at **throwaway** servers. Create an empty database named `unwalldb_stress_tmp` on the MySQL and PostgreSQL servers first, then set:

```bash
UNWALLDB_TEST_MYSQL_URL=mysql://root:password@127.0.0.1:13306/unwalldb_stress_tmp
UNWALLDB_TEST_PG_URL=postgres://postgres:password@127.0.0.1:15432/unwalldb_stress_tmp
UNWALLDB_TEST_MONGO_URL=mongodb://root:password@127.0.0.1:27018/?authSource=admin
```

These tests create and drop databases, tables and users, so never use a server that holds real data.

## Project layout

- `src/main/` — Electron main process: one service per feature, database adapters, IPC handlers
- `src/preload/` — the `window.unwalldbApi` bridge
- `src/renderer/` — React UI
- `src/shared/` — IPC channel names, shared types and DDL generation
- `tests/` — unit, end-to-end and adversarial test suites

## Development Note

UnwallDB was designed, tested, and verified by the authors with AI-assisted development, backed by an automated test suite of 2,900+ unit and integration tests.

## Trademarks

MySQL, PostgreSQL, SQLite, MongoDB, Microsoft, Windows, Excel, OpenAI, Ollama and other product names are trademarks of their respective owners. UnwallDB is an independent project and is not affiliated with, endorsed by or sponsored by any of them.

## License

[MIT](LICENSE)
