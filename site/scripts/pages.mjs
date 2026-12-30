// The pages assemble.mjs generates: the home page catalog, the 404 page, and /catalog.json.

const ORIGIN = "https://availabooks.org";
const AUTHOR_TOOLS = "https://author.availabooks.org";

export function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function byTitle(a, b) {
  return (a.title || a.slug).localeCompare(b.title || b.slug, "en", { sensitivity: "base" });
}

/** What other sites and tools may read about the catalog. */
export function publicCatalog(books) {
  return {
    books: [...books].sort(byTitle).map((book) => ({
      slug: book.slug,
      title: book.title,
      ...(book.authors?.length ? { authors: book.authors } : {}),
      ...(book.subject ? { subject: book.subject } : {}),
      ...(book.description ? { description: book.description } : {}),
      ...(book.chapters ? { chapters: book.chapters } : {}),
      url: `${ORIGIN}/${book.slug}/`,
    })),
  };
}

const BRAND = (name) => `<a class="avb-logo" href="/" aria-label="${name} home">Av<span class="avb-ai">ai</span>laBooks<span class="avb-tld">.org</span></a>`;

const HEAD = `<meta name="color-scheme" content="light dark">
<link rel="icon" type="image/png" sizes="192x192" href="/dev/icons/icon-192.png">
<link rel="apple-touch-icon" href="/dev/icons/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Alegreya:ital,wght@0,400;0,500;0,700;1,400&family=Alegreya+Sans:wght@400;500;700&display=swap">
<link rel="stylesheet" href="/assets/landing/landing.css">`;

const HEADER = `<header class="site-header">
  <div class="wrap">
    ${BRAND("AvailaBooks.org")}
    <nav class="site-nav" aria-label="Main">
      <a href="/#catalog">Catalog</a>
      <a class="nav-optional" href="/about/">About</a>
      <a class="nav-optional" href="/authors/">Write a book</a>
      <a class="nav-sign-in" href="https://author.availabooks.org">Author Tools</a>
    </nav>
  </div>
</header>`;

const FOOTER = `<footer class="site-footer">
  <div class="wrap">
    <div class="footer-brand">
      <a class="avb-logo" href="/" aria-label="AvailaBooks home">Av<span class="avb-ai">ai</span>laBooks</a>
      <span>Free textbooks · © ${new Date().getUTCFullYear()}</span>
    </div>
    <nav aria-label="Footer">
      <a href="/#catalog">Catalog</a>
      <a href="/about/">About</a>
      <a href="/authors/">Write a book</a>
      <a href="https://author.availabooks.org">Author Tools</a>
      <a href="mailto:support@availabooks.org">Contact us</a>
    </nav>
  </div>
</footer>`;

function page(title, main, { description, home = false, path = "/" } = {}) {
  const meta = description
    ? `<meta name="description" content="${escapeHtml(description)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${ORIGIN}${path}">
<meta property="og:image" content="${ORIGIN}/assets/landing/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${meta}${HEAD}
</head>
<body>
${HEADER}
<main>
${main}
</main>
${FOOTER}
</body>
</html>
`;
}

function bookCard(book) {
  const chapters = book.chapters ? `${book.chapters} chapters` : "";
  const authors = book.authors?.length ? `\n      <p class="book-authors">${escapeHtml(book.authors.join(", "))}</p>` : "";
  const description = book.description ? `\n      <p class="book-description">${escapeHtml(book.description)}</p>` : "";
  return `    <a class="book" href="/${escapeHtml(book.slug)}/">
      <span class="book-spine" aria-hidden="true"></span>
      <span class="book-body">
      <h4 class="book-title">${escapeHtml(book.title || book.slug)}</h4>${authors}${description}
      <span class="book-meta"><span>${chapters}</span><span class="book-read">Read free <span aria-hidden="true">→</span></span></span>
      </span>
    </a>`;
}

// Shelf banners, by the shelf's subject (lowercase). Other subjects get a shelf with no banner.
const SHELF_BANNERS = {
  business: "shelf-business",
  "data and programming": "shelf-data",
  "history interpretation": "shelf-history",
  "primary sources": "shelf-sources",
};
const OTHER_SHELF = "More books";

