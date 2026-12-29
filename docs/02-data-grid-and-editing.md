# 02 — Data Grid & In-Place Editing

[← Previous: Getting Started & Connections](./01-getting-started-and-connections.md) | [Next: SQL Editor & Visual EXPLAIN →](./03-sql-editor-and-explain.md)

---

## 1. Browsing Table Data

Double-click any table in the **Connections & Explorer** sidebar to open it in the high-performance **Data Grid** (powered by `@tanstack/react-virtual` virtual scrolling).

![UnwallDB Data Grid](images/03-data-grid.png)

### Table Workspace Tabs
Every opened table gives you four quick sub-views at the top of the tab:
- **Data** — Interactive virtualized data grid.
- **Structure** — Visual Table Designer (columns, indexes, foreign keys, triggers).
- **SQL Preview** — View the `CREATE TABLE` DDL statement.
- **New Query** — Open a new SQL tab pre-targeted to the current database.

### Grid Toolbar Actions
- **+ Add Row** — Append a new editable draft row at the bottom of the grid.
- **Delete** — Mark selected row(s) for deletion.
- **Filter** — Build column-level `WHERE` filter conditions without writing SQL.
- **Sort** — Sort ascending or descending by one or more columns (or click any column header).
- **Find** — Search within the loaded page of rows.
- **Details** — Open the side inspector drawer to view long text, JSON, or binary/GIS (EWKB/PostGIS) values cleanly.
- **Refresh** — Reload data from the database.
- **Import / Export** — Launch the Import or Export Wizard pre-targeted to the current table.

---

## 2. In-Place Editing & Committing Changes

1. **Double-click** any cell to edit its value directly in place.
2. Modified cells and newly added/deleted rows are staged locally so you can review multiple edits together.
3. Click **Apply / Save** to commit changes to the database (or **Revert** to discard unsaved edits).
4. If the connection is in **Read-Only Mode**, write actions are disabled to protect your data.

> **Tip:** Right-click a cell or row for quick actions such as **Set to NULL**, **Copy Cell**, **Copy Row (CSV/JSON/INSERT)**, or **Delete Row**.

---

## 3. Built-In Date & Time Picker

When you double-click a `DATE`, `DATETIME`, `TIMESTAMP`, or `TIME` cell, UnwallDB opens a custom **Date & Time Picker** popover:

![Built-in Date and Time Picker](images/04-date-time-picker.png)

- Click the **month or year** header to jump quickly across months and years.
- Scroll or click the **HH / MM / SS** columns to pick an exact time.
- Click **Now** to fill the current timestamp immediately.
- Click **Done** to apply the value in the database's exact format while preserving existing time-zone offsets on `TIMESTAMPTZ` columns.

---

## 4. Pagination, Font Scaling & Large Tables

At the bottom bar of every Data Grid:
- **Font Scale (`A−` / `100%` / `A+`)** — Adjust grid text size from **80% to 120%**. Your preferred scale is remembered across all grids.
- **Page Size & Navigation** — Switch page size (e.g., `100`, `500`, `1000 / page`) or click **All Rows** for small tables.
- **Approximate Row Counts** — On very large MySQL/PostgreSQL tables, UnwallDB avoids blocking `COUNT(*)` scans by default and lets you request an exact count when needed.

---

## 5. MongoDB Collections (Documents & Table Views)

When you open a **MongoDB** collection, UnwallDB provides two synchronized views:
- **Documents View** — Expandable JSON document cards with full create, edit, replace, and delete support.
- **Table View** — Flattened tabular grid for quick scanning and exporting of structured documents.

---

[← Previous: Getting Started & Connections](./01-getting-started-and-connections.md) | [Next: SQL Editor & Visual EXPLAIN →](./03-sql-editor-and-explain.md)
