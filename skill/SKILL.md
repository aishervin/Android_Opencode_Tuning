---
name: shen-keybank
description: Install and operate a local OpenAI-compatible key-bank so OpenCode (Termux/proot on Android) rotates across multiple API keys of one provider automatically instead of dying on 429/401. Use when the user wants multiple API keys, key rotation, failover, or asks to add a provider (NVIDIA, Groq, Gemini, OpenRouter, Mistral, etc.) to OpenCode.
---

# Shen Key-Bank

A local proxy per provider on `127.0.0.1:81xx` that holds N API keys, rotates on
`401/402/403/408/409/425/429/5xx`, keeps a per-(key,model) cooldown, streams SSE
natively, and waits inside a request (up to a budget) so the client never sees a
429. OpenCode providers point at the proxy with `apiKey: "bank-managed"`, so the
real keys never enter the config and a new key is applied instantly with one
command.

## Install (idempotent)

Run from the folder that contains `install.sh` (this skill's `assets/`):

```bash
bash assets/install.sh --yes
```

It: checks Node, copies scripts to `~/.config/keybank`, installs the CLI
(`shen-bank` in `~/.local/bin`), adds shell autostart, adds a 5-minute watchdog
cron, and creates familiar wrappers (`~/.config/termux-proxies.sh`,
`~/.config/keybank.sh`, `~/.config/bank-watchdog.sh`).

Prefer to keep everything self-contained: if `assets/` is missing, ask the user
to install with the single-file script `shen-bank-install.sh`.

## Add a provider

```bash
shen-bank provider add nvidia --base https://integrate.api.nvidia.com/v1 --catalog nvidia
shen-bank key add nvidia nvapi-XXXX
```

- `--catalog nvidia` copies a ready model list (see `shen-bank provider add --help`
  semantics: `catalog/*.json`). Catalogs shipped: `nvidia, groq, gemini,
  openrouter, mistral, pollinations, llm7, numes, opencode, apinex`.
- Without a catalog, run `shen-bank models sync <provider>` after adding a key;
  it reads `GET /v1/models` from the upstream and writes the entries.
- Port is auto-picked from 8100 upward, or pass `--port`.
- Config edit is JSONC-safe (comments/trailing commas preserved), backs up
  `opencode.jsonc` as `*.bak-keybank-<ts>`, and detects v1 (`provider` + `npm`)
  vs v2 (`providers` + `package`) automatically.

Any OpenAI-compatible endpoint works:

```bash
shen-bank provider add myapi --base https://host/v1 --port 8200
shen-bank key add myapi sk-aaa sk-bbb sk-ccc        # order = rotation order
shen-bank models sync myapi 131072                  # context window hint
```

## Operations

| command | meaning |
|---|---|
| `shen-bank status` | up/down + port per provider |
| `shen-bank health` | keys, sticky key, active cooldowns, rotation totals |
| `shen-bank restart [p]` | restart one/all banks |
| `shen-bank key list <p>` | masked keys |
| `shen-bank key set <p> k1,k2` | replace list atomically |
| `shen-bank key drop <p> <k>` | remove one key |
| `shen-bank log <p> 50` | tail proxy log |
| `shen-bank doctor` | environment + config sanity |
| `shen-bank watchdog` | restart only banks with keys that are down |

## Agent workflow when a user asks "add my keys / make rotation"

1. `shen-bank doctor` — if the CLI is missing, install first.
2. Ask only what is unknown: provider name, base URL, the keys, and whether the
   keys are free-tier (affects wait budget, not correctness).
3. `provider add` → `key add` → `models sync` (only if no catalog).
4. Verify with a real call, never with an empty prompt:
   ```bash
   curl -s http://127.0.0.1:<port>/v1/chat/completions \
     -H 'Content-Type: application/json' -d '{"model":"<model>","stream":true,"max_tokens":8,
     "messages":[{"role":"user","content":"hi"}]}' | head -c 200
   ```
5. `shen-bank health` and confirm `keys=N`.
6. Tell the user to restart OpenCode (`opencode pair --remote` server side, or the
   TUI) so the new models load.

## Rules

- Never print full keys to the transcript; show `shen-bank key list` (masked).
- Keys files are `600`, dirs `700`. Do not loosen that.
- Rotation order = order in `KEYS="..."`; `key add` appends, `key set` replaces.
- If a provider returns 404 for a model id, that key is not entitled to it —
  remove the model from `models/<provider>.json` and re-run
  `shen-bank provider add <p> --base ... --force` (or edit and
  `shen-bank provider add <p> ... --force`). Do not disable rotation for it.
- `PROXY_MAX_WAIT_MS` in `~/.config/keybank/tuning/<p>-proxy.env` is the budget
  the bank waits inside a request; raise it for slow providers.
- If `shen-bank` says "port already used", pass `--port <free>`.

## Troubleshooting

| symptom | fix |
|---|---|
| `node: command not found` | `pkg install nodejs` (Termux) / `apt-get install nodejs` |
| provider DOWN | `shen-bank log <p>`; usually bad base URL or empty KEYS |
| 429 `key_bank_exhausted` | all keys cooling: add more keys or raise `PROXY_MAX_WAIT_MS` |
| models don't appear | restart OpenCode; check `shen-bank doctor` config path |
| cert mismatch (`altnames`) | upstream DNS/proxy problem, not the bank |
| config edit refused | `node <kb>/lib/jsonc-edit.js check <config>` to see the parse error |
