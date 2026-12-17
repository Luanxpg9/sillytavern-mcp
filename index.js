#!/usr/bin/env node
// SillyTavern MCP server: lets Claude read and edit characters, lore (World Info)
// and chats through the running SillyTavern's own HTTP API.
//
// Safety rules:
//   1. Only connects to SillyTavern on this PC (localhost).
//   2. Saves a backup before changing anything (see ./backups).
//   3. Has no delete tools.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// "localhost" can resolve to IPv6 (::1) in Node, while SillyTavern listens on IPv4 by
// default, so it is swapped for 127.0.0.1.
const ST_URL = (process.env.ST_URL || 'http://127.0.0.1:8000')
    .replace(/\/+$/, '')
    .replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1');
const BACKUP_DIR = process.env.ST_BACKUP_DIR || path.join(HERE, 'backups');

// ---------------------------------------------------------------------------
// Rule 1: local SillyTavern only
// ---------------------------------------------------------------------------
{
    const host = new URL(ST_URL).hostname;
    const local = ['localhost', '127.0.0.1', '::1', '[::1]'];
    if (!local.includes(host)) {
        console.error(`Refusing to start: ST_URL must point to this PC (localhost), got "${host}".`);
        process.exit(1);
    }
}

// ---------------------------------------------------------------------------
// SillyTavern HTTP client (CSRF token + session cookie)
// ---------------------------------------------------------------------------
let session = null; // { token, cookie }

async function openSession() {
    let res;
    try {
        res = await fetch(`${ST_URL}/csrf-token`);
    } catch (err) {
        throw new Error(`Cannot reach SillyTavern at ${ST_URL} (${err.cause?.code ?? err.message}). Is it running? (Start.bat)`);
    }
    if (!res.ok) throw new Error(`SillyTavern refused the session (HTTP ${res.status}).`);
    const { token } = await res.json();
    const cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    session = { token, cookie };
    return session;
}

async function stPost(route, body = {}, { raw = false, retry = true } = {}) {
    const s = session ?? await openSession();
    let res;
    const form = body instanceof FormData; // file uploads go as multipart
    try {
        res = await fetch(`${ST_URL}${route}`, {
            method: 'POST',
            headers: {
                ...(form ? {} : { 'Content-Type': 'application/json' }),
                'X-CSRF-Token': s.token,
                ...(s.cookie ? { Cookie: s.cookie } : {}),
            },
            body: form ? body : JSON.stringify(body),
        });
    } catch (err) {
        session = null;
        throw new Error(`Cannot reach SillyTavern at ${ST_URL} (${err.cause?.code ?? err.message}). Is it running?`);
    }
    if (res.status === 403 && retry) {
        session = null; // token or session expired: get a new one, once
        return stPost(route, body, { raw, retry: false });
    }
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`SillyTavern ${route} failed: HTTP ${res.status} ${text}`.trim());
    }
    if (raw) return Buffer.from(await res.arrayBuffer());
    const text = await res.text();
    try { return JSON.parse(text); } catch { return text; }
}

// ---------------------------------------------------------------------------
// Rule 2: backups
// ---------------------------------------------------------------------------
function stamp() {
    return new Date().toISOString().replace(/[:.]/g, '-');
}

function safeName(s) {
    return String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

async function backupCharacter(avatar) {
    await fs.mkdir(BACKUP_DIR, { recursive: true });
    const base = path.join(BACKUP_DIR, `${stamp()}_character_${safeName(avatar.replace(/\.png$/i, ''))}`);
    // Full card JSON, exactly as stored in the PNG
    const full = await stPost('/api/characters/get', { avatar_url: avatar });
    await fs.writeFile(`${base}.json`, full.json_data ?? JSON.stringify(full, null, 2), 'utf8');
    // Importable PNG card (with portrait)
    const png = await stPost('/api/characters/export', { avatar_url: avatar, format: 'png' }, { raw: true });
    await fs.writeFile(`${base}.png`, png);
    return `${base}.png`;
}

async function backupWorld(name, data) {
    await fs.mkdir(BACKUP_DIR, { recursive: true });
    const file = path.join(BACKUP_DIR, `${stamp()}_world_${safeName(name)}.json`);
    await fs.writeFile(file, JSON.stringify(data, null, 4), 'utf8');
    return file;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const ok = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });

function tool(handler) {
    return async (args) => {
        try { return await handler(args); } catch (err) { return fail(err.message || String(err)); }
    };
}

async function allCharacters() {
    const list = await stPost('/api/characters/all');
    return Array.isArray(list) ? list.filter(c => c.name && c.avatar) : [];
}

