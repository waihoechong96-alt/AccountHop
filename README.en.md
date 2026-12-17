# AccountHop

[中文](README.md)

Switch between **your own** accounts in the **ChatGPT desktop app** (with Codex) in one click, without logging out and back in. Works on Ubuntu, macOS (Apple silicon / Intel) and Windows 10/11. The interface is in English and Chinese: it follows your system language, and you can change it in Settings → 语言 / Language.

> **Unofficial.** This project is not affiliated with, endorsed by or supported by OpenAI. ChatGPT and Codex are trademarks of OpenAI and are used here only to say which software this tool works with.
> Use it only for **your own** accounts and follow OpenAI's terms of use (no account sharing, no getting around usage limits).

## Install

Download the package for your system from **Releases**:

| Package | For | Install |
|---|---|---|
| `AccountHop-linux-x64.tar.gz` | Ubuntu (official ChatGPT .deb) | see below |
| `AccountHop-mac-arm64.zip` | Apple silicon Mac | unzip, then run `bash install-mac.sh` in Terminal |
| `AccountHop-mac-x64.zip` | Intel Mac | same |
| `AccountHop-windows-x64.zip` | Windows 10/11 (Microsoft Store ChatGPT) | unzip, double-click `install.cmd` |

`SHA256SUMS.txt` lists the checksum of every package. The packages are not notarized (macOS) or code-signed (Windows) yet: on Windows choose "More info" → "Run anyway" if SmartScreen appears.

Ubuntu:

```bash
mkdir -p ~/.local/share && tar -xzf AccountHop-linux-x64.tar.gz -C ~/.local/share
cd ~/.local/share/accounthop && ./install-desktop.sh
```

On Ubuntu 24.04 the script uses sudo once to add an AppArmor profile for its bundled Electron (the same kind the official ChatGPT package ships), because unprivileged user namespaces are restricted by default.

## How it works

- **Shared history.** Every account uses the same Codex folder (`~/.codex`), so conversations, projects and settings are visible from all accounts. Only the login (`~/.codex/auth.json`) is swapped.
- **One copy of each login.** On a switch AccountHop closes ChatGPT normally, moves the current login into its own data folder, moves the target account's login in, and starts ChatGPT again. Logins are moved, never copied, so refresh tokens never go stale.
- **Window data per account.** On Ubuntu each account runs ChatGPT with its own `--user-data-dir`. On macOS and Windows the official data folder is swapped as a whole, with a small marker file recording which account it belongs to, so opening ChatGPT from the Dock or Start menu always uses the last account you switched to.
- Switching is refused while the Codex CLI in a terminal or the VS Code Codex extension is using the same login.

## Privacy

- No network access, no telemetry, no auto-update. Nothing leaves your computer.
- Logins are only moved between `~/.codex` and AccountHop's data folder on your machine, readable only by you.
- Quota, task, search and usage views only read the local Codex records.
- Settings → Diagnostics contains paths and process state only, never login data.

## Build from source

```bash
npm install
npx electron --no-sandbox .
cd test && ELECTRON_RUN_AS_NODE=1 ../node_modules/electron/dist/electron --test platform.test.js codex-data.test.js
python3 packaging/build.py <folder with the official Electron release zips>
```

## License

[MIT](LICENSE). Provided "as is", without warranty of any kind. You are responsible for any consequences of switching accounts with it, including having to log in again, data loss or account restrictions.
