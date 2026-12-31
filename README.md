<img src="public/icon-192.png" align="right" width="84" alt="">

# Dereks Wand

Write a request, quote the part of a reply you want to come back to, then keep going in the same conversation on the Mac, phone or web. The Desk brings together rooms from Codex, Claude Code, Antigravity and a direct API client.

Try **New spell** twice. Start two drafts in the same folder. Find them under **Unsent Drafts**, return to the first and write on both sides of the fixed `(`. The line separates carefully chosen words from a tangent. **Cast** sends both. To respond to a passage, select it in a reply and quote it into the next draft.

This checkout contains the Mac server, browser interface, native clients and tests. Older names such as Think still appear in the project, storage paths and URL scheme.

## Start on your Mac

**Use a trusted, single-user Mac.** The server trusts its local client and can read work folders and conversation history. A paired client can submit work to agents with the Mac account’s permissions. Some adapters can run commands and change files without an approval prompt. Treat a pairing link like a password. Keep the local port off public networks.

Use Node.js 22.16 or newer with npm. From the root of this checkout run the following.

```sh
npm ci
npm test
mkdir -p "$HOME/Developer"
npm start
```

Open [the Desk](http://127.0.0.1:4788/) on the same Mac. The browser includes [Poetical](http://127.0.0.1:4788/poetical/), also available [independently as PoeticI](https://github.com/derekbreden/poetici).

- `THINK_ROOT_DIR` selects the workspace. It defaults to `~/Developer`. Agents may have access outside it.
- `THINK_STATE_DIR` defaults to `~/.local/state/think`. Keep it private and run only one server per state directory. It holds drafts, attachments, recordings, pairing grants and activity records. Don't point a test server at an existing installation.
- `THINK_PORT` defaults to 4788 on loopback. Phone access requires a separately configured trusted HTTPS endpoint. Set `THINK_PUBLIC_URL` to that origin for pairing. This setting alone does not provide networking or TLS.
- The browser starts with optional activity history paused. **Resume history** under Devices enables logging of taps, visible portions of messages and draft revisions including discarded edits. Normal draft sync and the record of sent orders work independently.

## Connect only the services you need

The Desk can open without provider accounts. To send a request, install and authenticate a local engine or configure the direct API client. Sending work or transcribing speech may transmit text, attachments or voice to a provider and incur charges.

| Feature | Local dependency |
| --- | --- |
| Codex | Codex for Mac or an app-server compatible executable selected with `THINK_CODEX_BIN` |
| Claude Code | Claude desktop or the authenticated CLI at `~/.local/bin/claude` |
| Antigravity | Authenticated CLI at `~/.local/bin/agy` |
| Direct API and voice | Your own provider keys through `~/.local/bin/lockbox` |
| Book, recall and earlier readings | Optional [harness](https://github.com/derekbreden/harness) vocabulary and local transcript index. Personal reviews can live outside Git via `THINK_SPELL_READINGS`. |

The default tests use temporary data. The Codex handoff check can use an installed local binary with a simulated model. Live tests stay off unless `THINK_LIVE_TESTS=1`. Those tests can read real sessions, create and clean up test conversations, run commands and use paid accounts.

**Car Trip Mode** is optional. The [Mac helper installer](scripts/install-lid-helper.sh) changes system sleep settings, installs a boot reset and grants passwordless access to three fixed sleep commands. Review it before deciding to install it. The server and builds work without it.

## Native clients

Build on a Mac with Xcode, Swift 6 and the iOS SDK. The iPhone and iPad targets require iOS 17 or later. The Mac app requires macOS 14 or later. The apps share `glass/`, `native/` and the local `ThinkCore` package. Keep the checkout together, including `tests/fixtures/`.

From the repository root, run the offline tests and build the Mac app.

```sh
swift test --package-path ios/Packages/ThinkCore -j 2
./wand-macos/scripts/build-macos.sh
```

The script signs a local copy at `wand-macos/.build/Dereks Wand.app`. A repeat build replaces that copy. Start the server before opening the app. The Mac client trusts the service on `http://127.0.0.1:4788` and stores custom connection settings, including an optional token, in the current user’s preferences. Use only a Mac and server you control.

Install XcodeGen for the iOS project. To check the app, Share extension and Live Activities without signing or connecting a phone, run this from the repository root.

```sh
cd ios
xcodegen generate
xcodebuild -project Think.xcodeproj -scheme Think -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath .build/Xcode \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

For a device, replace `com.example.think` with your own identifier throughout `ios/` and regenerate the project. Select your team for all three targets. Enable the same registered App Group for the app and Share extension. The app also declares development push notifications. Use your own APNs setup for remote alerts. Keep signing keys and pairing links out of Git.

Use **Pair Phone & Devices** on the Mac and scan the QR code from the iOS app or paste the full link. It must point to your own trusted server at an address reachable from the phone. A phone’s loopback address points back to the phone. `wand.example.com` is a placeholder. The phone stores pairing credentials in its Keychain.

Ordinary drafts sync to the server. **Remember taps and draft revisions** starts off on fresh native installations. Enabling it records gestures, visible regions and edits including unsent words. The client queues these locally and sends them to the Mac. Find **Private history** in Settings on Mac or Paired Devices on iOS. Turning it off leaves earlier records in place.
