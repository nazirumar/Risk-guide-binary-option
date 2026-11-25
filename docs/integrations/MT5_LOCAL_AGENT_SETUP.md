# MT5 Local Agent Setup (Windows)

**Phase 6 · §14 — installation, configuration, autostart**

---

## 1. Requirements

- Windows 10/11 (or Windows Server) with **MetaTrader 5** installed and logged in to your broker account.
- **Python 3.11+** (`python.org` — tick "Add to PATH").
- RiskGuard reachable over HTTPS.

## 2. Install

```powershell
# inside the repo folder
cd agent\mt5-agent
python -m venv .venv
.venv\Scripts\activate
pip install MetaTrader5 httpx
```

## 3. Create the connection in RiskGuard

MT5 Connection Center → **Create connection** → name it (e.g. "My trading PC") → **copy the token** (shown exactly once).

## 4. Configure

```powershell
copy mt5-agent.example.toml mt5-agent.toml
notepad mt5-agent.toml
```

- `server_url = "https://<your-riskguard-host>"` (HTTPS enforced),
- `token = "rgmt5_…"` (from step 3),
- optionally `symbol_map_rules` (e.g. `["suffix:.a"]`), `sync_interval_sec`, `history_days`,
- **prefer terminal-managed auth**: leave `mt5_login/password/server` unset while the terminal is logged in. If you must let the agent log in itself, the password stays in this local file only (never transmitted; `chmod 600`-equivalent enforced).

Then lock the file down: `icacls mt5-agent.toml /inheritance:r /grant:r "%USERNAME%":F`

## 5. Run

```powershell
python agent.py --config mt5-agent.toml            # daemon loop
python agent.py --config mt5-agent.toml --once     # single cycle (smoke test)
python agent.py --config mt5-agent.toml --health-port 8765   # + http://127.0.0.1:8765/health
```

Successful cycles log `push ok (...)` and the Connection Center flips to **CONNECTED** with a LIVE freshness badge.

## 6. Autostart at Windows login (§14)

Task Scheduler (GUI): Create Task → Triggers: "At log on" → Action: `python.exe` with arguments
`C:\path\to\agent\mt5-agent\agent.py --config C:\path\to\mt5-agent.toml` → "Run only when user is logged on".

Or one command (admin PowerShell):

```powershell
schtasks /create /tn "RiskGuardMT5Agent" /sc onlogon /tr "python C:\path\agent\mt5-agent\agent.py --config C:\path\mt5-agent.toml"
```

The agent runs **without opening any inbound port** (all traffic is outbound HTTPS; the optional health endpoint binds 127.0.0.1 only).

## 7. Security notes

- The token authenticates the agent to RiskGuard; rotate it from the Connection Center (the old token dies immediately).
- The MT5 account password never leaves the machine (terminal-managed auth).
- The agent performs read-only MT5 calls only — the collector refuses any write capability before it reaches the terminal (unit-tested).
- Logs redact tokens, passwords and login numbers automatically.

## 8. Troubleshooting

| Symptom                         | Meaning / fix                                                                |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `TERMINAL_NOT_INSTALLED`        | `pip install MetaTrader5` missing or 32-bit Python — use 64-bit Python + MT5 |
| `TERMINAL_NOT_RUNNING`          | MT5 terminal not started; start it, keep it logged in                        |
| `TERMINAL_NOT_AUTHORIZED`       | wrong `mt5_login/server` in config — fix or remove them                      |
| `Authentication rejected (401)` | token rotated/revoked — create a new one in the Connection Center            |
| pushes OK but data STALE        | agent stopped / PC asleep — check Task Scheduler + `--health-port`           |
