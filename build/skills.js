import yaml from "js-yaml";

import { loadFragment } from "./html.js";

/**
 * Learner skills: what a reader has learned at any point in a book, turned
 * into the "learner profile" they paste into an AI assistant at the start of
 * every chat. A book turns the feature on by having a skills.yaml next to its
 * config.json:
 *
 *   intro: I'm a beginner learning JavaScript from a textbook, ...
 *   noConceptsYet: I don't know any programming concepts yet.
 *   rulesHeading: "When you write code for me:"
 *   knowsHeading: "What I know so far:"
 *   knowsNone: "What I know so far: nothing yet."
 *   skills:
 *     - id: e4q
 *       type: environment        # the most recently learned environment wins
 *       text: I'm writing Google Apps Script in ...
 *     - id: k7m                  # type defaults to "know"
 *       text: changing a variable's value with =
 *     - id: w9c
 *       type: rule
 *       text: Use const for a variable whose value never changes, ...
 *       replaces: [r2x]          # once w9c is learned, r2x comes off
 *       with: c3n                # w9c is also on whenever c3n is (e.g. marked known)
 *
 * A skill's id is a random three-character code (a lowercase letter, then two
 * lowercase letters or digits) that says nothing about order. The id is also
 * the class that tags the content teaching it: `::: {.k7m}` around a
 * paragraph, `.k7m` added to another div, or `[text]{.k7m}`. A skill is
 * learned at the end of its first tagged element in the version's chapter
 * order, and the reader's browser (tools/system-files/dev/learner-profile.js)
 * builds the profile for any point on the page.
 */

const SKILLS_FILE = "skills.yaml";
const ID_PATTERN = /^[a-z][a-z0-9]{2}$/;
const TYPES = ["know", "rule", "environment"];

/**
 * Three-character names a skill id must never use, because they are, or look
 * like, real classes or element names: classes the book system already
 * styles or scripts, HTML tag names, and short words likely to become
 * classes. new-skill-id.mjs also avoids every class it finds in the repo.
 */
const RESERVED_IDS = new Set(`
  add btn dim lab msg nav new now row tip toc
  abc all app bdi bdo big box col css del dfn div end fig img ins kbd key log map max
  min nav off old pre raw rtl ltr sql sub sup tab tag top var wbr xml svg url web
`.split(/\s+/).filter(Boolean));

/** Whether a string has the shape of a skill id. */
function isSkillIdShape(id) {
  return typeof id === "string" && ID_PATTERN.test(id);
}

/**
 * Reads and checks a book's skills.yaml. Returns null when the book has none
 * (the feature is off), or { catalog, errors } where catalog is the parsed
 * file with every skill's type filled in and ids as strings.
 * @param {import("./book.js").BookFiles} book
 */
function loadSkills(book) {
  const text = book.text(SKILLS_FILE);
  if (text === null) {
    return null;
  }
  const catalog = yaml.load(text) || {};
  catalog.skills = (catalog.skills || []).map((skill) => ({
    ...skill,
    id: String(skill.id),
    type: skill.type || "know",
    replaces: (skill.replaces || []).map(String),
    ...(skill.with ? { with: String(skill.with) } : {}),
  }));
  return { catalog, errors: skillsErrors(catalog) };
}

/** Problems with a parsed skills catalog, as readable messages. */
function skillsErrors(catalog) {
  const errors = [];
  const seen = new Set();
  for (const skill of catalog.skills) {
    if (!isSkillIdShape(skill.id)) {
      errors.push(`skill id "${skill.id}" must be a lowercase letter followed by two lowercase letters or digits`);
    } else if (RESERVED_IDS.has(skill.id)) {
      errors.push(`skill id "${skill.id}" is reserved; run tools/new-skill-id.mjs for a new one`);
    }
    if (seen.has(skill.id)) {
      errors.push(`skill id "${skill.id}" is used more than once`);
    }
    seen.add(skill.id);
    if (!TYPES.includes(skill.type)) {
      errors.push(`skill ${skill.id} has unknown type "${skill.type}"`);
    }
    if (!skill.text) {
      errors.push(`skill ${skill.id} has no text`);
    }
  }
  for (const skill of catalog.skills) {
    for (const other of skill.replaces) {
      if (!seen.has(other)) errors.push(`skill ${skill.id} replaces unknown skill ${other}`);
    }
    if (skill.with && !seen.has(skill.with)) {
      errors.push(`skill ${skill.id} is "with" unknown skill ${skill.with}`);
    }
  }
  return errors;
}

