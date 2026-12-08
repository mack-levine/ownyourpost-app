import { findBanned } from './banned.ts';
import { CURATED_FORMATS } from './formats.ts';
import type { SlideshowFormat } from './types.ts';

export interface CatalogNiche {
  id: string;
  label: string;
  thing: string;
  place: string;
  person: string;
}

/** Niches the generated library covers. The original five ids stay, so saved briefs still match. */
export const CATALOG_NICHES: readonly CatalogNiche[] = [
  { id: 'parenting', label: 'Stories for parents', thing: 'a paper letter', place: 'the kitchen table', person: 'a parent' },
  { id: 'bakery', label: 'Bakery and local food', thing: 'a box from the oven', place: 'the counter', person: 'a regular' },
  { id: 'fantasy', label: 'Fantasy sports', thing: 'the waiver wire', place: 'the league chat', person: 'a manager' },
  { id: 'building', label: 'Building in public', thing: 'a shipped piece', place: 'the work log', person: 'the builder' },
  { id: 'general', label: 'General', thing: 'the offer', place: 'the first screen', person: 'a customer' },
  { id: 'fitness', label: 'Fitness', thing: 'one workout', place: 'the living room', person: 'a beginner' },
  { id: 'beauty', label: 'Beauty', thing: 'a simple routine', place: 'the sink', person: 'someone in a hurry' },
  { id: 'food', label: 'Home cooking', thing: 'a weeknight meal', place: 'a small kitchen', person: 'the cook' },
  { id: 'travel', label: 'Travel', thing: 'one neighborhood', place: 'on foot', person: 'a visitor' },
  { id: 'finance', label: 'Personal money', thing: 'one bill', place: 'the kitchen table', person: 'a household' },
  { id: 'education', label: 'Learning', thing: 'one lesson', place: 'a notebook', person: 'a student' },
  { id: 'pets', label: 'Pets', thing: 'a daily walk', place: 'the front door', person: 'an owner' },
  { id: 'home', label: 'Home', thing: 'one room', place: 'the hallway', person: 'the person who lives there' },
  { id: 'realestate', label: 'Homes for sale', thing: 'one listing', place: 'the front step', person: 'a buyer' },
  { id: 'saas', label: 'Software', thing: 'one screen', place: 'a phone', person: 'a new user' },
  { id: 'gaming', label: 'Games', thing: 'one match', place: 'the lobby', person: 'a player' },
  { id: 'fashion', label: 'Clothes', thing: 'one outfit', place: 'the closet', person: 'the wearer' },
  { id: 'health', label: 'Health habits', thing: 'one habit', place: 'the morning', person: 'a patient of their own life' },
  { id: 'music', label: 'Music', thing: 'one song', place: 'the practice room', person: 'a listener' },
  { id: 'photography', label: 'Photography', thing: 'one frame', place: 'the window', person: 'the photographer' },
  { id: 'local-service', label: 'Local service', thing: 'one visit', place: 'the driveway', person: 'a neighbor' },
  { id: 'coffee', label: 'Coffee', thing: 'one cup', place: 'the bar', person: 'a regular' },
  { id: 'books', label: 'Books', thing: 'one chapter', place: 'a chair', person: 'a reader' },
  { id: 'sports', label: 'Sports', thing: 'one practice', place: 'the field', person: 'a player' },
  { id: 'crafts', label: 'Crafts', thing: 'one project', place: 'the work table', person: 'a maker' },
  { id: 'outdoors', label: 'Outdoors', thing: 'one trail', place: 'the trailhead', person: 'a hiker' },
];

type Slide = SlideshowFormat['slides'][number];
const hook = (line: string, guidance: string): Slide => ({ role: 'hook', line, guidance });
const point = (line: string, guidance: string): Slide => ({ role: 'point', line, guidance });
const step = (line: string, guidance: string): Slide => ({ role: 'step', line, guidance });
/** A line that claims nothing about the business, so the offline writer may use it as it is. */
const plain = (s: Slide): Slide => ({ ...s, plain: true });

