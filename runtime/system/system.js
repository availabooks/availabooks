const globals = {
    systemUrl: "https://system.availabooks.org",
    // Only Andy's assignment mode (andy.js) still calls the app; it moves to
    // the reader's own store with Andy's practice rework.
    appUrl: "https://app.availabooks.org",
    bookInfo: null,
    pageData: {},
    variables: {},
    /** The reader store's user (reader-store.js), or null signed out; {} until it's known. */
    user: {},
    assessment:{},
    /** Last section id applied by scroll-spy ("" = chapter intro / no hash). */
    lastScrollSectionKey: null,
    /** When true, scroll-spy will not rewrite the location hash. */
    suppressSectionScrollSpy: false,
    /** @type {Promise<object>} Resolves once globals.user is known - see resolveUserReady below. */
    userReady: null,
}

// `const globals` only becomes a bare-identifier global, not a `window`
// property - fine when every module runs as a plain <script>, but modules
// loaded through an eval/Function-based injector (e.g. dev.js's local-dev
// getSystemModule -> injectJs path) can end up in their own scope where a
// bare `globals` reference never resolves. Mirroring it onto `window`
// explicitly makes it visible however a module got injected.
window.globals = globals

// A remembered sign-in comes back asynchronously (reader-store.js loads the
// provider's script), so globals.user is still its {} placeholder for a beat
// after page scripts start running. Code that needs to know whether the
// visitor is signed in should `await globals.userReady` first instead of
// checking globals.user directly - it resolves (to globals.user) once the
// reader store is ready, signed in or not.
let resolveUserReady
globals.userReady = new Promise(resolve => { resolveUserReady = resolve })

/**
 * fetch() with the reader's app cookies, for Andy's assignment mode
 * (andy.js), the last part of a book that still calls the app.
 * @param {string} url - Request URL.
 * @param {RequestInit} [init] - Fetch options.
 */
function courseFetch(url, init) {
    return fetch(url, Object.assign({ credentials: "include" }, init || {}))
}

/**
 * Follows the reader store's sign-in (reader-store.js): keeps globals.user
 * and the header button current, and resolves globals.userReady once a
 * remembered sign-in is back. globals.user is { id, provider, label, email?,
 * picture? } or null.
 */
function watchReader() {
    const store = window.readerStore
    const apply = () => {
        globals.user = store && store.user ? { ...store.user } : null
        updateLoginButton()
    }
    const settle = () => {
        apply()
        if (resolveUserReady) {
            resolveUserReady(globals.user)
            resolveUserReady = null
        }
    }
    if (!store) {
        settle()
        return
    }
    store.onAuthChange(apply)
    store.ready.then(settle, settle)
}

function updateLoginButton() {
    const loginButton = document.querySelector(".login-button")
    if (!loginButton) { return }
    if (globals.user && globals.user.id) {
        const label = globals.user.label || globals.user.email || "your account"
        loginButton.title = label
        loginButton.setAttribute("aria-label", "Account menu for " + label)
        loginButton.classList.add("logged-in")
        // The reader's picture (their Google photo, or a circle with their
        // initial as a data URL), in place of the person icon.
        const avatarSrc = globals.user.picture
        if (avatarSrc) {
            const img = document.createElement("img")
            img.className = "login-avatar"
            img.referrerPolicy = "no-referrer"
            img.src = avatarSrc
            img.alt = ""
            loginButton.replaceChildren(img)
            loginButton.classList.add("has-avatar")
            return
        }
    } else {
        loginButton.title = "Save your progress"
        loginButton.setAttribute("aria-label", "Save your progress")
        loginButton.classList.remove("logged-in")
    }
    loginButton.classList.remove("has-avatar")
    loginButton.textContent = "person"
}

/**
 * Lazily imports and initializes this page's Pagefind search bundle (see
 * tools/author/core/pagefindIndex.js, which builds one per book version
 * into <versionOutDir>/pagefind/). The URL is built from location.href, not
 * a bare relative specifier, because system.js itself is a classic (non-
 * module) script loaded from the shared /dev or /stable folder (or https://availabooks.org
 * from a standalone preview) — a dynamic import() in a classic script
 * resolves a relative specifier against *that script's own URL*, not the
 * current page, so "./pagefind/pagefind.js" would look for the bundle next
 * to system.js instead of next to the chapter page. Resolving against
 * location.href first sidesteps that entirely: whichever directory the
 * current chapter page actually lives in (book root for a single-version
 * book, or .../<version>/ for a multi-version one) carries its own matching
 * pagefind/ folder alongside its chapter pages. The successful result is
 * cached on globals so repeat searches don't re-import/re-init; a failure
 * (e.g. a page with no pagefind/ folder yet - not rebuilt since this feature
 * shipped) is deliberately not cached, so the next search attempt retries
 * rather than reusing the same rejection forever.
 */
function loadPagefind() {
    if (!globals.pagefindReady) {
        const pagefindUrl = new URL("pagefind/pagefind.js", location.href).href
        globals.pagefindReady = import(pagefindUrl).then(async (pagefind) => {
            await pagefind.init()
            return pagefind
        }).catch((err) => {
            // Don't cache a failure - a page missing pagefind/ (not yet
            // rebuilt with it, or a transient network hiccup) should get a
            // fresh attempt on the next search, not silently reuse this same
            // rejection forever.
            globals.pagefindReady = null
            throw err
        })
    }
    return globals.pagefindReady
}

/**
 * A result's position in the book's own chapter order (globals.bookInfo.
 * chapters, the same ordered list buildMenu()/buildChapterNav() already use
 * for the TOC and prior/next links) - e.g. 0 for chapter 1, 1 for chapter 2.
 * Pagefind's client bundle constructs each result's url at runtime from
 * wherever pagefind.js itself was actually loaded from - not a fixed string
 * baked into the index - so in a real deploy it comes back as a full
 * absolute URL matching the current page's own origin (e.g.
 * "https://availabooks.org/sql/13.html"), not a bare "/13.html" the way the
 * raw build-time index content looks (verified directly against a real
 * deployed index - an earlier version of this function assumed the latter
 * and silently never matched anything). Resolving it as a URL and comparing
 * just its final path segment against each chapter's href handles that
 * uniformly, including any router or version-subfolder prefix. A url that
 * doesn't match any known chapter sorts after every real chapter rather than
 * being dropped.
 * @param {string} url - A result's own url (data.url from result.data()).
 */
function chapterOrderIndex(url) {
    const chapters = globals.bookInfo?.chapters || []
    const href = new URL(url, location.href).pathname.split("/").pop()
    const index = chapters.findIndex((chapter) => chapter.href === href)
    return index === -1 ? chapters.length : index
}

async function searchBook() {
    const query = tag("search").value
    tag("search-results").replaceChildren()
    setSearchStatus("")
    if (!query.trim()) {
        return
    }

    // annotations.js adds a "My notes" choice next to the search box for
    // signed-in readers; that searches their notes on the app instead.
    const scope = document.querySelector("input[name='search-scope']:checked")
    if (scope && scope.value === "notes" && typeof window.searchNotes === "function") {
        await window.searchNotes(query, tag("search-results"))
        return
    }

    let pagefind
    try {
        pagefind = await loadPagefind()
    } catch (err) {
        console.warn("Pagefind search isn't available on this page", err)
        const message = document.createElement("div")
        message.appendChild(document.createTextNode("Search isn't available on this page."))
        tag("search-results").appendChild(message)
        setSearchStatus("Search isn't available on this page.")
        return
    }

    const { results } = await pagefind.search(query)
    if (!results || results.length === 0) {
        const noResults = document.createElement("div")
        noResults.appendChild(document.createTextNode("No Results Found"))
        tag("search-results").appendChild(noResults)
        setSearchStatus("No results found.")
        return
    }

    const resolved = await Promise.all(results.map((result) => result.data()))
    resolved.sort((a, b) => chapterOrderIndex(a.url) - chapterOrderIndex(b.url))
    for (const data of resolved) {
        buildChapterSearchResult(data)
    }
    setSearchStatus(`Found in ${resolved.length} ${resolved.length === 1 ? "chapter" : "chapters"}.`)
}

