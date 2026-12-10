import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { GatewayError } from './session.js';

/**
 * Makes a post safe to send again. The admin gives every post a fixed
 * Idempotency-Key; when its request times out, it asks again with the same
 * key, and gets the first answer back instead of a second post:
 *
 *   - already sent:     the result of the first send, nothing is posted again;
 *   - still sending:    409, ask again later;
 *   - failed or unknown: sent now.
 *
 * Sent keys are kept on disk for a while, so a restart does not forget them.
 */
const FILE = path.join(DATA_DIR, 'sent-keys.json');
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;

const pending = new Map();
let sent = load();

function load() {
  try {
    return existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
  } catch (error) {
    console.error('sent-keys.json could not be read, starting empty:', error?.message || error);

    return {};
  }
}

function save() {
  const cutoff = Date.now() - KEEP_MS;
  sent = Object.fromEntries(Object.entries(sent).filter(([, entry]) => entry.at >= cutoff));

  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(sent));
  renameSync(tmp, FILE);
}

/**
 * Runs send() once per key and session. Without a key it just sends.
 */
export async function once(sessionName, key, send) {
  if (!key) {
    return send();
  }

  const id = `${sessionName}:${String(key).slice(0, 200)}`;

  if (sent[id]) {
    return { ...sent[id].result, duplicate: true };
  }

  if (pending.has(id)) {
    throw new GatewayError(409, 'this post is still being sent, ask again later');
  }

  pending.set(id, true);

  try {
    const result = await send();
    sent[id] = { at: Date.now(), result };
    save();

    return result;
  } finally {
    pending.delete(id);
  }
}
