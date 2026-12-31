// What a device knows about its kids' mode. Everything here stays on this device.
//   kid mode      the simple view plus: German picture screens, only contacts may call, calls start from the home page of
//                 the tablet (Home Assistant) and return there
//   photos        one small picture per contact, for the tiles and the call screens
//   start codes   random value per contact. Whoever starts a call from outside names this instead of an e-mail address,
//                 so another app can neither guess it nor learn from it who is called.
const KID_KEY = 'ct-webconference-kid';
const PHOTO_SIDE = 256;

const kidMode = () => localStorage.getItem(KID_KEY) === '1';
function setKidMode(on) {
  if (on) localStorage.setItem(KID_KEY, '1'); else localStorage.removeItem(KID_KEY);
  document.documentElement.classList.toggle('kid', on);
}
document.documentElement.classList.toggle('kid', kidMode());

// The PIN that leads out of the simple view and the kids' mode, as a SHA-256 hash: it keeps a child in, not an attacker out.
const PIN_KEY = 'ct-webconference-simple-pin:';
const pinKeys = () => Object.keys(localStorage).filter((k) => k.startsWith(PIN_KEY));
async function hashPin(pin) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
const pinSet = (myEmail) => !!localStorage.getItem(PIN_KEY + myEmail.toLowerCase());
const setPin = async (myEmail, pin) => localStorage.setItem(PIN_KEY + myEmail.toLowerCase(), await hashPin(pin));
const rightPin = async (myEmail, pin) => await hashPin(pin) === localStorage.getItem(PIN_KEY + myEmail.toLowerCase());
// Before anybody is signed in nobody knows whose PIN to ask for: any of this device will do.
const anyPinSet = () => pinKeys().length > 0;
async function rightPinOfAny(pin) {
  const hash = await hashPin(pin);
  return pinKeys().some((k) => localStorage.getItem(k) === hash);
}
// Leaves a note, so that a child's tablet asks for a new one as soon as a grown-up has signed in again.
const PIN_GONE_KEY = 'ct-webconference-pin-gone';
function forgetPins() {
  if (anyPinSet()) localStorage.setItem(PIN_GONE_KEY, '1');
  pinKeys().forEach((k) => localStorage.removeItem(k));
}
function takePinGone() {
  const gone = localStorage.getItem(PIN_GONE_KEY) === '1';
  localStorage.removeItem(PIN_GONE_KEY);
  return gone;
}

function mapFor(kind, myEmail) {
  const key = `ct-webconference-${kind}:${myEmail.toLowerCase()}`;
  const all = () => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (_) { return {}; } };
  return {
    all,
    get: (email) => all()[email.toLowerCase()] || null,
    set(email, value) {
      const map = all();
      if (value) map[email.toLowerCase()] = value; else delete map[email.toLowerCase()];
      localStorage.setItem(key, JSON.stringify(map));
    },
  };
}
const photosFor = (myEmail) => mapFor('photos', myEmail);

function startCodesFor(myEmail) {
  const map = mapFor('start-codes', myEmail);
  return {
    of(email) {
      const known = map.get(email);
      if (known) return known;
      const code = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      map.set(email, code);
      return code;
    },
    emailOf: (code) => (typeof code === 'string' && Object.entries(map.all()).find(([, c]) => c === code)?.[0]) || null,
  };
}

// A square from the middle of the picture (a file or an <img>), small enough for localStorage and for the message to the app.
async function photoFromFile(file, size = PHOTO_SIDE) {
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
  image.close();
  return canvas.toDataURL('image/jpeg', 0.8);
}

// The round picture of a person: the photo, or the first letter of the name.
function portrait(name, photo, className = 'kid-portrait') {
  const e = document.createElement(photo ? 'img' : 'span');
  e.className = className;
  if (photo) { e.src = photo; e.alt = ''; } else { e.textContent = ([...name][0] || '?').toUpperCase(); e.setAttribute('aria-hidden', 'true'); }
  return e;
}

export {
  mapFor, kidMode, setKidMode, photosFor, startCodesFor, photoFromFile, portrait,
  pinSet, setPin, rightPin, anyPinSet, rightPinOfAny, forgetPins, takePinGone,
};