// Screen readers hear the outcome of a search from this status line rather
// than having every result link read aloud.
function setSearchStatus(text) {
    const status = tag("search-status")
    if (status) { status.textContent = text }
}

/**
 * Renders one Pagefind page result - its per-chapter title (see html.js's
 * prependChapterHeading, which tags that heading data-pagefind-meta="title"
 * so this isn't just the book's shared <title>) linking to the chapter, plus
 * one linked, pre-highlighted excerpt per matching section (sub_results -
 * falling back to the page's own excerpt when Pagefind found no more precise
 * sub-section match).
 * @param {object} data - Resolved Pagefind result data (from result.data()).
 */
function buildChapterSearchResult(data) {
    const chapterResultDiv = document.createElement("div")
    chapterResultDiv.className = "search-result"

    const titleLink = document.createElement("a")
    titleLink.className = "chapter-result-link search-result-title"
    titleLink.href = data.url
    titleLink.appendChild(document.createTextNode(data.meta?.title || data.url))
    chapterResultDiv.appendChild(titleLink)

    const subResults = data.sub_results && data.sub_results.length > 0
        ? data.sub_results
        : [{ url: data.url, excerpt: data.excerpt }]
    for (const sub of subResults) {
        const lineLink = document.createElement("a")
        lineLink.className = "search-result-line"
        lineLink.href = sub.url
        lineLink.innerHTML = sub.excerpt
        chapterResultDiv.appendChild(lineLink)
    }

    tag("search-results").appendChild(chapterResultDiv)
}

function entryHasLabel(entry, label) {
    for (const category of entry.category) {
        if (category.term === label) {
            return true
        }
    }
    return false
}


async function initialize(bookInfo) {
    console.log("this is the book info======>", bookInfo)
    globals.systemVersion=window.SYSTEM_VERSION
    globals.bookInfo = bookInfo
    console.log("globals.bookInfo", globals.bookInfo)
    watchReader()
    setVariables()
    buildMenu()
    buildChapterNav()
    configureBook()
    rememberBookPlace()

    // set up searching the full content of book
    tag("search").addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
            event.preventDefault();
            searchBook();
        }
    });
    tag("search-button").addEventListener("click", searchBook)


    // Set a function onscroll - this will activate if the user scrolls
    //dims the buttons when the user scrolls
    window.onscroll = setDimness
    bindSectionScrollSpy()

    window.addEventListener('hashchange', function () {
        globals.suppressSectionScrollSpy = true
        if (window.location.hash) {
            scroll_to(window.location.hash.substring(1))
        } else {
            showSection(1)
        }
        globals.lastScrollSectionKey = (window.location.hash || "").replace(/^#/, "")
        rememberBookPlace()
        setTimeout(() => {
            globals.suppressSectionScrollSpy = false
            globals.lastScrollSectionKey = null
            syncHashToSectionInView()
        }, 700)
    });

    window.addEventListener('resize', setTopMargin);
    setTopMargin()
    //console.log("hash", window.location.hash)
    if (window.location.hash) {
        const id = window.location.hash.substring(1)
        globals.lastScrollSectionKey = id
        globals.suppressSectionScrollSpy = true
        scroll_to(id)
        setTimeout(() => {
            globals.suppressSectionScrollSpy = false
            globals.lastScrollSectionKey = null
            syncHashToSectionInView()
        }, 700)
    } else {
        showSection(1)
        syncHashToSectionInView()
    }
}

function configureBook() {
    document.body.style.setProperty('--font-zoom', globals.variables.fontZoom);
    applyFullWidth(globals.settings.get().fullWidth);
    bindImageEnlarge();
}

// Chapter content images (always inside .entry-content, wrapped in
// <figure> by pandoc) open at full resolution in a new tab on click -- the
// only <img> elements the reader runtime ever renders, so this delegated
// listener never needs to distinguish content images from UI chrome (menu/
// login icons are <span class="material-symbols-outlined">, not <img>).
function bindImageEnlarge() {
    const content = document.querySelector('.entry-content')
    if (!content) { return }
    content.addEventListener('click', (event) => {
        const img = event.target.closest('img')
        if (img) {
            window.open(img.currentSrc || img.src, '_blank', 'noopener')
        }
    })
}

function setVariables() {
    const pathArray = window.location.pathname.split("/")
    globals.variables.year = pathArray[1]
    globals.variables.month = pathArray[2]

    // Reader settings (font zoom) live in synced storage: this browser for
    // free readers, the account for entitled ones, shared by every book.
    globals.settings = window.syncedStorage.define("book-settings", {
        initial: () => ({ fontZoom: 1 }),
        merge: "newest",
        validate: (settings) => typeof settings?.fontZoom === "number" && settings.fontZoom > 0,
    })
    globals.variables.fontZoom = globals.settings.get().fontZoom
    // the account's zoom arrives after sign-in, or another tab changed it
    globals.settings.subscribe((settings) => {
        globals.variables.fontZoom = settings.fontZoom
        document.body.style.setProperty('--font-zoom', settings.fontZoom)
        applyFullWidth(settings.fullWidth)
    })
}

function setDimness() {
    const { scrollTop, scrollHeight, clientHeight } = document.documentElement;
    //document.documentElement.scrollTop+document.documentElement.clientHeight,document.documentElement.scrollHeight
    if (scrollTop < 20 || Math.abs((scrollTop + clientHeight) - scrollHeight) < 5) {
        dimButtons('bright')
        dimHeader('bright')
    } else {
        dimButtons('dim')
        dimHeader('dim')
    }
    //hideMenu()
}


function setTopMargin() {

    const header = document.getElementsByTagName("header")[0]
    if (header) {
        const margin = header.offsetHeight
        for (section of document.querySelectorAll('.chapter-section')) {
            section.style.marginTop = `calc((${margin * 1.1}px  * var(--font-zoom))`
        }
    }

}

function scroll_to(id, recordHash = true) {
    // Scroll to the specified element, being sure it is visible
    //console.log("scrollTo", id)
    const target = tag(id)
    // Picked from the menu: send keyboard focus to where the reader jumped,
    // not back to the menu button.
    const focusWasInMenu = Boolean(target && tag('menu')?.contains(document.activeElement))
    hideMenu({ restoreFocus: !focusWasInMenu })
    if (!target) { return }

    const sectionRoot = target.closest(".chapter-section")
    if (sectionRoot) {
        showSection(sectionRoot.id.split("-")[1], false)
        if (id !== sectionRoot.id) {
            target.scrollIntoView({ behavior: "smooth", block: "start" })
        }
    } else {
        target.scrollIntoView({ behavior: "smooth", block: "start" })
    }

    if (recordHash) {
        window.location.hash = "#" + id
    }

    if (focusWasInMenu) {
        if (!target.matches('a[href], button, input, select, textarea, [tabindex]')) {
            target.setAttribute('tabindex', '-1')
        }
        target.focus({ preventScroll: true })
    }
}

function tag(id) {
    return document.getElementById(id)
}

// Strips a trailing ".html" so a book.json chapter.href ("5.html") can be
// compared against window.location.pathname's last segment, which Cloudflare
// Pages' clean-URL redirect leaves extensionless ("5") in both production
// and local preview.
function stripHtmlExt(name) {
    return name.endsWith(".html") ? name.slice(0, -5) : name
}

