// The grown-ups' side of family groups (groups.js): making and changing one, the list of actions, and the question whether
// a child may see it.
import { showConfirmOverlay, showAlertOverlay, log } from './ui-dom.js';
import { myContacts, simplePins, blockedEmails, myEmail, nameOf, mayCall, localSetFor, refreshContacts } from './contacts.js';
import { openConversation, closeConversation, currentConversationEmail } from './messenger-ui.js';
import { showActions } from './touch.js';
import { pinSet } from './kid-store.js';
import {
  groupAt, listedGroups, isMember, isMine, createGroup, changeGroup, leaveGroup, hideGroup, isMuted, setMuted, GROUP_EMOJI, MAX_MEMBERS,
} from './groups.js';
import { t } from './texts.js';

const dialog = document.getElementById('group-dialog');

// Somebody who is no contact is shown with the whole address: papa@elsewhere must not look like Papa.
const authorName = (email) => { const name = nameOf(email); return name === email && myContacts.has(email) ? email.split('@')[0] : name; };
const namesOf = (emails) => emails.map(authorName).join(', ');
const others = (group) => group.members.filter((e) => e !== myEmail.toLowerCase());

const closeGroupDialog = () => { dialog.hidden = true; dialog.replaceChildren(); };

const make = (tag, className, text = '') => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.textContent = text;
  return e;
};
function button(text, className, run) {
  const b = make('button', className, text);
  b.type = 'button';
  b.onclick = run;
  return b;
}

// Without an address a new group, otherwise the own one is changed.
function openGroupDialog(address = null) {
  const group = address && groupAt(address);
  const form = make('form', 'overlay-panel group-form');
  const title = make('h3', '', group ? t('Change the group') : t('New group'));
  title.id = 'group-dialog-title';

  const name = make('input');
  name.type = 'text';
  name.maxLength = 40;
  name.autocomplete = 'off';
  name.value = group ? group.name : '';
  name.placeholder = t('Name of the group');
  name.setAttribute('aria-label', name.placeholder);

  let emoji = group ? group.emoji : GROUP_EMOJI[0];
  const pictures = make('div', 'group-emoji');
  const choices = GROUP_EMOJI.includes(emoji) ? GROUP_EMOJI : [emoji, ...GROUP_EMOJI];
  const mark = () => { for (const b of pictures.children) b.setAttribute('aria-pressed', String(b.textContent === emoji)); };
  pictures.append(...choices.map((e) => button(e, '', () => { emoji = e; mark(); })));
  mark();

  const list = make('div', 'group-people');
  const known = myContacts.all().filter((e) => !blockedEmails.has(e));
  const people = [...new Set([...(group ? others(group) : []), ...known])].sort((a, b) => authorName(a).localeCompare(authorName(b)));
  const boxes = people.map((email) => {
    const row = make('label');
    const box = make('input');
    box.type = 'checkbox';
    box.value = email;
    box.checked = !!group?.members.includes(email);
    row.append(box, make('span', '', nameOf(email)));
    list.append(row);
    return box;
  });
  if (!boxes.length) list.append(make('p', '', t('No contacts yet — add one by email above.')));

  const problem = make('p', 'group-problem');
  problem.setAttribute('role', 'alert');
  const save = make('button', 'accept', group ? t('Save') : t('Create'));
  save.type = 'submit';
  const buttons = make('div', 'row');
  buttons.append(button(t('Cancel'), 'decline', closeGroupDialog), save);
  form.append(title, name, pictures, make('h4', '', t('Who is in it?')), list,
    make('p', 'group-hint', t("The group appears for everybody by itself. On a child's tablet a grown-up has to allow it once.")), problem, buttons);

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const members = boxes.filter((b) => b.checked).map((b) => b.value);
    const say = (code) => {
      problem.textContent = code === 'name' ? t('Please give the group a name and choose at least one person.')
        : code === 'size' ? t('That is too many people for one group.') : t('That did not work. Please try again later.');
      problem.scrollIntoView({ block: 'nearest' });
    };
    if (!name.value.trim() || !members.length) { say('name'); return; }
    if (members.length >= MAX_MEMBERS) { say('size'); return; }
    save.disabled = true;
    problem.textContent = '';
    const what = { name: name.value.trim(), emoji, members };
    try {
      const made = await (group ? changeGroup(address, what) : createGroup(what));
      if (!form.isConnected) return;
      closeGroupDialog();
      openConversation(made.address);
    } catch (e) {
      log(`group: ${e.message || e}`);
      say(e.code);
    } finally {
      save.disabled = false;
    }
  };
  dialog.replaceChildren(form);
  dialog.hidden = false;
  if (!group) name.focus({ preventScroll: true });
}
dialog.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeGroupDialog(); });