/** Books grouped by their subject, in the order subjects first appear alphabetically, with unlabelled books last. */
function shelves(books) {
  const groups = new Map();
  for (const book of [...books].sort(byTitle)) {
    const subject = (book.subject || "").trim() || OTHER_SHELF;
    if (!groups.has(subject)) groups.set(subject, []);
    groups.get(subject).push(book);
  }
  return [...groups].sort(([a], [b]) => (a === OTHER_SHELF) - (b === OTHER_SHELF) || a.localeCompare(b, "en", { sensitivity: "base" }));
}

function shelf([subject, books]) {
  const banner = SHELF_BANNERS[subject.toLowerCase()];
  const bannerHtml = banner ? `\n    <div class="shelf-banner" style="--banner: url('/assets/landing/${banner}.jpg')" aria-hidden="true"></div>` : "";
  return `  <div class="shelf">${bannerHtml}
    <h3 class="shelf-title">${escapeHtml(subject)}</h3>
    <div class="shelf-books">
${books.map(bookCard).join("\n")}
    </div>
  </div>`;
}

const HOME_DESCRIPTION = "Free textbooks you read in the browser, with exercises built into the page. Authors write them with their own AI.";

export function renderHome(books) {
  const count = books.length;
  const shelvesHtml = count ? [...shelves(books)].map(shelf).join("\n") : '<p class="catalog-empty">No books are published yet.</p>';
  return page(
    "AvailaBooks.org — free textbooks to read and practice in",
    `<section class="hero">
  <div class="wrap">
    <div>
      <p class="hero-mark"><span class="avb-logo" role="img" aria-label="AvailaBooks.org">Av<span class="avb-ai">ai</span>laBooks<span class="avb-tld">.org</span></span></p>
      <h1>Free textbooks you read and practice in.</h1>
      <p class="hero-sub">Every AvailaBooks title is free to read in your browser, with no account and no access code. Exercises sit right in the chapters, so you practice as you read.</p>
      <div class="actions">
        <a class="btn" href="#catalog">Browse the free books</a>
        <a class="btn btn-secondary" href="/authors/">Write your own</a>
      </div>
    </div>
    <div class="page" aria-hidden="true">
      <div class="page-chapter">Chapter 4 · Retrieving Data</div>
      <div class="page-title">Your first SELECT</div>
      <p class="page-text">A query names the columns you want and the table they live in. Add a WHERE clause to keep only the rows that match.</p>
      <div class="exercise">
        <div class="exercise-head"><span>Try it</span><span class="exercise-run">Run</span></div>
<pre><b>SELECT</b> title, author
<b>FROM</b>   books
<b>WHERE</b>  price = 0;</pre>
        <div class="exercise-result">Correct. 3 rows returned</div>
      </div>
    </div>
  </div>
</section>
<section class="features" aria-label="What AvailaBooks offers">
  <div class="wrap">
    <div class="feature">
      <div class="feature-mark" aria-hidden="true">1</div>
      <h3>Free to read</h3>
      <p>The full text of every book is on the open web. There's no paywall, no access code and no sign-in.</p>
    </div>
    <div class="feature">
      <div class="feature-mark" aria-hidden="true">2</div>
      <h3>Practice in the page</h3>
      <p>Write code and check your answers right inside the chapter. Your work stays in your own browser. Some books include audio, too.</p>
    </div>
    <div class="feature">
      <div class="feature-mark" aria-hidden="true">3</div>
      <h3>Written with your own AI</h3>
      <p>Authors draft their books with the AI assistant they already use, then publish them here for free.</p>
    </div>
  </div>
</section>
<section class="catalog" id="catalog">
  <div class="wrap">
    <div class="section-head">
      <div>
        <h2>The catalog</h2>
        <p class="section-lead">Every book here is free to read.</p>
      </div>
      ${count ? `<span class="catalog-count">${count} free ${count === 1 ? "book" : "books"}</span>` : ""}
    </div>
${shelvesHtml}
  </div>
</section>
<section class="write" id="write">
  <div class="wrap">
    <div>
      <p class="label">Free for authors</p>
      <h2>Write your own book</h2>
      <p class="section-lead">If you know your subject, AI can do much of the work of drafting a textbook. Author Tools turns your chapters into a real book and publishes it here.</p>
      <ul class="write-points">
        <li><strong>Draft with your own AI.</strong> Turn your lecture notes into a table of contents and a first draft in a day or two.</li>
        <li><strong>Preview before you publish.</strong> Stage a review copy, read it as your students will, then publish.</li>
        <li><strong>Sign in with useMyCloud.</strong> Your books and your account stay yours.</li>
      </ul>
      <div class="actions">
        <a class="btn" href="/authors/">How writing a book works</a>
        <a class="btn btn-secondary" href="https://author.availabooks.org">Open Author Tools</a>
      </div>
    </div>
  </div>
</section>`,
    { description: HOME_DESCRIPTION, home: true },
  );
}

