# Storage Coach

**See what fills your Mac, understand it, and clean it safely. No paid cleaner app.**

Type `/storage-coach` in Claude Code. A page opens on your own computer with a dashboard, a chat window, and a clear explanation for everything it offers to remove.

![Storage Coach dashboard with chat, shown with sample data](docs/screenshot.png)

<sub>Screenshot uses sample data.</sub>

## What you get

- **Dashboard:** free space, what fills the disk, your biggest items, and free space over time.
- **Plain explanations:** every item says what it is and what happens if you remove it.
- **Chat:** ask "why is my Mac full?" and your assistant answers from the scan.
- **Report and history:** measured free space before and after, what was removed, and a button to open the Trash.
- **Investigate:** press a button and helper agents explain the part of the disk the scan does not clean. Read-only advice; it uses more of your AI plan. Afterwards you can unlock and tick some of what it explained: you approve each one, confirm in a macOS pop-up, and it goes to the Trash. Things advised Keep, and git projects holding anything not uploaded, can still be ticked after unlocking but carry a warning.

| Group | Examples | What happens |
|---|---|---|
| **Safe** | Developer tool caches, old installers | Caches are deleted. Installers go to the Trash. |
| **Careful** | `node_modules`, `.venv`, `.next` | Deleted. Reinstall before running that project. |
| **Yours** (risky) | Large items inside Pictures, Documents, Downloads and others; photo libraries; virtual computers | Locked: view only. If you unlock it, you approve each item, macOS asks once more, and it moves to the Trash. |

## Look

Warm paper colours, an AI-generated linen still-life, and a doodle chat wallpaper. Fonts (Instrument Serif, Bricolage Grotesque, [SIL Open Font License](assets/FONTS-LICENSE.txt)) are bundled, so the page loads nothing from the internet.

## Install

Needs macOS, [Node.js](https://nodejs.org) 18.15 or newer, and [Claude Code](https://claude.com/claude-code).

```sh
git clone https://github.com/momenrashad/storage-coach.git
node storage-coach/install.mjs
```

Open a new Claude Code session and type:

```
/storage-coach
```

The first scan can take a few minutes.

**Update:** `git -C storage-coach pull && node storage-coach/install.mjs`
**Remove:** `node storage-coach/install.mjs --uninstall`

## Safety

- Nothing is ticked for you.
- Clean first checks what is in use, then asks you to confirm.
- You answer one card per item: Approve, Skip, Approve all remaining, or Stop. Nothing is removed until every card is answered, and risky items are always shown.
- Your own files start locked every time, need a click in a pop-up drawn by macOS, and only go to the Trash.
- Never removable: whole standard folders (Desktop, Documents and the like), your Library as a whole, passwords and security keys, and cloud-synced storage.
- If files belong to the administrator, macOS asks for your password in its own window. Storage Coach never sees it, and uses it only to give those files back to you.
- Items in use are skipped. If that cannot be checked, nothing is removed.
- A project folder is offered only if it can be rebuilt and holds no files saved in git.
- Fixed rules in [`core.mjs`](core.mjs) decide what can be removed. The page and the assistant cannot add to them.
- **Deleted caches and project parts cannot be undone.** Read the item before you tick it.

## Privacy

The page runs only on your computer, behind a secret link. There is no account and no tracking. Chat messages and questions go to your AI assistant, which can see the scanned folder names and sizes. If you press Investigate, its helper agents also look inside the listed folders. Free space history stays in `~/.storage-coach/`.

## Limits

- macOS only. Windows is not supported yet.
- Sizes mean "up to": files can share disk space, so trust the measured result.
- The scan covers common developer caches, installers, project folders and a few personal folders. The rest of the disk shows as "System, apps and other".
- Without an assistant, `node server.mjs serve --open` shows the page, but chat is not answered.

## Contributing

Knows a folder that is safe to remove? Open a pull request with the rule and a test for it.

```sh
node --test
```

## Author

[Momen Rashad on LinkedIn](https://www.linkedin.com/in/momenrashad)

## License

[MIT](LICENSE)
