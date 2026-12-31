// Where the sync store (see server.js) lives on disk: one file per account, so that a message to one person does not
// rewrite everybody's history, and one damaged file is one account's problem.
//
// It used to be the single file `file`. That is taken over once and then left alone: an older bridge can start from it
// again. What an older bridge adds to it in the meantime is merged in when this one is back.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadJson, saveJson, saveJsonLater, isObject } = require('./state-file.js');

const WRITE_DELAY_MS = 2000; // a burst of pushes becomes one write
const RETRY_MS = 60_000;

// A row's encrypted content comes as an array of numbers, which takes eight times its size in memory: a few accounts with
// many photos would end the bridge. As bytes it takes its size, and toJSON gives files and answers the same text as before.
class Bytes extends Uint8Array {
  toJSON() { // the plain loop is twice as fast as Array.from, and this holds up everything else
    const numbers = new Array(this.length);
    for (let i = 0; i < this.length; i++) numbers[i] = this[i];
    return numbers;
  }
}
const isByte = (n) => Number.isInteger(n) && n >= 0 && n <= 255;
const compactRow = (m) => (Array.isArray(m.ciphertext) && m.ciphertext.every(isByte) ? { ...m, ciphertext: Bytes.from(m.ciphertext) } : m);

const rowKey = (m) => JSON.stringify([m.conversation, m.seq, m.from]);

// Last write wins, the same rule as the client's own merge(). -> whether anything changed
function mergeEntries(local, remote) {
  let changed = false;
  for (const [email, r] of Object.entries(remote || {})) {
    const l = local[email];
    if (l && !(r.ts > l.ts)) continue;
    local[email] = r;
    changed = true;
  }
  return changed;
}

const emptyState = () => ({ nextRevision: 1, messages: [], contacts: { entries: {} }, blocked: { entries: {} }, approxMessageBytes: 0 });

function stateFrom(saved) {
  const messages = saved.messages.filter((m) => isObject(m) && Number.isFinite(m.rev)).map(compactRow);
  return {
    nextRevision: messages.reduce((next, m) => Math.max(next, m.rev + 1), Number(saved.nextRevision) || 1),
    messages,
    contacts: { entries: isObject(saved.contacts?.entries) ? saved.contacts.entries : {} },
    blocked: { entries: isObject(saved.blocked?.entries) ? saved.blocked.entries : {} },
    approxMessageBytes: messages.reduce((sum, m) => sum + JSON.stringify(m).length, 0),
  };
}

function createSyncStore({ file }) {
  const dir = `${file}.d`;
  const accounts = new Map(); // email -> state
  const fileOf = (email) => path.join(dir, `${crypto.createHash('sha256').update(email).digest('hex')}.json`);
  const content = (email) => {
    const { approxMessageBytes, ...state } = accounts.get(email);
    return { email, ...state };
  };

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let lost = false;
  for (const name of fs.readdirSync(dir)) {
    if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
    const saved = loadJson(path.join(dir, name), (s) => isObject(s) && typeof s.email === 'string' && Array.isArray(s.messages));
    if (saved) accounts.set(saved.email, stateFrom(saved));
    else lost = true;
  }

  function takeOverSingleFile() {
    const doneFile = path.join(dir, 'taken-over.json');
    let stat;
    try { stat = fs.statSync(file); } catch (_) { return; } // never had one
    const mtime = Math.floor(stat.mtimeMs / 1000); // whole seconds: a restored backup keeps no more than that
    const done = loadJson(doneFile, isObject);
    if (!lost && done?.size === stat.size && done.mtime === mtime) return;
    const old = loadJson(file, isObject);
    if (!old) return;
    let stored = true;
    for (const [email, saved] of Object.entries(old)) {
      if (!isObject(saved) || !Array.isArray(saved.messages)) {
        console.error('bridge: skipped an unreadable account in the old sync store');
        continue;
      }
      const from = stateFrom(saved);
      const state = accounts.get(email);
      if (!state) {
        accounts.set(email, from);
      } else {
        const known = new Set(state.messages.map(rowKey));
        // new numbers above both counters, so that every device asks for these rows, whatever it has seen
        state.nextRevision = Math.max(state.nextRevision, from.nextRevision);
        for (const m of from.messages) {
          if (known.has(rowKey(m))) continue;
          const row = { ...m, rev: state.nextRevision++ };
          state.messages.push(row);
          state.approxMessageBytes += JSON.stringify(row).length;
        }
        mergeEntries(state.contacts.entries, from.contacts.entries);
        mergeEntries(state.blocked.entries, from.blocked.entries);
      }
      try { saveJson(fileOf(email), content(email)); } catch (e) {
        console.error(`bridge: could not persist sync state: ${e.message}`);
        stored = false;
        changed(email);
      }
    }
    try {
      fs.chmodSync(file, 0o600); // older bridges left it readable for everybody
      // last: a start that is cut off before this simply merges again
      if (stored) saveJson(doneFile, { size: stat.size, mtime });
    } catch (e) { console.error(`bridge: ${file} will be merged again at the next start: ${e.message}`); }
    console.log(`took over ${Object.keys(old).length} account(s) from ${file}, which stays as a copy`);
  }

  function get(email) {
    if (!accounts.has(email)) accounts.set(email, emptyState());
    return accounts.get(email);
  }

  const unsaved = new Set();
  const writing = new Set();
  let timer = null;
  function schedule(ms) {
    if (timer) return;
    timer = setTimeout(() => { timer = null; void writeUnsaved(); }, ms);
    timer.unref();
  }
  function changed(email) {
    unsaved.add(email);
    schedule(WRITE_DELAY_MS);
  }
  // One account after the other: each has to be turned into text in this thread, and calls get their turn in between.
  async function writeUnsaved() {
    if (writing.size) return; // it comes back for the rest itself
    let failed = false;
    for (const email of [...unsaved]) {
      unsaved.delete(email);
      writing.add(email);
      try {
        await saveJsonLater(fileOf(email), content(email));
      } catch (e) {
        failed = true;
        unsaved.add(email);
        console.error(`bridge: could not persist sync state: ${e.message}`);
      }
      writing.delete(email);
    }
    if (unsaved.size) schedule(failed ? RETRY_MS : WRITE_DELAY_MS);
  }
  // At shutdown there is no later.
  function flush() {
    for (const email of new Set([...unsaved, ...writing])) {
      try { saveJson(fileOf(email), content(email)); } catch (e) { console.error(`bridge: could not persist sync state: ${e.message}`); }
    }
    unsaved.clear();
    writing.clear();
  }

  takeOverSingleFile();
  return { get, changed, flush, size: accounts.size };
}

module.exports = { createSyncStore, mergeEntries, compactRow };