export function renderNotFound() {
  return page(
    "Page not found — AvailaBooks",
    `<section class="hero"><div class="wrap">
<div>
<h1>Page not found</h1>
<p class="hero-sub">That page isn't on AvailaBooks.</p>
<div class="actions"><a class="btn" href="/">See all books</a></div>
</div>
</div></section>`,
  );
}

const AUTHORS_DESCRIPTION = "Turn the way you teach into a free book anyone can read. Write it with your own AI and publish it on AvailaBooks or your own website. AvailaBooks is a nonprofit.";

function feature(n, title, text) {
  return `    <div class="feature">
      <div class="feature-mark" aria-hidden="true">${n}</div>
      <h3>${title}</h3>
      <p>${text}</p>
    </div>`;
}

export function renderAuthors() {
  const benefits = [
    ["Always free to readers", "A book on AvailaBooks is free to read, always. No paywall, no access code, and readers never need an account."],
    ["Write with your own AI", "Use the assistant you already have to outline and draft. You stay in charge of what the book says and how it teaches."],
    ["Publish where you like", "Publish on availabooks.org, or to your own website, so your book can live wherever your readers already are."],
    ["No technical skills needed", "You don't need to code or know anything about GitHub. If you can explain it to a student, you can write it down."],
    ["Preview before it's public", "Stage a review copy and read it just as your readers will. Publish only when you're happy with it."],
    ["Room to earn", "The book stays free, but courseware partners can build on it. That can give you an income stream from the book you wrote."],
  ].map(([title, text], n) => feature(n + 1, title, text)).join("\n");
  return page(
    "Write a book — AvailaBooks.org",
    `<section class="hero hero-single">
  <div class="wrap">
    <div>
      <p class="label">For teachers and subject experts</p>
      <h1>Turn the way you teach into a book anyone can read.</h1>
      <p class="hero-sub">You know how to explain your subject so that it finally makes sense. AvailaBooks helps you capture that in a free textbook, written with the AI you already use, and share it with anyone who needs it.</p>
      <div class="actions">
        <a class="btn" href="${AUTHOR_TOOLS}">Start writing in Author Tools</a>
        <a class="btn btn-secondary" href="#how">See how it works</a>
      </div>
    </div>
  </div>
</section>
<section class="write" id="mission">
  <div class="wrap">
    <div>
      <p class="label">Why we do this</p>
      <h2>Good teaching shouldn't stay in one classroom</h2>
      <p class="section-lead">Somewhere, a teacher explains a hard idea better than any textbook does. Until now, that skill reached only the students in the room. AI can now do much of the work of drafting a book, which means teachers who really know how to teach a concept can turn their method into something anyone can read, for free, and be blessed by.</p>
      <p class="section-lead">The technology is AI-assisted, but the teaching is yours. AvailaBooks is a nonprofit, and it exists to bring those teachers together and make their books available to everyone.</p>
    </div>
  </div>
</section>
<section class="features" aria-label="Benefits of publishing on AvailaBooks">
  <div class="wrap">
${benefits}
  </div>
</section>
<section class="write" id="how">
  <div class="wrap">
    <div>
      <p class="label">How it works</p>
      <h2>From your notes to a published book</h2>
      <ul class="write-points">
        <li><strong>Sign in.</strong> Author Tools signs you in with your useMyCloud account.</li>
        <li><strong>Write.</strong> Work with your AI on an outline and chapters, in your own words and on your own schedule.</li>
        <li><strong>Preview.</strong> Stage a review copy and read it just as your readers will.</li>
        <li><strong>Publish.</strong> Share it on availabooks.org or on your own website.</li>
      </ul>
      <p class="section-lead">Courseware providers are partnering with AvailaBooks, and some can build on the books you write. The book itself stays free to the world. Ask us about options for your book once it's published.</p>
      <div class="actions">
        <a class="btn" href="${AUTHOR_TOOLS}">Start writing in Author Tools</a>
        <a class="btn btn-secondary" href="/#catalog">Browse published books</a>
      </div>
    </div>
  </div>
</section>`,
    { description: AUTHORS_DESCRIPTION, path: "/authors/" },
  );
}

