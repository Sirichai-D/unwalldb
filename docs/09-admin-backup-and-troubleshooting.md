# 09 — Administration, `.dbbak` Backup & Troubleshooting

[← Previous: ER Diagram, Data Dictionary & Profiling](./08-er-diagram-and-profiling.md) | [Back to Manual Index](./README.md)

---

## 1. Snapshot Backup & Restore (`.dbbak`)

Click **Backup** on the top toolbar (or **Administration ▾ → Backup & Restore**) to create portable, compressed database snapshots:

![Admin Diagnostics and .dbbak Backup & Restore](images/15-admin-backup-dbbak.png)

### Creating a `.dbbak` Snapshot
1. Enter an optional **Comment** describing the snapshot (e.g., *"Before Q2 price update"*).
2. Leave **Snapshot File Path** empty to choose a location via the save dialog, or click **Save As**.
3. Click **Create Snapshot Backup** — UnwallDB exports table DDL, triggers, and rows into a compressed `.dbbak` archive.

> **Note:** A `.dbbak` snapshot is a logical table-and-row archive for the selected database (not a full-server physical backup). For large production servers, pair `.dbbak` snapshots with your server's native physical backup strategy.

### Restoring from a `.dbbak` Snapshot
1. Under **Restore**, click **Open** and select your `.dbbak` file.
2. Check **Drop existing tables before restore** if you want to overwrite existing tables cleanly.
3. Click **Restore Snapshot**.

---

## 2. Administration & Diagnostics Tools

Inside the **Admin Diagnostics & Tools** modal (**Administration ▾** on the top toolbar), you also have:

- **Server Monitor** — Live view of active server connections, running queries/processes (with ability to terminate stuck queries), and server status metrics.
- **Find in Database** — Search for a table name, column name, or cell value across an entire database.
- **Security & Privileges** — Inspect and manage database users and table/schema privileges (MySQL & PostgreSQL).
- **History Log** — Browse the timestamped SQL execution log (passwords in SQL statements are automatically masked).

---

## 3. Keyboard Shortcuts Cheat Sheet

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` | Open Command Palette (search tables, objects, and commands) |
| `Ctrl+T` | Open a new SQL Query tab |
| `Ctrl+W` | Close the active workspace tab |
| `F5` | Run all SQL statements in the active query editor |
| `Ctrl+Enter` | Run selected SQL or statement at cursor |
| `Ctrl+Space` | Trigger schema-aware SQL Autocomplete |
| `Escape` | Close popovers (such as Date/Time Picker) or cancel cell edit |

---

## 4. Troubleshooting & FAQ

### SQLite connection fails on startup
- UnwallDB requires **Node.js 24 or newer** when running from source because SQLite uses Node's built-in `node:sqlite` module. Run `node -v` to verify your Node version.

### Cannot connect to a remote MySQL / PostgreSQL server
- Verify **Host**, **Port**, and firewall rules, or configure an **SSH Tunnel** in the connection profile's **SSH Tunnel** tab.
- If the server requires encrypted connections, enable **SSL / TLS** in the **SSL / TLS** tab.

### AI Assistant button is disabled or says "Choose an AI provider"
- Open **AI** on the top toolbar, select a model for **Ollama (Local)** (or add an OpenAI-compatible provider), and click **Active** until its status shows **● In use**.
- On connections tagged **Production (`PROD`)**, the AI panel starts disabled by default for safety — toggle it on only when needed.

### Where are saved connections and settings stored?
- UnwallDB stores profiles and encrypted credentials locally in your OS application data directory (on Windows: `%APPDATA%\unwalldb` for the packaged app, `%APPDATA%\unwalldb-dev` when running from source). Passwords and AI API keys are encrypted with Electron `safeStorage` (or machine-derived AES-256-GCM fallback).

---

[← Previous: ER Diagram, Data Dictionary & Profiling](./08-er-diagram-and-profiling.md) | [Back to Manual Index](./README.md)