/** The skill ids among an element's classes. */
function skillClasses($el, ids) {
  return ($el.attr("class") || "").split(/\s+/).filter((name) => ids.has(name));
}

/**
 * Marks a chapter's skill-tagged elements with data-skills, the attribute the
 * browser reads. A div whose only purpose is tagging (its classes are all
 * skill ids, and it has no other attributes) is unwrapped, so the page has
 * the same structure it would have untagged, and its skills go on the last
 * element it held (for a list, the last item), which is where they're learned.
 * Returns the HTML and the skill ids in document order.
 * @param {string} html - Chapter HTML.
 * @param {Set<string>} ids - The catalog's skill ids.
 */
function markSkillElements(html, ids) {
  const $ = loadFragment(html);
  const selector = [...ids].map((id) => `.${id}`).join(", ");
  if (!selector) {
    return { html, order: [] };
  }
  const addSkills = ($el, skills) => {
    const current = ($el.attr("data-skills") || "").split(/\s+/).filter(Boolean);
    $el.attr("data-skills", [...new Set([...current, ...skills])].join(" "));
  };
  // innermost first, so an unwrapped div's contents are already marked
  const tagged = $(selector).toArray().reverse();
  for (const el of tagged) {
    const $el = $(el);
    const skills = skillClasses($el, ids);
    const attrNames = Object.keys(el.attribs || {});
    const onlyTags = el.tagName === "div" && attrNames.every((name) => name === "class")
      && ($el.attr("class") || "").split(/\s+/).filter(Boolean).every((name) => ids.has(name));
    if (!onlyTags) {
      $el.removeClass(skills.join(" "));
      if (!$el.attr("class")) $el.removeAttr("class");
      addSkills($el, skills);
      continue;
    }
    let $last = $el.children().last();
    if ($last.is("ul, ol") && $last.children("li").length > 0) {
      $last = $last.children("li").last();
    }
    if ($last.length > 0) {
      addSkills($last, skills);
      $el.replaceWith($el.contents());
    } else {
      // nothing to hang the skills on; keep the div as the marker
      $el.removeAttr("class");
      addSkills($el, skills);
    }
  }
  const order = [];
  $("[data-skills]").each((_, el) => {
    order.push(...$(el).attr("data-skills").split(/\s+/));
  });
  return { html: $.html(), order };
}

/**
 * Class names in a chapter that look like skill ids but aren't in the
 * catalog: likely typos in a tag.
 * @param {string} html - Chapter HTML (before markSkillElements).
 * @param {Set<string>} ids - The catalog's skill ids.
 */
function unknownSkillLikeClasses(html, ids) {
  const $ = loadFragment(html);
  const unknown = new Set();
  $("div[class], span[class]").each((_, el) => {
    for (const name of ($(el).attr("class") || "").split(/\s+/)) {
      if (isSkillIdShape(name) && !ids.has(name) && !RESERVED_IDS.has(name)) unknown.add(name);
    }
  });
  return [...unknown];
}

/**
 * Tags every chapter of one version and works out where each skill is taught.
 * Takes the version's built chapter HTML in order and returns the marked
 * HTML for each, `taughtIn` (skill id -> index of the chapter that teaches
 * it), and warnings.
 * @param {object} catalog - From loadSkills.
 * @param {{id: string, html: string}[]} chapters - The version's chapters, in order.
 */
