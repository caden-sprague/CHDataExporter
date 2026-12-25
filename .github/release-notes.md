### Run it — no Node, no install

**macOS** — `chsync-macos-arm64` (Apple silicon) / `chsync-macos-x64` (Intel):

```sh
chmod +x chsync-macos-x64
xattr -d com.apple.quarantine chsync-macos-x64 2>/dev/null  # first-launch Gatekeeper
./chsync-macos-x64 ui
```

> Double-click opens TextEdit? The browser strips the exec bit — the `chmod +x` fixes it,
> or use the `.zip` (permissions preserved) instead of the raw binary.

**Windows** — `chsync-windows-x64.exe`: double-click it. That's the app: a console opens
and your browser lands on the UI. (`SmartScreen` may ask about an unknown publisher —
More info → Run anyway.) The command line also works: `.\chsync-windows-x64.exe ui`.

**Linux** — `chsync-linux-x64` / `-arm64`: `chmod +x chsync-linux-x64 && ./chsync-linux-x64 ui`.

The flow: **scan your library → swap `manifest.json` with a friend → pull the difference.**
Downloads come from enchor.us; charts that aren't public end up in a "ask your friend" list.
