# UnwallDB User Manual

Welcome to the **UnwallDB** User Manual.

**UnwallDB** is a fast, modern, genuinely free desktop database client for **MySQL / MariaDB, PostgreSQL, SQLite, and MongoDB** — featuring built-in **Excel (`.xlsx` / `.xls`) import & export**, an optional **AI SQL Assistant**, and a **Local-First Pre-flight Safety Check**, all wrapped in a clean Windows 11 Fluent-style interface with zero paywalls.

![UnwallDB Workspace](images/03-data-grid.png)

---

## Table of Contents

| Chapter | Topic | Highlights |
| :---: | :--- | :--- |
| **01** | [Getting Started & Connections](./01-getting-started-and-connections.md) | Installation, Welcome view, TCP & SSH Tunnel, SSL/TLS, Read-Only mode, Environment tags, Connection Transfer |
| **02** | [Data Grid & In-Place Editing](./02-data-grid-and-editing.md) | Virtual scrolling, Filters & Sorting, In-place editing, Custom Date/Time Picker, Font scaling (`A−`/`A+`), MongoDB view |
| **03** | [SQL Editor & Visual EXPLAIN](./03-sql-editor-and-explain.md) | CodeMirror 6 SQL editor, Autocomplete, Multiple result sets, Saved queries, Visual `EXPLAIN` plan |
| **04** | [AI SQL Assistant & Pre-flight Check](./04-ai-sql-assistant-and-preflight.md) | Local Ollama & OpenAI-compatible setup, Privacy sanitizer, Text-to-SQL, Auto-Fix, Offline Pre-flight safety & Backup scripts |
| **05** | [Table Designer & Server Objects](./05-table-designer-and-server-objects.md) | Visual Table Designer, Live DDL preview, Indexes/FKs, Views, Routines, Triggers, Events, Quick Table Ops |
| **06** | [Import & Export (Excel `.xlsx` & More)](./06-import-and-export-excel.md) | Native Excel (`.xlsx`/`.xls`), CSV, JSON, XML, SQL & HTML wizards, Column mapping, "Show where imported rows start" |
| **07** | [SQL Dump, Data Transfer & Sync](./07-dump-transfer-and-sync.md) | SQL Dump & Execute SQL File, Cross-server Data Transfer, Structure Sync & Data Sync |
| **08** | [ER Diagram, Data Dictionary & Profiling](./08-er-diagram-and-profiling.md) | Auto-layout ER diagrams, Zones, SVG export, HTML/Markdown/XLSX Data Dictionary, Column Profiling |
| **09** | [Administration, `.dbbak` Backup & Troubleshooting](./09-admin-backup-and-troubleshooting.md) | Server Monitor, Find in Database, `.dbbak` Snapshot Backup/Restore, Keyboard Shortcuts, FAQ |

---

## Supported Databases

| Database | Key Capabilities in UnwallDB |
| :--- | :--- |
| **MySQL / MariaDB** | TCP & SSH Tunnel, SSL/TLS, Data Grid, SQL & Multi-Result Sets, EXPLAIN, Views/Routines/Triggers/Events, Dump, Transfer, Sync, `.dbbak` Backup |
| **PostgreSQL** | Multi-schema explorer, TCP & SSH Tunnel, SSL/TLS, PostGIS/EWKB display, Sequences/Enums/Identity transfer, EXPLAIN, Sync, `.dbbak` Backup |
| **SQLite** | Zero-dependency built-in `node:sqlite` (Node 24+), Quick SQLite open, Read-Only open, Data Grid, SQL, EXPLAIN, Table Designer, ER Diagram, `.dbbak` Backup |
| **MongoDB** | Standard & `mongodb+srv://` URI, Documents & Table views, JSON document editor, Aggregation builder, Export & Transfer |

---

## Quick Start

1. Launch **UnwallDB** (`npm run dev` or the desktop app).
2. Click **+ New Connection** (or **Quick SQLite** / **Open SQLite File...** on the Welcome screen).
3. Double-click your connection in the left **Connections & Explorer** sidebar to expand databases and tables.
4. Double-click any table to open the **Data Grid**, or press `Ctrl+T` to open a **New SQL Query**.

For step-by-step instructions, start with [Chapter 01 — Getting Started & Connections](./01-getting-started-and-connections.md).
