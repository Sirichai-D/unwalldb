# 04 — AI SQL Assistant & Pre-flight Check

[← Previous: SQL Editor & Visual EXPLAIN](./03-sql-editor-and-explain.md) | [Next: Table Designer & Server Objects →](./05-table-designer-and-server-objects.md)

---

UnwallDB includes an **optional AI SQL Assistant** and a **Local-First Pre-flight Safety Check** designed with strict privacy and safety guardrails:

- **100% Optional:** Works with local models (**Ollama**, LM Studio, vLLM) or any **OpenAI-compatible API**.
- **Never Auto-Executes:** The AI assistant can only suggest SQL — you always review and click **Insert at Cursor** or **Replace All** yourself.
- **Know What Is Sent:** Besides schema metadata (table, column and index names, types, keys, approximate row counts), your question, SQL, error messages, query plan and chat history are sent too, and these can contain real data. Masking is best-effort. See [AI assistant and your data](../README.md#ai-assistant-and-your-data).

---

## 1. Configuring an AI Provider

Click **AI** on the top toolbar (or **AI Settings...** on the Welcome screen) to open **AI Settings**:

![AI Settings Modal](images/07-ai-settings.png)

1. UnwallDB includes a built-in **Ollama (Local)** preset (`http://localhost:11434/v1/chat/completions`) ready to use with zero API key.
2. Click **+ Add Provider** to add another local, internal, or external OpenAI-compatible endpoint.
   - **API Keys** are stored securely in Electron `safeStorage` in the main process and are never exposed to the UI renderer or logs.
   - **External endpoints** require `https://` and trigger a one-time **External Ack** consent prompt before sending schema metadata.
3. Choose a **Model** from the provider's dropdown (or fetch available models automatically), then click **Active** to mark it **● In use**.
4. Configure **Schema Sharing Policy** (default: *Selected Tables Only*) and **Timeout (seconds)**, then click **Save Settings**.
5. Optional: Disable model reasoning/thinking per provider (or toggle the **Think** button in the AI panel) for faster responses on reasoning-capable local models.

---

## 2. Using the AI Assistant in the SQL Editor

Inside any SQL Query tab, click the **AI** toggle button to open the side panel:

![AI Assistant Panel](images/08-ai-assistant-panel.png)

### What You Can Do
- **Attach Specific Tables:** Use *Add table...* at the top of the panel to control exactly which table schemas the AI sees.
- **Text-to-SQL:** Describe what you need in plain English (or Thai / any language your model supports) and press `Enter`.
- **Explain / Optimize:** Click **Explain** to have the AI explain the SQL currently in your editor or suggest index/query optimizations.
- **Auto-Fix:** When a query returns a database error, send the error to the AI for a targeted fix.
- **Preview Payload:** Click **Preview Payload** before sending to inspect the exact sanitized prompt and schema text that will be sent to the model.
- **Insert at Cursor / Replace All:** Copy the generated SQL straight into your editor with one click.
- **Switch Model & Compact History:** Switch active models from the panel header, start a fresh chat (`+`), and monitor token usage.

> **Production Safety:** On connections tagged **Production (`PROD`)**, the AI panel is turned off by default so you never send production schemas unintentionally.

---

## 3. Local-First Pre-flight Safety Check

Before running any data-modifying or destructive SQL (`UPDATE`, `DELETE`, `TRUNCATE`, `DROP`, `ALTER`), click **Pre-flight** (or let UnwallDB catch risky statements):

![Pre-flight Safety Check Modal](images/09-ai-preflight-modal.png)

- **Runs Completely Offline (< 5 ms):** Does not require an AI provider to work.
- **Risk Classification:** Flags `LOW RISK`, `MEDIUM RISK`, or `HIGH RISK` (such as `UPDATE` or `DELETE` without a `WHERE` clause) along with the environment badge (`DEV` / `STAGING` / `PROD`).
- **Auto-Generated Dialect Backup Script:** Automatically generates a ready-to-run backup table statement (e.g., `CREATE TABLE "products_bak_20261229_..." AS SELECT * FROM products WHERE ...`) tailored to SQLite, MySQL, or PostgreSQL.
- **Insert Backup Above:** Inserts the backup statement above your SQL so you can run the backup first before applying changes.
- **Clean Up Backups:** Use the Backup Cleanup tool later to drop temporary `_bak_` tables once your change is verified.

---

[← Previous: SQL Editor & Visual EXPLAIN](./03-sql-editor-and-explain.md) | [Next: Table Designer & Server Objects →](./05-table-designer-and-server-objects.md)