function dimButtons(brightOrDim) {
    for (const button of document.querySelectorAll('.nav')) {
        if (brightOrDim === 'bright') {
            button.classList.remove("dim-button")
        } else {
            // Dim the button
            button.classList.add("dim-button")
        }
    }
}
function dimHeader(brightOrDim) {
    for (const header of document.getElementsByTagName("header")) {
        if (brightOrDim === 'bright') {
            header.classList.remove("dim-header")
        } else {
            // Dim the button
            header.classList.add("dim-header")
        }
    }
}
function showSection(section, recordHash = true) {
    // section can be a number or 'next' or 'prior' or 'all'
    let sectionsToHide = []
    let sectionToShow = 1
    let currentlyShowing = 0
    let buttonNavigatgion = false
    const sections = document.querySelectorAll('.chapter-section')

    if (sections.length === 0) { return }

    if (section === 'all') {  // not currently used or tested
        for (const elem of sections) {
            elem.style.display = 'block'
        }
        return
    }




    // find the section to hide
    for (const elem of sections) {
        if (elem.style.display !== 'none') {
            currentlyShowing = parseInt(elem.id.split('-')[1])
            //console.log("currentlyShowing", currentlyShowing)
            sectionsToHide.push(currentlyShowing)
        }
    }

    // find section to show
    if (isNaN(section)) {
        // section s string and should be 'next' or 'prior'
        buttonNavigatgion = true
        if (section === 'next') {
            sectionToShow = currentlyShowing + 1
        } else {
            //section === 'prior'
            sectionToShow = currentlyShowing - 1
        }
    } else {
        // section numeric
        sectionToShow = section
    }

    // prevents sectionToShow from being out of bounds
    if (isNaN(sectionToShow)) { return }

    if (sectionToShow < 1) {

        const components = window.location.pathname.split('/')
        priorChapter = parseInt(components[components.length - 1].split('.')[0]) - 1
        if (priorChapter < 1) {
            goTo('index.html')
        } else {
            goTo(priorChapter + '.html')
            return
        }

    } else if (sectionToShow > sections.length) {
        // navigate to next chapter
        // needs to be updated to work with TOC, for now, it will guess the chapter number


        if (!globals.pageData.bookend) {
            globals.pageData.bookend = tag("page-data").dataset.bookend
            //console.log('tag("page-data").dataset.bookend',tag("page-data").dataset.bookend)
        }
        if (globals.pageData.bookend === "true") {
            message({ text: "You have reached the end of this book.  Thank you for using Availabooks.", title: "Book Over", buttons: [], seconds: 8 })
        } else {
            const components = window.location.pathname.split('/')
            nextChapter = parseInt(components[components.length - 1].split('.')[0]) + 1
            goTo(nextChapter + '.html')
        }
        return
    }

    for (const sectionNumber of sectionsToHide) {
        tag('section-' + sectionNumber).style.display = 'none'
    }

    tag('section-' + sectionToShow).style.display = 'block'

    if (sectionToShow === 1) {
        window.scrollTo(0, 0)
    } else {
        window.scrollTo(0, 25)
        if (recordHash) {
            window.location.hash = 'section-' + sectionToShow
        }
    }


}

/**
 * Goes to another page, waiting first for the reader's changes to reach their
 * account (save-status.js shows a dialog when that takes a moment).
 * @param {string} url - Where to go, relative to this page.
 */
function goTo(url) {
    if (window.saveStatus) {
        void window.saveStatus.navigate(new URL(url, location.href).href)
    } else {
        window.location.href = url
    }
}

function navigate(direction) {
    // Driven entirely by globals.bookInfo.chapterNav (built in buildMenu()
    // from book.json's ordered chapter list) rather than parsing chapter
    // number out of the URL - chapter ids/filenames aren't guaranteed to be
    // numeric or sequential.
    const nav = globals.bookInfo.chapterNav
    if (!nav) { return }

    if (direction === "prior") {
        goTo(nav.prior ? nav.prior.href : "index.html")
    } else {
        if (nav.next) {
            goTo(nav.next.href)
        } else {
            message({
                text: "You have reached the end of this book.  Thank you for using Availabooks.",
                title: "Book Over",
                buttons: [{ text: "OK", fn: closeMessage }],
                seconds: 8,
            })
        }
    }
}

/**
 * Renders the floating prior/next chapter buttons (#prior-button/#next-button,
 * styled by css.css's .nav/button.nav rules) when the current page matched a
 * chapter in buildMenu()'s pass over globals.bookInfo.chapters - i.e. on
 * chapter pages, not the table-of-contents page.
 */
function buildChapterNav() {
    if (!globals.bookInfo.chapterNav) { return }
    const container = document.createElement("div")
    container.innerHTML = `
        <button id="prior-button" class="nav material-symbols-outlined" onclick="navigate('prior')" aria-label="Previous chapter">chevron_left</button>
        <button id="next-button" class="nav material-symbols-outlined" onclick="navigate('next')" aria-label="Next chapter">chevron_right</button>
    `
    document.body.append(...container.childNodes)
}
// Whether the reader's last input was a key press (true) or a mouse/touch (false).
// Script-driven focus moves use it so the focus ring only shows for keyboard users.
let lastInputWasKeyboard = false
document.addEventListener('keydown', () => { lastInputWasKeyboard = true }, true)
document.addEventListener('pointerdown', () => { lastInputWasKeyboard = false }, true)

/**
 * Moves focus to an element from script. After a mouse or touch action the
 * element gets the "pointer-focus" class until it loses focus, which hides its
 * focus ring (browsers often show one for any script focus).
 * @param {Element|null|undefined} el - The element to focus.
 */
function focusFromScript(el) {
    if (!(el instanceof HTMLElement)) { return }
    if (!lastInputWasKeyboard) {
        el.classList.add('pointer-focus')
        el.addEventListener('blur', () => el.classList.remove('pointer-focus'), { once: true })
    }
    el.focus({ preventScroll: true })
}

/**
 * Slides in the contents-and-tools menu and moves keyboard focus into it.
 * While closed the menu is hidden (not just moved offscreen), so its links
 * and search box stay out of the Tab order and away from screen readers.
 */
function showMenu() {
    const menu = tag('menu')
    if (!menu) { return }
    clearTimeout(hideMenu._t)
    menu.hidden = false
    menu.style.display = 'block'
    menu.style.visibility = 'visible'
    void menu.offsetWidth // lay out at the offscreen position first so the slide-in animates
    menu.style.left = '0'
    menu.classList.add('open')
    setMenuButtonExpanded(true)
    document.addEventListener('keydown', onMenuKeydown)
    focusFromScript(menu.querySelector('.menu-header button'))
}

/**
 * Slides the menu away. When focus was inside the menu it goes back to the
 * menu button, unless restoreFocus is false (the caller is moving focus itself).
 */
function hideMenu({ restoreFocus = true } = {}) {
    const menu = tag('menu')
    if (!menu || !menu.classList.contains('open')) { return }
    const focusWasInside = menu.contains(document.activeElement)
    menu.classList.remove('open')
    menu.style.left = `-${menu.offsetWidth + 10}px`
    setMenuButtonExpanded(false)
    document.removeEventListener('keydown', onMenuKeydown)
    clearTimeout(hideMenu._t)
    hideMenu._t = setTimeout(() => {
        if (!menu.classList.contains('open')) { menu.style.visibility = 'hidden' }
    }, 260)
    if (focusWasInside && restoreFocus) {
        focusFromScript(document.querySelector('.open-menu-button'))
    }
}

function setMenuButtonExpanded(expanded) {
    document.querySelector('.open-menu-button')?.setAttribute('aria-expanded', String(expanded))
}

function onMenuKeydown(event) {
    if (event.key === 'Escape') {
        event.preventDefault()
        hideMenu()
    }
}

function copyThisPrompt(event) {
    //console.log("at copyThisPrompt")  
    //showToast("I'm juicing!")
    const prior = event.target.previousElementSibling;
    if (!prior) return;

    navigator.clipboard.writeText(prior.innerText)
        .then(() => showToast("prompt for AI copied"))
        .catch(console.error);
}


