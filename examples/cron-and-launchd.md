# Automated Daily Scheduling

Keep scheduled runs to at most **once per day**, and avoid **05:00 to 07:00 JST** (Konami's routine e-amusement maintenance window).

## Recommended Setup: Always-On Local Bridge + Extension Daily Alarm

Run `npm run serve` (`http://127.0.0.1:7573`) as a lightweight background service on login, then turn on **每天自動抓取** in the Chrome Extension popup (`12:30` local time).

Save to `~/Library/LaunchAgents/com.user.bemani-bridge.plist` (replace `/PATH/TO/bemani-scraper` and your `node` path from `which node`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.user.bemani-bridge</string>
  <key>WorkingDirectory</key>
  <string>/PATH/TO/bemani-scraper</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>src/cli.mjs</string>
    <string>serve</string>
    <string>--port</string>
    <string>7573</string>
    <string>--notify-on-expire</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/PATH/TO/bemani-scraper/out/bridge.stdout.log</string>
  <key>StandardErrorPath</key>
  <string>/PATH/TO/bemani-scraper/out/bridge.stderr.log</string>
</dict>
</plist>
```

Load or unload:

```bash
launchctl load ~/Library/LaunchAgents/com.user.bemani-bridge.plist
launchctl unload ~/Library/LaunchAgents/com.user.bemani-bridge.plist
```

## Notes on Konami Session Expiry

- Because requests execute inside your regular browser, no WebDriver or automation flags are exposed during login.
- If your browser session expires after prolonged inactivity, `bemani-scraper` stops immediately with exit code `10` (`login_expired`) without hammering Konami. Open `https://p.eagate.573.jp/gate/p/login.html` in Chrome and sign in again.
