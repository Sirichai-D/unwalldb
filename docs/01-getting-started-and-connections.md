# 01 — Getting Started & Connections

[← Back to Manual Index](./README.md) | [Next: Data Grid & In-Place Editing →](./02-data-grid-and-editing.md)

---

## 1. Requirements & Launching UnwallDB

### Running from Source
- **Node.js 24 or newer** (SQLite support uses Node's built-in `node:sqlite` module)
- **npm**

```bash
npm install
npm run dev      # Start in development mode
```

Or build and start the production bundle:

```bash
npm run build
npm start
```

### Welcome Screen

When you open UnwallDB, the **Welcome** screen gives you one-click access to common starting actions:

![UnwallDB Welcome Screen](images/01-welcome.png)

- **New SQL Query (`Ctrl+T`)** — Open a new SQL editor tab.
- **Open SQL File...** — Load an existing `.sql` script.
- **New Connection** — Create a saved connection profile for MySQL, PostgreSQL, SQLite, or MongoDB.
- **Open SQLite File...** — Open a local `.db` / `.sqlite` file immediately.
- **AI Settings...** — Configure a local Ollama or OpenAI-compatible AI provider.
- **Try temporary SQLite demo** — Spin up a throwaway in-memory SQLite database to explore UnwallDB safely.
- **Recently Opened** — Jump back to tables and databases you worked with recently.
- **Theme Toggle** — Click the sun/moon icon in the top-right titlebar to switch between **Light Mode** and **Dark Mode**.

---

## 2. Creating a New Connection

Click **+ New Connection** in the left sidebar (or **Connection ▾ → New Connection** on the top toolbar) to open the **New Connection Profile** dialog.

![New Connection Profile Dialog](images/02-connection-dialog.png)

### General Tab
- **Have a connection URL?** — Click to paste a standard connection string (`mysql://...`, `postgres://...`, `mongodb://...`, `mongodb+srv://...`) and auto-fill the form.
- **Connection Name** — Display label shown in the sidebar.
- **Database Type** — Choose **MySQL / MariaDB**, **PostgreSQL**, **SQLite**, or **MongoDB**.
- **Environment Tag** — Mark each connection as **Development / Local**, **Staging**, or **Production**.
  - Environment badges appear in the top titlebar and query tabs so you always know which server you are touching.
  - On **Production** connections, the AI Assistant defaults to **off** and Pre-flight safety warnings are heightened.
- **Host / Port / Database / Username / Password** — Standard server credentials (for SQLite, pick a local file path instead).
- **Save password securely** — Passwords are encrypted at rest using Electron `safeStorage` (Windows DPAPI / OS keychain), falling back to a machine-derived AES-256-GCM key when OS keychain is unavailable.
- **Read-Only Mode** — Blocks write & DDL queries at the application layer so you can safely inspect production data without accidental edits.
- **Query Timeout (ms)** — Optional per-query execution timeout (`0` = no timeout).

Click **Test Connection** to verify connectivity and latency, then **Save** or **Save & Connect**.

---

## 3. SSL / TLS & SSH Tunneling

Switch to the **SSL / TLS** or **SSH Tunnel** tabs in the Connection Profile dialog when connecting to remote or firewalled servers:

- **SSL / TLS Tab:** Enable TLS encryption, optionally supply custom **CA Certificate**, **Client Certificate**, and **Client Key** files, and control certificate verification (`rejectUnauthorized`).
- **SSH Tunnel Tab:** Connect to a private database server through a bastion host.
  - Supports **Password** or **Private Key** (with optional passphrase) authentication.
  - UnwallDB opens a local forwarded port automatically when you connect and closes it cleanly when you disconnect.

```mermaid
flowchart LR
    A["UnwallDB (Desktop)"] -- "Encrypted SSH Tunnel" --> B["Bastion / Jump Host"]
    B -- "Internal TCP" --> C["Private DB Server (MySQL / PG / Mongo)"]
```

---

## 4. Navigating the Connections & Explorer Sidebar

- **Filter Box** — Type in *Filter connections, databases, objects...* to narrow down connections and tables quickly.
- **Expand Hierarchy** — Double-click a connection to connect, then expand **Databases / Schemas → Tables, Views, Functions & Procedures, Triggers, Saved Queries**.
- **Command Palette (`Ctrl+K`)** — Click the top search bar or press `Ctrl+K` to jump to any table, object, or command from the keyboard.
- **PostgreSQL Multi-Schema Support** — UnwallDB automatically lists schemas (`public` and custom schemas) under each PostgreSQL database.

---

## 5. Exporting & Importing Connection Profiles

To share connection setups across machines or back up your connection list:

1. Click **Connection ▾** on the top toolbar and choose **Export Connections...** or **Import Connections...**.
2. Choose which profiles to export. Sensitive secrets (database passwords and SSH credentials) are handled safely and never exported in plain text without explicit handling.
3. On import, UnwallDB previews incoming profiles and lets you choose how to resolve duplicate names (**Skip**, **Overwrite**, or **Keep Both**).

---

[← Back to Manual Index](./README.md) | [Next: Data Grid & In-Place Editing →](./02-data-grid-and-editing.md)