function buildMenu() {

    console.log("I'm building the menu!")


    const html = [`
        <div class='menu-header'><button type='button' class='material-symbols-outlined menu-button' onclick='hideMenu()' aria-label='Close menu'>close</button><span id='book-title'><a href='index.html'>${globals.bookInfo.title}</a></span></div>
        <div id='menu-content'>
        <div id='toc'>
    `]

    // Cloudflare Pages 308-redirects a request for "5.html" to the
    // extensionless "5" (see MIGRATION_NOTES.md's clean-URL discussion), so
    // window.location.pathname never actually carries the ".html" that
    // book.json's chapter.href does. Compare with that suffix stripped from
    // both sides so chapterNav still resolves under either form.
    const currentFile = stripHtmlExt(window.location.pathname.split("/").pop())
    globals.bookInfo.chapters.forEach((chapter, i) => {
        if (currentFile === stripHtmlExt(chapter.href)) {
            globals.bookInfo.currentChapter = chapter.id
            // Feeds navigate()/buildChapterNav(): the ordered chapter list
            // already carries everything needed for prior/next links, so
            // there's no need to re-derive position from the URL.
            globals.bookInfo.chapterNav = {
                prior: globals.bookInfo.chapters[i - 1] || null,
                next: globals.bookInfo.chapters[i + 1] || null,
            }
        }
        if (chapter.sections && chapter.sections.length > 0) {
            html.push(currentFile === chapter.href ? "<details open>" : "<details>")
            getChaptSections(chapter, html)
            html.push("</details>")
        } else {
            let label = ""
            if (chapter.label) {
                label = chapter.label + ": "
            }
            html.push(`<div>${label}<a href="${chapter.href}">${chapter.text}</a></div>`)
        }
    })

    html.push(`</div>
        <div id='tools' role='group' aria-labelledby='text-size-label'>
            <span id='text-size-label'>Text Size:</span>
            <button type='button' class='material-symbols-outlined tool' onclick='fontSize(.1)' aria-label='Larger text'>text_increase</button>
            <button type='button' class='material-symbols-outlined tool' onclick='fontSize(-.1)' aria-label='Smaller text'>text_decrease</button>
            <button type='button' class='material-symbols-outlined tool' onclick='fontSize()' aria-label='Reset text size'>rotate_auto</button>
        </div>
        <button type='button' id='width-tool' class='tool-row' onclick='toggleFullWidth()' aria-pressed='${Boolean(globals.settings?.get().fullWidth)}'>
            Use full window width<span class='material-symbols-outlined tool' aria-hidden='true'>fit_width</span>
        </button>
        <button type='button' id='phone-tool' class='tool-row' onclick='openOnPhone()'>
            Open on phone<span class='material-symbols-outlined tool' aria-hidden='true'>send_to_mobile</span>
        </button>
        <div id='search-div' role='search'>
        <h6 id='search-label'>Search Book</h6>
        <input id='search' placeholder='search book' aria-labelledby='search-label'/><button type='button' class='material-symbols-outlined tool' id='search-button' aria-label='Search'>search</button></div>
        <div id='search-status' class='sr-only' role='status'></div>
        <div id='search-results'></div>
        <div id='ai-tools'>
            <details>
            <summary>Tools available in this book</summary>
            <div>
    `)
    // make a place to receive the tools here 
    console.log("book info tools", globals.bookInfo.tools)
    if(globals.bookInfo.tools){
        for (const tool of globals.bookInfo.tools) {
            console.log(tool)
            html.push(`<div id="menu-tool-${tool}"></div>`)

        }
    }




    html.push(`<div/>
            </details>                
        </div> 
        </div>  
    `)

    //get the tools
    tag("menu").innerHTML = html.join("\n")
    if(globals.bookInfo.tools){
        for (const tool of globals.bookInfo.tools) {
            console.log(tool)
            const toolUrl = `${globals.systemUrl}/feeds/posts/default/-/${tool}?alt=json-in-script&max-results=1&callback=loadMenuTool`
            loadCrossOrigin(toolUrl);

        }
    }

}

/**
 * Escapes text before inserting into HTML.
 * @param {string} value - Raw text.
 */
function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;")
}

/**
 * Extracts a book slug from an availabooks.org host or blog URL.
 * @param {string | null | undefined} hostOrUrl - Hostname or URL like sql.availabooks.org.
 */
function bookSlugFromHost(hostOrUrl) {
    if (!hostOrUrl || typeof hostOrUrl !== "string") {
        return null
    }
    let host = hostOrUrl.trim().toLowerCase()
    try {
        if (host.includes("://")) {
            host = new URL(host).hostname
        }
    } catch {
        // keep host as trimmed string
    }
    host = host.split("/")[0]
    const suffix = ".availabooks.org"
    if (!host.endsWith(suffix)) {
        return null
    }
    const slug = host.slice(0, -suffix.length)
    return slug && !slug.includes(".") ? slug : null
}

/**
 * Returns the slug for the book the user is viewing (subdomain of availabooks.org).
 */
function currentBookSlug() {
    const fromBlog = bookSlugFromHost(globals.bookInfo?.blogUrl)
    if (fromBlog) {
        return fromBlog
    }
    return bookSlugFromHost(location.hostname)
}

/**
 * Returns a location hash for a saved section, or "" for section 1 / missing.
 * @param {string | undefined} section - Saved section id or number.
 */
function bookSectionHash(section) {
    if (!section || section === "1") {
        return ""
    }
    const numbered = parseInt(section, 10)
    if (String(numbered) === section && numbered >= 1) {
        return "#section-" + numbered
    }
    if (section === "section-1") {
        return ""
    }
    return "#" + section
}

/**
 * Collects leaf section ids from a bookInfo chapter/section tree.
 * @param {{ id?: string; sections?: unknown[] } | null | undefined} node - Chapter or nested section.
 */
function flattenSectionIds(node) {
    if (!node || !Array.isArray(node.sections)) {
        return []
    }
    /** @type {string[]} */
    const ids = []
    for (const child of node.sections) {
        if (!child || typeof child !== "object") {
            continue
        }
        const section = /** @type {{ id?: string; sections?: unknown[] }} */ (child)
        if (Array.isArray(section.sections) && section.sections.length > 0) {
            ids.push(...flattenSectionIds(section))
        } else if (typeof section.id === "string" && section.id.trim()) {
            ids.push(section.id.trim())
        }
    }
    return ids
}

/**
 * Returns ordered in-chapter section elements (TOC heading ids, else .chapter-section).
 */
function chapterSectionElements() {
    const chapterId = currentChapterId()
    const chapter = Array.isArray(globals.bookInfo?.chapters)
        ? globals.bookInfo.chapters.find((c) => String(c.id) === String(chapterId))
        : null
    const fromToc = flattenSectionIds(chapter)
        .map((id) => tag(id))
        .filter((el) => el instanceof HTMLElement)
    if (fromToc.length > 0) {
        return fromToc
    }
    return [...document.querySelectorAll(".chapter-section")].filter(
        (el) => el instanceof HTMLElement && el.id && el.style.display !== "none",
    )
}

/**
 * Returns the section element id currently in view, or null for the chapter intro.
 */
function activeChapterSectionId() {
    const sections = chapterSectionElements()
    if (sections.length === 0) {
        return null
    }
    const header = document.getElementsByTagName("header")[0]
    const offset = (header?.offsetHeight || 0) + 8
    const first = sections[0]
    if (window.scrollY < 24 && first.getBoundingClientRect().top > offset + 40) {
        return null
    }
    let active = first
    for (const el of sections) {
        if (el.getBoundingClientRect().top <= offset) {
            active = el
        } else {
            break
        }
    }
    return active.id || null
}

/**
 * Updates the URL hash to match the section in view (no scroll jump).
 */
function syncHashToSectionInView() {
    if (globals.suppressSectionScrollSpy) {
        return
    }
    const sectionId = activeChapterSectionId()
    const key = sectionId || ""
    if (key === globals.lastScrollSectionKey) {
        return
    }
    globals.lastScrollSectionKey = key
    const savedId = normalizeSectionMarker(sectionId)
    const nextHash = bookSectionHash(savedId)
    const currentHash = window.location.hash || ""
    if (currentHash !== nextHash) {
        history.replaceState(null, "", window.location.pathname + window.location.search + nextHash)
    }
    rememberBookPlace()
}

/**
 * Remembers this page's URL (including the section hash), so availabooks.org
 * can offer "Continue reading".
 */
function rememberBookPlace() {
    try {
        localStorage.setItem("availabooks:last-book", location.href)
    } catch (error) {
        // blocked storage: nothing to continue from
    }
}

/**
 * Normalizes a DOM section id for activity/hash (e.g. section-3 → 3).
 * @param {string | null | undefined} sectionId - Element id or marker.
 */