function skillsForVersion(catalog, chapters) {
  const ids = new Set(catalog.skills.map((skill) => skill.id));
  const taughtIn = {};
  const warnings = [];
  const htmls = chapters.map(({ id, html }, index) => {
    for (const name of unknownSkillLikeClasses(html, ids)) {
      warnings.push(`${id}: class "${name}" looks like a skill id but isn't in ${SKILLS_FILE}`);
    }
    const { html: marked, order } = markSkillElements(html, ids);
    for (const skillId of order) {
      if (skillId in taughtIn) {
        const first = chapters[taughtIn[skillId]].id;
        warnings.push(`${id}: skill ${skillId} is already taught${first === id ? " earlier in this chapter" : ` in ${first}`}; the first tag counts`);
      } else {
        taughtIn[skillId] = index;
      }
    }
    return marked;
  });
  const untaught = catalog.skills.filter((skill) => !(skill.id in taughtIn)).map((skill) => skill.id);
  if (untaught.length > 0) {
    // a version that skips chapters skips their skills too, so only name a few
    const list = untaught.length <= 12 ? `: ${untaught.join(" ")}` : "";
    warnings.push(`${untaught.length} skill(s) aren't tagged in this version and are left out of its profiles${list}`);
  }
  return { htmls, taughtIn, warnings };
}

/**
 * Adds the learner-profile boxes the browser fills in: one at the start of
 * the chapter (after the Learning Objectives box, or at the very top) and one
 * at the end. `div.learner-profile` placeholders written in the chapter are
 * left where they are.
 * @param {string} html - Chapter HTML, already marked by skillsForVersion.
 */
function addProfileBoxes(html) {
  const $ = loadFragment(html);
  const $start = $('<div class="learner-profile-start"></div>');
  const $objectives = $.root().children("div.learning").first();
  if ($objectives.length > 0) {
    $objectives.after($start);
  } else {
    $.root().prepend($start);
  }
  $.root().append('<div class="learner-profile-end"></div>');
  return $.html();
}

/**
 * The skills data for a version's book.json: the catalog, with only the
 * skills this version teaches, and where each is taught.
 * @param {object} catalog - From loadSkills.
 * @param {Object<string, number>} taughtIn - From skillsForVersion.
 */
function skillsBookJson(catalog, taughtIn) {
  const { skills, ...template } = catalog;
  return {
    ...template,
    skills: skills.filter((skill) => skill.id in taughtIn),
    taughtIn,
  };
}

/**
 * Skills taught in a chapter's markdown, in order, each with the line where
 * its tag closes (where it's learned), for tools that work from the source,
 * such as capture.mjs. Covers `::: {...}` fences and `[text]{...}` spans.
 * @param {string} markdown - A chapter's markdown source.
 * @param {Set<string>} ids - The catalog's skill ids.
 */
function skillTagsFromMarkdown(markdown, ids) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const found = [];
  const stack = [];
  const classesIn = (attrs) => (attrs.match(/(^|\s)\.([^\s}]+)/g) || [])
    .map((name) => name.trim().slice(1)).filter((name) => ids.has(name));
  lines.forEach((line, index) => {
    const open = /^:{3,}\s*\{([^}]*)\}\s*$/.exec(line);
    if (open) {
      stack.push(classesIn(open[1]));
      return;
    }
    if (/^:{3,}\s*$/.test(line) && stack.length > 0) {
      for (const id of stack.pop()) found.push({ id, line: index });
      return;
    }
    for (const span of line.matchAll(/\]\{([^}]*)\}/g)) {
      for (const id of classesIn(span[1])) found.push({ id, line: index });
    }
  });
  return found;
}

export {
  SKILLS_FILE,
  ID_PATTERN,
  RESERVED_IDS,
  isSkillIdShape,
  loadSkills,
  skillsForVersion,
  addProfileBoxes,
  skillsBookJson,
  skillTagsFromMarkdown,
};