/** Find a character by its name or its file name (e.g. "Seraphina" or "Seraphina.png"). */
async function findCharacter(nameOrFile) {
    const q = String(nameOrFile).trim().toLowerCase();
    const list = await allCharacters();
    const hit = list.find(c => c.avatar.toLowerCase() === q || c.avatar.toLowerCase() === `${q}.png`)
        ?? list.filter(c => c.name.toLowerCase() === q);
    if (hit && !Array.isArray(hit)) return hit.avatar;
    if (hit.length === 1) return hit[0].avatar;
    if (hit.length > 1) throw new Error(`Several characters are named "${nameOrFile}": ${hit.map(c => c.avatar).join(', ')}. Use the file name.`);
    throw new Error(`No character "${nameOrFile}". Known: ${list.map(c => c.name).join(', ')}`);
}

async function getFullCharacter(avatar) {
    return stPost('/api/characters/get', { avatar_url: avatar });
}

function characterView(c) {
    const d = c.data ?? c;
    return {
        file: c.avatar,
        name: d.name ?? c.name,
        description: d.description ?? '',
        personality: d.personality ?? '',
        scenario: d.scenario ?? '',
        first_mes: d.first_mes ?? '',
        mes_example: d.mes_example ?? '',
        alternate_greetings: d.alternate_greetings ?? [],
        creator_notes: d.creator_notes ?? '',
        system_prompt: d.system_prompt ?? '',
        post_history_instructions: d.post_history_instructions ?? '',
        tags: d.tags ?? [],
        creator: d.creator ?? '',
        character_version: d.character_version ?? '',
        world: d.extensions?.world ?? '',
        depth_prompt: d.extensions?.depth_prompt ?? null,
    };
}

async function listWorldNames() {
    const list = await stPost('/api/worldinfo/list');
    return Array.isArray(list) ? list.map(w => w.file_id) : [];
}

async function resolveWorld(name) {
    const names = await listWorldNames();
    const q = String(name).trim().toLowerCase();
    const hit = names.find(n => n.toLowerCase() === q);
    if (!hit) throw new Error(`No world "${name}". Known: ${names.join(', ')}`);
    return hit;
}

async function getWorld(name) {
    const data = await stPost('/api/worldinfo/get', { name });
    if (!data || typeof data !== 'object' || !data.entries) throw new Error(`Could not read world "${name}".`);
    return data;
}

function entryView(e) {
    return {
        uid: e.uid,
        title: e.comment ?? '',
        keys: e.key ?? [],
        secondary_keys: e.keysecondary ?? [],
        always_on: !!e.constant,
        disabled: !!e.disable,
        order: e.order,
        content: e.content ?? '',
    };
}

// Defaults matching a new entry made in SillyTavern's own editor.
function newEntryTemplate() {
    return {
        uid: 0, displayIndex: 0, comment: '', key: [], keysecondary: [], content: '',
        constant: false, vectorized: false, selective: true, selectiveLogic: 0, addMemo: true,
        order: 100, position: 0, disable: false, excludeRecursion: false, preventRecursion: false,
        delayUntilRecursion: false, probability: 100, useProbability: true, depth: 4, group: '',
        groupOverride: false, groupWeight: 100, scanDepth: null, caseSensitive: null,
        matchWholeWords: null, useGroupScoring: null, automationId: '', role: null, sticky: 0,
        cooldown: 0, delay: 0, ignoreBudget: false, matchPersonaDescription: false,
        matchCharacterDescription: false, matchCharacterPersonality: false,
        matchCharacterDepthPrompt: false, matchScenario: false, matchCreatorNotes: false,
        outletName: '', triggers: [], characterFilter: { isExclude: false, names: [], tags: [] },
    };
}

// Write tools run one at a time. Each one reads a whole card or lorebook, changes it and
// writes it back, so two at once could overwrite each other's changes.
let writeQueue = Promise.resolve();
function writeTool(handler) {
    const run = tool(handler);
    return (args) => {
        const result = writeQueue.then(() => run(args));
        writeQueue = result.catch(() => {});
        return result;
    };
}

const RELOAD_NOTE = 'Reload SillyTavern in the browser (F5) before editing there, so an old tab does not overwrite this change.';

// ---------------------------------------------------------------------------
// Server and tools
// ---------------------------------------------------------------------------
const server = new McpServer({ name: 'sillytavern', version: '1.1.0' });

