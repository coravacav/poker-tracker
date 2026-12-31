# Poker for iPhone

The host's companion to [Poker Tracker](../README.md): approve what players ask for, and record buy-ins, cash-outs and chips between players, on screen or by asking Siri. The rest of hosting (setup, counting chips, settling) stays in the web app.

## Pairing

The phone joins a shared game the way any second host device does, with a one-time link.

1. On the computer, share the game, open the sharing window, choose **Host**, then **Pair another host device**.
2. In the app, tap **Scan Pairing Code**, or paste the link. The iPhone's own Camera would open the web app instead, and use the link up.

A link works once, for 10 minutes, and each game needs a new one. The phone then has a secret of its own, in its Keychain. **Remove** on the computer, or **Stop Hosting Here** in the app, ends it. While a phone is paired, the computer shows the zoomed-in table view, and **Controls** there brings the rest back.

## Siri

| Say | What it does |
|---|---|
| "Approve Poker", "Approve Ana in Poker" | Reads out what is waiting, asks, and approves exactly that |
| "What's waiting in Poker" | Only reads it out |
| "Turn down requests in Poker" | Reads out, asks, and sends them back |
| "Buy in Ana in Poker" | Records the game's usual buy-in |
| "Record a transfer in Poker" | Asks who gave chips to whom, and how much |
| "Cash out Ana in Poker" | Asks how much, and marks Ana done for the night |
| "Undo in Poker" | Takes back the last entry this iPhone recorded |

**On iOS 27.3 with Apple Intelligence**, say it in your own words with "Poker" somewhere in it: "In Poker, Ana rebought for 40", "Jon gave me 20 in Poker". Siri picks the action and fills in the players and the amount. This is Apple's [Siri AI Developer Preview](https://developer.apple.com/documentation/appintents/siri-ai-developer-preview), which only works for builds signed for development.

- **It asks before it records**, unless you turn that off under **Using Siri**. It always asks before it approves or turns down.
- **It works while the iPhone is locked**, so that it can stay in a pocket. Anyone Siri listens to can use it. Each entry shows on the computer at once.
- **Disputed entries** and those waiting on another player's phone need a look, so they are only in the app.
- **Names** can be a little off: "John" finds Jon when there is no John. The question before recording says who it found.
- **Nothing is queued.** Without a connection it says so and records nothing. If the answer got lost on the way, it says to check the ledger.

The same actions are in Shortcuts, Spotlight and the Action button's settings.

## Building

Needs Xcode 27.3 and [XcodeGen](https://github.com/yonaskolb/XcodeGen), which makes the project from `project.yml`.

```sh
cd ios
xcodegen
open Poker.xcodeproj   # choose your team, then run
```

| From the environment, when `xcodegen` runs | |
|---|---|
| `SWARM_REVISION` | The commit, named in reports |
| `SWARM_DASHBOARD` | The `https` address of the dashboard whose machines take reports. Without it, there is no **Report Issue** and no shake to report |

`CONVEX_URL` in `project.yml` is the backend it talks to: the one poker.stefanbt.com uses.

## Tests

`PokerTests` needs nothing else. `PokerUITests` runs the app and its Siri intents on a table it makes in a Convex backend on this Mac, and skips without one. Start one in a checkout with no `.env.local`, so that it can't be the real one:

```sh
CONVEX_AGENT_MODE=anonymous bunx convex dev   # leave it running, on port 3210
cd ios && xcodegen
xcodebuild test -project Poker.xcodeproj -scheme Poker -destination 'platform=iOS Simulator,name=iPhone 17' DEVELOPMENT_TEAM=<team>
```

They have to be signed. They confirm by themselves, so what Siri asks out loud and how it hears names is only testable on a phone.

## How it is built

- `Sources/Core` is Foundation only: reading the room (`Room`, `Ledger`, `Pending`), and asking Convex over its HTTP API (`ConvexClient`, `HostTable`). Siri starts the app cold and gives it seconds, so there is no socket, and the screen asks every 3 seconds while it is open.
- `Sources/App` has the screens, and `Intents.swift` has what Siri does. Both go through `HostTable`.
- It has no rules of its own for the ledger. It sends the same actions as the web app's dialogs, and the room's server checks and applies them (`convex/lib/roomActions.ts`). When another host wrote first, it reads the room again and retries under the same action id, so nothing is recorded twice.
- `Report.swift` and `FeedbackView.swift` come from the Swarm app.
