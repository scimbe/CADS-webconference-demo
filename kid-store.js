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

// A square from the middle of the picture, small enough for localStorage and for the message to the app.
async function photoFromFile(file) {
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PHOTO_SIDE;
  canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, PHOTO_SIDE, PHOTO_SIDE);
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

export { mapFor, kidMode, setKidMode, photosFor, startCodesFor, photoFromFile, portrait };
