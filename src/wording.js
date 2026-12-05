// Guest-facing wording (Setup → Wording). Every line guests read on the waiver, rating, tip, game
// and leaderboard pages, plus the short emails, has a default here. Saved changes live in
// settings.text as { 'group.key': 'their wording' }; a blank or missing value means the default,
// so improving a default in code reaches everyone who hasn't changed that line.

import { getSettings, DEFAULTS } from './settings.js';

// [key, label, default, options]. options.vars lists the {placeholders} the line understands;
// options.long gives a multi-line box in Setup.
export const WORDING = [
  {
    id: 'waiver', title: 'Waiver screens', where: 'The waiver page, on the kiosk and on phones',
    items: [
      ['roomHeading', 'Choose a room', 'Which room are you playing?'],
      ['dateHeading', 'Choose a day', 'What day are you playing?'],
      ['dateNote', 'Under "Choose a day"', "It's important to choose the correct date."],
      ['dateOther', '"Another date" label', 'Another date'],
      ['continue', '"Continue" button', 'Continue'],
      ['timeHeading', 'Choose a time', 'What time is your game?'],
      ['noGames', 'No games that day', 'There are no games in this room on that day. Please check your booking, or ask a game master.'],
      ['showAllTimes', '"Show all times" link', "Don't see your time? Show all times"],
      ['slotBooked', 'A booked time', 'Booked'],
      ['slotSignedOf', 'Signed so far, booking size known', '{signed} of {players} signed', { vars: '{signed} {players}' }],
      ['slotSigned', 'Signed so far', '{signed} signed', { vars: '{signed}' }],
      ['liveHeading', 'Live page: heading', 'Which game are you here for?'],
      ['liveNote', 'Live page: under the heading', 'Tap your game. These are the ones starting around now.'],
      ['liveLater', 'Live page: nothing starting soon', 'Nothing starts in the next couple of hours. Here are the next games today.', { long: true }],
      ['liveNone', 'Live page: no more games today', 'There are no more games today.'],
      ['liveStartsIn', 'Live page: starts soon', 'Starts in {minutes} min', { vars: '{minutes}' }],
      ['liveStartsNow', 'Live page: starting now', 'Starting now'],
      ['liveStarted', 'Live page: already started', 'Started {minutes} min ago', { vars: '{minutes}' }],
      ['liveOther', 'Live page: "choose another" link', 'Not here? Choose your room and time'],
      ['returningHeading', 'Been here before?', 'Have you played with us before?'],
      ['returningNote', 'Under "Been here before?"', "If you've signed our waiver before, we can fill in your details for you."],
      ['returningYes', '"Yes" button', "Yes, I've been here before"],
      ['returningNo', '"No" button', "No, it's my first time"],
      ['lookupHeading', 'Find a returning guest', 'Welcome back!'],
      ['lookupNote', 'Under "Find a returning guest"', 'Enter the email and last name you used last time.'],
      ['lookupButton', '"Find me" button', 'Find me'],
      ['lookupNotFound', 'Not found', "We couldn't find you."],
      ['lookupNotFoundNote', 'Not found, the hint', 'Check the spelling, or try the email you used last time.'],
      ['continueNew', '"New guest" button', 'Continue as a new guest'],
      ['whichOne', 'More than one match', 'Which one is you?'],
      ['looking', 'While searching', 'Looking...'],
      ['whoHeading', 'Who are you signing for?', 'Who are you signing for?'],
      ['whoAdult', '"Just me" button', 'Just me'],
      ['whoAdultNote', 'Under "Just me"', "I'm {age} or older", { vars: '{age}' }],
      ['whoMinors', '"Me and minors" button', 'Me and minor(s)'],
      ['whoMinorsNote', 'Under "Me and minors"', "I'm a parent or guardian signing for kids under {age}", { vars: '{age}' }],
      ['minorCountHeading', 'How many minors?', 'How many minors are you signing for?'],
      ['guardianHeading', 'Is the parent playing?', 'Will you be playing in this game too?'],
      ['guardianNote', 'Under "Is the parent playing?"', 'Choose "No" if you\'re dropping the kids off or just watching.'],
      ['formHeading', 'The form, new guest', 'Sign the waiver'],
      ['formHeadingReturning', 'The form, returning guest', 'Welcome back, {name}!', { vars: '{name}' }],
      ['detailsHeading', 'Details heading', 'Your details'],
      ['guardianDetailsHeading', 'Details heading, signing for minors', "Parent or guardian's details"],
      ['firstName', 'First name label', 'First name'],
      ['lastName', 'Last name label', 'Last name'],
      ['email', 'Email label', 'Email'],
      ['birthdate', 'Birthdate label (when asking for the date)', 'Your birthdate'],
      ['ageCheck', 'Age checkbox (when not asking for the date)', 'I am {age} years or older', { vars: '{age}' }],
      ['summaryName', 'Returning guest summary: "Name"', 'Name'],
      ['summaryPhone', 'Returning guest summary: "Phone"', 'Phone'],
      ['editDetails', 'Returning guest summary: "Edit"', 'Edit'],
      ['endingIn', 'Returning guest summary: the phone on file', 'ending in {digits}', { vars: '{digits}' }],
      ['onFile', 'Returning guest: a detail already on file', 'We have this on file. Leave it blank to keep it.'],
      ['onFilePhone', 'Returning guest: a phone number on file', 'We have the number ending in {digits}. Leave it blank to keep it.', { vars: '{digits}' }],
      ['minorsHeading', 'Minors heading', "Minors you're signing for"],
      ['tapMinors', 'Minors seen before', "Tap everyone who's with you today."],
      ['minorFirst', 'Minor first name label', 'Minor #{n} first name', { vars: '{n}' }],
      ['minorLast', 'Minor last name label', 'Last name'],
      ['minorBirthdate', 'Minor birthdate label', 'Birthdate'],
      ['removeMinor', '"Remove" link', 'Remove'],
      ['addMinor', '"Add a minor" button', '+ Add a minor'],
      ['addAnotherMinor', '"Add another minor" button', '+ Add another minor'],
      ['readHeading', 'Above the waiver text', 'Please read the waiver'],
      ['signHeading', 'Above the signature', 'Agree and sign'],
      ['consentLabel', 'Agreement checkbox', 'I AGREE TO THE TERMS PROVIDED AND CONSENT TO THE USE OF MY ELECTRONIC SIGNATURE', { long: true, hint: 'Keep the legal meaning if you reword this.' }],
      ['emailCopyLabel', '"Email me a copy" checkbox', 'Email me a copy of this waiver'],
      ['signHere', 'Signature box label', 'Sign below with your finger or mouse'],
      ['signHint', 'Inside the signature box', 'Sign here'],
      ['clearSignature', '"Clear signature" link', 'Clear signature'],
      ['signButton', '"Sign" button', 'Sign waiver'],
      ['saving', 'While signing', 'Saving...'],
      ['needConsent', 'Agreement box not ticked', 'Please check the box to agree to the terms.'],
      ['needSignature', 'No signature', 'Please sign in the box.'],
      ['teamHeading', 'Team name screen', "You're signed in!"],
      ['teamQuestion', 'Team name question', 'What will your team be called?'],
      ['teamLabel', 'Team name label', 'Team name'],
      ['teamRandom', '"Randomize" button', 'Randomize'],
      ['teamSave', '"Save team name" button', 'Save team name'],
      ['teamSkip', '"Skip" link', 'Skip, someone else will name us'],
      ['doneHeading', 'Done', "You're all set, {name}!", { vars: '{name}' }],
      ['doneMessage', 'Done, on the kiosk', "Let a game master know you're here. Good luck!"],
      ['doneRemote', 'Done, signing ahead', 'See you at {room} on {date} at {time}.', { vars: '{room} {date} {time}' }],
      ['doneShareNote', 'Done, signing ahead: share note', "Everyone in your group needs to sign. Share this page's link with them, or they can sign when they arrive.", { long: true }],
      ['returningThanks', 'Done, returning guest', 'Thanks for coming back!'],
      ['teamIs', 'Done: team name', 'Team: {team}', { vars: '{team}' }],
      ['signedOne', 'Done: one signed', '1 player has signed for this game'],
      ['signedMany', 'Done: more signed', '{n} players have signed for this game', { vars: '{n}' }],
      ['statPlayed', 'Returning guest stats: rooms', 'rooms played'],
      ['statEscaped', 'Returning guest stats: escapes', 'escaped'],
      ['statPoints', 'Returning guest stats: points', 'points'],
      ['shareButton', '"Share" button', 'Share the link with my group'],
      ['shareMessage', 'Shared message', 'Please sign your waiver for {room} before we play:', { vars: '{room}' }],
      ['nextInGroup', '"Next person" button', 'Next person in this group'],
      ['signAnother', '"Sign for someone else" button', 'Sign for someone else'],
      ['startOver', '"Start over" button', 'Start over'],
      ['back', '"Back" button', 'Back'],
      ['countdown', 'Kiosk countdown', 'This screen resets in {seconds} seconds.', { vars: '{seconds}' }],
    ],
  },
  {
    id: 'rate', title: 'Rating page', where: 'Where guests land after tapping a star in an email',
    note: 'The question and the prompts after a rating are in Setup → Photos & results, with the review threshold.',
    items: [
      ['star1', '1 star', 'Not great'],
      ['star2', '2 stars', 'It was OK'],
      ['star3', '3 stars', 'Good'],
      ['star4', '4 stars', 'Really good'],
      ['star5', '5 stars', 'Amazing!'],
      ['tapStar', 'Before a star is tapped', 'Tap a star'],
      ['reviewButton', 'Review buttons', 'Review us on {site}', { vars: '{site}' }],
      ['feedbackPlaceholder', 'Feedback box hint', 'Anything at all: puzzles, staff, the room, booking...'],
      ['feedbackSend', '"Send" button', 'Send to the team'],
      ['feedbackThanks', 'After sending feedback', 'Thanks for telling us. We read every message and use it to make the games better.', { long: true }],
      ['publicLinks', 'Small public review links', 'Or leave a public review:'],
      ['thanks', 'Below the threshold, no feedback asked', 'Thanks for letting us know! We hope to see you again.'],
    ],
  },
  {
    id: 'game', title: 'Game page', where: "A team's shareable page with their photos and result",
    items: [
      ['escaped', 'Escaped badge', 'Escaped in {time}', { vars: '{time}' }],
      ['failed', 'Not escaped badge', 'So close!'],
      ['photosEmailed', 'Photos not shown publicly', 'Your team photos were emailed to your team.'],
      ['share', '"Share" button', 'Share'],
      ['linkCopied', 'After copying the link', 'Link copied!'],
      ['shareEscaped', 'Shared message, escaped', 'We escaped {room} in {time}!', { vars: '{room} {time}' }],
      ['shareFailed', 'Shared message, not escaped', 'We took on {room}!', { vars: '{room}' }],
      ['leaderboard', '"Leaderboard" button', 'See the leaderboard'],
      ['book', '"Book" button', 'Book another room'],
    ],
  },
  {
    id: 'tip', title: 'Tip page', where: "A game master's tip page and printed sign",
    note: 'The "Your game master" heading is in Setup → Photos & results.',
    items: [
      ['intro', 'Tip page message', 'Thanks for playing! If you had a great time, you can leave {gm} a tip.', { vars: '{gm}', long: true }],
      ['scan', 'Under the QR code', 'Scan to tip {gm}', { vars: '{gm}' }],
    ],
  },
  {
    id: 'board', title: 'Leaderboard', where: 'The public leaderboard and the lobby TV',
    note: 'The leaderboard title is in Setup → Leaderboard.',
    items: [
      ['empty', 'A room with no escapes yet', 'No escapes yet. Will it be you?'],
      ['recent', 'Recent escapes heading', 'Recent escapes'],
      ['tvScan', 'TV: beside the QR code', 'Scan to sign your waiver'],
      ['tvLatest', 'TV: latest escape', 'Latest escape:'],
    ],
  },
  {
    id: 'emails', title: 'Short emails', where: 'The signed-waiver copy and the review-only email',
    note: 'The results email is in Setup → Photos & results; booking invites are in Setup → Bookings.',
    items: [
      ['copySubject', 'Waiver copy: subject', 'Your signed waiver from {business}', { vars: '{business}' }],
      ['copyGreeting', 'Waiver copy: greeting', 'Hi {name},', { vars: '{name}' }],
      ['copyMessage', 'Waiver copy: message', 'Thanks for signing our waiver. A copy is attached for your records.', { long: true }],
      ['copySignoff', 'Waiver copy: sign-off', 'See you soon!'],
      ['reviewSubject', 'Review email: subject', 'How was {room}?', { vars: '{room} {team}' }],
      ['reviewIntro', 'Review email: greeting', 'Hi {name}, thanks for playing!', { vars: '{name} {team} {room}' }],
      ['ratingHint', 'Under the stars in emails', 'Tap a star (1 = not great, 5 = amazing)'],
    ],
  },
];

