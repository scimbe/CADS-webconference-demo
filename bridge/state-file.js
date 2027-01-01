// The bridge's JSON state files: replaced in one step, with the previous version kept as <name>.bak. A file that cannot
// be read is never overwritten: it is set aside as <name>.damaged-<time>, and the .bak takes its place.
const fs = require('fs');

const failing = new Set(); // files whose last write failed, for /healthz

function setAside(file) {
  const aside = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.renameSync(file, aside);
    console.error(`bridge: kept the damaged file as ${aside}`);
  } catch (e) {
    console.error(`bridge: could not set ${file} aside: ${e.message}`);
  }
}

// -> the content, or undefined when there is none. `valid` tells whether parsed content has the expected shape.
// onDamage is called when the content is not the latest one.
function loadJson(file, valid, onDamage = () => {}) {
  const read = (name) => {
    const value = JSON.parse(fs.readFileSync(name, 'utf8'));
    if (!valid(value)) throw new Error('unexpected content');
    return value;
  };
  try { return read(file); } catch (e) {
    const missing = e.code === 'ENOENT';
    if (missing && !fs.existsSync(`${file}.bak`)) return undefined; // never had one
    // not e.message: a parse error quotes part of the content
    console.error(`bridge: could not load ${file} (${e.code || e.name})`);
    if (!missing) setAside(file);
  }
  onDamage();
  let value;
  try { value = read(`${file}.bak`); } catch (_) {
    console.error(`bridge: no usable ${file}.bak -- starting without this state`);
    return undefined;
  }
  console.error(`bridge: loaded the previous version, ${file}.bak`);
  try { fs.copyFileSync(`${file}.bak`, file); } catch (e) {
    console.error(`bridge: could not copy it back to ${file}: ${e.message}`); // a full disk; the content is good all the same
  }
  return value;
}

function keepAsBackup(file, asCopy) {
  try {
    fs.rmSync(`${file}.bak`, { force: true });
    if (asCopy) fs.copyFileSync(file, `${file}.bak`);
    else fs.linkSync(file, `${file}.bak`); // costs nothing, whatever the size: the rename below leaves the old content to it
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`bridge: no backup of ${file}: ${e.message}`);
  }
}

// forget: something was taken away on purpose (a locked device), so the backup must not be able to bring it back.
function replace(tmp, file, forget) {
  if (!forget) keepAsBackup(file);
  fs.renameSync(tmp, file);
  if (forget) keepAsBackup(file, true);
}

function tracked(file, e) {
  if (e) failing.add(file); else failing.delete(file);
}

// Throws when it cannot be stored.
function saveJson(file, value, { forget = false } = {}) {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    // flush: without it a power cut after the rename can leave an empty file
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flush: true });
    replace(tmp, file, forget);
    tracked(file);
  } catch (e) {
    tracked(file, e);
    throw e;
  }
}

// For large content: only the disk work is in the background. The rename stays in this thread, so that a saveJson at
// shutdown can never be undone by an older write that finishes later.
async function saveJsonLater(file, value) {
  const tmp = `${file}.tmp-later-${process.pid}`;
  try {
    await fs.promises.writeFile(tmp, JSON.stringify(value), { mode: 0o600, flush: true });
    replace(tmp, file, false);
    tracked(file);
  } catch (e) {
    tracked(file, e);
    throw e;
  }
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

module.exports = { loadJson, saveJson, saveJsonLater, setAside, isObject, writesFailing: () => failing.size };