// Shared character fields (all optional; used by create and update)
const characterFields = {
    description: z.string().optional().describe('Main description: looks, background, role. Supports {{char}} and {{user}}.'),
    personality: z.string().optional().describe('Short personality summary.'),
    scenario: z.string().optional().describe('The situation the chat starts in.'),
    first_mes: z.string().optional().describe('The greeting: first message the character sends.'),
    mes_example: z.string().optional().describe('Example dialogue, using <START> blocks.'),
    alternate_greetings: z.array(z.string()).optional().describe('Extra greetings to swipe between.'),
    creator_notes: z.string().optional().describe('Notes for humans; not sent to the model.'),
    system_prompt: z.string().optional().describe('Character-specific system prompt override.'),
    post_history_instructions: z.string().optional().describe('Character-specific jailbreak / post-history instructions.'),
    tags: z.array(z.string()).optional(),
    creator: z.string().optional(),
    character_version: z.string().optional(),
    world: z.string().optional().describe('Name of the World Info (lorebook) linked to this character, e.g. "Eldoria". Empty string to unlink.'),
    depth_prompt: z.string().optional().describe("Character's Note: text injected near the end of the chat."),
    depth_prompt_depth: z.number().int().min(0).optional().describe("How many messages from the end to insert the Character's Note (default 4)."),
};

server.registerTool('list_characters', {
    title: 'List characters',
    description: 'List every character in SillyTavern with a short description.',
    inputSchema: {},
}, tool(async () => {
    const list = await allCharacters();
    return ok(list.map(c => ({
        name: c.name,
        file: c.avatar,
        world: c.data?.extensions?.world || undefined,
        tags: c.tags?.length ? c.tags : undefined,
        description: (c.description ?? c.data?.description ?? '').slice(0, 160),
    })));
}));

server.registerTool('get_character', {
    title: 'Get character',
    description: 'Read all fields of one character card.',
    inputSchema: { name: z.string().describe('Character name or file name, e.g. "Seraphina" or "Seraphina.png".') },
}, tool(async ({ name }) => {
    const avatar = await findCharacter(name);
    return ok(characterView(await getFullCharacter(avatar)));
}));

server.registerTool('create_character', {
    title: 'Create character',
    description: 'Create a new character card (with the default portrait). Never overwrites: a name already in use gets a new file name.',
    inputSchema: { name: z.string().min(1).describe('Character name.'), ...characterFields },
}, writeTool(async (a) => {
    const existing = (await allCharacters()).filter(c => c.name.toLowerCase() === a.name.trim().toLowerCase());
    if (a.world) a.world = await resolveWorld(a.world);
    const body = {
        ch_name: a.name.trim(),
        description: a.description ?? '',
        personality: a.personality ?? '',
        scenario: a.scenario ?? '',
        first_mes: a.first_mes ?? '',
        mes_example: a.mes_example ?? '',
        creator_notes: a.creator_notes ?? '',
        system_prompt: a.system_prompt ?? '',
        post_history_instructions: a.post_history_instructions ?? '',
        tags: a.tags ?? [],
        creator: a.creator ?? '',
        character_version: a.character_version ?? '',
        alternate_greetings: a.alternate_greetings ?? [],
        world: a.world ?? '',
        talkativeness: 0.5,
        fav: 'false',
        depth_prompt_prompt: a.depth_prompt ?? '',
        depth_prompt_depth: a.depth_prompt_depth ?? 4,
        depth_prompt_role: 'system',
    };
    const file = await stPost('/api/characters/create', body);
    if (!file || typeof file !== 'string') throw new Error('SillyTavern did not return a file name for the new character.');
    const note = existing.length ? ` Note: a character named "${a.name}" already existed, so this one was saved as ${file}.` : '';
    return ok(`Created "${a.name}" as ${file}.${note} Reload SillyTavern (F5) to see it in the list.`);
}));

server.registerTool('update_character', {
    title: 'Update character',
    description: 'Change fields of an existing character. Only the fields you pass change; the rest stay as they are. A backup is saved first. Cannot rename.',
    inputSchema: { name: z.string().describe('Character name or file name.'), ...characterFields },
}, writeTool(async ({ name, ...changes }) => {
    const avatar = await findCharacter(name);
    if (Object.values(changes).every(v => v === undefined)) return fail('No fields to change were given.');
    if (changes.world) changes.world = await resolveWorld(changes.world);

    const full = await getFullCharacter(avatar);
    const backup = await backupCharacter(avatar);
    const d = full.data ?? {};
    const ext = { ...(d.extensions ?? {}) };
    const pick = (k) => changes[k] !== undefined ? changes[k] : (d[k] ?? full[k] ?? '');

    const world = changes.world !== undefined ? changes.world : (ext.world ?? '');
    const dp = { ...(ext.depth_prompt ?? { prompt: '', depth: 4, role: 'system' }) };
    if (changes.depth_prompt !== undefined) dp.prompt = changes.depth_prompt;
    if (changes.depth_prompt_depth !== undefined) dp.depth = changes.depth_prompt_depth;
    ext.world = world;
    ext.depth_prompt = dp;

    // SillyTavern's /edit rebuilds the whole card from this body, so send every field.
    const body = {
        avatar_url: avatar,
        ch_name: d.name ?? full.name,
        json_data: full.json_data,
        chat: full.chat,
        create_date: full.create_date,
        description: pick('description'),
        personality: pick('personality'),
        scenario: pick('scenario'),
        first_mes: pick('first_mes'),
        mes_example: pick('mes_example'),
        creator_notes: pick('creator_notes'),
        system_prompt: pick('system_prompt'),
        post_history_instructions: pick('post_history_instructions'),
        tags: changes.tags ?? d.tags ?? full.tags ?? [],
        creator: pick('creator'),
        character_version: pick('character_version'),
        alternate_greetings: changes.alternate_greetings ?? d.alternate_greetings ?? [],
        world,
        talkativeness: ext.talkativeness ?? full.talkativeness ?? 0.5,
        fav: String(!!(ext.fav ?? full.fav)),
        depth_prompt_prompt: dp.prompt ?? '',
        depth_prompt_depth: dp.depth ?? 4,
        depth_prompt_role: dp.role ?? 'system',
        extensions: JSON.stringify(ext),
    };
    await stPost('/api/characters/edit', body);

    const after = characterView(await getFullCharacter(avatar));
    const changed = Object.keys(changes).filter(k => changes[k] !== undefined);
    return ok(`Updated ${changed.join(', ')} on "${after.name}". Backup: ${backup}\n${RELOAD_NOTE}`);
}));

