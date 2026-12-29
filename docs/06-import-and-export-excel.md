# 06 — Import & Export (Excel `.xlsx` & More)

[← Previous: Table Designer & Server Objects](./05-table-designer-and-server-objects.md) | [Next: SQL Dump, Data Transfer & Sync →](./07-dump-transfer-and-sync.md)

---

One of UnwallDB's core goals is making everyday spreadsheet-to-database workflows effortless — **native Excel (`.xlsx` and `.xls`) import and export are built in and 100% free**, with no paywalls or plugins required.

---

## 1. Importing Data (Excel `.xlsx` / `.xls`, CSV, TXT, JSON, XML)

Click **Import** on the top toolbar (or right-click a table → **Import into "..."**) to launch the **Import Data Wizard**:

![Import Data Wizard with Excel .xlsx Preview](images/11-import-excel-wizard.png)

### Step-by-Step Import Workflow
1. **Target Table & Import Mode**
   - Pick an existing table or create a new target table.
   - Choose one of the **6 Import Modes**:
     - **Add rows** — Append every row from the file as a new record.
     - **Update matching rows** — Update existing table rows whose Key/PK matches the file (unmatched file rows are skipped).
     - **Add or update** — Update rows whose Key/PK already exists and insert unmatched rows (Upsert).
     - **Add new rows only** — Skip rows whose Key/PK already exists and insert only new rows.
     - **Delete matching rows** — Delete table rows whose Key/PK matches a row in the file (nothing is added or modified; UnwallDB warns you if the chosen key column is not the table's primary key).
     - **Replace all rows** — Delete every existing row first and insert all rows from the file (wrapped safely in a transaction).
2. **Source File & Format**
   - Click **Browse** to choose an **Excel Workbook (`.xlsx`)**, **Legacy Excel (`.xls`)**, **CSV**, **TXT (delimited or fixed-width)**, **JSON**, or **XML** file.
   - For multi-sheet Excel workbooks, pick the desired worksheet.
   - Choose **Date Order** (`Auto`, `YMD`, `DMY`, `MDY`) so spreadsheet dates parse cleanly.
3. **Preview & Column Mapping**
   - Click **Preview** to inspect detected columns and sample rows immediately.
   - Use **Match by Name** or **Match by Position** to map file columns to target table columns automatically, or adjust individual mappings manually.
4. **Start Import & Track Progress**
   - Click **Start Import** to stream rows into the database with live progress reporting and a **Cancel** button for large files.

### "Imported N rows · Show where they start"
Right after importing into an open table, UnwallDB displays a banner at the top of the Data Grid: **Imported N rows · Show where they start**. Clicking it clears active sort/filters, jumps straight to the exact page where the newly imported rows begin (keeping 5 existing rows above for context), and highlights the newly imported rows so you can verify them instantly.

---

## 2. Exporting Data (8 Formats Including Multi-Sheet Excel `.xlsx`)

Click **Export** on the top toolbar (or **Export** inside any Data Grid) to open the **Export Data Wizard**:

![Export Data Wizard set to Excel .xlsx](images/12-export-wizard.png)

### Supported Export Formats
- **Excel Workbook (`.xlsx`)** — Export one file per table, or check **Put all tables in one file (one sheet per table)** to generate a single multi-sheet workbook.
- **Legacy Excel (`.xls`)**
- **CSV (`.csv`)** & **Text (`.txt`)**
- **JSON (`.json`)**
- **XML (`.xml`)**
- **SQL Inserts (`.sql`)**
- **HTML Table (`.html`)**

### Steps
1. Check one or more tables/views from the list (use **Select All**, **Clear**, or the search box).
2. Select your desired **Format** (e.g., `Excel Workbook (.xlsx)`).
3. Choose the destination folder or file path and toggle **Include column names as the first row** or **Advanced Options** as needed.
4. Click **Export** — long exports run with streaming progress and can be cancelled at any time.

---

[← Previous: Table Designer & Server Objects](./05-table-designer-and-server-objects.md) | [Next: SQL Dump, Data Transfer & Sync →](./07-dump-transfer-and-sync.md)
