# 08 — ER Diagram, Data Dictionary & Profiling

[← Previous: SQL Dump, Data Transfer & Sync](./07-dump-transfer-and-sync.md) | [Next: Administration, .dbbak Backup & Troubleshooting →](./09-admin-backup-and-troubleshooting.md)

---

Click **Model ▾** on the top toolbar to visualize your database schema, generate shareable documentation, or profile column distributions.

---

## 1. Interactive ER Diagram

Choose **Model ▾ → ER Diagram** to reverse-engineer the active database into an interactive Entity-Relationship diagram:

![Interactive ER Diagram with Auto-Layout](images/13-er-diagram.png)

### Diagram Features
- **Auto Layout** — Automatically arranges tables and routes foreign-key relationship lines to avoid overlaps.
- **Drag, Zoom & Fit** — Reposition table cards freely, zoom in/out (`80%`, `100%`, **Fit**), and inspect all links in the right-hand **Relationships** panel.
- **Add Existing / New Table & Add Relationship** — Extend the diagram visually or draw new relationships.
- **Zones** — Group related tables into color-coded visual zones (e.g., *Catalog*, *Orders*, *Billing*).
- **Save / Open Model** — Save your diagram layout to disk and reopen it anytime.
- **Export** — Export the ER diagram directly to **SVG** (crisp vector graphics for docs and presentations) or **PNG**.

---

## 2. Data Dictionary Generator

Choose **Model ▾ → Data Dictionary** to generate complete schema documentation for your team or stakeholders:

- Select the tables and columns to include (names, data types, nullability, primary/foreign keys, defaults, and comments).
- Export in three ready-to-share formats:
  - **HTML** — Standalone styled web page ready to open in any browser or print to PDF.
  - **Markdown (`.md`)** — Ready to commit straight into a Git repository or wiki.
  - **Excel (`.xlsx`)** — Structured spreadsheet for business analysts and audits.

---

## 3. Column Profiling & Data Analysis

Choose **Model ▾ → Data Profiling** to inspect the data quality and distribution of any column in seconds:

![Column Profiling and Top Values Histogram](images/14-data-profiling.png)

1. Select the **Connection**, **Database**, **Table**, and **Column**, then click **Profile Column**.
2. Review instant summary metrics: **Total Rows**, **Null %**, **Unique %**, **Duplicate Count**, **Min**, **Max**, **Sum**, and **Avg** (for numeric columns).
3. Inspect the **Top Values Histogram** to spot dominant categories, unexpected nulls, or data anomalies quickly.

---

[← Previous: SQL Dump, Data Transfer & Sync](./07-dump-transfer-and-sync.md) | [Next: Administration, .dbbak Backup & Troubleshooting →](./09-admin-backup-and-troubleshooting.md)