server.registerTool('list_worlds', {
    title: 'List worlds',
    description: 'List the World Info lorebooks, with how many entries each has.',
    inputSchema: {},
}, tool(async () => {
    const names = await listWorldNames();
    const out = [];
    for (const name of names) {
        const w = await getWorld(name).catch(() => null);
        out.push({ name, entries: w ? Object.keys(w.entries).length : null });
    }
    return ok(out);
}));

server.registerTool('read_world', {
    title: 'Read world',
    description: 'Read the entries of a World Info lorebook. Optionally filter by a word found in the title, keys or content.',
    inputSchema: {
        world: z.string().describe('Lorebook name, e.g. "Eldoria".'),
        search: z.string().optional().describe('Only return entries containing this text.'),
    },
}, tool(async ({ world, search }) => {
    const name = await resolveWorld(world);
    const data = await getWorld(name);
    let entries = Object.values(data.entries).map(entryView).sort((a, b) => a.uid - b.uid);
    if (search) {
        const q = search.toLowerCase();
        entries = entries.filter(e => [e.title, e.content, ...e.keys, ...e.secondary_keys].join('\n').toLowerCase().includes(q));
    }
    return ok({ world: name, count: entries.length, entries });
}));

server.registerTool('add_entry', {
    title: 'Add lore entry',
    description: 'Add a new entry to a World Info lorebook, e.g. a place, faction, item or event discovered in the story. A backup of the lorebook is saved first.',
    inputSchema: {
        world: z.string().describe('Lorebook name.'),
        title: z.string().describe('Short title for the entry (shown in the editor), e.g. "The Silver Forge".'),
        keys: z.array(z.string()).describe('Trigger words: the entry is sent to the model when one appears in the chat.'),
        content: z.string().describe('The lore text itself.'),
        secondary_keys: z.array(z.string()).optional().describe('Optional extra filter keywords.'),
        always_on: z.boolean().optional().describe('If true, the entry is always sent, keys or not (use sparingly).'),
        order: z.number().int().optional().describe('Insertion order; higher = later in the prompt (default 100).'),
    },
}, writeTool(async (a) => {
    const name = await resolveWorld(a.world);
    const data = await getWorld(name);
    const dup = Object.values(data.entries).find(e => (e.comment ?? '').trim().toLowerCase() === a.title.trim().toLowerCase());
    if (dup) return fail(`An entry titled "${a.title}" already exists (uid ${dup.uid}). Use update_entry instead.`);

    const backup = await backupWorld(name, data);
    const uids = Object.values(data.entries).map(e => Number(e.uid)).filter(Number.isFinite);
    const uid = uids.length ? Math.max(...uids) + 1 : 0;
    const displays = Object.values(data.entries).map(e => Number(e.displayIndex)).filter(Number.isFinite);
    const entry = {
        ...newEntryTemplate(),
        uid,
        displayIndex: displays.length ? Math.max(...displays) + 1 : uid,
        comment: a.title,
        key: a.keys,
        keysecondary: a.secondary_keys ?? [],
        content: a.content,
        constant: !!a.always_on,
        order: a.order ?? 100,
    };
    data.entries[String(uid)] = entry;
    await stPost('/api/worldinfo/edit', { name, data });
    return ok(`Added "${a.title}" to ${name} as uid ${uid}. Backup: ${backup}\n${RELOAD_NOTE}`);
}));

