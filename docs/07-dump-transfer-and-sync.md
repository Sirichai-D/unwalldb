# 07 — SQL Dump, Data Transfer & Sync

[← Previous: Import & Export (Excel .xlsx & More)](./06-import-and-export-excel.md) | [Next: ER Diagram, Data Dictionary & Profiling →](./08-er-diagram-and-profiling.md)

---

UnwallDB provides three dedicated tools for moving schemas and data between files, databases, and servers.

```mermaid
flowchart LR
    S["Source Connection / Database"] --> D["SQL File Dump (.sql)"]
    S --> T["Data Transfer (Cross-Server / Cross-DB)"]
    S --> Y["Structure & Data Sync (Diff → Preview SQL → Apply)"]
    D --> R["Execute SQL File (Restore / Replay)"]
    T --> Dest["Target Connection / Database"]
    Y --> Dest
```

---

## 1. SQL Dump & Execute SQL File

Click **SQL File ▾** on the top toolbar to export or replay SQL scripts:

- **Dump SQL File...**
  - Export **Structure Only** or **Structure and Data** for selected tables, views, routines, and triggers.
  - Generates clean, dialect-aware `.sql` scripts (including PostgreSQL `ENUM` types, sequences, and MySQL dialect options).
- **Execute SQL File...**
  - Run large `.sql` dump or migration files directly against the active database with live progress reporting.
  - Supports statement-level savepoints and **Continue on Error** or **Stop on First Error** modes.

---

## 2. Data Transfer (Cross-Database & Cross-Server)

Click **Transfer Data** on the top toolbar to copy tables and rows directly from one connection/database to another:

1. Select the **Source** connection & database and the **Target** connection & database.
2. Pick which tables (and optional objects like indexes, foreign keys, enums, or sequences) to transfer.
3. Choose transfer options (e.g., **Create tables**, **Drop existing**, **All-or-Nothing transaction mode** so partial failures roll back cleanly).
4. Click **Start Transfer** and monitor real-time table/row progress.

---

## 3. Structure Sync & Data Sync

Click **Synchronize** on the top toolbar to compare two databases before deploying changes:

### Structure Synchronization
- Compares tables, columns (types, nullability, defaults, lengths), primary keys, indexes, and foreign keys between Source and Target.
- Generates an explicit preview of `CREATE TABLE` / `ALTER TABLE` / `DROP` statements.
- Lets you cherry-pick which differences to apply before executing.

### Data Synchronization
- Compares rows by primary key between matching Source and Target tables.
- Highlights **Inserts** (only in source), **Updates** (differing values), and **Deletes** (only in target).
- Generates a reviewable SQL change script so you always approve every change before modifying the target database.

---

[← Previous: Import & Export (Excel .xlsx & More)](./06-import-and-export-excel.md) | [Next: ER Diagram, Data Dictionary & Profiling →](./08-er-diagram-and-profiling.md)