export const DEFAULT_WORDING = Object.fromEntries(WORDING.flatMap((g) => g.items.map(([k, , d]) => [`${g.id}.${k}`, d])));

// Settings that held a line before the Wording page existed. A changed old value is still used
// until that line is edited on the Wording page (saving it there resets the old setting).
export const LEGACY = {
  'waiver.doneMessage': ['waiver', 'doneMessage'],
  'emails.copySubject': ['email', 'copySubject'],
};

const blank = (v) => v === undefined || v === null || String(v).trim() === '';

// Every line, with saved wording over the defaults: { 'waiver.roomHeading': '...', ... }.
export function allWording(settings = getSettings()) {
  const out = { ...DEFAULT_WORDING };
  for (const [key, [section, field]] of Object.entries(LEGACY)) {
    const old = settings[section]?.[field];
    if (!blank(old) && old !== DEFAULTS[section][field]) out[key] = old;
  }
  for (const [key, v] of Object.entries(settings.text || {})) if (key in out && !blank(v)) out[key] = String(v);
  return out;
}

// One group's lines without the prefix, for a page: wordingFor('rate').star5.
export function wordingFor(group, settings = getSettings()) {
  const all = allWording(settings);
  const prefix = `${group}.`;
  return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
}

// Fill {placeholders}; unknown ones are left as they are.
export function fill(text, vars = {}) {
  return String(text ?? '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])));
}

// Clean a save from Setup: known keys only; a line equal to its default is stored blank.
export function cleanWording(input) {
  const out = {};
  for (const [key, v] of Object.entries(input || {})) {
    if (!(key in DEFAULT_WORDING)) continue;
    const text = String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, 600);
    out[key] = text === DEFAULT_WORDING[key] ? '' : text;
  }
  return out;
}
