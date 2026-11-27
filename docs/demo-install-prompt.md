# Demo Install Prompt (macOS)

Business Insights is not signed with an Apple Developer certificate, so a
double-clicked `.dmg` will be blocked by macOS Gatekeeper. Instead of walking a
non-technical demo user through that, send them the prompt below — they paste it
into Claude Code and Claude does the whole install, including removing the
quarantine flag that triggers the warning.

## How to use this

1. Send the recipient the installer: `Business Insights-<version>-<arch>.dmg`
   (email, Drive, Dropbox — anything). They just need to download it; it will
   land in their `~/Downloads` folder.
2. Confirm they already have Claude Code installed and authenticated
   (`claude auth status`).
3. Send them the prompt in the code block below. They open Claude Code in any
   folder and paste it as their first message.
4. Tell them: Claude will ask permission to run a few commands — click
   **Yes / Allow** each time. The whole thing takes under a minute.

## The prompt to send

```
You're helping me install a macOS app called "Business Insights". I'm not
technical, so please handle everything yourself and explain what you're doing
in plain language. Don't ask me to run Terminal commands — you run them.

The installer is a .dmg file that was sent to me. It's in my Downloads folder,
with a name like "Business Insights-<version>-<arch>.dmg".

Please do this:

1. Find the Business Insights .dmg in ~/Downloads. If there are several, use the
   newest one. If the filename contains "arm64" or "x64", pick the one matching
   this Mac (run `uname -m`: "arm64" -> arm64, "x86_64" -> x64). If you can't
   find any matching file, stop and ask me where it is.
2. Mount the .dmg with `hdiutil attach`.
3. Copy "Business Insights.app" from the mounted volume into /Applications,
   replacing any existing copy. If /Applications can't be written to because of
   permissions, install it into the Applications folder inside my home folder
   instead, and tell me that's what you did.
4. Eject the mounted volume with `hdiutil detach`.
5. The app is not signed with an Apple Developer certificate, so macOS will
   block it from opening. Remove the quarantine flag so it opens normally:
   `xattr -dr com.apple.quarantine "<path to the installed Business Insights.app>"`
6. Launch the app with `open "<path to the installed Business Insights.app>"`.
7. Wait a couple of seconds, check the app is actually running (e.g. with
   `pgrep -f "Business Insights"`), and tell me it's done.

If anything fails, explain what went wrong in simple terms and what I should do.
```

## Why this works

Removing the `com.apple.quarantine` attribute is what gets past the Gatekeeper
warning. It works on every current macOS version — Sequoia (15), Tahoe (26),
and older — because it makes macOS treat the app as if it was never downloaded
from the internet, so the notarization check never runs. This is more reliable
than the UI bypasses Apple keeps changing: the old "right-click → Open" trick no
longer works on macOS Sequoia and later. Stripping the quarantine flag makes the
app open cleanly every time afterwards with no warnings.

Note: this does not replace proper code signing. On Apple Silicon the app must
still be at least ad-hoc signed to run at all (electron-builder does this by
default). For distribution to real clients, a Developer ID signature plus
notarization is the only durable fix.