const ABOUT_DESCRIPTION = "AvailaBooks is a nonprofit with one mission: free, high-quality textbooks for the whole world. Anyone can use our tools to write one.";

export function renderAbout() {
  const points = [
    ["Free to every reader", "Every book on AvailaBooks is free to read in the browser, with no account, no access code and no paywall. Anyone, anywhere, can learn from it."],
    ["Built from what you already teach", "Our tools take the lecture notes, slide decks and lecture recordings a teacher already has and help turn them into a full textbook."],
    ["Tools open to everyone", "Anyone can use our book-creation tools, even to host the finished book somewhere else. The only condition is that the book is offered to the public at no charge."],
  ].map(([title, text], n) => feature(n + 1, title, text)).join("\n");
  return page(
    "About — AvailaBooks.org",
    `<section class="hero hero-single">
  <div class="wrap">
    <div>
      <p class="label">Our mission</p>
      <h1>Free textbooks for the world.</h1>
      <p class="hero-sub">AvailaBooks is a nonprofit. We help the people who teach a subject best turn that teaching into high-quality textbooks, and we make those books free to anyone who wants to learn.</p>
      <div class="actions">
        <a class="btn" href="/#catalog">Browse the free books</a>
        <a class="btn btn-secondary" href="/authors/">Write a book</a>
      </div>
    </div>
  </div>
</section>
<section class="write" id="why-now">
  <div class="wrap">
    <div>
      <p class="label">Why now</p>
      <h2>AI has made a great textbook much easier to write</h2>
      <p class="section-lead">Writing a textbook used to take years, so most good teaching never left the classroom. Generative AI has changed that. It does much of the drafting, which leaves the teacher free to do what only they can: decide what matters, explain it clearly and check that it's right.</p>
      <p class="section-lead">Our technology builds on the work professors have already done. Give it your lecture notes, your slide decks and your recorded lectures, and it helps you shape them into a book your students and anyone else can read.</p>
    </div>
  </div>
</section>
<section class="features" aria-label="What AvailaBooks stands for">
  <div class="wrap">
${points}
  </div>
</section>
<section class="write" id="sustained">
  <div class="wrap">
    <div>
      <p class="label">How it's sustained</p>
      <h2>Free books, with courseware for schools that want it</h2>
      <p class="section-lead">Schools often need more than a book: slides, graded exercises, exams and the other pieces of a full course. We license the books on AvailaBooks to turnkey course platforms that add those features for schools.</p>
      <p class="section-lead">The book itself always stays free to the world. The licensing fee is small, and we share it with the book's authors.</p>
      <div class="actions">
        <a class="btn" href="${AUTHOR_TOOLS}">Open Author Tools</a>
        <a class="btn btn-secondary" href="/authors/">How writing a book works</a>
      </div>
    </div>
  </div>
</section>`,
    { description: ABOUT_DESCRIPTION, path: "/about/" },
  );
}