interface Pattern {
  key: string;
  kind: SlideshowFormat['kind'];
  name: string;
  goal: string;
  slides: (n: CatalogNiche) => Slide[];
}

const PATTERNS: readonly Pattern[] = [
  {
    key: 'list-5', kind: 'listicle', name: 'Five specifics', goal: 'teach',
    slides: (n) => [
      plain(hook(`Things to know about ${n.thing}`, `Open with ${n.thing}. No hype.`)),
      point(`Start at ${n.place}. One detail, not a pile.`, `A place: ${n.place}.`),
      point(`The second is the part people skip.`, `Name the skipped step around ${n.thing}.`),
      point('{detail}', 'One sentence from the brief, or leave the slot if the brief is thin.'),
      point(`Write what ${n.person} would do tomorrow.`, 'A next action small enough to finish.'),
      point('Stop when the list is useful.', 'Close without a slogan.'),
    ],
  },
  {
    key: 'list-3', kind: 'listicle', name: 'Three only', goal: 'awareness',
    slides: (n) => [
      hook(`Three things, then stop`, `A short list about ${n.thing}.`),
      point(`First: what ${n.person} can see at ${n.place}.`, 'A visible detail.'),
      point('Second: the mistake that wastes the hour.', 'One ordinary mistake.'),
      point('{detail}', 'The product, only if the brief supports it.'),
      point('Third: the part worth repeating next week.', 'A repeat, not a promise.'),
    ],
  },
  {
    key: 'list-7', kind: 'listicle', name: 'Seven notes', goal: 'teach',
    slides: (n) => [
      hook(`Seven notes on ${n.thing}`, 'Seven, each one concrete.'),
      point(`Note one belongs at ${n.place}.`, 'Set the scene.'),
      point('Note two is a number you can check.', 'A count, not a vibe.'),
      point('Note three is what to skip.', 'A subtraction.'),
      point('{detail}', 'From the brief.'),
      point(`Note five is what ${n.person} asks out loud.`, 'A real question, paraphrased, not invented stats.'),
      point('The last two can wait until tomorrow.', 'Permission to stop.'),
    ],
  },
  {
    key: 'tips', kind: 'tips', name: 'Tips you can use unpaid', goal: 'teach',
    slides: (n) => [
      plain(hook(`Tips for ${n.thing} that work without buying anything`, 'Useful even if they never buy.')),
      plain(step(`Clear ${n.place} before you start.`, 'A setup step.')),
      plain(step('Do the smallest version once.', 'A first rep.')),
      plain(step(`Ask ${n.person} what was confusing.`, 'A feedback step.')),
      step('{detail}', 'Where this offer fits, lightly.'),
    ],
  },
  {
    key: 'story', kind: 'story', name: 'One scene', goal: 'awareness',
    slides: (n) => [
      hook(`It started at ${n.place}.`, 'A scene, not a moral.'),
      point(`The snag was ${n.thing} taking longer than it looked.`, 'The problem, concrete.'),
      point('{detail}', 'What changed, from the brief only.'),
      point(`What ${n.person} noticed was small.`, 'A modest result.'),
      point('That is the whole story.', 'Stop.'),
    ],
  },
  {
    key: 'before-after', kind: 'before_after', name: 'Before and after', goal: 'convert',
    slides: (n) => [
      hook(`Before and after, at ${n.place}.`, 'Name the place. Do not invent a metric.'),
      point('Before: more steps than the job needed.', 'The before, ordinary.'),
      point(`After: ${n.thing}, then done.`, 'The after is fewer things.'),
      point('{detail}', 'Only what is true in the brief.'),
      point('The old way still exists. It is just not the last step.', 'Honest close.'),
    ],
  },
  {
    key: 'myth', kind: 'myth', name: 'Myth and fact', goal: 'teach',
    slides: (n) => [
      hook(`A wrong idea about ${n.thing}.`, 'Name the myth plainly.'),
      point('Myth: it has to be complicated to count.', 'The wrong version.'),
      point(`Fact: ${n.person} can do it at ${n.place}.`, 'The plain version.'),
      point('{detail}', 'The offer, if it belongs.'),
      point('If it needs a speech, it is not this.', 'Close on what it refuses.'),
    ],
  },
  {
    key: 'ranking', kind: 'ranking', name: 'Ranked this week', goal: 'awareness',
    slides: (n) => [
      hook(`Ranked this week, by what actually got used.`, `A ranking rule for ${n.thing}. Say it expires.`),
      point('First: the one that ran out.', 'The top, without a fake sales number.'),
      point('Second: the quiet one people come back for.', 'Second place, specific.'),
      point('{detail}', 'From the brief.'),
      point('The order changes next week.', 'Temporary on purpose.'),
    ],
  },
  {
    key: 'how', kind: 'how_to', name: 'How it happens', goal: 'teach',
    slides: (n) => [
      plain(hook(`How ${n.thing} actually happens.`, 'Start at a station, not a slogan.')),
      step(`Set up at ${n.place}.`, 'A place.'),
      step('Do the middle step slowly.', 'The step people rush.'),
      plain(step('Check it once before you call it done.', 'A check.')),
      step('{detail}', 'How someone gets it, from the brief.'),
    ],
  },
  {
    key: 'first', kind: 'first_person', name: 'First person', goal: 'community',
    slides: (n) => [
      hook(`I stopped complicating ${n.thing}.`, 'A person admitting a change.'),
      point(`The rule now: one pass, at ${n.place}.`, 'The rule in one sentence.'),
      point('{detail}', 'The product in the brief’s words.'),
      point(`I do not narrate it for ${n.person}.`, 'Get out of the way.'),
      point('Some days the result is small. It still counts.', 'Close small.'),
    ],
  },
  {
    key: 'countdown', kind: 'countdown', name: 'A real deadline', goal: 'convert',
    slides: (n) => [
      hook(`A deadline only if the brief has one.`, `Do not invent a date for ${n.thing}.`),
      point('We make what was asked for. That is the plan.', 'The rule.'),
      point('{detail}', 'What is included, from the brief.'),
      point(`Pickup or delivery is at ${n.place}. The note says when.`, 'Place. No invented street.'),
      point('When the list is full, the list is full.', 'Close without begging.'),
    ],
  },
  {
    key: 'mistakes', kind: 'listicle', name: 'Mistakes worth skipping', goal: 'teach',
    slides: (n) => [
      plain(hook(`Mistakes ${n.person} can skip.`, 'A list of errors, not shame.')),
      plain(point(`Starting without clearing ${n.place}.`, 'Mistake one.')),
      plain(point(`Treating ${n.thing} like it needs a speech.`, 'Mistake two.')),
      plain(point('Adding a step that does not change the result.', 'Mistake three.')),
      point('{detail}', 'What we do instead, from the brief.'),
    ],
  },
  {
    key: 'objections', kind: 'myth', name: 'The objections', goal: 'convert',
    slides: (n) => [
      hook(`The objections, answered plainly.`, `About ${n.thing}. No dunking.`),
      point('Too small: small is the point.', 'Objection one.'),
      point(`Too much trouble: it happens at ${n.place}.`, 'Objection two.'),
      point('{detail}', 'What it costs or includes, only from the brief.'),
      point('If it is not for you, it is not for you.', 'Leave the door open.'),
    ],
  },
  {
    key: 'checklist', kind: 'tips', name: 'Checklist', goal: 'teach',
    slides: (n) => [
      plain(hook(`A checklist for ${n.thing}.`, 'Boxes, not a manifesto.')),
      plain(step('The materials are in one place.', 'Gather.')),
      step(`The time is blocked at ${n.place}.`, 'Time.'),
      plain(step('One person knows what done looks like.', `That person may be ${n.person}.`)),
      step('{detail}', 'The offer as the optional last box.'),
    ],
  },
  {
    key: 'compare', kind: 'before_after', name: 'Two options', goal: 'convert',
    slides: (n) => [
      hook(`Two ways. Pick before you get to ${n.place}.`, 'A real choice.'),
      point('Option one: the plain version.', 'Describe it without insulting it.'),
      point('Option two: the one people make a trip for.', 'The second, still specific.'),
      point('{detail}', 'Where and when, from the brief.'),
      point('Either one, same standard.', 'Close even.'),
    ],
  },
  {
    key: 'day', kind: 'story', name: 'A day of it', goal: 'awareness',
    slides: (n) => [
      hook(`A day with ${n.thing}.`, 'Morning to done. No montage of fake hours.'),
      point(`Morning: setup at ${n.place}.`, 'Start.'),
      point('Midday: the part that actually takes the time.', 'Middle.'),
      point('{detail}', 'Where the offer shows up, if it does.'),
      point('Evening: put the tools back.', 'End on the objects.'),
    ],
  },
  {
    key: 'faq', kind: 'tips', name: 'Questions people ask', goal: 'community',
    slides: (n) => [
      hook(`Questions ${n.person} actually asks.`, 'Paraphrase. Do not invent a quote.'),
      point(`Where: ${n.place}.`, 'Place.'),
      point(`How long: as long as ${n.thing} takes, said honestly.`, 'Time, without a fake minute count.'),
      point('{detail}', 'What they get, from the brief.'),
      point('What we will not do is a fair question too.', 'A limit.'),
    ],
  },
];

