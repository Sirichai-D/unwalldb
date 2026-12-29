# 05 — Table Designer & Server Objects

[← Previous: AI SQL Assistant & Pre-flight Check](./04-ai-sql-assistant-and-preflight.md) | [Next: Import & Export (Excel .xlsx & More) →](./06-import-and-export-excel.md)

---

## 1. Visual Table Designer

Open any table and click the **Structure** tab (or right-click a table in the sidebar → **Design Table**, or click **Table ▾ → New Table** on the toolbar) to open the **Table Designer**:

![Visual Table Designer](images/10-table-designer.png)

### Designer Tabs
- **Fields** — Add, reorder, rename, or remove columns; set data types, length/precision, `Not Null`, `PK` (Primary Key), `AutoInc`, `Default`, and `Comment`.
- **Indexes** — Create or drop standard, unique, or composite indexes.
- **Foreign Keys** — Define referential integrity rules (`ON DELETE` / `ON UPDATE` actions such as `CASCADE`, `SET NULL`, `RESTRICT`).
- **Triggers** — Inspect and manage triggers attached to the table.
- **SQL Preview** — Live dialect-specific `CREATE TABLE` or `ALTER TABLE` DDL preview updated in real time as you edit.

Click **Apply Changes** to execute the generated DDL, or **Revert** to discard unsaved schema edits.

---

## 2. Managing Server Objects

Click **Objects** on the top toolbar (or expand the corresponding node in the left sidebar) to view, create, and edit database-level objects:

- **Views** — Inspect and edit `CREATE OR REPLACE VIEW` definitions with syntax highlighting.
- **Functions & Stored Procedures** — Browse, edit, and save routines across MySQL and PostgreSQL.
- **Triggers** — Create and edit table triggers visually or in SQL.
- **Events** — Manage scheduled events (MySQL).
- **MongoDB Aggregations** — Build and test MongoDB aggregation pipelines.

---

## 3. Quick Table Operations

Right-click any table in the **Connections & Explorer** sidebar for everyday maintenance shortcuts:

- **Duplicate Table...** — Copy table structure only, or structure + rows, into a new table.
- **Maintain Table...** — Run database maintenance operations (e.g., `ANALYZE`, `OPTIMIZE`, `VACUUM`, `REINDEX` depending on dialect).
- **Empty Table (Truncate)...** — Clear all rows quickly with confirmation.
- **Rename... / Delete Table...** — Rename or drop tables safely with confirmation dialogs.

---

[← Previous: AI SQL Assistant & Pre-flight Check](./04-ai-sql-assistant-and-preflight.md) | [Next: Import & Export (Excel .xlsx & More) →](./06-import-and-export-excel.md)
