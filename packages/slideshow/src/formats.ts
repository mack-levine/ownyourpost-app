import type { SlideshowFormat } from './types.ts';

const hook = (line: string, guidance: string): SlideshowFormat['slides'][number] =>
  ({ role: 'hook', guidance, line });
const point = (line: string, guidance: string): SlideshowFormat['slides'][number] =>
  ({ role: 'point', guidance, line });
const step = (line: string, guidance: string): SlideshowFormat['slides'][number] =>
  ({ role: 'step', guidance, line });

/** A line that claims nothing about the business, so the offline writer may use it as it is. */
const plain = (s: SlideshowFormat['slides'][number]): SlideshowFormat['slides'][number] => ({ ...s, plain: true });

/**
 * Proven shapes, written for the four brands this is first used on.
 * These are structures, not copies of anyone's posts. A reference the owner
 * adds is stored separately and is not mixed into this list.
 */
/** Hand-written formats for the owner's brands. The full library is `FORMAT_LIBRARY` in format-catalog.ts. */
export const CURATED_FORMATS: readonly SlideshowFormat[] = [
  {
    id: 'parenting-bedtime-list',
    name: 'Bedtime list',
    niche: 'parenting',
    kind: 'listicle',
    summary: 'A short list of a real evening routine. The product stays off the slides unless the plug setting says otherwise.',
    slides: [
      plain(hook('Bedtime rituals that stay on paper', 'Open with a screen-free evening. No hype.')),
      plain(point('The phone goes in the kitchen before the envelope comes out.', 'One concrete move a parent can do tonight.')),
      plain(point('Read the letter once, then hand it over. Let them hold the paper.', 'A physical detail, not a moral.')),
      plain(point('Ask one question from the letter and wait. The pause is the point.', 'Show the parent waiting, not performing.')),
      plain(point('Leave a pencil out. A drawing counts as a reply.', 'A small object and what it is for.')),
      plain(point('Same chair, same time. The mailbox is the routine.', 'Close on the repeat, not a sales line.')),
    ],
  },
  {
    id: 'parenting-letter-story',
    name: 'A letter arrived',
    niche: 'parenting',
    kind: 'story',
    summary: 'One evening, told in order: the mail, the reading, the reply.',
    slides: [
      hook('The letter was thicker than last month.', 'Start in the middle of a real moment.'),
      point('{detail}', 'What the letter actually is, in one sentence from the product facts.'),
      point('They made me read the postscript twice.', 'A turn. A specific line, not a feeling word.'),
      point('The reply was a drawing of a dog with too many legs.', 'The child is not described. The drawing is.'),
      point('We put it by the door so it goes out with the morning mail.', 'End on the object leaving the house.'),
    ],
  },
  {
    id: 'parenting-before-after',
    name: 'Before and after lights-out',
    niche: 'parenting',
    kind: 'before_after',
    summary: 'The half hour before bed, then the same half hour with the letter.',
    slides: [
      plain(hook('The half hour before lights-out, two ways.', 'Name the time of day. Do not scold screens.')),
      point('Before: one more episode, then another, then a fight about the tablet.', 'Ordinary before. Specific.'),
      point('After: one envelope, one letter, one question.', 'The after is fewer things, not a better parent.'),
      point('{detail}', 'Only what the product really is.'),
      point('The tablet is still in the house. It is just not the last thing.', 'Honest close. No miracle.'),
    ],
  },
  {
    id: 'parenting-tips',
    name: 'Reading a story letter',
    niche: 'parenting',
    kind: 'tips',
    summary: 'How to read one letter so it lasts longer than two minutes.',
    slides: [
      hook('How we read one letter so it lasts past bedtime.', 'Practical, first person, parent speaking.'),
      plain(step('Sit somewhere with a lamp, not the big light.', 'A place in the room.')),
      plain(step('Read the address out loud before the story.', 'A small ceremony.')),
      plain(step('Stop at the first hard word and let them guess.', 'One teaching move, lightly.')),
      plain(step('Write the reply in the morning, not at 8:40pm.', 'A time that sounds lived-in.')),
    ],
  },
  {
    id: 'parenting-first-person',
    name: 'Parent, not narrator',
    niche: 'parenting',
    kind: 'first_person',
    summary: 'First person from the parent. No child\'s face, no child\'s name.',
    slides: [
      hook('I stopped negotiating the last ten minutes.', 'A parent admitting a specific change.'),
      point('The deal is one letter, then the light goes off.', 'The rule in one sentence.'),
      point('{detail}', 'What arrives, from the facts only.'),
      point('I do not narrate it. I read what is on the page.', 'The parent gets out of the way.'),
      point('Some nights the reply is one word. That still counts.', 'Close small.'),
    ],
  },
  {
    id: 'parenting-myth',
    name: 'What the letter is not',
    niche: 'parenting',
    kind: 'myth',
    summary: 'A wrong guess about the product, then the plain version.',
    slides: [
      hook('It is not a screen with a stamp on it.', 'Knock down the obvious wrong idea.'),
      point('Myth: another app that reads a story at them.', 'Name the myth in plain words.'),
      point('Fact: paper, a stamp, a letter they can lose under the couch.', 'The fact is physical.'),
      point('{detail}', 'One true sentence from the brief.'),
      point('If it needs a password, it is not this.', 'Close on what it refuses to be.'),
    ],
  },
  {
    id: 'bakery-ranked',
    name: 'Ranked this week',
    niche: 'bakery',
    kind: 'ranking',
    summary: 'A ranked list of real items. Only name things the brief actually sells.',
    slides: [
      hook('Maple Falls treats, ranked by what sold out.', 'A place and a rule for the ranking.'),
      point('First: the one that is gone by noon. {detail}', 'The top item, only if the brief supports it. Otherwise a category.'),
      point('Second: whatever is still warm at 2.', 'A time of day in the shop.'),
      point('Third: the box people buy for someone else.', 'A gift, not a slogan.'),
      point('The ranking changes when the oven does. This is this week.', 'Say it is temporary.'),
    ],
  },
  {
    id: 'bakery-how',
    name: 'How a box gets made',
    niche: 'bakery',
    kind: 'how_to',
    summary: 'Steps in the kitchen, then how to order. Real photos belong here.',
    slides: [
      plain(hook('From the first tray to the box on the counter.', 'Start at a station, not a slogan.')),
      step('Butter, sugar, and the timer we actually use.', 'Ingredients without a recipe dump.'),
      step('They cool on the rack by the window.', 'A place in the room.'),
      step('Twelve to a box, tied, labeled with the day.', 'A number and an object.'),
      step('{detail}', 'How someone in town actually gets one.'),
    ],
  },
  {
    id: 'bakery-countdown',
    name: 'Holiday boxes',
    niche: 'bakery',
    kind: 'countdown',
    summary: 'A pre-order countdown. Dates only if the brief has them.',
    slides: [
      hook('Holiday boxes are counted, not guessed.', 'Scarcity only if it is true. The writer must not invent a number.'),
      point('We bake what was ordered. That is the whole plan.', 'The rule.'),
      point('{detail}', 'What is in the box, from the brief.'),
      point('Pickup is in Maple Falls. The note on the box says when.', 'Place. Do not invent a street if it is not in the brief.'),
      point('When the list is full, the list is full.', 'Close without begging.'),
    ],
  },
  {
    id: 'bakery-this-or-that',
    name: 'This or that',
    niche: 'bakery',
    kind: 'before_after',
    summary: 'Two real choices side by side. No fake loser.',
    slides: [
      hook('Two boxes. Pick before you get to the counter.', 'A choice a customer actually has.'),
      point('Box one: the weekday dozen. Less fuss, still warm.', 'Describe one without insulting it.'),
      point('Box two: the one with the thing people drive for.', 'The second, still specific.'),
      point('{detail}', 'Where and when, from the brief.'),
      point('Either one, same oven.', 'Close even.'),
    ],
  },
  {
    id: 'fantasy-start-sit',
    name: 'Start or sit',
    niche: 'fantasy',
    kind: 'tips',
    summary: 'One start, one sit, and the reason. No stats that are not in the brief.',
    slides: [
      plain(hook('One start, one sit, and the reason.', 'Do not name a player unless the brief does.')),
      plain(point('Start the one with the easier afternoon, not the louder name.', 'A rule of thumb.')),
      point('Sit the one whose game is already a blowout by breakfast.', 'A situation, not a rumor.'),
      point('{detail}', 'What the product does with that choice.'),
      plain(point('Check it again an hour before kickoff. News moves.', 'The list expires. Say so.')),
    ],
  },
  {
    id: 'fantasy-waiver',
    name: 'Waiver wire',
    niche: 'fantasy',
    kind: 'listicle',
    summary: 'Three adds worth a look. Refuse any number that is not in the brief.',
    slides: [
      hook('Three adds that are still on waivers.', 'A number, and the claim that they are available only if the brief says so.'),
      point('The first is the handcuff everyone remembers too late.', 'A role, not a fake stat line.'),
      point('The second had one quiet week and got dropped.', 'A pattern.'),
      point('The third is a kicker. Someone has to say it.', 'Permission to be ordinary.'),
      point('{detail}', 'Where the list lives.'),
    ],
  },
  {
    id: 'fantasy-talk',
    name: 'Trash talk, written down',
    niche: 'fantasy',
    kind: 'first_person',
    summary: 'A league argument, funny and specific. No slurs, no real people\'s names unless the brief has them.',
    slides: [
      hook('The group chat has opinions. The scoreboard does not.', 'Set up a league argument.'),
      point('Last place owes the punishment. Write it down before Sunday.', 'A stake.'),
      point('The excuse this week was the kicker. It is always the kicker.', 'One running joke.'),
      point('{detail}', 'What the product keeps so the argument has a receipt.'),
      point('Settle it on the scoreboard, then screenshot nothing. It is already saved.', 'Close.'),
    ],
  },
  {
    id: 'building-shipped',
    name: 'What shipped',
    niche: 'building',
    kind: 'listicle',
    summary: 'A build recap. Only claims that are in the brief.',
    slides: [
      hook('What actually shipped this week.', 'A recap, not a launch announcement.'),
      point('One screen a person can finish on a phone.', 'A thing that exists.'),
      point('One bug that ate a morning and turned out to be a clock.', 'A specific mistake shape. Do not invent a customer.'),
      point('{detail}', 'The project, in the brief\'s words.'),
      point('Next week is the part that is still ugly.', 'Name the unfinished thing without drama.'),
    ],
  },
  {
    id: 'building-mistake',
    name: 'The mistake',
    niche: 'building',
    kind: 'story',
    summary: 'One mistake, the cause, the fix. No lesson-shaped last line.',
    slides: [
      hook('I shipped the wrong time for a day.', 'A concrete failure.'),
      point('The database clock and the laptop clock were not the same clock.', 'The cause, mechanical.'),
      point('Posts looked early on my machine and late everywhere else.', 'What a person saw.'),
      point('The fix was to ask the database what time it is.', 'The fix in one sentence.'),
      point('{detail}', 'The project this happened in, if the brief says.'),
    ],
  },
  {
    id: 'building-numbers',
    name: 'The numbers',
    niche: 'building',
    kind: 'listicle',
    summary: 'A numbers recap. If a figure is not in the brief, the slide says so instead of guessing.',
    slides: [
      hook('The numbers I can stand behind.', 'Promise only sourced figures.'),
      point('Sign-ups: only the figure in the brief, or "not counted yet."', 'Refuse a made-up metric.'),
      point('What people actually did: the one action the brief names.', 'A behavior, not a vibe.'),
      point('What it cost: domains, and anything else the brief lists. Nothing else.', 'Money only from facts.'),
      point('{detail}', 'What the project is.'),
    ],
  },
  {
    id: 'general-list',
    name: 'A plain list',
    niche: 'general',
    kind: 'listicle',
    summary: 'Five specific points from the brief. Works for a product that does not fit the other niches.',
    slides: [
      plain(hook('Worth knowing before you try it.', 'A stake.')),
      point('{detail}', 'The product in one sentence.'),
      plain(point('Who it is for: {audience}', 'The audience, or "The owner has not said" if blank.')),
      point('What it refuses to do matters as much as what it does.', 'One limit.'),
      plain(point('Try the smallest version first.', 'A next step that is not a hard sell.')),
    ],
  },
  {
    id: 'general-story',
    name: 'One story',
    niche: 'general',
    kind: 'story',
    summary: 'A short story shape: scene, snag, change, result.',
    slides: [
      hook('It started with a thing that kept failing quietly.', 'A scene.'),
      point('The snag was ordinary and expensive in time.', 'The problem, concrete.'),
      point('{detail}', 'What the product did, from the brief.'),
      point('The result was smaller than a launch and more useful.', 'A modest result. No fake metric.'),
      point('That is the whole story.', 'Stop.'),
    ],
  },
  {
    id: 'general-tips',
    name: 'Tips from the work',
    niche: 'general',
    kind: 'tips',
    summary: 'Three or four tips a customer could use even if they never buy.',
    slides: [
      hook('Tips we use ourselves.', 'Useful even without the product.'),
      plain(step('Write the offer in one sentence a neighbor would understand.', 'Clarity.')),
      plain(step('Put the price where the photo is, not in a comment.', 'A placement.')),
      plain(step('Answer the question people actually ask, then stop.', 'Restraint.')),
      step('{detail}', 'Where this product fits, lightly.'),
    ],
  },
];

