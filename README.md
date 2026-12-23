# Remote Sessions

Open conversations from other Pis in the Coding sidebar alongside local sessions.
Each Pi keeps its own projects, models, files and workers. A run started on a
remote Pi continues when the local Pi disconnects.

## Install and pair

Use Pi Roam 1.10 or 1.11 on both ends. Install the same plugin revision on
each Pi. The pinned Quick Session component contract comes from a GitHub
tarball. With npm 12, add `--allow-remote=root` to `npm ci` to allow that
direct dependency for this command only. The host supplies Pi Roam itself.

From a checkout on each machine, with that Pi running:

```sh
npm ci --omit=dev --legacy-peer-deps --ignore-scripts
pi-roam plugin install "$PWD"
```

The local Pi's **server** must be able to reach the remote Pi at a trusted
HTTPS origin, for example `https://studio.example.com`. Use a direct address
with a valid certificate and a host accepted by the remote Pi. A reverse proxy
must preserve the admitted host, forward the plugin's POST requests without
redirects and not log request or response bodies.

1. On the **remote** Pi, open Coding → Remote sessions → settings → **Create code**.
   A code works once, expires after five minutes and replaces any earlier code
   you created. Keep it private.
2. On the **local** Pi, open **Pair a Pi** or Remote sessions → settings.
   Enter a display name for the remote Pi, its HTTPS address, a name to show
   the remote owner and the invitation code. Choose **Connect**.
3. Repeat for more Pis. Pairing is one-way. To allow access in the opposite
   direction, create a separate invitation on the other Pi.

Only pair with a trusted owner. A pairing grants access to the inviting owner's
sessions, including the ability to start work on their machines. It does not
grant a general Pi sign-in. Credentials are stored in Pi Secrets; the granting
Pi keeps a verifier. **Revoke** on the granting Pi stops future requests.
**Forget** on the connecting Pi removes its local pairing, rules and cached list.

## Use

Choose **New** in Coding. **This Pi** keeps the native local composer.
Select a paired Pi beside the model picker to use that Pi's projects, models
and defaults. **+** beside a remote Pi starts at Global. **+** beside a
remote project and **New session here** in a session's menu preselect the
project. Nothing is created until you send. The first message names the session.

Plain text follows the Pi selector. Remote drafts and attached images stay in
page memory, not on disk. Remove local chips or attachments before switching
to another Pi, and remote images before returning to This Pi. If the destination
already has a draft, open it from the sidebar rather than overwriting it.
If a first send isn't confirmed, check the remote sidebar before retrying.

