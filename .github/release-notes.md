### Run it — no Node, no install

**Grab the `.zip` for your OS** — it has the executable bit set correctly (plain downloads
lose it, which is why they open in TextEdit) and unpacks ready to run. Always use the zip.

**macOS** — `chsync-macos-arm64.zip` (Apple silicon) / `chsync-macos-x64.zip` (Intel):

```sh
unzip chsync-macos-x64.zip
xattr -d com.apple.quarantine chsync-macos-x64 2>/dev/null  # first-launch Gatekeeper
./chsync-macos-x64 ui
```

**Windows** — `chsync-windows-x64.zip`: unpack, double-click `chsync-windows-x64.exe`.
A console opens and your browser lands on the UI (`SmartScreen` → More info → Run once).

**Linux** — `chsync-linux-x64` / `-arm64`: unzip, `chmod +x chsync-linux-x64 && ./chsync-linux-x64 ui`.

The flow: **scan your library → swap `manifest.json` with a friend → pull the difference.**
Downloads come from enchor.us; charts that aren't public end up in a "ask your friend" list.
