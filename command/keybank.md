---
description: Manage the local key-bank (providers, keys, rotation, health)
---
The user invoked /keybank with: `$ARGUMENTS`

Follow the `shen-keybank` skill.

1. Run `shen-bank doctor` (and `bash ~/.config/keybank/bin/../install.sh --yes` only
   if `shen-bank` is not found — the skill assets path is the folder containing this
   command's skill).
2. Interpret the arguments:
   - empty / "status" → run `shen-bank status` and `shen-bank health`, then summarise
     which providers are up, how many keys each has, and any active cooldowns.
   - "add <provider> <baseURL>" → `shen-bank provider add <provider> --base <baseURL>`
     (add `--catalog <provider>` if a catalog with that name exists), then ask for the
     key(s) if not provided.
   - "key <provider> <key...>" → `shen-bank key add <provider> <key...>`.
   - "models <provider>" → `shen-bank models sync <provider>`.
   - "restart [provider]" / "log <provider>" → corresponding command.
3. Never echo full API keys. Report masked values only (`shen-bank key list`).
4. Finish by telling the user to restart OpenCode so the model list reloads.