// Held in the list, or the title of the open chat.
function showGroupActions(address) {
  const group = groupAt(address);
  if (!group) return;
  const { name } = group;
  const member = isMember(group);
  const mine = isMine(group);
  const pinned = simplePins.has(address);
  const muted = isMuted(address);
  const gone = () => { if (currentConversationEmail === address) closeConversation(); refreshContacts(); };
  const ask = async (title, body, confirmLabel, run) => {
    if (!await showConfirmOverlay({ title, body, confirmLabel })) return false;
    return run().then(() => true, (e) => { log(`group: ${e.message || e}`); showAlertOverlay({ title: t('That did not work'), body: t('Please try again later.') }); return false; });
  };
  showActions(`${group.emoji} ${name}`, [
    currentConversationEmail !== address && { icon: '💬', label: t('Open chat'), run: () => openConversation(address) },
    {
      icon: '👥', label: t('Members'),
      run: () => showAlertOverlay({ title: `${group.emoji} ${name}`, body: group.members.map((e) => (e === myEmail.toLowerCase() ? t('You') : authorName(e))).join('\n') }),
    },
    mine && { icon: '✎', label: t('Change the group'), run: () => openGroupDialog(address) },
    member && { icon: muted ? '🔔' : '🔕', label: muted ? t('Unmute the group') : t('Mute the group'), run: () => { setMuted(address, !muted); refreshContacts(); } },
    // only where a kids' mode has been set up: it is about this device, and on another one it would look like allowing it there
    member && (pinned || pinSet(myEmail)) && {
      icon: '🧒', label: pinned ? t("Hide in the kids' mode") : t("Show in the kids' mode"),
      run: () => { if (pinned) simplePins.remove(address); else simplePins.add(address); refreshContacts(); },
    },
    member && !mine && {
      icon: '🚪', label: t('Leave the group'), danger: true,
      run: async () => {
        const body = t('You get no more messages from this group. Only {owner} can add you again.', { owner: authorName(group.owner) });
        if (await ask(t('Leave {name}?', { name }), body, t('Leave the group'), () => leaveGroup(address))) gone();
      },
    },
    mine && group.members.length > 1 && {
      icon: '🗑', label: t('Dissolve the group'), danger: true,
      run: () => ask(t('Dissolve {name}?', { name }), t('Nobody can write in it any more. The messages stay.'), t('Dissolve the group'), () => leaveGroup(address)),
    },
    (!member || (mine && group.members.length === 1)) && { icon: '🗑', label: t('Take off the list'), danger: true, run: () => { hideGroup(address); gone(); } },
  ]);
}

// Right after the PIN, when a grown-up holds the child's tablet: once for every group that is new there. The child hears
// from its own contacts only, whoever else is in the group, so say who that is.
async function offerGroups() {
  const asked = localSetFor('group-asked', myEmail);
  for (const group of listedGroups()) {
    const { address, emoji, name } = group;
    if (!isMember(group) || asked.has(address) || simplePins.has(address)) continue;
    const heard = (e) => mayCall(e) && myContacts.chosen(e); // a contact by call does not count for the child
    const [yes, no] = [others(group).filter(heard), others(group).filter((e) => !heard(e))];
    const ok = await showConfirmOverlay({
      title: t('Show {name} to the child?', { name: `${emoji} ${name}` }),
      body: [
        yes.length && t('The child reads messages from: {names}.', { names: namesOf(yes) }),
        no.length && t('Not a contact on this tablet, so invisible for the child: {names}.', { names: namesOf(no) }),
      ].filter(Boolean).join('\n\n'),
      confirmLabel: t('Show'), cancelLabel: t('Not now'),
    });
    asked.add(address);
    if (ok) simplePins.add(address);
  }
  refreshContacts();
}

// For the back gesture (navigation.js)
const groupLayer = { open: () => !dialog.hidden, close: closeGroupDialog };

export { openGroupDialog, showGroupActions, offerGroups, authorName, namesOf, groupLayer };