server.registerTool('update_entry', {
    title: 'Update lore entry',
    description: 'Change an existing World Info entry. Only the fields you pass change. A backup of the lorebook is saved first.',
    inputSchema: {
        world: z.string().describe('Lorebook name.'),
        uid: z.number().int().describe('Entry uid, from read_world.'),
        title: z.string().optional(),
        keys: z.array(z.string()).optional().describe('Replaces the trigger words.'),
        secondary_keys: z.array(z.string()).optional(),
        content: z.string().optional().describe('Replaces the lore text.'),
        append_content: z.string().optional().describe('Text added at the end of the current content (on a new line), instead of replacing it.'),
        always_on: z.boolean().optional(),
        disabled: z.boolean().optional().describe('Turn the entry off or back on (there is no delete).'),
        order: z.number().int().optional(),
    },
}, writeTool(async (a) => {
    const name = await resolveWorld(a.world);
    const data = await getWorld(name);
    const key = Object.keys(data.entries).find(k => Number(data.entries[k].uid) === a.uid);
    if (key === undefined) return fail(`No entry with uid ${a.uid} in ${name}.`);
    if (a.content !== undefined && a.append_content !== undefined) return fail('Give content or append_content, not both.');

    const backup = await backupWorld(name, data);
    const e = data.entries[key];
    if (a.title !== undefined) e.comment = a.title;
    if (a.keys !== undefined) e.key = a.keys;
    if (a.secondary_keys !== undefined) e.keysecondary = a.secondary_keys;
    if (a.content !== undefined) e.content = a.content;
    if (a.append_content !== undefined) e.content = [e.content, a.append_content].filter(Boolean).join('\n');
    if (a.always_on !== undefined) e.constant = a.always_on;
    if (a.disabled !== undefined) e.disable = a.disabled;
    if (a.order !== undefined) e.order = a.order;
    await stPost('/api/worldinfo/edit', { name, data });
    return ok({ message: `Updated uid ${a.uid} in ${name}. Backup: ${backup}`, note: RELOAD_NOTE, entry: entryView(e) });
}));

// ---------------------------------------------------------------------------
// Chats: one-on-one character chats and group chats
// ---------------------------------------------------------------------------
async function allGroups() {
    const list = await stPost('/api/groups/all');
    return Array.isArray(list) ? list.filter(g => g && g.id) : [];
}

/** All chats of one character, newest first. */
async function characterChats(avatar, name) {
    const list = await stPost('/api/characters/chats', { avatar_url: avatar });
    if (!Array.isArray(list)) return [];
    return list
        .sort((a, b) => Number(b.last_mes) - Number(a.last_mes))
        .map(c => ({ id: c.file_name.replace(/\.jsonl$/i, ''), kind: 'character', owner: name, avatar, messages: c.chat_items }));
}

/** All chats of one group, the group's current chat first. */
function groupChats(group) {
    const ids = Array.isArray(group.chats) ? [...group.chats] : [];
    ids.sort((a, b) => (b === group.chat_id) - (a === group.chat_id));
    return ids.map(id => ({ id, kind: 'group', owner: group.name, groupId: group.id }));
}

/** Every chat SillyTavern knows about. */
async function everyChat() {
    const out = [];
    for (const c of await allCharacters()) out.push(...await characterChats(c.avatar, c.name));
    for (const g of await allGroups()) out.push(...groupChats(g));
    return out;
}

/**
 * Resolve a character name, group name or chat name to its chats (newest or current first).
 * Returns { label, chats }.
 */
async function resolveChats(name) {
    const q = String(name).trim().toLowerCase();
    const chars = await allCharacters();
    const char = chars.find(c => c.avatar.toLowerCase() === q || c.avatar.toLowerCase() === `${q}.png`)
        ?? chars.find(c => c.name.toLowerCase() === q);
    if (char) return { label: char.name, chats: await characterChats(char.avatar, char.name) };

    const groups = await allGroups();
    const group = groups.find(g => String(g.name).toLowerCase() === q);
    if (group) return { label: group.name, chats: groupChats(group) };

    // A chat name, e.g. "My adventure"
    const all = await everyChat();
    const hit = all.filter(c => c.id.toLowerCase() === q);
    if (hit.length) return { label: hit[0].id, chats: hit };

    throw new Error(`No character, group or chat named "${name}". Characters: ${chars.map(c => c.name).join(', ')}. Groups: ${groups.map(g => g.name).join(', ') || 'none'}.`);
}

async function readChatMessages(chat) {
    const lines = chat.kind === 'group'
        ? await stPost('/api/chats/group/get', { id: chat.id })
        : await stPost('/api/chats/get', { avatar_url: chat.avatar, file_name: chat.id });
    return (Array.isArray(lines) ? lines : [])
        .map((m, i) => ({ m, i }))
        .filter(({ m }) => typeof m.mes === 'string' && !m.is_system)
        .map(({ m, i }) => ({ index: i - 1, from: m.name ?? (m.is_user ? 'User' : 'Character'), is_user: !!m.is_user, date: m.send_date, text: m.mes }));
}