function normalizeSectionMarker(sectionId) {
    if (!sectionId) {
        return "1"
    }
    const numbered = /^section-(\d+)$/.exec(sectionId)
    if (numbered) {
        return numbered[1]
    }
    return sectionId
}

/**
 * Binds a throttled scroll listener that keeps the hash aligned with the section in view.
 */
function bindSectionScrollSpy() {
    let ticking = false
    window.addEventListener(
        "scroll",
        () => {
            if (ticking) {
                return
            }
            ticking = true
            requestAnimationFrame(() => {
                ticking = false
                syncHashToSectionInView()
            })
        },
        { passive: true },
    )
}

function loadMenuTool(x) {
    const toolId = "menu-tool-" + x.feed.entry[0].title.$t
    const parts = x.feed.entry[0].content.$t.split("==================================================")
    //console.log("loading menu tool", parts[0])

    // load the css
    const style = document.createElement('style');
    style.textContent = parts[0]
    document.head.appendChild(style);

    //load the JS
    injectJs(parts[1])

    // place the HTML
    console.log("tryoing to palce", toolId)
    tag(toolId).innerHTML = parts[2].trim()

}



function getChaptSections(obj, html) {
    //console.log("at chapterSections",obj)
    let label = ""
    if (obj.label) {
        label = obj.label + ": "
    }

    // "" when obj is the chapter currently on screen (a same-page anchor
    // link), otherwise obj.href (the chapter's own filename, from
    // config.json's chapter.filename — see staticSite.js's buildOneVersion).
    const currentFile = stripHtmlExt(window.location.pathname.split("/").pop())
    const hrefPrefix = stripHtmlExt(obj.href) === currentFile ? "" : obj.href

    html.push("<summary>")
    html.push(`<span>${label}</span><span><a href="${hrefPrefix}">${obj.text}</a></span>`)
    html.push("</summary>")
    for (const child of obj.sections) {
        if (child.sections) {
            html.push('<div class="toc-section-container"><details>')
            getChaptSections(child, html)
            html.push("</details></div>")
        } else {
            html.push('<div class="toc-text-container">')
            html.push(`<a href="${hrefPrefix}#${child.id}"><span></span><span>${child.text}</a></span>`)
            html.push("</div>")
        }

    }
}


function showHighlight() {

    document.getElementsByTagName("p")[0].replaceChildren(document.getElementsByTagName("p")[0].innerHTML)

}

//==========how to use the messaging system===========
// // Informational, auto-closes after 5 seconds
// message({text:"Saved successfully.", title:"Saved", buttons:[], seconds:5})

// // Warning with Yes/No buttons
// message({text:"Overwrite existing data?", title:"Confirm", type:"warning",
//     buttons:[{text:"Yes", fn:doOverwrite}, {text:"No", fn:closeMessage}]})

// // Critical error, modal (blocks the page until dismissed)
// message({text:"Database connection failed.", title:"Critical Error", type:"error", modal:true,
//     buttons:[{text:"OK", fn:closeMessage}]})

// // Custom buttons, auto-dismiss after 10s, non-blocking
// message({text:"New version available.", title:"Update", seconds:10,
//     buttons:[{text:"Update Now", fn:startUpdate}, {text:"Later", fn:closeMessage}]})





//==========how to use the toast notification system===========
// showToast("Saved.")                  // neutral info
// showToast("Saved successfully.", "success")
// showToast("Save failed.", "error")
function getToastEl() {
    let el = tag("toast")
    if (!el) {
        el = document.createElement("div")
        el.id = "toast"
        el.hidden = true
        document.body.appendChild(el)
    }
    return el
}

function showToast(message, kind) {
    const toastEl = getToastEl();
    toastEl.textContent = message;
    toastEl.className = "toast" + (kind ? " " + kind : "");
    toastEl.hidden = false;
    // The toast itself appears and disappears, which screen readers don't
    // reliably notice; this region is always on the page, so they read it.
    announce(message, kind === "error" ? "assertive" : "polite")
    clearTimeout(showToast._t);
    // Long enough to read (WCAG 2.2.1), and held while the pointer is over it.
    const hide = () => { toastEl.hidden = true; };
    showToast._t = setTimeout(hide, Math.max(6000, String(message).length * 80));
    toastEl.onmouseenter = () => clearTimeout(showToast._t);
    toastEl.onmouseleave = () => { clearTimeout(showToast._t); showToast._t = setTimeout(hide, 2000); };
}

/**
 * Says text to screen-reader users through a hidden live region that stays
 * on the page. politeness is "polite" (waits its turn) or "assertive".
 */
function announce(text, politeness = "polite") {
    const id = politeness === "assertive" ? "sr-alert" : "sr-status"
    let region = tag(id)
    if (!region) {
        region = document.createElement("div")
        region.id = id
        region.className = "sr-only"
        region.setAttribute("role", politeness === "assertive" ? "alert" : "status")
        document.body.appendChild(region)
    }
    region.textContent = ""
    // A short delay so a repeat of the same text is still announced.
    setTimeout(() => { region.textContent = text }, 50)
}

function closeMessage(evt) {
    let dialog
    if (evt && evt.target) {
        let elem = evt.target
        while (elem && !elem.classList.contains("msg-dialog")) elem = elem.parentNode
        dialog = elem
    }
    if (dialog) {
        removeMessage(dialog)
    }
}

// Takes a message() box off the page and, if it had keyboard focus, gives
// focus back to where it was before the box opened.
function removeMessage(dialog) {
    const focusWasInside = dialog.contains(document.activeElement)
    if (dialog._msgOverlay) dialog._msgOverlay.remove()
    dialog.remove()
    document.removeEventListener("keydown", dialog._onKeydown)
    if (focusWasInside && dialog._returnFocus && document.contains(dialog._returnFocus)) {
        dialog._returnFocus.focus({ preventScroll: true })
    }
}

