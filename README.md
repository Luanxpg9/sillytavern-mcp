# SillyTavern MCP server

An [MCP](https://modelcontextprotocol.io) server that lets Claude, or any MCP
client, work inside your local [SillyTavern](https://github.com/SillyTavern/SillyTavern).
It can create and edit characters, add lore to World Info lorebooks, read
one-on-one and group chats, and search chat memories stored by Vector Storage.

Everything goes through SillyTavern's own HTTP API, the same one the browser
uses. The server never edits SillyTavern's files directly.

Example requests once it's connected:

> "Create a rival swordsman for my world and link him to the Eldoria lorebook."
>
> "Read the last 30 messages of my group chat and add any new places to the lore."
>
> "Search my chats for what the king said about the dragon."

## Tools

| Tool | What it does |
|---|---|
| `list_characters`, `get_character` | List the characters, or read a full card |
| `create_character`, `update_character` | Add a character, or change some of its fields (the rest are kept) |
| `list_worlds`, `read_world` | List lorebooks and read their entries, with an optional search |
| `add_entry`, `update_entry` | Add lore, or edit, append to or disable an entry |
| `list_chats`, `read_chat` | List character and group chats, and read their latest messages |
| `search_memories` | Search chats by meaning through Vector Storage (read-only) |
| `generate_image` | Draw a character with ComfyUI and save it to their gallery or as their card picture |

## Safety

- **Local only.** It refuses to start unless `ST_URL` points to this computer.
- **Backups.** Before every change it saves a copy to `backups/`:
  - characters as an importable `.png` card plus the raw `.json`
  - lorebooks as `.json`
- **No deletes.** There are no delete tools. A lore entry can only be disabled.
- **No renames.** `update_character` does not rename characters, because a
  rename moves files and chats.
- **One write at a time.** Each change rewrites a whole card or lorebook, so
  changes are queued and cannot overwrite each other.
- **Read-only memories.** `search_memories` only uses Vector Storage's search
  route, never insert, delete or purge. It only searches chats that
  SillyTavern lists.
- **Local ComfyUI only.** `generate_image` refuses a ComfyUI address that
  is not on this computer.

## Requirements

- [Node.js](https://nodejs.org) 20 or newer
- SillyTavern running on the same computer. Tested with 1.19.1.

## Setup

1. Download or clone this repository:

   ```
   git clone https://github.com/Luanxpg9/sillytavern-mcp.git
   ```

2. Start SillyTavern.
3. On Windows, double-click `Start.bat`. It installs the packages and checks
   that the server can reach SillyTavern. On other systems, run `npm install`
   and then `node index.js --check`.

You don't need to keep a window open afterwards. Your MCP client starts the
server itself, in the background, whenever it needs it.

### Claude desktop app

1. Open **Settings → Desktop app → Extensions → Local MCP servers → Edit
   config**. This opens `claude_desktop_config.json`.
2. Add the server under `mcpServers`, using the full path to `index.js`. On
   Windows, write each `\` as `\\`:

   ```json
   {
     "mcpServers": {
       "sillytavern": {
         "command": "node",
         "args": ["C:\\path\\to\\sillytavern-mcp\\index.js"]
       }
     }
   }
   ```

3. Quit Claude fully, including the tray icon, and reopen it. `sillytavern`
   should appear under **Local MCP servers**.
4. With SillyTavern running, ask Claude to "list my SillyTavern characters".

### Claude Code

```
claude mcp add sillytavern -- node /path/to/sillytavern-mcp/index.js
```

## Settings

Set these under `"env"` in the MCP config entry.

| Variable | Default | Meaning |
|---|---|---|
| `ST_URL` | `http://127.0.0.1:8000` | SillyTavern's address. `localhost` is changed to `127.0.0.1`, because Node may look up `localhost` as IPv6 while SillyTavern listens on IPv4. |
| `ST_BACKUP_DIR` | `backups` next to `index.js` | Where backups go |

If SillyTavern uses basic auth or user accounts with passwords, the server
can't log in. It works with SillyTavern's default local setup, which has the
whitelist on and no login.

## Searching memories

`search_memories` uses SillyTavern's **Vector Storage** extension:

- Turn on **Enabled for chat messages** in its settings.
- Vectorize a chat by opening it in SillyTavern, or with **Vectorize All**.
- The search uses the embedding source chosen in Vector Storage. With the
  default local **Transformers** source, searches run on your computer and are
  free. With a paid API source, such as OpenAI, each search is billed by that
  provider.
- Vector Storage stores messages in small chunks. Each result gives the
  matching chunk, the full message it came from, and who said it.

## Generating images

`generate_image` uses SillyTavern's **Image Generation** extension settings,
the same way the extension does:

- Set the source to **ComfyUI**, and keep ComfyUI running. Other sources
  are not supported yet.
- It uses your workflow, model, size, sampler, steps, style prefix and
  negative prompt, plus the character's own image prompt if you saved one.
- `save_as` picks where the image goes:
  - `gallery` adds it to the character's gallery and changes nothing else.
  - `avatar` replaces the card picture. The card is backed up first, and its
    text is kept.
- Claude writes the prompt from the character's description and gets a small
  preview back, so it can check the result.

## Good to know

- **Reload SillyTavern (F5) after a change.** An open tab still holds the old
  card or lorebook. If you save from that tab, it overwrites the change.
- **Restoring a backup.** Import the backup `.png` card in SillyTavern, or copy
  a lorebook `.json` back into
  `SillyTavern/data/default-user/worlds/`.
- New characters get SillyTavern's default portrait.
- Saving a character linked to a lorebook refreshes the lorebook copy inside
  its card. SillyTavern itself does the same.

## License

[MIT](LICENSE)