server.registerTool('list_chats', {
    title: 'List chats',
    description: 'List every chat: one-on-one character chats and group chats, with their members.',
    inputSchema: {},
}, tool(async () => {
    const out = [];
    for (const c of await allCharacters()) {
        const chats = await characterChats(c.avatar, c.name);
        if (chats.length) out.push({ type: 'character', name: c.name, chats: chats.map(x => x.id) });
    }
    for (const g of await allGroups()) {
        out.push({
            type: 'group',
            name: g.name,
            members: (g.members ?? []).map(m => String(m).replace(/\.png$/i, '')),
            current_chat: g.chat_id,
            chats: groupChats(g).map(x => x.id),
        });
    }
    return ok(out.length ? out : 'There are no chats yet.');
}));

server.registerTool('read_chat', {
    title: 'Read chat',
    description: "Read the latest messages of a character chat or a group chat, to turn events into lore. By default reads the character's most recent chat, or the group's current chat.",
    inputSchema: {
        name: z.string().describe('A character name, a group name, or a chat name (e.g. "Seraphina" or "My adventure"). See list_chats.'),
        last: z.number().int().min(1).max(500).optional().describe('How many of the latest messages to return (default 30).'),
        chat: z.string().optional().describe('A specific chat of that character or group; default is the most recent / current one.'),
    },
}, tool(async ({ name, last = 30, chat }) => {
    const { label, chats } = await resolveChats(name);
    if (chats.length === 0) return ok(`${label} has no chats yet.`);

    let pick = chats[0];
    if (chat) {
        const q = chat.replace(/\.jsonl$/i, '').toLowerCase();
        pick = chats.find(c => c.id.toLowerCase() === q);
        if (!pick) return fail(`No chat "${chat}" for ${label}. Chats: ${chats.map(c => c.id).join(', ')}`);
    }

    const messages = await readChatMessages(pick);
    return ok({
        chat: pick.id,
        type: pick.kind,
        of: pick.owner,
        total_messages: messages.length,
        showing: Math.min(last, messages.length),
        messages: messages.slice(-last),
        other_chats: chats.filter(c => c !== pick).map(c => c.id),
    });
}));

// ---------------------------------------------------------------------------
// Vector memories (read-only): semantic search over chats SillyTavern's
// Vector Storage extension has vectorized. Only the search route is used.
// ---------------------------------------------------------------------------
async function stSettings() {
    const res = await stPost('/api/settings/get');
    return typeof res?.settings === 'string' ? JSON.parse(res.settings) : (res?.settings ?? {});
}

async function vectorSettings() {
    const settings = await stSettings();
    const v = settings.extension_settings?.vectors ?? {};
    const source = v.source || 'transformers';
    const body = { source };
    if (v[`${source}_model`]) body.model = v[`${source}_model`];
    if (['ollama', 'llamacpp', 'vllm'].includes(source)) {
        body.apiUrl = v.use_alt_endpoint && v.alt_endpoint_url
            ? v.alt_endpoint_url
            : settings.textgenerationwebui_settings?.server_urls?.[source === 'ollama' ? 'ollama' : source];
        if (source === 'ollama') body.keep = !!v.ollama_keep;
    }
    return { source, body, enabledChats: !!v.enabled_chats };
}

server.registerTool('search_memories', {
    title: 'Search memories',
    description: 'Semantic search over chat history stored by SillyTavern\'s Vector Storage, e.g. "what did the king say about the dragon?". Read-only. Finds passages by meaning, not exact words. Only chats that Vector Storage has vectorized can be found.',
    inputSchema: {
        query: z.string().min(1).describe('What to look for, in plain words.'),
        name: z.string().optional().describe('Limit the search to one character, group or chat (e.g. "My adventure"). Default: every chat.'),
        limit: z.number().int().min(1).max(30).optional().describe('How many passages to return (default 8).'),
    },
}, tool(async ({ query, name, limit = 8 }) => {
    // Only search chats SillyTavern lists, so no index is created for a made-up name.
    const chats = name ? (await resolveChats(name)).chats : await everyChat();
    if (chats.length === 0) return ok('There are no chats to search.');

    const { source, body, enabledChats } = await vectorSettings();
    const ids = [...new Set(chats.map(c => c.id))];
    const results = await stPost('/api/vector/query-multi', { ...body, collectionIds: ids, searchText: query, topK: limit, threshold: 0 });

    // Vector Storage stores messages in small chunks, so return the whole message each
    // matching chunk came from, with who said it.
    const found = [];
    for (const [chatId, r] of Object.entries(results ?? {})) {
        const chat = chats.find(c => c.id === chatId);
        const messages = chat ? await readChatMessages(chat).catch(() => []) : [];
        for (const m of r.metadata ?? []) {
            const msg = messages.find(x => x.index === m.index);
            found.push({
                chat: chatId,
                of: chat?.owner,
                message_index: m.index,
                from: msg?.from,
                matched: m.text,
                message: msg ? (msg.text.length > 1500 ? `${msg.text.slice(0, 1500)}…` : msg.text) : undefined,
            });
        }
    }
    if (found.length === 0) {
        return ok(`Nothing found for "${query}" (embedding source: ${source}). ` +
            (enabledChats ? 'The chats may not be vectorized yet: open the chat in SillyTavern and use Vector Storage → Vectorize All.'
                : 'Chat vectorizing is off in SillyTavern\'s Vector Storage settings.'));
    }
    return ok({ query, source, results: found });
}));