// message({text, title, buttons, seconds, type, modal})
//   text    : message HTML/text  (default: "An error occurred.")
//   title   : title bar text     (default: "System Message")
//   buttons : [{text, fn}, ...]  — e.g. [{text:"Yes",fn:yesFn},{text:"No",fn:closeMessage}]
//             common labels: "OK", "Cancel", "Yes", "No"  (default: [{text:"OK",fn:closeMessage}])
//   seconds : auto-close delay in seconds (optional)
//   type    : "info" (default) | "warning" | "error"
//   modal   : true = block page interaction until dismissed; false (default) = non-blocking
function message({ text: messageHtml = "An error occurred.", title: titleText = "System Message", buttons: callbacks = [{ text: "OK", fn: closeMessage }], seconds: secondsUntilClose, type = "info", modal = false } = {}) {

    // ensure gallery container exists
    let galley = tag("msg-galley")
    if (!galley) {
        galley = document.createElement("div")
        galley.id = "msg-galley"
        galley.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;flex-direction:column;align-items:center;gap:8px;min-width:300px;max-width:min(500px,90vw);"
        document.body.appendChild(galley)
    }

    // inject styles once
    if (!tag("msg-styles")) {
        const s = document.createElement("style")
        s.id = "msg-styles"
        s.textContent = `
            #msg-galley { pointer-events:none; }
            .msg-dialog { pointer-events:auto; width:100%; background:#fff;
                          box-shadow:0 4px 24px rgba(0,0,0,0.22); position:relative;
                          overflow:hidden; box-sizing:border-box; }
            .msg-title   { padding:10px 36px 8px 14px; font-weight:600; font-size:14px; color:#fff; }
            .msg-info    .msg-title { background:#1565c0; }
            .msg-warning .msg-title { background:#b45309; }
            .msg-error   .msg-title { background:#c62828; }
            .msg-message { padding:10px 14px; font-size:13px; color:#333; border-radius:0; }
            .msg-button-bar { display:flex; justify-content:flex-end; gap:8px; padding:8px 14px 12px; }
            .msg-button-bar button { padding:4px 14px; border-radius:4px; border:1px solid #ccc;
                                     cursor:pointer; font-size:13px; background:#f0f0f0; }
            .msg-button-bar button:hover { background:#e0e0e0; }
            .msg-close { position:absolute; top:8px; right:8px; cursor:pointer; color:#000;
                         line-height:1; display:flex; align-items:center;
                         background:#d0d0d0; border:1px solid #000; border-radius:3px; padding:1px 2px; }
            .msg-close:hover { background:#bbb; }
            .msg-overlay { position:fixed; inset:0; background:rgba(0,0,0,0.45); z-index:9998; }
        `
        document.head.appendChild(s)
    }

    // modal overlay blocks the rest of the page
    let overlay = null
    if (modal) {
        overlay = document.createElement("div")
        overlay.className = "msg-overlay"
        document.body.appendChild(overlay)
    }

    const dialog = document.createElement("div")
    dialog.className = "msg-dialog msg-" + type
    dialog._msgOverlay = overlay
    // A box that closes itself is a status message: announce it, leave focus
    // alone. Any other box is a dialog: focus moves into it and Escape closes it.
    const transient = Boolean(secondsUntilClose) && !modal
    const ids = "msg-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    if (transient) {
        dialog.setAttribute("role", type === "error" ? "alert" : "status")
    } else {
        dialog.setAttribute("role", modal || type !== "info" ? "alertdialog" : "dialog")
        dialog.setAttribute("aria-labelledby", ids + "-title")
        dialog.setAttribute("aria-describedby", ids + "-text")
        if (modal) dialog.setAttribute("aria-modal", "true")
        dialog._returnFocus = document.activeElement
    }

    // X dismiss button
    const closeBtn = document.createElement("button")
    closeBtn.type = "button"
    closeBtn.className = "msg-close"
    closeBtn.setAttribute("aria-label", "Close")
    const closeIcon = document.createElement("span")
    closeIcon.className = "material-symbols-outlined"
    closeIcon.setAttribute("aria-hidden", "true")
    closeIcon.textContent = "close"
    closeIcon.style.fontSize = "calc(15px * var(--font-zoom, 1))"
    closeBtn.appendChild(closeIcon)
    closeBtn.addEventListener("click", closeMessage)
    dialog.appendChild(closeBtn)

    const titleBar = document.createElement("div")
    titleBar.className = "msg-title"
    titleBar.id = ids + "-title"
    titleBar.textContent = titleText
    dialog.appendChild(titleBar)

    const messagePane = document.createElement("div")
    messagePane.className = "msg-message"
    messagePane.id = ids + "-text"
    messagePane.innerHTML = messageHtml
    dialog.appendChild(messagePane)

    if (callbacks.length > 0) {
        const buttonBar = document.createElement("div")
        buttonBar.className = "msg-button-bar"
        for (const cb of callbacks) {
            const button = document.createElement("button")
            button.type = "button"
            button.textContent = cb.text
            button.addEventListener("click", cb.fn)
            buttonBar.appendChild(button)
        }
        dialog.appendChild(buttonBar)
    }

    galley.appendChild(dialog)

    if (!transient) {
        dialog._onKeydown = (event) => {
            if (!document.contains(dialog)) {
                document.removeEventListener("keydown", dialog._onKeydown)
                return
            }
            if (event.key === "Escape") {
                event.preventDefault()
                removeMessage(dialog)
                return
            }
            // A modal box keeps Tab inside it.
            if (modal && event.key === "Tab") {
                const focusable = [...dialog.querySelectorAll("button, a[href], input, select, textarea")]
                    .filter((el) => !el.disabled)
                if (focusable.length === 0) return
                const first = focusable[0]
                const last = focusable[focusable.length - 1]
                if (!dialog.contains(document.activeElement)) { event.preventDefault(); first.focus() }
                else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
            }
        }
        document.addEventListener("keydown", dialog._onKeydown)
        const firstButton = dialog.querySelector(".msg-button-bar button") || closeBtn
        firstButton.focus({ preventScroll: true })
    }

    if (secondsUntilClose) {
        // At least 10 seconds to read it (WCAG 2.2.1), and it stays while the
        // pointer is over it or it has keyboard focus.
        const timeoutId = setTimeout(() => {
            if (document.contains(dialog)) removeMessage(dialog)
        }, Math.max(10, secondsUntilClose) * 1000)
        const keep = () => clearTimeout(timeoutId)
        dialog.addEventListener("mouseenter", keep)
        dialog.addEventListener("mousemove", keep)
        dialog.addEventListener("focusin", keep)
    }
}


function fontSize(adjustment) {
    //adjust the font size for the post

    //const zoom = parseFloat(window.getComputedStyle(document.body).getPropertyValue('--font-zoom'))
    if (!adjustment) {
        globals.variables.fontZoom = 1
        //document.body.style.setProperty('--font-zoom', 1);
    } else {
        globals.variables.fontZoom = Math.round((globals.variables.fontZoom + adjustment) * 10) / 10
        //document.body.style.setProperty('--font-zoom', zoom + adjustment);
    }
    document.body.style.setProperty('--font-zoom', globals.variables.fontZoom);
    globals.settings.set({ ...globals.settings.get(), fontZoom: globals.variables.fontZoom })

}

// Switches the text between the default reading width and the full window.
function toggleFullWidth() {
    const fullWidth = !globals.settings.get().fullWidth
    globals.settings.set({ ...globals.settings.get(), fullWidth })
    applyFullWidth(fullWidth)
}

function applyFullWidth(fullWidth) {
    document.body.classList.toggle('full-width', Boolean(fullWidth))
    document.getElementById('width-tool')?.setAttribute('aria-pressed', String(Boolean(fullWidth)))
}

/**
 * True when the page is a local preview a phone can't reach (see the
 * localhost -> local.availabooks.org redirect in template.html).
 */
function isLocalPreview() {
    return ["local.availabooks.org", "localhost", "127.0.0.1"].includes(location.hostname)
}

/**
 * The link a phone should open to land on this page and section. Local
 * previews map to the published availabooks.org/<appSlug>/ copy, since the
 * phone can't resolve local.availabooks.org. bookUrl() isn't used: it builds
 * the older <slug>.availabooks.org form.
 */
function phoneUrl() {
    if (!isLocalPreview()) {
        return location.origin + location.pathname + location.hash
    }
    const slug = globals.bookInfo?.appSlug
    if (!slug) {
        return location.href
    }
    const page = stripHtmlExt(location.pathname.split("/").pop() || "")
    const path = page === "index" ? "" : page
    return `https://availabooks.org/${encodeURIComponent(slug)}/${path}${path ? location.hash : ""}`
}

/**
 * Lazy-loads the vendored QR generator (qrcode.js, which defines
 * window.qrcode) once; later calls reuse the same promise.
 */
function loadQrLib() {
    if (!loadQrLib._promise) {
        loadQrLib._promise = new Promise((resolve, reject) => {
            if (window.qrcode) {
                resolve(window.qrcode)
                return
            }
            const script = document.createElement("script")
            script.src = `${window.SYSTEM_FILES_BASE || location.origin}/${window.SYSTEM_VERSION || "dev"}/qrcode.js`
            script.onload = () => window.qrcode ? resolve(window.qrcode) : reject(new Error("qrcode.js loaded without window.qrcode"))
            script.onerror = () => reject(new Error("Couldn't load qrcode.js"))
            document.head.appendChild(script)
        }).catch((err) => {
            loadQrLib._promise = null
            throw err
        })
    }
    return loadQrLib._promise
}

/**
 * Renders a URL as a scalable QR-code SVG string (white background built in).
 * @param {(typeNumber: number, level: string) => any} qrcode - window.qrcode.
 * @param {string} url - Link to encode.
 */
function qrSvg(qrcode, url) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"]
    const qr = qrcode(0, "M")
    qr.addData(url)
    qr.make()
    return qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true, alt: "QR code for " + url })
}

/**
 * Menu action: shows a QR code (plus Copy link / Share) for the current
 * chapter and section so the reader can pick up on their phone.
 */