With a [Quick Session](https://github.com/rolandkakonyi/pi-roam-quick-session)
build supporting project sources, **Cmd+K** (**Ctrl+K**) → **New session in
project…** also searches by remote project or Pi name. Remote picks share
the five recent destinations with local projects. Quick Session saves their
IDs on the device. Offline destinations are disabled. The sidebar shortcuts
and Pi selector work without Quick Session enabled.

Expand a Pi and a project to open a conversation. Each conversation has a
local Pi address. Back, Forward and reload work across local and remote sessions.
The address identifies the pairing and session, but grants no access.

Open a session row’s **…** menu, right-click the row or press Shift+F10
while it has focus. Pin or unpin it for the granting owner, rename it,
stop a running agent or confirm an archive. Pinned sessions sort first
within each remote project. Settings, sharing, moving and deletion open
on the originating Pi, which may require a separate sign-in.

Use the model and thinking controls below the message field. The Pi name on
the right opens **Rename**, **Archive** and **Close**. The conversation shows
Markdown, code, tool activity and images. You can send a follow-up, steer
or stop a run. Attach up to four PNG, JPEG, GIF or WebP images (6 MiB total).
Consecutive tool calls share an activity row. Expand it for tool names and
statuses. Tool arguments, raw text results and private reasoning stay on the
originating Pi. Open that Pi for its full steps view and other tools.

For red and green diff highlighting in replies, install and enable
[Pi Roam Diff Support](https://github.com/rolandkakonyi/pi-roam-diff-support)
on the **connecting Pi**. It styles the displayed text without reading a
repository on either machine.

Assistant replies can preview image files from the remote session, for example
`![Plot](plot.png)` or a backticked path. Select a thumbnail to zoom, browse
or download. The originating Pi resolves relative paths against the main
conversation's current folder and absolute paths on its machine. It reads
the current files using the granting owner's file permissions. Only pair
with someone you trust to see images referenced in those replies.

The first eight distinct PNG, JPEG, GIF, WebP, AVIF, BMP or ICO references
per reply are eligible, up to 6 MiB per file. Missing or invalid images are
skipped. Previews never fetch external URLs and are not available through
delegated agent tools. Reopen the session to refresh changed files.

The sidebar polls for changes and reconnects automatically. When a Pi is
offline, its actions are disabled. The local index keeps only project and
session IDs, names, pins and last-known status. Viewing a conversation does not
save a local copy. The panel refreshes while visible, about once per second
during a run.

## Terminal, Files and Changes

Choose a tab above the chat. Wide windows show the pane beside the chat;
on smaller screens select **Chat** to return. On the **granting Pi**,
open Remote sessions → settings → **Pis with access to my sessions**.
Two independent switches start off for every pairing. Neither grants
access through the delegated agent tools. The plugin does not save these
panes' contents in the local index.

**Share Files and Changes** lets the paired owner:

- Browse the main conversation’s working folder, including hidden files.
  Links outside that folder are not followed. Preview UTF-8 text up to
  1 MiB and supported raster images up to 6 MiB. Select **Open diff** to
  inspect a changed file.
- Review the repository containing that folder, which can include sibling
  folders. The originating Pi needs a version control backend such as Git.
  Git combines staged, unstaged and untracked changes in one working diff.
  Select a line number and **Save draft** to leave a native review comment
  as the granting owner. Finish the review on that Pi. Nothing is sent to
  the agent automatically.

**Allow Terminal** grants interactive shell access as the machine account.
It requires the granting owner’s native machine Use permission and is **not**
confined to the session folder. Only enable it for a trusted pairing.

Select **Start terminal** to run a shell in the main conversation’s folder.
There is one shell per pairing and session, separate from Pi’s own terminal
list. Leaving the tab or disconnecting does not stop it. Reopen **Terminal**
to reattach, with up to 256 KiB of output replayed from memory. After a
connection failure, check the output before retyping a command. Input is
not retried automatically.

Use **End terminal** to close the shell. Revoking the pairing or turning
off **Allow Terminal** on the granting Pi closes its shells. Local **Forget**
alone does not notify the other Pi. Shells do not survive session archival,
a restart of the originating Pi or a reload of its plugin.

## Remote Inbox

On the **granting Pi**, open Remote sessions → settings → **Pis with access
to my sessions**. Turn on **Share Inbox** for a trusted pairing. It starts
off, is independent of agent access and can be turned off without revoking
session access.

On the **connecting Pi**, select **Inbox** under that Pi in the sidebar.
The count and list show pending requests the granting owner can still answer.
You can also respond directly on the request card in the remote conversation
that raised it. In either view, answer a question with text or an offered
choice, or decline it. Decisions are recorded as the granting owner and may
appear in that conversation. Never enter credentials or secrets.

**Allow Admin decisions** is a separate switch under **Share Inbox** on the
granting Pi. Enable it only if the paired owner should be able to grant agents
temporary Admin on this Pi. Review the agent, reason and requested scope in
either view. Grant at the requested place or narrow it to the asking session.
Choose 15 minutes, 1 hour, 4 hours or 1 day, then confirm, or decline instead.
Granting above the session makes it private. Turning off Inbox sharing resets
the Admin switch; it does not cancel an existing elevation.

Sign-ins, resource creation and other custom forms show only the request type
and source. Use **Open on …** for the original form, other Admin options or
Inbox history. The originating Pi may require you to sign in.

The plugin does not cache Inbox contents or counts on disk. Delegated agents
cannot list or respond to Inbox requests through the plugin.

## Agent access

Disabled by default for each paired Pi. In Remote sessions → settings,
enable access globally or choose a local project or session under **Local
overrides**. The nearest explicit choice wins. The server checks access again
on each request and refuses delegation if a non-owner has access to the
calling session or its agent.

In an eligible local session, type `@` and search for a remote session by
title, project or Pi. The mention identifies the peer and session; it does
not include a transcript. Main agents can list peers and sessions, read text,
create sessions, send messages and stop runs. They cannot change pairings,
pin, rename or archive sessions. Messages they send are attributed to a remote
agent, not a person.

**Privacy:** mentions, tool results and quoted material can remain in the
local session's history. Sharing that session later can expose those records,
even though new delegated requests are blocked.

## Development

Use Node.js 26.15.1 or later and OpenSSL with `req -addext` for the
loopback HTTPS fixture. Run `npm ci --ignore-scripts`, `npm run check` and
`npm test`. Tests use isolated Pis and a simulated model provider. To include
the browser tests, set `PI_ROAM_BROWSER_TESTS=1` and
`CHROMIUM_BIN` to the path of a Chromium executable when running `npm test`.