// ---------------------------------------------------------------------------
// Image generation: ComfyUI, using SillyTavern's Image Generation settings
// (workflow, model, size, style prefix, per-character prompts), the same way the
// extension does it in the browser.
// ---------------------------------------------------------------------------
const PNG_PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// Same as the extension's combinePrefixes().
function combinePrefixes(str1, str2, macro = '') {
    const clean = (s) => String(s ?? '').trim().replace(/^,|,$/g, '').trim();
    if (!str2) return str1 ?? '';
    str1 = clean(str1);
    str2 = clean(str2);
    const result = macro && str1.includes(macro) ? str1.replace(macro, str2) : `${str1}, ${str2},`;
    return clean(result);
}

// SillyTavern's file-name time format, e.g. 2026-12-17@09h05m03s123ms
function humanizedDateTime() {
    const d = new Date();
    const p = (n, l = 2) => String(n).padStart(l, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}@${p(d.getHours())}h${p(d.getMinutes())}m${p(d.getSeconds())}s${p(d.getMilliseconds(), 3)}ms`;
}

async function characterAvatarBase64(avatar) {
    try {
        const s = session ?? await openSession();
        const res = await fetch(`${ST_URL}/characters/${encodeURIComponent(avatar)}`, { headers: s.cookie ? { Cookie: s.cookie } : {} });
        return res.ok ? Buffer.from(await res.arrayBuffer()).toString('base64') : PNG_PIXEL;
    } catch {
        return PNG_PIXEL;
    }
}

async function previewOf(base64) {
    // A small JPEG so the result fits in the reply; the full image is what gets saved.
    const { Jimp } = await import('jimp');
    const image = await Jimp.read(Buffer.from(base64, 'base64'));
    image.scaleToFit({ w: 512, h: 512 });
    return (await image.getBuffer('image/jpeg', { quality: 80 })).toString('base64');
}

server.registerTool('generate_image', {
    title: 'Generate an image',
    description: 'Draw a character with ComfyUI, using SillyTavern\'s Image Generation settings (workflow, model, size, style prefix and negative prompt). ' +
        'The style prefix and the character\'s own saved image prompt are added automatically. ' +
        'save_as "gallery" adds the image to the character\'s gallery and changes nothing else; "avatar" replaces the card\'s picture (the card is backed up first). ' +
        'Ask the user which one they want unless they already said. ComfyUI must be running.',
    inputSchema: {
        name: z.string().describe('Character name or file name.'),
        save_as: z.enum(['gallery', 'avatar']).describe('"gallery" (keep the current picture) or "avatar" (replace the card picture).'),
        prompt: z.string().min(1).describe('What to draw, in the style the model expects (for anime models, comma-separated tags: "1girl, silver hair, green cloak, standing in a forest, upper body"). Base it on the character\'s description.'),
        negative_prompt: z.string().optional().describe('Extra things to avoid, added to the saved negative prompt.'),
        width: z.number().int().min(256).max(2048).optional().describe('Default: the Image Generation setting. Avatars look best in portrait, e.g. 832x1216.'),
        height: z.number().int().min(256).max(2048).optional(),
        seed: z.number().int().min(0).optional().describe('Repeat a result with the same seed. Default: random.'),
    },
}, writeTool(async ({ name, save_as, prompt, negative_prompt, width, height, seed }) => {
    const avatar = await findCharacter(name);
    const card = await getFullCharacter(avatar);
    const charName = card.name ?? avatar.replace(/\.png$/i, '');
    const settings = await stSettings();
    const sd = settings.extension_settings?.sd ?? {};

    if (sd.source !== 'comfy') {
        throw new Error(`Image Generation in SillyTavern is set to "${sd.source ?? 'none'}". This tool supports ComfyUI only: pick ComfyUI under Extensions → Image Generation.`);
    }
    const comfyUrl = String(sd.comfy_url || 'http://127.0.0.1:8188').replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1');
    if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(comfyUrl).hostname)) {
        throw new Error(`ComfyUI is set to ${comfyUrl}, which is not on this PC. This tool only uses a local ComfyUI.`);
    }

    // Prompt, the way the extension builds it: style prefix + character prompt + this prompt.
    const key = avatar.replace(/\.png$/i, '');
    const prefix = combinePrefixes(sd.prompt_prefix ?? '', sd.character_prompts?.[key] ?? '');
    const fullPrompt = combinePrefixes(prefix, prompt, '{prompt}').replaceAll('{{char}}', charName);
    const fullNegative = combinePrefixes(combinePrefixes(sd.negative_prompt ?? '', sd.character_negative_prompts?.[key] ?? ''), negative_prompt ?? '')
        .replaceAll('{{char}}', charName);
    const usedSeed = seed ?? (sd.seed >= 0 ? sd.seed : Math.round(Math.random() * Number.MAX_SAFE_INTEGER));

    let workflow = await stPost('/api/sd/comfy/workflow', { file_name: sd.comfy_workflow || 'Default_Comfy_Workflow.json' });
    if (typeof workflow !== 'string') workflow = JSON.stringify(workflow);
    const values = {
        prompt: fullPrompt,
        negative_prompt: fullNegative,
        seed: usedSeed,
        denoise: sd.denoising_strength ?? 1.0,
        clip_skip: isNaN(sd.clip_skip) ? -1 : -sd.clip_skip,
        model: sd.model, vae: sd.vae, sampler: sd.sampler, scheduler: sd.scheduler,
        steps: sd.steps, scale: sd.scale,
        width: width ?? sd.width, height: height ?? sd.height,
    };
    for (const [k, v] of Object.entries(values)) workflow = workflow.replaceAll(`"%${k}%"`, JSON.stringify(v));
    for (const ph of sd.comfy_placeholders ?? []) {
        workflow = workflow.replaceAll(`"%${ph.find}%"`, JSON.stringify(String(ph.replace ?? '').replaceAll('{{char}}', charName)));
    }
    if (workflow.includes('"%char_avatar%"')) workflow = workflow.replaceAll('"%char_avatar%"', JSON.stringify(await characterAvatarBase64(avatar)));
    workflow = workflow.replaceAll('"%user_avatar%"', JSON.stringify(PNG_PIXEL));

    let image;
    try {
        image = await stPost('/api/sd/comfy/generate', { url: comfyUrl, prompt: `{"prompt": ${workflow}}` });
    } catch (err) {
        throw new Error(`${err.message}\nIs ComfyUI running at ${comfyUrl}?`);
    }
    if (!image?.data) throw new Error('ComfyUI returned no image.');
    const format = image.format || 'png';

    let result;
    if (save_as === 'gallery') {
        const saved = await stPost('/api/images/upload', {
            image: image.data, format, ch_name: charName, filename: `${charName}_${humanizedDateTime()}`,
        });
        result = { character: charName, saved_to_gallery: saved.path, seed: usedSeed, prompt: fullPrompt };
    } else {
        const backup = await backupCharacter(avatar);
        const form = new FormData();
        form.append('avatar_url', avatar);
        form.append('avatar', new Blob([Buffer.from(image.data, 'base64')], { type: `image/${format}` }), `avatar.${format}`);
        await stPost('/api/characters/edit-avatar', form);
        result = { character: charName, avatar_replaced: avatar, backup, seed: usedSeed, prompt: fullPrompt, note: RELOAD_NOTE };
    }

    const content = [{ type: 'text', text: JSON.stringify(result, null, 2) }];
    try {
        content.push({ type: 'image', data: await previewOf(image.data), mimeType: 'image/jpeg' });
    } catch { /* preview is optional */ }
    return { content };
}));

// `node index.js --check` (used by Start.bat): test the connection to SillyTavern and exit.
if (process.argv.includes('--check')) {
    try {
        const chars = await allCharacters();
        const worlds = await listWorldNames();
        console.log(`OK: connected to SillyTavern at ${ST_URL}`);
        console.log(`Characters (${chars.length}): ${chars.map(c => c.name).join(', ')}`);
        console.log(`Lorebooks (${worlds.length}): ${worlds.join(', ')}`);
        console.log(`Backups go to: ${BACKUP_DIR}`);
        process.exit(0);
    } catch (err) {
        console.log(`FAILED: ${err.message}`);
        process.exit(1);
    }
}

await server.connect(new StdioServerTransport());
console.error(`SillyTavern MCP server ready (SillyTavern at ${ST_URL}, backups in ${BACKUP_DIR}).`);