function problemsOf(f: SlideshowFormat): string[] {
  const out: string[] = [];
  if (!f.id || !f.name || !f.summary || !f.niche) out.push('meta');
  if (f.slides.length < 4 || f.slides.length > 8) out.push('count');
  if (f.slides[0]?.role !== 'hook') out.push('hook');
  const blob = [f.name, f.summary, ...f.slides.flatMap((s) => [s.line, s.guidance])].join('\n');
  if (findBanned(blob).length) out.push('banned');
  if (new Set(f.slides.map((s) => s.line.trim().toLowerCase())).size !== f.slides.length) out.push('duplicate-line');
  return out;
}

/** Problems that should keep a format out of the library. Empty means it is fit to ship. */
export function formatProblems(f: SlideshowFormat): string[] {
  return problemsOf(f);
}

function generated(): SlideshowFormat[] {
  const seen = new Set<string>();
  const out: SlideshowFormat[] = [];
  for (const niche of CATALOG_NICHES) {
    for (const pattern of PATTERNS) {
      const slides = pattern.slides(niche);
      const id = `${niche.id}-${pattern.key}`;
      const signature = `${id}|${slides.map((s) => s.line).join('|')}`;
      if (seen.has(signature) || seen.has(id)) continue;
      const format: SlideshowFormat = {
        id,
        name: pattern.name,
        niche: niche.id,
        kind: pattern.kind,
        summary: `Goal: ${pattern.goal}. ${pattern.name} for ${niche.label.toLowerCase()}, built around ${niche.thing}.`,
        slides,
      };
      if (problemsOf(format).length) continue;
      seen.add(id);
      seen.add(signature);
      out.push(format);
    }
  }
  return out;
}

function merge(curated: readonly SlideshowFormat[], extra: SlideshowFormat[]): SlideshowFormat[] {
  const ids = new Set<string>();
  const out: SlideshowFormat[] = [];
  for (const f of [...curated, ...extra]) {
    if (ids.has(f.id)) continue;
    if (problemsOf(f).length) continue;
    ids.add(f.id);
    out.push(f);
  }
  return out;
}

/** Curated formats first, then the generated catalog. Ids are unique. Weak formats are dropped. */
export const FORMAT_LIBRARY: readonly SlideshowFormat[] = merge(CURATED_FORMATS, generated());

export function formatById(id: string): SlideshowFormat | undefined {
  return FORMAT_LIBRARY.find((f) => f.id === id);
}

export function formatsForNiche(niche: string): SlideshowFormat[] {
  const exact = FORMAT_LIBRARY.filter((f) => f.niche === niche);
  return exact.length ? exact : FORMAT_LIBRARY.filter((f) => f.niche === 'general');
}