async function openOnPhone() {
    hideMenu()
    const url = phoneUrl()
    let svg
    try {
        svg = qrSvg(await loadQrLib(), url)
    } catch (err) {
        console.error(err)
        showToast("Couldn't make the QR code", "error")
        return
    }
    const note = isLocalPreview()
        ? "<div class='qr-note'>Preview: this code opens the published version.</div>"
        : ""
    const buttons = [{
        text: "Copy link",
        fn: () => navigator.clipboard.writeText(url)
            .then(() => showToast("Link copied"))
            .catch(console.error),
    }]
    if (navigator.share) {
        buttons.push({
            text: "Share",
            fn: () => navigator.share({ title: document.title, url }).catch(() => {}),
        })
    }
    buttons.push({ text: "Close", fn: closeMessage })
    message({
        title: "Open on your phone",
        text: `
            <div class='qr-box'>${svg}</div>
            <div class='qr-caption'>Point your phone's camera at the code.</div>
            ${note}
            <div class='qr-url'>${escapeHtml(url)}</div>
        `,
        buttons,
        modal: true,
    })
}


function playAudio(td) {
    let elem = td
    while (elem.className !== "audio-control") {
        elem = elem.parentElement
        //console.log(elem)
    }
    //console.log("---->", elem.dataset.next)  
    audioDataUrl = elem.id + ".html"

    fetch(audioDataUrl)
        .then(response => {
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            return response.text();
        })
        .then(html => {
            // The fetched content is the base64 string.
            // We need to create a data URL to play it.
            // This example assumes the audio is in WAV format. Adjust as needed.

            base64String = html.split("~~~~")[1]
            //console.log("base64String",base64String)
            const mimeType = 'audio/mpeg';
            const audioSrc = `data:${mimeType};base64,${base64String}`;


            // Create a new Audio object or element
            //        const audio = new Audio(audioSrc);

            // To allow the user to see the controls, you can append an audio element to the DOM
            const audioEl = document.createElement('audio');
            audioEl.playbackRate = 2;
            audioEl.controls = true;
            audioEl.src = audioSrc;
            td.replaceChildren("");


            elem.replaceChildren(audioEl)
            audioEl.addEventListener('ended', () => {

                let audioTag = tag(elem.dataset.next)
                if (!audioTag) { return }
                audioTag = audioTag.firstElementChild
                audioTag.scrollIntoView({ behavior: 'smooth' })
                if (audioTag.tagName.toLowerCase() === "audio") {
                    audioTag.currentTime = 0;
                    audioTag.play()
                } else {
                    audioTag.click()
                }
            });
            // Play the audio automatically
            audioEl.play()
                .then(() => {
                    //console.log('Audio is now playing.');
                })
                .catch(e => {
                    console.log('Could not play audio. Check the console for an Autoplay Policy error.');
                    console.error('Audio play error:', e);
                })
                .finally(() => {
                    //playButton.disabled = false;
                });
        })
        .catch(error => {
            console.error(error)
            //handleError(error);
            //playButton.disabled = false;
        });

}


function makePrompt(evt, props) {
    if (evt) {
        let elem = evt.target
        const html = []
        while (elem.tagName !== "H" + props.level) {
            elem = elem.previousElementSibling
            if (elem.tagName === "DIV" && elem.className === "monaco") {
                continue
            }
            html.unshift(elem.outerHTML)
        }
        //console.log("fount it:", elem.tagName) 
        //console.log(html)
        const turndownService = new TurndownService();
        const prompt = ["I'm learning about javascript.  Please help me understand it by giving me three options: Walk me through the main points, Give me different examples covering the same content, or quizzing me on the main points.  Here's the text of the section:"]
        prompt.push(turndownService.turndown(html.join("")))

        prompt.push("Here's the table of content from the book so you can know what i've already learned and what else is coming up")
        prompt.push(tag("toc").innerText.split("\n\n\n").join("\n").split("\n\n").join("\n"))


        navigator.clipboard.writeText(prompt.join("\n\n"))
            .then(() => console.log("Copied!"))
            .catch(err => console.error("Failed:", err));
    }

}

/**
 * Opens or closes the account menu under the avatar in the page header.
 * Signed out: "Save your progress", by signing in with Google (Teather keeps
 * it in the reader's Google Drive), connecting their own useMyCloud, or
 * setting one up without leaving the book (showCloudSetup).
 * Signed in: where their progress is saved, a link to manage their
 * useMyCloud (its dashboard, named for the cloud), and Sign out.
 */
