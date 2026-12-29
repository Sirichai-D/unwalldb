# 03 — SQL Editor & Visual EXPLAIN

[← Previous: Data Grid & In-Place Editing](./02-data-grid-and-editing.md) | [Next: AI SQL Assistant & Pre-flight Check →](./04-ai-sql-assistant-and-preflight.md)

---

## 1. Writing & Running SQL Queries

Click **New Query** on the top toolbar (or press `Ctrl+T`) to open a SQL Editor tab powered by **CodeMirror 6**.

![SQL Editor and Query Results](images/05-sql-editor-results.png)

### Key Editor Controls
- **Run All (`F5`)** — Execute all statements in the editor.
- **Run Statement (`Ctrl+Enter`)** — Execute only the highlighted selection or the statement at your cursor.
- **Stop** — Cancel a long-running query safely on the server.
- **Explain** — Analyze the query execution plan visually.
- **Pre-flight** — Run a Local-First safety check and generate a backup script before executing `UPDATE`, `DELETE`, `DROP`, or `ALTER` statements.
- **Format** — Pretty-print SQL indentation and keywords.
- **Open SQL File / Save SQL File / Save As** — Work directly with `.sql` files on disk.
- **History / Snippets** — Browse recently executed queries or insert reusable SQL snippets.

### Context Bar & Safety Controls
Directly below the action buttons:
- **Row Limit** (e.g., `1,000 rows`) — Automatically caps large `SELECT` queries so accidental `SELECT *` queries never freeze the UI.
- **Connection & Database Switcher** — Switch the active target connection or database/schema right from the tab.
- **Environment Badge** (`DEV` / `STAGING` / `PROD`) — Always visible next to the AI toggle.
- **Autocomplete (`Ctrl+Space`)** — Schema-aware IntelliSense suggests table names, aliases, and columns from the active database.
- **Auto rows** — Automatically counts total rows when results fit cleanly or fetches exact totals on demand.

---

## 2. Working with Query Results

- **Multiple Result Sets** — Running multiple `SELECT` statements (or stored procedure `CALL` statements) opens separate `Result 1`, `Result 2`, ... tabs alongside a **Messages** tab showing execution times and affected row counts.
- **Quick Export & Copy** — Export the active result set directly to **CSV**, **JSON**, or **Excel (`.xlsx`)**, or copy rows/cells as **TSV** or **CSV** to paste straight into Excel.

---

## 3. Visual EXPLAIN Plan

Click **Explain** to inspect how the database engine plans to execute your query without modifying any data:

![Visual EXPLAIN Plan](images/06-explain-plan.png)

- Displays the execution tree / operations, target tables, scan types (`FULL SCAN`, `Index / Direct`, etc.), estimated rows, and cost.
- Automatically highlights **Full Table Scan Warnings** so you can spot missing indexes immediately.
- Works across **SQLite**, **MySQL / MariaDB**, and **PostgreSQL**.

---

[← Previous: Data Grid & In-Place Editing](./02-data-grid-and-editing.md) | [Next: AI SQL Assistant & Pre-flight Check →](./04-ai-sql-assistant-and-preflight.md)