function handleLogin() {
    if (closeAccountMenu()) {
        return
    }
    const loginButton = document.querySelector(".login-button")
    if (!loginButton) { return }
    const store = window.readerStore
    const user = globals.user && globals.user.id ? globals.user : null

    const menu = document.createElement("div")
    menu.className = "account-menu"
    menu.id = "account-menu"
    const header = document.createElement("div")
    header.className = "account-menu-user"
    const title = document.createElement("div")
    title.className = "account-menu-name"
    const detail = document.createElement("div")
    detail.className = "account-menu-note"
    if (user) {
        title.textContent = user.label || user.email || "Signed in"
        detail.textContent = user.provider === "usemycloud"
            ? "Your progress is saved in your own cloud."
            : "Your progress is saved in your Google Drive" + (user.email && user.email !== user.label ? " (" + user.email + ")." : ".")
    } else {
        title.textContent = "Save your progress"
        detail.textContent = "Right now it's saved in this browser only. Sign in to keep it in your own account and use it on your other devices. AvailaBooks never sees it."
    }
    header.append(title, detail)
    menu.append(header)

    const items = user
        ? [
            ...(user.provider === "usemycloud" && /^https:\/\//.test(user.hub || "")
                ? [{ label: "Manage my cloud (" + user.label + ")", icon: "settings", href: user.hub, newTab: true }]
                : []),
            { label: "Sign out", icon: "logout", onclick: signOutReader, divided: true },
        ]
        : [
            { label: "Sign in with Google", icon: "login", onclick: () => signInReader("teather") },
            { label: "Sign in with useMyCloud", icon: "cloud", keepOpen: true, onclick: () => showCloudForm(menu) },
            { label: "Set up a free cloud", icon: "add_circle", onclick: showCloudSetup },
            { label: "About AvailaBooks", icon: "public", href: "https://availabooks.org/", divided: true },
        ]
    for (const item of items) {
        const link = document.createElement("a")
        link.className = "account-menu-item" + (item.divided ? " account-menu-divided" : "")
        link.href = item.href || "#"
        if (item.newTab) {
            link.target = "_blank"
            link.rel = "noopener"
        }
        if (item.onclick) {
            link.setAttribute("role", "button")
        }
        const icon = document.createElement("span")
        icon.className = "material-symbols-outlined"
        icon.setAttribute("aria-hidden", "true")
        icon.textContent = item.icon
        link.append(icon, item.label)
        if (item.onclick) {
            link.addEventListener("click", (event) => {
                event.preventDefault()
                if (!item.keepOpen) {
                    closeAccountMenu()
                }
                item.onclick()
            })
        }
        menu.append(link)
    }

    // Fixed to the viewport so the sticky header's overflow can't clip it.
    const rect = loginButton.getBoundingClientRect()
    menu.style.top = `${rect.bottom + 6}px`
    menu.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`
    document.body.append(menu)
    globals.accountMenu = menu
    loginButton.setAttribute("aria-expanded", "true")
    loginButton.setAttribute("aria-controls", "account-menu")
    // The menu sits at the end of <body>, so take keyboard users into it.
    if (loginButton.matches(":focus-visible")) {
        menu.querySelector("a")?.focus()
    }
    if (!user && store) {
        // Load both sign-in scripts now, so the click that signs in can still open its window.
        store.prepare("teather").catch(() => {})
        store.prepare("usemycloud").catch(() => {})
    }

    // Deferred so the click that opened the menu doesn't immediately close it.
    setTimeout(() => {
        document.addEventListener("click", onAccountMenuOutsideClick)
        document.addEventListener("keydown", onAccountMenuKeydown)
        accountMenuWidth = window.innerWidth
        window.addEventListener("resize", onAccountMenuResize)
    })
}

/**
 * Adds the "your cloud's name" form to the account menu, filled in with the
 * cloud this browser used last.
 * @param {HTMLElement} menu - The open account menu.
 */
function showCloudForm(menu) {
    const existing = menu.querySelector(".account-menu-form")
    if (existing) {
        existing.querySelector("input")?.focus()
        return
    }
    const form = document.createElement("form")
    form.className = "account-menu-form"
    const label = document.createElement("label")
    label.textContent = "Your cloud's name or address"
    const input = document.createElement("input")
    input.name = "hub"
    input.required = true
    input.autocomplete = "off"
    input.spellcheck = false
    input.placeholder = "e.g. alex"
    const last = window.readerStore?.lastHub
    if (last) {
        try {
            input.value = new URL(last).host
        } catch (error) {
            input.value = last
        }
    }
    label.append(input)
    const button = document.createElement("button")
    button.type = "submit"
    button.textContent = "Connect"
    const about = document.createElement("a")
    about.href = "https://usemycloud.org/"
    about.target = "_blank"
    about.rel = "noopener"
    about.textContent = "What's useMyCloud?"
    form.append(label, button, about)
    form.addEventListener("submit", (event) => {
        event.preventDefault()
        void signInReader("usemycloud", { hub: input.value.trim() })
    })
    const divider = menu.querySelector(".account-menu-divided")
    menu.insertBefore(form, divider)
    input.focus()
}

/**
 * Sets up a useMyCloud cloud for a reader who has none, in a dialog over the
 * book: useMyCloud's setup runs in a frame inside it (only Cloudflare's
 * permission opens a window), then the reader makes their Cloud Key and the
 * book is connected. Closing the dialog stops it.
 */
function showCloudSetup() {
    closeAccountMenu()
    if (!window.readerStore) { return }
    const dialog = document.createElement("dialog")
    dialog.className = "cloud-setup-dialog"
    dialog.setAttribute("aria-labelledby", "cloud-setup-title")
    const close = document.createElement("button")
    close.type = "button"
    close.className = "cloud-setup-close"
    close.setAttribute("aria-label", "Close")
    const closeIcon = document.createElement("span")
    closeIcon.className = "material-symbols-outlined"
    closeIcon.setAttribute("aria-hidden", "true")
    closeIcon.textContent = "close"
    close.append(closeIcon)
    close.addEventListener("click", () => dialog.close())
    const title = document.createElement("h2")
    title.id = "cloud-setup-title"
    title.className = "cloud-setup-title"
    title.textContent = "Set up your free cloud"
    const intro = document.createElement("p")
    intro.className = "cloud-setup-intro"
    intro.textContent = "Your progress will be saved in a cloud of your own, on a free Cloudflare account, and you can use it on all your devices. AvailaBooks never sees it. It takes about five minutes."
    const note = document.createElement("p")
    note.className = "cloud-setup-note"
    note.textContent = "Cloudflare will ask you to approve UseMyCloud, the free service that sets up your cloud. AvailaBooks never sees your Cloudflare account."
    const slot = document.createElement("div")
    slot.className = "cloud-setup-frame"
    dialog.append(close, title, intro, note, slot)
    // Taking the dialog off the page takes the setup with it, which stops it.
    dialog.addEventListener("close", () => dialog.remove())
    document.body.append(dialog)
    dialog.showModal()
    void signInReader("usemycloud", { setupInto: slot }).then(() => {
        if (dialog.open) { dialog.close() }
    })
}

/**
 * Signs in to the reader store. Call it from a click or submit: it opens the
 * provider's window.
 * @param {"teather" | "usemycloud"} provider - Where the reader's data goes.
 * @param {{ hub?: string, setupInto?: HTMLElement }} [options] - For useMyCloud, the
 *   cloud's name or address, or an element to set up a new cloud in.
 * @returns {Promise<boolean>} Whether the reader is now signed in.
 */
async function signInReader(provider, options) {
    try {
        await window.readerStore.signIn(provider, options)
        closeAccountMenu()
        showToast(provider === "usemycloud"
            ? "Connected. Your progress now saves in your cloud."
            : "Signed in. Your progress now saves in your Google Drive.", "success")
        return true
    } catch (error) {
        if (error && (error.code === "cancelled" || error.code === "setup_cancelled")) {
            return false
        }
        console.warn("signInReader:", error)
        showToast((error && error.message) || "Couldn't sign in. Please try again.", "error")
        return false
    }
}

/**
 * Signs out of the reader store. synced-storage.js then drops the account's
 * copy from this browser and the page goes back to this browser's own.
 */
async function signOutReader() {
    try {
        await window.readerStore.signOut()
        showToast("Signed out. Your progress is saved in this browser again.", "info")
    } catch (error) {
        console.warn("signOutReader:", error)
    }
}

let accountMenuWidth = 0

/**
 * Closes the account menu when the window changes width. A phone's on-screen
 * keyboard only changes the height, and it opens as soon as the cloud-name
 * input is focused, so height changes must not close the menu.
 */
function onAccountMenuResize() {
    if (window.innerWidth !== accountMenuWidth) {
        closeAccountMenu()
    }
}

/**
 * Removes the account menu if it is open. Returns true when it was open.
 */
function closeAccountMenu() {
    const menu = globals.accountMenu
    if (!menu) {
        return false
    }
    menu.remove()
    globals.accountMenu = null
    document.querySelector(".login-button")?.setAttribute("aria-expanded", "false")
    document.removeEventListener("click", onAccountMenuOutsideClick)
    document.removeEventListener("keydown", onAccountMenuKeydown)
    window.removeEventListener("resize", onAccountMenuResize)
    return true
}

/**
 * Closes the account menu on a click outside it (the avatar toggles it itself).
 * @param {MouseEvent} event - Document click.
 */
function onAccountMenuOutsideClick(event) {
    const target = event.target
    if (!(target instanceof Node)) {
        return
    }
    if (globals.accountMenu?.contains(target) || document.querySelector(".login-button")?.contains(target)) {
        return
    }
    closeAccountMenu()
}

/**
 * Closes the account menu on Escape.
 * @param {KeyboardEvent} event - Document keydown.
 */
function onAccountMenuKeydown(event) {
    if (event.key === "Escape") {
        const focusWasInside = globals.accountMenu?.contains(document.activeElement)
        closeAccountMenu()
        if (focusWasInside) {
            document.querySelector(".login-button")?.focus()
        }
    }
}

/**
 * Returns the chapter id from the current page path (e.g. "3" from "/y/m/3.html").
 */
function currentChapterId() {
    const file = window.location.pathname.split("/").pop() || ""
    const id = file.split(".")[0]
    if (!id || id === "toc") {
        return null
    }
    return id
}

/**
 * Adds the "free book from Availabooks" footer to a table-of-contents page
 * (any page with .book-toc, including a version chooser). Done here rather
 * than in toc.js so every already-published book gets it without a rebuild.
 */
function addBookFooter() {
    const toc = document.querySelector('.book-toc')
    if (!toc || document.querySelector('.book-footer')) { return }
    const footer = document.createElement('footer')
    footer.className = 'book-footer'
    footer.innerHTML = `<div class="book-qr" hidden></div>This is a free book from Availabooks. All books at Availabooks are free.<br>Learn more at <a href="https://availabooks.org/">Availabooks.com</a>`
    toc.parentElement.appendChild(footer)
    addBookFooterQr(footer.querySelector('.book-qr'))
}

/**
 * Fills the landing page's "read on your phone" QR code. css.css hides it on
 * phones; on any failure the block just stays hidden.
 * @param {HTMLElement} box - The footer's .book-qr element.
 */
function addBookFooterQr(box) {
    // On the landing page phoneUrl() is the book's home page.
    loadQrLib()
        .then((qrcode) => {
            box.innerHTML = `<div class="book-qr-code">${qrSvg(qrcode, phoneUrl())}</div><div>Read this book on your phone</div>`
            box.hidden = false
        })
        .catch(console.error)
}
addBookFooter()

// Assignment pages define window.loadBook in assessment-host.js, which is a
 // module and therefore runs *after* classic defer scripts. Prefer the window
 // binding and skip when the host has not installed it yet (it will call
 // loadBook itself).
 if (typeof window.loadBook === "function") {
   window.loadBook()
 }

