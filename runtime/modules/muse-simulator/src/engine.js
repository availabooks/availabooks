/* =====================================================================
   Muse phone simulator for the Hire Your First Agent book.
   One element:  <muse-simulator setup="ch1-first-five-minutes"></muse-simulator>
   Attributes:   setup, theme ("light" | "dark" | "auto")
   Events:       muse-simulator-complete, muse-simulator-step
   The phone is always free to use. A lesson script (a catalog setup, or beats
   the tutor installs) is what Muse follows when a move matches. The tutor
   drives it through control.js (script, do, tap, type, snapshot).
   No dependencies. Renders in shadow DOM. Mobile width by design.
   ===================================================================== */

import { museLines, normalizeBeat } from "./script.js";
import { SETUP_ALIASES } from "./setups.js";

// The Gmail permission walk is its own lesson and the start of the daily watch.
// Each widget clones these objects when it posts them, so two phones on one
// page do not share a message.
const GMAIL_CONNECTORS = [
  { id: "gmail", icon: "✉️", name: "Gmail", state: "available" },
  { id: "gcal", icon: "📅", name: "Google Calendar", state: "available" },
  { id: "gdrive", icon: "📁", name: "Google Drive", state: "available" }
];

const CONNECT_GMAIL_INTRO = [
  { from: "agent", text: "Automation starts with access, and access starts with a connector. A connector is a service you link on purpose, with permissions you can see and revoke." },
  { from: "agent", card: { type: "action", id: "open-connectors", title: "Connect your apps", body: "Link email, calendar, and more. You decide what Muse can access.", button: "Open Connectors" } }
];

const CONNECT_GMAIL_OPEN = [
  {
    expect: { kind: "button", id: "open-connectors" }, target: "btn-open-connectors", check: 0,
    guide: { screen: "connectors", text: "These are the services you can link. Nothing is connected yet. Tap View on Gmail." },
    say: []
  },
  {
    expect: { kind: "button", id: "connect-gmail" }, target: "connect-gmail", check: 1,
    goto: "chat",
    say: [
      { from: "agent", text: "Before anything connects, you see exactly what it allows. Read this card the way you would read a contract: what can be read, what can be done, and how you undo it." },
      { from: "agent", card: { type: "approval", id: "gmail-perms", title: "Connect Gmail?", rows: [
        { k: "Can read", v: "Your email messages" },
        { k: "Can send", v: "Only with your approval, each time" },
        { k: "Undo", v: "Revoke anytime in Settings, Connectors" }
      ], note: "Approving connects the account. It does not send anything." } }
    ]
  }
];

const MUSE_SIM_SETUPS = {

  "ch1-first-run": {
    title: "Your First Run",
    chapter: "Chapter 1: Getting Started with Muse",
    tagline: "Replay Muse's real onboarding: the greeting, picking a name, and connecting your first app.",
    checklist: [
      "Say hello to your agent",
      "Pick a name for your agent",
      "Connect your first app",
      "See your name in the sidebar"
    ],
    world: { feed: [], ideas: [], goals: [], library: [],
      connectors: [
        { id: "gmail", icon: "✉️", name: "Gmail", state: "available" },
        { id: "gcal", icon: "📅", name: "Google Calendar", state: "available" }
      ] },
    intro: [
      { from: "agent", text: "Hey, I'm your personal agent. Let's take a few things off your plate." },
      { from: "agent", text: "A bit about how I work:\n- With your approval, I can update your calendar, make purchases, and use the apps you connect.\n- I have my own computer with a web browser, so I can keep getting things done even when you're away.\n- The more we work together, the better I'll get at helping you." }
    ],
    steps: [
      {
        chips: [{ label: "Hi! Let's get started", value: "say-hello" }],
        expect: { kind: "chip", value: "say-hello" },
        userText: "Hi! Let's get started",
        check: 0,
        say: [
          { from: "agent", text: "What would you like to call me? You can always decide or change this later." }
        ]
      },
      {
        chips: [
          { label: "Wally", value: "name-wally" },
          { label: "Marley", value: "name-marley" },
          { label: "Something else...", value: "name-custom" }
        ],
        expect: { kind: "chip", values: ["name-wally", "name-marley", "name-custom"] },
        check: 1,
        apply: { setName: { "name-wally": "Wally", "name-marley": "Marley", "name-custom": "Sam" } },
        say: [
          { from: "agent", text: "It is official. That name is mine now, up top and in the sidebar, and you can change it any time in Settings." },
          { from: "agent", text: "Here are a few things we can get started on today:\n- Manage your inbox and draft replies for you to send\n- Add or reschedule events in your calendar\n- Find Facebook Marketplace deals on something you want" },
          { from: "agent", card: { type: "action", id: "start-gmail", title: "Connect your apps", body: "Gmail: manage your inbox and draft replies. Google Calendar: add and manage calendar events. Want to start with Gmail? Connect it below, or hand me something else on your list.", button: "Connect Gmail" } }
        ]
      },
      {
        expect: { kind: "button", id: "start-gmail" }, target: "btn-start-gmail", check: 2,
        apply: { connect: "gmail" },
        log: "Connected Gmail during the first run",
        say: [
          { from: "agent", text: "Gmail is connected. Notice how short that was: a hello, a name, and one connection. No questionnaire, no profile form." },
          { from: "agent", text: "One last first run moment: open the sidebar with the button at the top left. That is where your main chat and your side chats live." }
        ]
      },
      {
        expect: { kind: "drawer" }, target: "menu", check: 3,
        say: [
          { from: "agent", text: "There it is: your main chat and your side chats. First run complete: a hello, a name, and one connection. That is the whole onboarding. Your first real setup is next." },
          { from: "agent", card: { type: "sent", title: "First run complete", body: "Named your agent · Gmail connected · Sidebar visited", label: "Onboarding" } }
        ]
      }
    ]
  },

  "ch2-website-job": {
    title: "A Job on a Website",
    chapter: "Chapter 2: Automate the Boring Stuff",
    tagline: "Send Muse onto a website to book theater seats, and approve before anything is final.",
    checklist: [
      "Ask Muse to run the website job",
      "Pick your seats on the site",
      "Approve the booking",
      "See the confirmation in Activity"
    ],
    world: { feed: [], ideas: [], goals: [], library: [], connectors: [] },
    intro: [
      { from: "agent", text: "Plenty of real work lives on websites: booking, ordering, comparing, renewing. I can work on a site in my own browser while you watch and steer." },
      { from: "agent", text: "Your job for me: two seats for Friday's community theater show. I will find them, show you, and stop before paying. Booking only happens on your approval." }
    ],
    steps: [
      {
        chips: [{ label: "Book 2 seats for Friday's show", value: "book-seats" }],
        expect: { kind: "chip", value: "book-seats" },
        userText: "Book 2 seats for Friday's show",
        check: 0,
        log: "Website job started: theater tickets, Friday 7 PM",
        say: [
          { from: "agent", text: "On it. Opening the theater's site in my browser now. The card below is a live view of what I see on the page." },
          { from: "agent", card: { type: "browser", id: "browser1", title: "Community Theater: Book Tickets", url: "tickets.communitytheater.example", body: "Friday, 7:00 PM, Almost, Maine. Pick your seats:", seats: [
            { label: "A1", taken: true }, { label: "A2", taken: true }, { label: "B3" }, { label: "B4" }, { label: "C5", taken: true }, { label: "C6", taken: true }
          ] } }
        ]
      },
      {
        expect: { kind: "button", id: "seat-pick" }, target: "card-browser1", check: 1,
        say: [
          { from: "agent", text: "B row, right in the middle, two seats together at $18 each. Nothing is booked yet: picking seats is free. Paying is the part that needs you." },
          { from: "agent", card: { type: "approval", id: "booking", title: "Book these seats?", rows: [
            { k: "Show", v: "Almost, Maine" },
            { k: "When", v: "Friday, 7:00 PM" },
            { k: "Seats", v: "B3 and B4" },
            { k: "Total", v: "$36.00" }
          ], note: "The agent fills the cart. Only your Allow pays." } }
        ]
      },
      {
        expect: { kind: "decision", card: "booking", want: "allow" }, check: 2,
        log: "Booked 2 seats (B3, B4), confirmation THT-2481",
        apply: { addLibrary: { icon: "🎟️", title: "Theater receipt, Friday 7 PM", meta: "2 seats, B3 and B4 · $36 · THT-2481" } },
        onWrong: [
          { from: "agent", text: "Smart pause. Denying costs nothing and the seats go back. For this lesson, tap Allow so you can see the full loop: booking, receipt, and log." }
        ],
        say: [
          { from: "agent", text: "Booked. Confirmation THT-2481. The receipt is in your Library, and the whole job is written up in Activity, so you can audit what I did on that site later." },
          { from: "agent", card: { type: "sent", title: "Seats booked", body: "Friday 7 PM · Seats B3 and B4 · Confirmation THT-2481", label: "Ticket" } }
        ]
      },
      {
        expect: { kind: "button", id: "open-activity" }, target: "avatar", check: 3,
        say: [
          { from: "agent", text: "That log is the point of website jobs: I can act out there, but every step is written down where you can check it. Chapter 2 is complete." }
        ]
      }
    ]
  },

  "ch3-scope-build": {
    title: "Scope It and Build It",
    chapter: "Chapter 3: Build and Ship Your App",
    tagline: "Pitch an app, answer three scoping questions, approve the plan, and open what Muse built.",
    checklist: [
      "Pitch your app idea",
      "Answer the scoping questions",
      "Approve the build plan",
      "Open the finished app"
    ],
    world: { feed: [], ideas: [], goals: [], library: [], connectors: [] },
    intro: [
      { from: "agent", text: "Time to build something real. Apps do not start with code. They start with a scope small enough to finish." },
      { from: "agent", text: "You will pitch me an idea, answer three questions, and approve a plan. Pick the smallest answer that still works each time. Big scope is how first apps die." }
    ],
    steps: [
      {
        chips: [{ label: "Build Pantry Planner", value: "pitch-app" }],
        expect: { kind: "chip", value: "pitch-app" },
        userText: "Build Pantry Planner, an app that turns what is in my pantry into dinner ideas",
        check: 0,
        say: [
          { from: "agent", text: "Pantry Planner. Good bones: one clear job. Question one of three: who is it for?" }
        ]
      },
      {
        chips: [
          { label: "My family", value: "scope-family" },
          { label: "Anyone who cooks", value: "scope-anyone" },
          { label: "Every home chef in the country", value: "scope-everyone" }
        ],
        expect: { kind: "chip", value: "scope-family" },
        userText: "My family",
        check: 1,
        nudge: "Vague audiences make vague apps. Pick a specific one: My family.",
        say: [
          { from: "agent", text: "One household, known tastes, no accounts or sign ups to build. Question two: what is the one thing it must do really well?" }
        ]
      },
      {
        chips: [
          { label: "Suggest dinners from my pantry", value: "scope-dinners" },
          { label: "Dinners, expiry tracking, and shopping lists", value: "scope-everything" }
        ],
        expect: { kind: "chip", value: "scope-dinners" },
        userText: "Suggest dinners from what is in my pantry",
        check: 1,
        nudge: "One job, done well. The everything version is three apps in a trench coat.",
        say: [
          { from: "agent", text: "One job: dinner ideas from a pantry list. Question three: how do people open it?" }
        ]
      },
      {
        chips: [
          { label: "A link I can share", value: "scope-link" },
          { label: "An app store release", value: "scope-store" }
        ],
        expect: { kind: "chip", value: "scope-link" },
        userText: "A link I can share",
        check: 1,
        nudge: "A link ships today. App stores ship eventually.",
        say: [
          { from: "agent", text: "Scope locked: Pantry Planner, for your family, suggests dinners from pantry items, opened by a shareable link. Here is the whole plan. It fits on one card, which is exactly the point." },
          { from: "agent", card: { type: "action", id: "plan", title: "Build plan: Pantry Planner", body: "1) One screen: pantry list in, dinner ideas out. 2) Five starter recipes your family actually eats. 3) The share link, ready when the build is.", button: "Approve the plan" } }
        ]
      },
      {
        expect: { kind: "button", id: "plan" }, target: "btn-plan", check: 2,
        log: "Build approved: Pantry Planner v1",
        say: [
          { from: "agent", text: "Building now. A real build takes me a few minutes of work. In the simulator, a few seconds." },
          { from: "agent", text: "Done. Version 1 is ready to open." },
          { from: "agent", card: { type: "action", id: "open-app", title: "Pantry Planner", body: "Your app, built to the scope you approved. One screen, five recipes, link ready.", button: "Open Pantry Planner" } }
        ]
      },
      {
        expect: { kind: "button", id: "open-app" }, target: "btn-open-app", check: 3,
        log: "Opened Pantry Planner v1",
        say: [
          { from: "agent", text: "That is the whole loop: pitch, scope, plan, approve, build, open. It looks simple because the scope was small. Next setup, you share it and ship a version 2." },
          { from: "agent", card: { type: "sent", title: "App built", body: "Pantry Planner v1 · scope locked · plan approved · opened", label: "Chapter 3" } }
        ]
      }
    ]
  },

  "ch3-share-ship": {
    title: "Share It and Ship Again",
    chapter: "Chapter 3: Build and Ship Your App",
    tagline: "Share your app by link, hear real feedback, and ship version 2 to the same address.",
    checklist: [
      "Get the share link",
      "Share it with a real person",
      "Pick the change from real feedback",
      "Ship version 2"
    ],
    world: { feed: [], ideas: [], goals: [], connectors: [],
      library: [{ icon: "📱", title: "Pantry Planner", meta: "Version 1 · built in the last setup" }] },
    intro: [
      { from: "agent", text: "Pantry Planner v1 exists, which puts it ahead of most app ideas. But an app nobody can open is a diary. Today: share it, hear back, ship again." },
      { from: "agent", card: { type: "action", id: "get-link", title: "Pantry Planner", body: "Version 1 is built and ready to share.", button: "Get the share link" } }
    ],
    steps: [
      {
        expect: { kind: "button", id: "get-link" }, target: "btn-get-link", check: 0,
        say: [
          { from: "agent", text: "Your link: availabooks.org/apps/pantry-planner (a demo link). Anyone who opens it gets the app in their browser. No install, no account, no app store." },
          { from: "agent", card: { type: "sent", title: "Share link created", body: "availabooks.org/apps/pantry-planner", label: "Share link" } }
        ]
      },
      {
        chips: [{ label: "Text it to my sister", value: "share-sister" }],
        expect: { kind: "chip", value: "share-sister" },
        userText: "Texting the link to my sister",
        check: 1,
        log: "Shared the Pantry Planner link with a real user",
        say: [
          { from: "agent", text: "Sent. She cooked from it last night, and her reply just came in:" },
          { from: "agent", text: "“Love it. Wish it made the shopping list for me, so I am not standing in the store guessing.”" },
          { from: "agent", text: "That sentence is the most valuable thing in software: a real user, asking for the next thing by name." }
        ]
      },
      {
        chips: [
          { label: "Add the shopping list", value: "ship-v2" },
          { label: "Rebuild the whole app", value: "ship-rebuild" }
        ],
        expect: { kind: "chip", value: "ship-v2" },
        userText: "Add the shopping list button she asked for",
        check: 2,
        log: "Shipped Pantry Planner v2 (shopping list button)",
        nudge: "A small change, shipped fast, beats a big rebuild nobody asked for.",
        say: [
          { from: "agent", text: "Building v2: a Make my list button under every recipe, which turns the ingredients you do not have into a shopping list." },
          { from: "agent", text: "Shipped. Version 2 is live at the same link. Your sister already has it, because when the link never changes, every improvement just arrives." },
          { from: "agent", card: { type: "sent", title: "Version 2 shipped", body: "New: Make my list button · Same share link", label: "v2" } }
        ]
      },
      {
        expect: { kind: "button", id: "open-activity" }, target: "avatar", check: 3,
        say: [
          { from: "agent", text: "Pitch, scope, build, share, listen, ship again. That loop is the whole chapter, and it never really ends. It just gets faster." }
        ]
      }
    ]
  },

  "ch4-business-day": {
    title: "Run the Business Day",
    chapter: "Chapter 4: Running the Business of Life",
    tagline: "Run one full day of a small bakery with Muse: morning briefing, approvals, numbers, and one improvement.",
    checklist: [
      "Review the morning follow up",
      "Approve and send it",
      "Check yesterday's numbers",
      "Accept one growth idea"
    ],
    world: { feed: [], library: [], connectors: [],
      ideas: [{ id: "idea-muffins", icon: "🧁", title: "Muffin happy hour", body: "Muffins are your top waste item. Idea: a 4 PM happy hour, half price muffin boxes, with a post I draft for your Feed. Expected save: about $60 a week." }],
      goals: [{ title: "Run the bakery with Muse", sub: "Chapter 4: one full business day", done: false }] },
    intro: [
      { from: "agent", text: "Welcome to your bakery. Overnight I checked the inbox and the register. Three customer emails, one wholesale order due Friday, and yesterday's sales of $486. Most of it I handled or filed." },
      { from: "agent", text: "One thing needs your eyes: a follow up to your wholesale customer. In your business, I draft and label everything, and nothing goes out without your approval." },
      { from: "agent", card: { type: "email", id: "draft1", to: "City Grocer (wholesale)", subject: "Your Friday order", body: "Hi Ana,\n\nConfirming Friday's wholesale order: 40 sourdough loaves, delivered by 7 AM. Same price as last week. If you need the count changed, reply by Thursday noon and we will adjust.\n\nThanks for keeping us on your shelves.", bodyShort: "Hi Ana, confirming Friday: 40 sourdough loaves by 7 AM, same price. Need a different count? Reply by Thursday noon.", signoff: "Sam's Agent", button: "review-draft", buttonLabel: "Review the draft" } }
    ],
    steps: [
      {
        expect: { kind: "button", id: "review-draft" }, target: "btn-review-draft", check: 0,
        say: []
      },
      {
        expect: { kind: "button", id: "approve-send" }, check: 1,
        log: "Sent follow up to City Grocer (labeled SamsAgent)",
        say: [
          { from: "agent", card: { type: "sent", title: "Follow up sent", body: "To City Grocer · Confirming Friday's order of 40 loaves", label: "SamsAgent" } },
          { from: "agent", text: "Sent and labeled, so Ana can see it came from your agent. Now the numbers from yesterday." },
          { from: "agent", card: { type: "action", id: "open-numbers", title: "Yesterday at the bakery", body: "Sales, best sellers, and the waste report, on one page.", button: "See the numbers" } }
        ]
      },
      {
        expect: { kind: "button", id: "open-numbers" }, target: "btn-open-numbers", check: 2,
        apply: { addLibrary: { icon: "📊", title: "Bakery numbers, yesterday", meta: "Sales $486 · Sourdough sold out by noon" } },
        goto: "ideas",
        say: [
          { from: "agent", text: "The full page is in your Library. The short version: $486 in sales, sourdough sold out by noon (bake more), and muffins are quietly eating your profit in the waste bin." },
          { from: "agent", text: "Which is why there is one idea waiting for you on the Ideas tab." }
        ]
      },
      {
        expect: { kind: "idea", id: "idea-muffins", want: "accept" }, check: 3,
        say: [
          { from: "agent", text: "Done. I will draft the happy hour post for tomorrow's Feed, and you will approve it before it goes anywhere. That is a business day with an agent: briefed in the morning, approvals in minutes, numbers you actually read, and one improvement queued before lunch." }
        ]
      }
    ]
  },

/* ---------------- Chapter 1 ---------------- */

"ch1-first-five-minutes": {
  title: "First Five Minutes",
  chapter: "Chapter 1: Getting Started with Muse",
  tagline: "Send your first message and learn the map of the app.",
  checklist: [
    "Send your first message",
    "Visit the Feed",
    "Visit Ideas",
    "Visit Goals",
    "Visit the Library",
    "Return to Chat"
  ],
  world: {
    feed: [
      { kicker: "Getting started", title: "Welcome to your Feed", body: "This is where your agent posts short updates it writes for you: briefings, reminders, and things it noticed while working in the background." },
      { kicker: "Getting started", title: "You are in control here", body: "Your agent asks before it sends, spends, or shares. Anything it does shows up in your Activity, and you can revoke any connection at any time." }
    ],
    ideas: [
      { id: "i1", icon: "✉️", title: "I can draft your Friday update email", body: "You send one most Fridays. I can draft it from your calendar and notes, ready for your approval." },
      { id: "i2", icon: "🎁", title: "I can plan your sister's birthday", body: "Her birthday is in three weeks. I can find a gift inside your budget and draft the card." }
    ],
    goals: [],
    library: []
  },
  intro: [
    { from: "agent", text: "Hi, I am Muse, your personal agent. This is the main chat, where you will spend most of your time. Everything starts with a message, just like texting a friend." },
    { from: "agent", text: "Say hello whenever you like. I answer right here." }
  ],
  steps: [
    {
      chips: [{ label: "👋 Say hello", value: "hello" }],
      expect: { kind: "chip", value: "hello" },
      userText: "Hello!",
      check: 0,
      say: [
        { from: "agent", text: "Hello, Sam. When you talk to me here, I can just answer, or I can go do real work: read your email, check your calendar, shop, build things, and report back." },
        { from: "agent", text: "Before we do any of that, learn the map. There are five tabs at the bottom. Tap Feed next." }
      ]
    },
    {
      expect: { kind: "tab", id: "feed" }, target: "tab-feed", check: 1,
      guide: { screen: "feed", text: "This is the Feed: short posts your agent writes for you on a schedule. Now tap the Ideas tab." },
      say: [{ from: "agent", text: "That is the Feed. Next, tap Ideas." }]
    },
    {
      expect: { kind: "tab", id: "ideas" }, target: "tab-ideas", check: 2,
      guide: { screen: "ideas", text: "Ideas are things your agent offers to take on for you. You will work these cards in a later setup. Now tap the Goals tab." },
      say: [{ from: "agent", text: "Ideas live there. Next, tap Goals." }]
    },
    {
      expect: { kind: "tab", id: "goals" }, target: "tab-goals", check: 3,
      guide: { screen: "goals", text: "Goals are what you are working toward. Your agent tracks them and makes progress between chats. Now tap the Library tab." },
      say: [{ from: "agent", text: "Goals are next door to your work. Now tap Library." }]
    },
    {
      expect: { kind: "tab", id: "library" }, target: "tab-library", check: 4,
      guide: { screen: "library", text: "The Library collects everything your agent makes for you: documents, pages, and files. It is empty now. It will not stay that way. Head back to Chat to finish." },
      say: [{ from: "agent", text: "Last stop on the tour: tap Chat to come back here." }]
    },
    {
      expect: { kind: "tab", id: "chat" }, target: "tab-chat", check: 5,
      say: []
    }
  ],
  outro: [
    { from: "agent", text: "That is the whole map: Chat to talk and work, Feed for your agent's posts, Ideas for offers, Goals for what you are working toward, and the Library for everything made." },
    { from: "agent", text: "In the real app this is exactly where things live. Next setup: set the goal you will use for this whole course." }
  ]
},

"ch1-data-controls": {
  title: "Data controls",
  chapter: "Chapter 1: Getting Started with Muse",
  tagline: "Turn off the switch that shares your chats for model improvement.",
  checklist: [
    "Open the menu",
    "Open Settings",
    "Open Data controls",
    "Turn off Help improve our AI models"
  ],
  world: {
    feed: [],
    ideas: [],
    goals: [],
    library: []
  },
  intro: [
    { from: "agent", text: "Before you tell me anything personal, check Data controls. One switch decides whether your chats are used to improve AI at Meta." }
  ],
  steps: [
    {
      expect: { kind: "menu" }, target: "menu-tab", check: 0,
      say: []
    },
    {
      expect: { kind: "nav", id: "settings" }, target: "settings", check: 1,
      say: []
    },
    {
      expect: { kind: "setrow", id: "data" }, target: "data", check: 2,
      say: []
    },
    {
      expect: { kind: "toggle", id: "improve-models", want: "off" }, target: "improve-models", check: 3,
      log: "Turned off Help improve our AI models",
      say: [
        { from: "agent", text: "Off. Your interactions on this phone will not be used to develop and improve AI at Meta. You can turn the same switch back on later. Leave Reset alone. In the real app it deletes your Muse data." }
      ]
    }
  ],
  outro: [
    { from: "agent", text: "That is the setting to check on your own phone: Data controls, then Help improve our AI models, off." }
  ]
},

"ch1-set-your-goal": {
  title: "Set Your Goal",
  chapter: "Chapter 1: Getting Started with Muse",
  tagline: "Create the course goal and watch your agent start tracking it.",
  checklist: [
    "Open the Goals tab",
    "Tap Create a goal",
    "Choose your course goal",
    "See your goal being tracked"
  ],
  world: {
    feed: [],
    ideas: [],
    goals: [
      { title: "Dinner reservations", sub: "Tracking: Sushi restaurants downtown", done: false }
    ],
    library: []
  },
  intro: [
    { from: "agent", text: "Goals turn a vague intention into something I can track and work on between our chats. In this course you will run one real goal from start to finish." },
    { from: "agent", text: "Tap the Goals tab at the bottom." }
  ],
  steps: [
    {
      expect: { kind: "tab", id: "goals" }, target: "tab-goals", check: 0,
      guide: { screen: "goals", text: "This list holds what you are working toward. Tap Create a goal." },
      say: []
    },
    {
      expect: { kind: "button", id: "create-goal" }, target: "create-goal", check: 1,
      goto: "chat",
      say: [{ from: "agent", text: "What is the goal? For this course, pick the course goal below so your progress lines up with the lessons." }]
    },
    {
      chips: [
        { label: "Finish the Build With Muse course", value: "goal-course" },
        { label: "Save for a trip", value: "goal-trip" },
        { label: "Train for a 5K", value: "goal-5k" }
      ],
      expect: { kind: "chip", value: "goal-course" },
      userText: "Finish the Build With Muse course",
      check: 2,
      nudge: "For this lesson, choose the course goal so the tracking matches the class.",
      apply: { addGoal: { title: "Finish the Build With Muse course", sub: "Tracking: Chapter 1 of 4 done when this setup is complete", done: false } },
      say: [
        { from: "agent", text: "Done. Your goal is created, and I am tracking it: four chapters, three live lessons, one shipped app. I will keep the progress current as you finish each piece." },
        { from: "agent", text: "Tap the Goals tab to see it in the list." }
      ]
    },
    {
      expect: { kind: "tab", id: "goals" }, target: "tab-goals", check: 3,
      guide: { screen: "goals", text: "There it is, with its tracking line under it. In the real app, this list is where you check progress and where your agent reports what it did." },
      say: []
    }
  ],
  outro: [
    { from: "agent", text: "Your course goal exists and is being tracked. Every later chapter adds to it." },
    { from: "agent", text: "Notice what just happened: you stated an outcome once, and now it persists between chats. That is the difference between an agent and a search box." }
  ]
},

"ch1-ideas-and-feed": {
  title: "Ideas and the Feed",
  chapter: "Chapter 1: Getting Started with Muse",
  tagline: "Accept an idea, dismiss one, and see where the work lands.",
  checklist: [
    "Open the Ideas tab",
    "Accept the email idea",
    "Dismiss the birthday idea",
    "Check the Feed",
    "Find the result in the Library"
  ],
  world: {
    feed: [
      { kicker: "Your morning post", title: "One thing needs you today", body: "A form in your email is due this afternoon. In the real app, posts like this are written from what your agent is actually tracking for you." }
    ],
    ideas: [
      { id: "i1", icon: "✉️", title: "I can draft your Friday update email", body: "You send one most Fridays. I can draft it from your calendar and notes, ready for your approval." },
      { id: "i2", icon: "🎁", title: "I can plan your sister's birthday", body: "Her birthday is in three weeks. I can find a gift inside your budget and draft the card." }
    ],
    goals: [],
    library: []
  },
  intro: [
    { from: "agent", text: "Ideas are offers: things I noticed that I could take off your plate. Accepting one starts real work. Dismissing one costs nothing and teaches me what you do not want." },
    { from: "agent", text: "Tap the Ideas tab." }
  ],
  steps: [
    {
      expect: { kind: "tab", id: "ideas" }, target: "tab-ideas", check: 0,
      guide: { screen: "ideas", text: "Two offers are waiting. Accept the Friday email idea using its Accept button." },
      say: []
    },
    {
      expect: { kind: "idea", id: "i1", want: "accept" }, target: "idea-i1-accept", check: 1,
      apply: { addLibrary: { icon: "📄", title: "Friday update email (draft)", meta: "Document, from the accepted idea" } },
      say: [{ from: "agent", text: "Accepted. I drafted the Friday update from your calendar and notes. Nothing was sent: drafts wait for your approval, always. The draft is in your Library whenever you want it." }],
      guide: { screen: "ideas", text: "One accepted. Now dismiss the birthday idea. It is fine to say no." }
    },
    {
      expect: { kind: "idea", id: "i2", want: "dismiss" }, target: "idea-i2-dismiss", check: 2,
      say: [{ from: "agent", text: "Dismissed, and noted. I will not keep offering that one." }],
      guide: { screen: "ideas", text: "Both cards handled. Now tap the Feed tab." }
    },
    {
      expect: { kind: "tab", id: "feed" }, target: "tab-feed", check: 3,
      guide: { screen: "feed", text: "Your Feed carries posts like this every day, written from your goals and what your agent is tracking. Now tap Library to find the draft you just created." },
      say: [{ from: "agent", text: "After the Feed, tap Library." }]
    },
    {
      expect: { kind: "tab", id: "library" }, target: "tab-library", check: 4,
      guide: { screen: "library", text: "There is the draft, saved as a document. Everything your agent makes lands here: documents, pages, plans, and files." },
      say: []
    }
  ],
  outro: [
    { from: "agent", text: "You just ran the full loop: an offer appeared, you accepted it, real work happened, and the result is saved in your Library. No sending happened without you." },
    { from: "agent", text: "That loop, offer, approve, work, deliverable, is the heartbeat of working with an agent." }
  ]
},


/* ---------------- Chapter 2 ---------------- */

"ch2-daily-watch": {
  title: "Connect Email and Set the Daily Watch",
  chapter: "Chapter 2: Automate the Boring Stuff",
  tagline: "Connect Gmail, set one narrow daily watch, and read its first report.",
  checklist: [
    "Open Connectors",
    "Start the Gmail connection",
    "Approve the permissions",
    "Set the daily watch",
    "Review the morning result"
  ],
  world: { feed: [], ideas: [], goals: [], library: [], connectors: GMAIL_CONNECTORS },
  intro: CONNECT_GMAIL_INTRO,
  steps: [
    ...CONNECT_GMAIL_OPEN,
    {
      expect: { kind: "decision", card: "gmail-perms", want: "allow" }, check: 2,
      apply: { connect: "gmail" },
      say: [
        { from: "agent", text: "Gmail is connected. Now the useful part: give me one narrow thing to watch for every day. Narrow is what keeps a watch worth reading." },
        { from: "agent", text: "What should I watch for each morning?" }
      ]
    },
    {
      chips: [
        { label: "Replies from my team", value: "watch-team" },
        { label: "Invoices and receipts", value: "watch-invoices" },
        { label: "Anything with a deadline", value: "watch-deadlines" }
      ],
      expect: { kind: "chip", value: "watch-team" },
      userText: "Watch for replies from my team",
      check: 3,
      nudge: "For this lesson, pick the team replies watch so the morning result lines up.",
      say: [
        { from: "agent", text: "Set. Every morning I will check for replies from your team and report only when something real shows up. Quiet days stay quiet." },
        { from: "agent", card: { type: "upcoming", title: "Scheduled: Daily email watch", body: "Runs every morning. Watches for replies from your team. Listed under Upcoming, where you can pause or remove it anytime." } },
        { from: "agent", text: "In the real app, you would now wait for tomorrow. Here is what the first morning looks like." }
      ]
    },
    {
      chips: [{ label: "⏭ Next morning", value: "next-morning" }],
      expect: { kind: "chip", value: "next-morning" },
      userText: "Next morning",
      check: 4,
      say: [
        { from: "agent", card: { type: "watchresult", title: "Daily watch: 1 reply needs you", body: "Dana from your team replied at 8:12 AM: the signed form is attached and she is waiting on your go-ahead to file it." } },
        { from: "agent", text: "One item, worth your attention, nothing else. That is a watch doing its job." }
      ]
    }
  ],
  outro: [
    { from: "agent", text: "You connected a service on purpose, approved exactly what it allows, and set a narrow daily watch that reports only when it matters." },
    { from: "agent", text: "In your real Muse, this same setup is how you stop carrying your inbox in your head." }
  ]
},

"ch2-connect-email": {
  title: "Connect Email",
  chapter: "Chapter 2: Automate the Boring Stuff",
  tagline: "Open Connectors, read what a Gmail connection allows, and approve it.",
  checklist: [
    "Open Connectors",
    "Start the Gmail connection",
    "Approve the permissions"
  ],
  world: { feed: [], ideas: [], goals: [], library: [], connectors: GMAIL_CONNECTORS },
  intro: CONNECT_GMAIL_INTRO,
  steps: [
    ...CONNECT_GMAIL_OPEN,
    {
      expect: { kind: "decision", card: "gmail-perms", want: "allow" }, check: 2,
      apply: { connect: "gmail" },
      say: [
        { from: "agent", text: "Gmail is connected. You saw the contract first: what it can read, that sending still waits for you, and that you can revoke it in Settings." }
      ]
    }
  ],
  outro: [
    { from: "agent", text: "That is the permission check. Reading mail is not the same as sending mail, and this card said so before you allowed it." },
    { from: "agent", text: "Nothing here is your real inbox. In your own Muse the screen is the same, and the choice is still yours." }
  ]
},

"ch2-draft-approve-send": {
  title: "Draft, Approve, Send",
  chapter: "Chapter 2: Automate the Boring Stuff",
  tagline: "Review and revise an agent draft before it goes out under your agent sign off.",
  checklist: [
    "Open the draft",
    "Revise the draft",
    "Approve the send",
    "Check the Activity log"
  ],
  world: { feed: [], ideas: [], goals: [], library: [] },
  intro: [
    { from: "agent", text: "A customer, Mrs. Lopez, emailed asking when her order will be ready. I drafted a reply. It does not go anywhere until you read it, change it if you want, and approve it." },
    { from: "agent", card: { type: "email", id: "draft1",
      to: "Mrs. Lopez", subject: "Your order is ready Thursday",
      body: "Hello Mrs. Lopez, thank you so much for your patience. I wanted to let you know that your order will be ready for pickup this Thursday afternoon at our Price location, and we will hold it for you until Saturday if Thursday does not work. Thank you for shopping with us.",
      bodyShort: "Hello Mrs. Lopez, your order will be ready for pickup this Thursday afternoon at our Price location. We can hold it until Saturday if that helps. Thank you for shopping with us.",
      signoff: "Sam's Agent", button: "review-draft", buttonLabel: "Review draft" } }
  ],
  steps: [
    {
      expect: { kind: "button", id: "review-draft" }, target: "btn-review-draft", check: 0,
      say: [{ from: "agent", text: "The draft is open above. Read it like a customer would. Two buttons matter: make it shorter, or approve and send." }]
    },
    {
      expect: { kind: "button", id: "shorten-draft" }, target: "btn-shorten-draft", check: 1,
      say: [{ from: "agent", text: "Shorter version saved. Same facts, half the words. When a draft is wrong, this loop, read, revise, approve, is the whole skill." }]
    },
    {
      expect: { kind: "button", id: "approve-send" }, target: "btn-approve-send", check: 2,
      log: "Sent email to Mrs. Lopez (labeled SamsAgent)",
      say: [
        { from: "agent", card: { type: "sent", title: "Sent to Mrs. Lopez", label: "SamsAgent", body: "Signed: Sam's Agent. Filed under your SamsAgent label, so every agent send is in one place to audit." } },
        { from: "agent", text: "Sent, signed as your agent, and labeled. Last step: tap the avatar at the top to open Activity and see the send in the log." }
      ]
    },
    {
      expect: { kind: "button", id: "open-activity" }, target: "avatar", check: 3,
      say: []
    }
  ],
  outro: [
    { from: "agent", text: "The Activity log is your audit trail: everything your agent did, in order, including this send." },
    { from: "agent", text: "Draft, review, revise, approve, audit. Run every agent send through that loop and trust stops being a leap of faith." }
  ]
},

"ch2-shopping-approval": {
  title: "Shopping with Approval",
  chapter: "Chapter 2: Automate the Boring Stuff",
  tagline: "Catch the checkout that does not match, then allow the one that does.",
  checklist: [
    "Catch the wrong card and deny it",
    "Tell Muse what was wrong",
    "Allow the card that matches"
  ],
  world: { feed: [], ideas: [], goals: [], library: [] },
  intro: [
    { from: "agent", text: "You asked me to find an everyday backpack: navy, medium, under $60. I found one and I am ready to buy it. Before I do, you get a card. Your job is to actually read it: item, options, price, and the card being charged." },
    { from: "agent", card: { type: "approval", id: "buy-a", title: "Checkout: Muse wants to place an order", rows: [
      { k: "Item", v: "Everyday Backpack, Navy, Large" },
      { k: "Price", v: "$89.00" },
      { k: "Paying with", v: "Visa •••• 1234" }
    ], note: "You asked for: Navy, Medium, under $60." } }
  ],
  steps: [
    {
      expect: { kind: "decision", card: "buy-a", want: "deny" }, check: 0,
      onWrong: [
        { from: "agent", text: "Look again before that goes through: the size is Large, not the Medium you asked for, and $89.00 is over your $60 limit. Deny this one." }
      ],
      say: [
        { from: "agent", text: "Denied, and nothing was charged. Denying is a good answer. Tell me what was wrong so I can fix it." }
      ]
    },
    {
      chips: [{ label: "Wrong size and price", value: "wrong-size-price" }],
      expect: { kind: "chip", value: "wrong-size-price" },
      userText: "That was Large and $89. I asked for Medium under $60.",
      check: 1,
      say: [
        { from: "agent", text: "You are right, and that was my mistake. I put a Large at $89 in front of you when you asked for Medium under $60. I will look again and only bring you a card that matches both." },
        { from: "agent", text: "Found another one. Read this card just as carefully." },
        { from: "agent", card: { type: "approval", id: "buy-b", title: "Checkout: Muse wants to place an order", rows: [
          { k: "Item", v: "Everyday Backpack, Navy, Medium" },
          { k: "Price", v: "$48.00" },
          { k: "Paying with", v: "Visa •••• 1234" }
        ], note: "You asked for: Navy, Medium, under $60. This matches." } }
      ]
    },
    {
      expect: { kind: "decision", card: "buy-b", want: "allow" }, check: 2,
      log: "Placed order: Everyday Backpack, $48.00",
      onWrong: [
        { from: "agent", text: "Being careful is good, and denying never costs anything. Check this one row by row against your brief: Navy, Medium, $48.00, under your $60 limit. Everything matches, so this one is safe to Allow." }
      ],
      say: [
        { from: "agent", text: "Ordered. It arrives Thursday, and the receipt is in your Library." }
      ]
    }
  ],
  outro: [
    { from: "agent", text: "That is the approval skill: read the item, the options, the price, and the payment method against what you actually asked for, every time, and tell your agent what was wrong so it can try again." },
    { from: "agent", text: "Approving is not a formality. It is the job." }
  ]
},

"ch2-browser-shopping": {
  title: "Muse Shops in a Browser",
  chapter: "Chapter 2: Automate the Boring Stuff",
  tagline: "Watch Muse search a store in its own browser, then approve the purchase.",
  checklist: [
    "Send Muse shopping",
    "Read the checkout card and allow it",
    "See the purchase in Activity"
  ],
  world: { feed: [], ideas: [], goals: [], library: [], connectors: [] },
  intro: [
    { from: "agent", text: "I have my own computer with a web browser, so I can shop a real store for you. You will watch me work right here in the chat. I stop and ask before anything is paid for." }
  ],
  steps: [
    {
      chips: [{ label: "Find a navy backpack under $60", value: "shop-backpack" }],
      expect: { kind: "chip", value: "shop-backpack" },
      userText: "Find a navy backpack, medium, under $60 and buy it",
      check: 0,
      log: "Shopping job started: backpack, Shopwell",
      say: [
        { from: "agent", text: "On it. Opening the store in my browser. Here is what I see." },
        { from: "agent", card: { type: "browser", id: "shop1", title: "Muse's browser", frame: 0, frames: [
          { url: "shopwell.example", caption: "Opening the store", page: { site: "Shopwell", heading: "Everything for less", search: "" } },
          { url: "shopwell.example/search?q=navy+backpack", caption: "Searching for navy backpack", ms: 1400, page: { site: "Shopwell", search: "navy backpack", heading: "3 results", tiles: [
            { icon: "\uD83C\uDF92", name: "Trail Pack, Navy, Large", price: "$89.00", tag: "Over budget", dim: true },
            { icon: "\uD83C\uDF92", name: "Everyday Backpack, Navy, Medium", price: "$48.00", tag: "Matches" },
            { icon: "\uD83C\uDF92", name: "Mini Pack, Navy, Small", price: "$32.00", tag: "Too small", dim: true }
          ] } },
          { url: "shopwell.example/p/everyday-backpack", caption: "Opening the Everyday Backpack", ms: 1400, page: { site: "Shopwell", heading: "Everyday Backpack", rows: [
            { k: "Color", v: "Navy" }, { k: "Size", v: "Medium" }, { k: "Price", v: "$48.00" }
          ], button: "Add to cart" } },
          { url: "shopwell.example/cart", caption: "Added to cart. Stopped here to ask you before paying", ms: 1400, page: { site: "Shopwell", heading: "Your cart", rows: [
            { k: "Everyday Backpack, Navy, Medium", v: "$48.00" }, { k: "Total", v: "$48.00" }
          ], note: "Not ordered yet. Waiting for your approval." } }
        ] } },
        { from: "agent", text: "The cart is ready and I have not paid. Check the card against what you asked for." },
        { from: "agent", card: { type: "approval", id: "shop-buy", title: "Checkout: Muse wants to place an order", rows: [
          { k: "Store", v: "Shopwell" },
          { k: "Item", v: "Everyday Backpack, Navy, Medium" },
          { k: "Price", v: "$48.00" },
          { k: "Paying with", v: "Visa \u2022\u2022\u2022\u2022 1234" }
        ], note: "You asked for: Navy, Medium, under $60. This matches." } }
      ]
    },
    {
      expect: { kind: "decision", card: "shop-buy", want: "allow" }, check: 1,
      log: "Placed order at Shopwell: Everyday Backpack, $48.00",
      apply: { addLibrary: { icon: "\uD83E\uDDFE", title: "Shopwell receipt, backpack", meta: "Everyday Backpack, Navy, Medium \u00B7 $48" } },
      onWrong: [
        { from: "agent", text: "Denying is always fine, and nothing would be charged. Every row here matches your brief, so tap Allow to finish the loop." }
      ],
      say: [
        { from: "agent", text: "Ordered. The receipt is in your Library. Open Activity to see every step I took on the site." }
      ]
    },
    {
      expect: { kind: "button", id: "open-activity" }, target: "avatar", check: 2,
      say: [
        { from: "agent", text: "That log is your audit trail for browser work: where I went, what I picked, and what you approved." }
      ]
    }
  ]
}

};

/**
 * Adds or replaces a custom setup at run time, so a host page can build any practice
 * scenario without editing this file. A spec needs `title` and `steps`; anything
 * else has a default. Steps use the same beats as a tutor `script:` list
 * (`user`, `button`, `allow`, `deny`, ...) or full catalog steps.
 * @param {string} id - Catalog id, for example "my-shop-trip".
 * @param {object} spec
 * @returns {string} the id
 */
export function defineSetup(id, spec) {
  const key = String(id || (spec && spec.id) || "").trim();
  if (!key) throw new Error("muse-simulator: a setup needs an id");
  if (!spec || typeof spec !== "object") throw new Error("muse-simulator: setup " + key + " needs a spec object");
  if (!Array.isArray(spec.steps)) throw new Error("muse-simulator: setup " + key + " needs a steps list");
  // Built-in lessons are shared by every phone on the page, so a host cannot replace one.
  if (BUILT_IN_SETUPS.has(key) || Object.prototype.hasOwnProperty.call(SETUP_ALIASES, key)) {
    throw new Error("muse-simulator: " + key + " is a built-in setup. Pick another id for your own setup.");
  }
  // Work on a copy, so the host's spec never changes and never shares objects with the catalog.
  spec = JSON.parse(JSON.stringify(spec));
  const steps = spec.steps.map(normalizeBeat);
  steps.forEach((st, i) => {
    if (!st || !st.expect || !st.expect.kind) {
      throw new Error("muse-simulator: setup " + key + ", step " + (i + 1) + " has no move to wait for (user, tab, button, allow, deny, idea, menu, drawer, nav, row, or toggle).");
    }
  });
  const checklist = Array.isArray(spec.checklist) ? spec.checklist.map(String) : [];
  // Steps that do not name a checklist row tick the next one, in order.
  let next = 0;
  steps.forEach(st => { if (typeof st.check !== "number" && next < checklist.length) st.check = next; if (typeof st.check === "number") next = st.check + 1; });
  const sc = {
    title: String(spec.title || key),
    chapter: String(spec.chapter || "Custom setup"),
    tagline: String(spec.tagline || ""),
    checklist,
    world: JSON.parse(JSON.stringify(spec.world || {})),
    intro: museLines(spec.intro),
    steps,
    outro: museLines(spec.outro),
    custom: true
  };
  MUSE_SIM_SETUPS[key] = sc;
  if (Array.isArray(spec.instructions)) MUSE_SIM_INSTRUCT[key] = spec.instructions.map(String);
  else delete MUSE_SIM_INSTRUCT[key];
  const entry = MUSE_SIM_INDEX.find(e => e.id === key);
  if (entry) entry.ready = true; else MUSE_SIM_INDEX.push({ id: key, ready: true });
  publishIndex();
  return key;
}

/* Full catalog for pickers and menus. ready:false setups are planned, not built. */
const MUSE_SIM_INDEX = [
  { id: "ch1-first-run", ready: true },
  { id: "ch1-first-five-minutes", ready: true },
  { id: "ch1-data-controls", ready: true },
  { id: "ch1-set-your-goal", ready: true },
  { id: "ch1-ideas-and-feed", ready: true },
  { id: "ch2-connect-email", ready: true },
  { id: "ch2-daily-watch", ready: true },
  { id: "ch2-draft-approve-send", ready: true },
  { id: "ch2-shopping-approval", ready: true },
  { id: "ch2-browser-shopping", ready: true },
  { id: "ch2-website-job", title: "A Job on a Website", chapter: "Chapter 2: Automate the Boring Stuff", ready: true },
  { id: "ch3-scope-build", title: "Scope It and Build It", chapter: "Chapter 3: Build and Ship Your App", ready: true },
  { id: "ch3-share-ship", title: "Share It and Ship Again", chapter: "Chapter 3: Build and Ship Your App", ready: true },
  { id: "ch4-business-day", title: "Run the Business Day", chapter: "Chapter 4: Running the Business of Life", ready: true }
];
/* Ids that ship with the phone. defineSetup will not overwrite them. */
const BUILT_IN_SETUPS = new Set(Object.keys(MUSE_SIM_SETUPS));

function publishIndex() {
  if (typeof window === "undefined") return;
  window.MUSE_SIMULATOR_SETUPS = MUSE_SIM_INDEX.map(e => {
    const s = MUSE_SIM_SETUPS[e.id];
    return { id: e.id, ready: e.ready, title: s ? s.title : e.title, chapter: s ? s.chapter : e.chapter, tagline: s ? s.tagline : "" };
  });
}
publishIndex();


/* ---------------- Styles ---------------- */

const MUSE_SIM_CSS = `
:host { display: block; width: min(90vw, calc(var(--muse-sim-height, max(90dvh, 667px)) * 375 / 667)); max-width: 90vw; margin: 0 auto; }
@media (min-width: 960px) {
  :host { width: min(90vw, calc(var(--muse-sim-height, max(90dvh, 667px)) * 375 / 667 + 22rem)); }
}
:host(.is-tutor-locked) .phone { pointer-events: none; }
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
button { font: inherit; color: inherit; }
.sim {
  /* Tokens read from the live muse.ai mobile UI (light). Dark values are estimates. */
  --bg: #fcfcfc; --surface: #ffffff; --surface2: #f3f4f5; --ink: #111112; --muted: rgba(0,4,9,.59);
  --line: rgba(0,0,0,.1); --agent: #e9eaeb; --user: #d9c4b8; --userink: #111112; --accent: #0064d4;
  --allow: #111112; --allowink: #ffffff; --good: #177245; --warn: #b45309; --danger: #d92d3a;
  --glass: rgba(255,255,255,.76);
  --shadow: 0 10px 34px rgba(20,20,30,.16);
  --sheet-shadow: 0 6px 16px rgba(17,17,18,.16), 0 8px 32px rgba(17,17,18,.12);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  color: var(--ink);
}
.sim.dark {
  --bg: #121214; --surface: #1c1c20; --surface2: #222227; --ink: #f2f2f4; --muted: rgba(235,238,245,.6);
  --line: rgba(255,255,255,.12); --agent: #26262b; --user: #5e4c41; --userink: #f6efe9; --accent: #5aa2ff;
  --allow: #f2f2f4; --allowink: #111112; --good: #4cc38a; --warn: #f5b26b; --danger: #ff6b76;
  --glass: rgba(28,28,32,.76); --shadow: 0 10px 34px rgba(0,0,0,.5);
}
.phone { position: relative; background: var(--bg); border: 1px solid var(--line); border-radius: 28px; overflow: hidden; box-shadow: var(--shadow); width: 100%; height: var(--muse-sim-height, max(667px, min(90dvh, calc(90vw * 667 / 375)))); display: flex; flex-direction: column; }
@media (max-width: 480px) { .phone { border-radius: 18px; } }
svg.i { width: 22px; height: 22px; flex: 0 0 auto; }

/* header: floating round buttons and the agent avatar, chat only */
header.app { position: absolute; top: 0; left: 0; right: 0; z-index: 4; display: flex; align-items: flex-start; justify-content: space-between; padding: 10px 12px 0; pointer-events: none; }
header.app > * { pointer-events: auto; }
header.app .rcol { display: flex; gap: 8px; }
.rbtn { position: relative; width: 36px; height: 36px; border-radius: 50%; border: none; background: var(--glass); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; color: var(--ink); box-shadow: 0 1px 3px rgba(0,0,0,.08); }
.rbtn svg.i { width: 20px; height: 20px; }
.rbtn .dot { position: absolute; top: 2px; right: 2px; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); border: 2px solid var(--bg); }
header.app .who { position: absolute; left: 50%; top: 6px; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 3px; background: none; border: none; cursor: pointer; padding: 0; color: var(--ink); }
header.app .avatar { width: 52px; height: 52px; border-radius: 50%; background: linear-gradient(145deg, #f3d9a4, #dfae62); display: flex; align-items: center; justify-content: center; font-size: 28px; border: 2px solid var(--surface); box-shadow: 0 2px 8px rgba(0,0,0,.18); }
header.app .aname { font-size: 12px; font-weight: 500; background: var(--glass); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); border-radius: 999px; padding: 2px 9px; }
header.app .astatus { font-size: 11px; color: var(--muted); }

main.screen { flex: 1; overflow-y: auto; padding: 14px 14px 14px; display: flex; flex-direction: column; gap: 10px; }
main.screen.is-chat { padding-top: 78px; }
.screenhead { font-size: 34px; font-weight: 600; letter-spacing: -.02em; margin: 2px 2px 4px; line-height: 1.1; }
.headrow { display: flex; align-items: center; justify-content: space-between; }
.headrow .screenhead { margin-bottom: 0; }
.headrow .acts { display: flex; gap: 8px; }
.roundbtn { width: 38px; height: 38px; border-radius: 50%; border: none; background: var(--surface2); color: var(--ink); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; font-size: 20px; line-height: 1; }
.roundbtn.blue { background: var(--accent); color: #fff; }
.roundbtn svg.i { width: 20px; height: 20px; }

/* chat */
.msg { max-width: 86%; padding: 11px 15px; min-height: 44px; border-radius: 22px; font-size: 16px; line-height: 1.5; white-space: pre-line; overflow-wrap: anywhere; position: relative; }
.msg.agent { align-self: flex-start; background: var(--agent); border-radius: 6px 22px 22px 6px; max-width: 94%; }
.msg.user { align-self: flex-end; background: var(--user); color: var(--userink); border-radius: 22px 6px 6px 22px; }
.msg.user.hasreact { margin-bottom: 10px; }
.msg.sys { align-self: center; background: none; color: var(--muted); font-size: 13px; text-align: center; }
.react { position: absolute; left: -4px; bottom: -12px; background: var(--surface); border: 1px solid var(--line); border-radius: 999px; font-size: 12px; line-height: 1; padding: 3px 6px; box-shadow: var(--shadow); }
.typing { align-self: flex-start; background: var(--agent); border-radius: 6px 22px 22px 6px; padding: 15px 16px; display: flex; gap: 5px; }
.typing i { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); animation: tb 1s infinite; }
.typing i:nth-child(2) { animation-delay: .18s; } .typing i:nth-child(3) { animation-delay: .36s; }
@keyframes tb { 0%, 60%, 100% { transform: translateY(0); opacity: .5; } 30% { transform: translateY(-4px); opacity: 1; } }
.card { align-self: stretch; background: var(--surface); border: 1px solid var(--line); border-radius: 20px; padding: 14px; display: flex; flex-direction: column; gap: 9px; }
.card h4 { margin: 0; font-size: 16px; font-weight: 600; }
.card .sub { font-size: 14px; color: var(--muted); line-height: 1.5; }
.card .rows { display: flex; flex-direction: column; gap: 6px; }
.card .row { display: flex; justify-content: space-between; gap: 12px; font-size: 14.5px; padding: 5px 0; border-bottom: 1px solid var(--line); }
.card .row:last-child { border-bottom: none; }
.card .row .k { color: var(--muted); } .card .row .v { font-weight: 500; text-align: right; }
.card .note { font-size: 13px; color: var(--muted); line-height: 1.45; }
.card .btnrow, .idea .btnrow { display: flex; gap: 8px; }
.btn { flex: 1; min-height: 46px; border-radius: 24px; border: none; background: var(--surface2); color: var(--ink); font-size: 15px; font-weight: 500; cursor: pointer; padding: 10px 16px; }
.btn.primary { background: var(--allow); color: var(--allowink); }
.btn.small { flex: 0 0 auto; min-height: 38px; padding: 8px 16px; font-size: 14px; }
.btn:active { transform: scale(.98); }
.resolved { font-size: 14px; font-weight: 600; text-align: center; padding: 6px; }
.resolved.ok { color: var(--good); } .resolved.no { color: var(--warn); }
.labelchip { display: inline-block; font-size: 12px; font-weight: 500; background: var(--surface2); border-radius: 999px; padding: 3px 10px; }
.emailbody { font-size: 14.5px; line-height: 1.55; background: var(--surface2); border-radius: 14px; padding: 11px 13px; white-space: pre-wrap; }
.urlbar { background: var(--surface2); border-radius: 10px; padding: 6px 10px; font-size: 12.5px; color: var(--muted); }
.bwin { border: 1px solid var(--line); border-radius: 14px; overflow: hidden; background: var(--surface2); }
.bwin .urlbar { border-radius: 0; border-bottom: 1px solid var(--line); }
.bpage { background: var(--surface); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; min-height: 120px; }
.bsite { font-weight: 700; font-size: 14px; }
.bhead { font-weight: 600; font-size: 15px; }
.bsearch { border: 1px solid var(--line); border-radius: 999px; padding: 6px 12px; font-size: 13.5px; }
.btiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
.btile { border: 1px solid var(--line); border-radius: 12px; padding: 8px; font-size: 12.5px; display: flex; flex-direction: column; gap: 3px; }
.btile.picked { border-color: var(--allow); box-shadow: 0 0 0 2px var(--allow); }
.btile.dim { opacity: .4; }
.bimg { font-size: 26px; text-align: center; }
.bprice { font-weight: 600; }
.btag { color: var(--muted); font-size: 11.5px; }
.bbtn { align-self: flex-start; background: var(--allow); color: var(--allowink); border-radius: 999px; padding: 7px 16px; font-size: 13.5px; font-weight: 600; }
.bbtn.pressed { opacity: .6; }
.bcap { font-size: 13px; color: var(--muted); display: flex; align-items: center; gap: 6px; }
.bdot { width: 8px; height: 8px; border-radius: 50%; background: var(--good); animation: tb 1s infinite; }
.seatgrid { display: flex; gap: 6px; flex-wrap: wrap; margin: 4px 0; }
.seat { min-width: 46px; min-height: 42px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--ink); font-weight: 600; font-size: 14px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 0 8px; }
.seat.taken { opacity: .35; border-style: dashed; cursor: default; }

/* feed, ideas, goals, library */
.promptcard { background: var(--surface); border-radius: 20px; padding: 14px 16px; box-shadow: 0 1px 3px rgba(0,0,0,.08), 0 6px 20px rgba(0,0,0,.06); display: flex; flex-direction: column; gap: 8px; }
.promptcard .kick { font-size: 11.5px; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); font-weight: 500; }
.promptcard p { margin: 0; font-size: 16px; line-height: 1.45; }
.promptcard .btnrow { display: flex; justify-content: flex-end; gap: 8px; }
.pillbtn { border: none; border-radius: 999px; background: var(--surface2); color: var(--ink); font-size: 14px; font-weight: 500; padding: 8px 14px; min-height: 36px; cursor: pointer; }
.pillbtn.blue { background: var(--accent); color: #fff; }
.post { padding: 14px 2px 6px; display: flex; flex-direction: column; gap: 8px; }
.post .ph { display: flex; align-items: center; gap: 10px; }
.post .ph .ic { font-size: 28px; }
.post .ph h4 { margin: 0; font-size: 16px; font-weight: 600; flex: 1; line-height: 1.3; }
.post .ph .ago { font-size: 12px; color: var(--muted); }
.post p { margin: 0; font-size: 15px; line-height: 1.5; }
.post .acts { display: flex; gap: 14px; font-size: 14px; color: var(--muted); }
.more { border: none; background: none; color: var(--muted); font-size: 18px; width: 28px; height: 28px; border-radius: 50%; cursor: pointer; line-height: 1; }
.idea { display: flex; flex-direction: column; gap: 8px; padding: 10px 2px; }
.idea .top { display: flex; gap: 12px; align-items: flex-start; }
.idea .ic { font-size: 30px; line-height: 1.1; }
.idea h4 { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.35; }
.idea p { margin: 3px 0 0; font-size: 14.5px; color: var(--muted); line-height: 1.5; }
.idea .body { flex: 1; min-width: 0; }
.idea.gone { opacity: .55; }
.idea .btnrow { padding-left: 42px; }
.grouphead { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 600; color: var(--good); margin: 4px 2px; }
.grouphead i { width: 9px; height: 9px; border-radius: 50%; background: var(--good); }
.goal { display: flex; gap: 12px; align-items: flex-start; padding: 12px 2px; }
.goal .box { width: 20px; height: 20px; border-radius: 5px; border: 1.8px solid var(--ink); flex: 0 0 auto; margin-top: 2px; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 800; }
.goal.done .box { background: var(--ink); color: var(--bg); }
.goal h4 { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.35; } .goal p { margin: 3px 0 0; font-size: 14px; color: var(--muted); line-height: 1.45; }
.goal .body { flex: 1; min-width: 0; }
.bigbtn { align-self: flex-start; min-height: 42px; border-radius: 999px; border: none; background: var(--surface2); color: var(--ink); font-size: 15px; font-weight: 500; padding: 0 18px; cursor: pointer; }
.recent { font-size: 14px; color: var(--muted); font-weight: 500; margin: 4px 2px 0; }
.spacecard { background: var(--surface); border: 1px solid var(--line); border-radius: 20px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,.06); }
.spacecard .prev { height: 150px; background: var(--surface2); display: flex; align-items: center; justify-content: center; font-size: 54px; }
.spacecard .meta { display: flex; align-items: center; gap: 12px; padding: 12px 14px; }
.spacecard .meta .th { width: 34px; height: 34px; border-radius: 9px; background: var(--surface2); display: flex; align-items: center; justify-content: center; font-size: 19px; }
.spacecard h4 { margin: 0; font-size: 15px; font-weight: 600; } .spacecard p { margin: 1px 0 0; font-size: 13px; color: var(--muted); }
.spacecard.open { cursor: pointer; }
.spacecard.open:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.spaceview { position: absolute; inset: 0; z-index: 25; background: var(--bg); display: flex; flex-direction: column; padding: 12px 12px 0; }
.spaceview .subhead { margin: 0 0 8px; }
.kindbadge { display: inline-block; font-size: 11px; font-weight: 600; color: var(--muted); background: var(--surface2); border-radius: 999px; padding: 2px 8px; vertical-align: 2px; white-space: nowrap; }
.spaceview .subhead { flex-wrap: wrap; }
.spaceview .subhead h2 { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spaceacts { display: flex; gap: 6px; flex: 0 0 100%; padding-left: 44px; }
.spacestatus { font-size: 12.5px; color: var(--muted); margin: 0 0 8px 2px; }
.sheet.over { z-index: 40; }
.btn.danger { background: #c62828; color: #fff; border-color: #c62828; }
.spaceframe { flex: 1; width: 100%; border: 1px solid var(--line); border-bottom: none; border-radius: 16px 16px 0 0; background: #fff; }
.emptystate { text-align: center; padding: 44px 22px; }
.emptystate .es-ic { width: 58px; height: 58px; border-radius: 50%; background: var(--surface2); display: inline-flex; align-items: center; justify-content: center; font-size: 27px; margin-bottom: 12px; }
.emptystate h4 { font-size: 17px; margin: 0 0 7px; font-weight: 600; }
.emptystate p { font-size: 14.5px; color: var(--muted); line-height: 1.55; max-width: 300px; margin: 0 auto; }
.unk { text-align: center; padding: 30px 18px; color: var(--muted); font-size: 14px; line-height: 1.6; }

/* composer and tab bar */
.composer { padding: 6px 12px 10px; background: var(--bg); }
.inputrow { display: flex; gap: 6px; align-items: flex-end; background: var(--surface); border: 1px solid var(--line); border-radius: 24px; padding: 4px 6px 4px 4px; box-shadow: 0 2px 14px rgba(0,0,0,.08); }
/* The textarea has no outline of its own, so the whole input row shows keyboard focus. */
.inputrow:has(textarea:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
button:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.inputrow textarea { flex: 1; box-sizing: border-box; min-height: 40px; max-height: calc(4 * 1.4em + 20px); resize: none; overflow-y: auto; border: none; background: transparent; color: var(--ink); padding: 10px 6px; font: inherit; font-size: 16px; line-height: 1.4; outline: none; min-width: 0; display: block; }
.inputrow textarea::placeholder { color: var(--muted); }
.inputrow .plus { width: 40px; height: 40px; border: none; background: transparent; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.inputrow .send { width: 40px; height: 40px; border-radius: 50%; border: none; background: transparent; cursor: pointer; flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; font-size: 17px; }
.inputrow .send { background: var(--ink); color: var(--bg); }
.inputrow:has(textarea:placeholder-shown) .send { display: none; }
nav.tabbar { display: flex; background: var(--bg); padding: 0 4px calc(0px + env(safe-area-inset-bottom)); height: 52px; box-shadow: 0 -1px 0 var(--line); }
nav.tabbar button { flex: 1; background: none; border: none; cursor: pointer; color: var(--ink); display: flex; align-items: center; justify-content: center; opacity: .72; min-height: 48px; }
nav.tabbar button svg { width: 24px; height: 24px; }
nav.tabbar button.on { opacity: 1; }
nav.tabbar button.on svg { stroke-width: 2.4; }

/* sheets (menu, settings, activity, email) */
.sheet { position: absolute; inset: 0; background: rgba(10,10,16,.32); display: none; align-items: flex-end; z-index: 20; }
.sheet.open { display: flex; }
.sheet .panel { position: relative; background: var(--bg); width: 100%; max-height: 90%; min-height: 45%; overflow-y: auto; border-radius: 24px 24px 0 0; padding: 22px 16px calc(24px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: 6px; box-shadow: var(--sheet-shadow); animation: up .22s ease; }
.sheet .panel::before { content: ""; position: absolute; top: 8px; left: 50%; width: 36px; height: 4px; margin-left: -18px; border-radius: 4px; background: var(--line); }
.sheet.tall .panel { min-height: 84%; }
@keyframes up { from { transform: translateY(24px); opacity: .4; } to { transform: none; opacity: 1; } }
.sheet h3 { margin: 4px 4px 8px; font-size: 17px; font-weight: 600; }
.sheet .meta { font-size: 14px; color: var(--muted); line-height: 1.5; padding: 0 4px; }
.sheetclose { position: absolute; top: 12px; right: 12px; z-index: 30; width: 36px; height: 36px; border-radius: 50%; border: none; background: transparent; cursor: pointer; display: none; align-items: center; justify-content: center; color: var(--ink); }
.sheetclose.show { display: inline-flex; }
.act { display: flex; gap: 10px; font-size: 14.5px; padding: 10px 4px; border-bottom: 1px solid var(--line); }
.act .when { color: var(--muted); font-size: 12.5px; white-space: nowrap; }
.sheetavatar { position: absolute; left: 50%; top: 10px; transform: translateX(-50%); z-index: 30; display: flex; flex-direction: column; align-items: center; gap: 3px; pointer-events: none; }
.sheetavatar .avatar { width: 52px; height: 52px; border-radius: 50%; background: linear-gradient(145deg, #f3d9a4, #dfae62); display: flex; align-items: center; justify-content: center; font-size: 28px; border: 2px solid var(--surface); box-shadow: 0 2px 8px rgba(0,0,0,.18); }
.sheetavatar .aname { font-size: 12px; font-weight: 500; background: var(--glass); border-radius: 999px; padding: 2px 9px; }
.slabel { font-size: 13px; color: var(--muted); font-weight: 500; margin: 14px 4px 4px; display: flex; align-items: center; justify-content: space-between; }
.mrow { display: flex; align-items: center; gap: 14px; width: 100%; text-align: left; border: none; background: none; color: var(--ink); padding: 0 8px; min-height: 48px; border-radius: 12px; cursor: pointer; font-size: 16px; font-weight: 500; }
.mrow:hover { background: var(--surface2); }
.mrow.on { color: var(--accent); }
.mrow.hl { background: var(--surface2); }
.mrow .lab { flex: 1; }
.mrow .end { color: var(--muted); display: inline-flex; }
.mrow .sp { font-size: 20px; width: 22px; text-align: center; }
.mdiv { border-top: 1px solid var(--line); margin: 10px 8px; }
.subhead { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; }
.subhead .back { width: 36px; height: 36px; border-radius: 50%; border: none; background: var(--surface2); color: var(--ink); cursor: pointer; flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; }
.subhead h2 { font-size: 17px; font-weight: 600; margin: 0; }
.dcard { background: var(--surface2); border-radius: 16px; padding: 14px; margin-bottom: 10px; }
.dcard.group { padding: 0; overflow: hidden; }
.prow { display: flex; gap: 12px; align-items: flex-start; }
.prow .pic { flex: 0 0 auto; color: var(--ink); }
.privacy-title { font-weight: 600; font-size: 15px; line-height: 1.3; }
.privacy-body { margin: 2px 0 0; font-size: 13.5px; color: var(--muted); line-height: 1.45; }
.textlink { border: none; background: none; color: var(--accent); font: inherit; font-weight: 500; padding: 0; cursor: pointer; }
.togglerow { display: flex; align-items: center; gap: 12px; width: 100%; background: none; border: none; color: var(--ink); font-size: 16px; font-weight: 500; text-align: left; cursor: pointer; padding: 2px 0; }
.togglerow > span:first-child { flex: 1; }
.switch { width: 51px; height: 31px; border-radius: 999px; background: #d3d4d6; position: relative; flex: 0 0 auto; }
.switch.on { background: #34c759; }
.switch i { position: absolute; top: 2px; left: 2px; width: 27px; height: 27px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.28); }
.switch.on i { left: 22px; }
.sim.dark .switch:not(.on) { background: #3a3a44; }
.fine { margin: 0 8px 12px; font-size: 13px; color: var(--muted); line-height: 1.45; }
.grouprow { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; background: none; border: none; border-bottom: 1px solid var(--line); color: var(--ink); font-size: 16px; padding: 15px 14px; cursor: pointer; min-height: 52px; }
.grouprow:last-child { border-bottom: none; }
.grouprow .end { margin-left: auto; color: var(--muted); display: inline-flex; }
.resetrow { display: block; width: 100%; text-align: left; background: none; border: none; color: var(--danger); font-size: 16px; font-weight: 500; padding: 2px 0; cursor: pointer; }
.search { display: flex; align-items: center; gap: 8px; background: var(--surface2); border-radius: 999px; padding: 0 14px; min-height: 42px; color: var(--muted); font-size: 15px; margin-bottom: 10px; }
.seg { display: flex; background: var(--surface2); border-radius: 999px; padding: 3px; margin-bottom: 12px; }
.seg span { flex: 1; text-align: center; padding: 7px 0; border-radius: 999px; font-size: 14px; font-weight: 500; color: var(--muted); }
.seg span.on { background: var(--surface); color: var(--ink); box-shadow: 0 1px 3px rgba(0,0,0,.1); }
.featured { display: flex; gap: 10px; overflow-x: auto; scrollbar-width: none; margin-bottom: 8px; }
.featured::-webkit-scrollbar { display: none; }
.fcard { flex: 0 0 132px; background: var(--surface2); border-radius: 16px; padding: 12px; display: flex; flex-direction: column; gap: 6px; }
.fcard .fic { width: 40px; height: 40px; border-radius: 10px; background: var(--surface); display: flex; align-items: center; justify-content: center; font-size: 22px; }
.fcard b { font-size: 14px; } .fcard span { font-size: 12.5px; color: var(--muted); line-height: 1.4; }
.conn { background: var(--surface2); border-radius: 0; padding: 0 12px; display: flex; align-items: center; gap: 12px; min-height: 52px; border-bottom: 1px solid var(--line); }
.conn:first-of-type { border-radius: 14px 14px 0 0; } .conn:last-child { border-radius: 0 0 14px 14px; border-bottom: none; }
.conn .ic { font-size: 22px; } .conn h4 { margin: 0; font-size: 15px; font-weight: 500; flex: 1; }
.conn .state { font-size: 14px; color: var(--muted); font-weight: 500; }
.conn .link { border: none; background: none; color: var(--accent); font-size: 14px; font-weight: 500; cursor: pointer; padding: 8px 4px; }
.stubbox { text-align: center; padding: 34px 18px; }
.stubbox .big { font-size: 40px; margin-bottom: 10px; }
.stubbox h4 { font-size: 17px; margin: 0 0 8px; }
.stubbox p { font-size: 14.5px; color: var(--muted); line-height: 1.55; max-width: 300px; margin: 0 auto 16px; }
.scrim { position: absolute; inset: 0; background: rgba(0,0,0,.32); z-index: 50; }
.drawer { position: absolute; top: 0; bottom: 0; left: 0; width: 82%; max-width: 310px; background: var(--bg); z-index: 51; box-shadow: 18px 0 40px rgba(0,0,0,.2); padding: 14px 10px 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; animation: slidein .18s ease; }
.drawer.still, .sheet .panel.still { animation: none; }
@keyframes slidein { from { transform: translateX(-16px); opacity: .4; } to { transform: none; opacity: 1; } }
.d-top { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.d-search { flex: 1; display: flex; align-items: center; gap: 8px; background: var(--surface2); color: var(--muted); border: none; border-radius: 999px; padding: 0 14px; min-height: 40px; font-size: 15px; cursor: pointer; text-align: left; }
.d-row { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; border: none; background: none; color: var(--ink); padding: 0 10px; border-radius: 12px; cursor: pointer; font-size: 15px; font-weight: 500; min-height: 44px; }
.d-row:hover { background: var(--surface2); }
.d-row.on { background: var(--surface2); }
.d-row .t { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.d-label { font-size: 14px; color: var(--muted); font-weight: 500; margin: 12px 10px 4px; display: flex; align-items: center; justify-content: space-between; }
.d-label button { border: none; background: none; cursor: pointer; color: var(--muted); padding: 0; display: inline-flex; }
.d-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex: 0 0 auto; }
.pulse { animation: pl 1.15s ease-in-out infinite; border-radius: 12px; }
@keyframes pl { 0%, 100% { box-shadow: 0 0 0 0 rgba(0,100,212,0); } 50% { box-shadow: 0 0 0 4px rgba(0,100,212,.45); } }

.sheetscrim { position: absolute; inset: 0; }
.toast { position: absolute; left: 50%; bottom: 74px; transform: translateX(-50%); background: var(--ink); color: var(--bg); padding: 9px 14px; border-radius: 999px; font-size: 13.5px; z-index: 60; max-width: 88%; text-align: center; box-shadow: var(--shadow); }
/* main.screen is a fixed-height flex column; without this, bubbles shrink below their text height and the overflow paints over the next bubble. */
main.screen > * { flex-shrink: 0; }
@media (min-width: 960px) {
  .sim { display: flex; align-items: flex-start; gap: 16px; }
  .phone { flex: 0 0 auto; width: min(calc(90vw - 20rem), calc(var(--muse-sim-height, max(90dvh, 667px)) * 375 / 667)); }
}

`;


/* Per-step instructions, shown in the lesson guide panel OUTSIDE the phone. */

const MUSE_SIM_TAB_ICONS = {
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.6L3 21l1.9-5.6A8.5 8.5 0 1 1 21 11.5z"/></svg>',
  feed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h13v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M17 9h2a1 1 0 0 1 1 1v7a2 2 0 0 1-2 2"/><path d="M7 9h7M7 12.5h7M7 16h4.5"/></svg>',
  ideas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 1 3.4 10.9c-.6.5-.9 1-.9 2.1h-5c0-1.1-.3-1.6-.9-2.1A6 6 0 0 1 12 3z"/><path d="M9.5 19h5M10.5 21.5h3"/></svg>',
  goals: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M8.5 12.4l2.4 2.4 4.6-5"/></svg>',
  library: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1.6"/><circle cx="16.8" cy="7.3" r="3.8"/><rect x="3.5" y="14.5" width="7.5" height="6" rx="1.6"/><path d="M16.8 13.6l3.4 6.4h-6.8z"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 9.5h14M5 14.5h14"/></svg>'
};

/* Small line icons for the header, sheets, and settings rows. */
const _ic = body => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const MUSE_SIM_ICONS = {
  burger: _ic('<path d="M4 7h16M4 12h16M4 17h10"/>'),
  phone: _ic('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z"/>'),
  gift: _ic('<rect x="3.5" y="8" width="17" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12M12 8c-1-3-5-3.5-5-1.2C7 8 9 8 12 8zM12 8c1-3 5-3.5 5-1.2C17 8 15 8 12 8z"/>'),
  plus: _ic('<path d="M12 5v14M5 12h14"/>'),
  search: _ic('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
  close: _ic('<path d="M6 6l12 12M18 6L6 18"/>'),
  back: _ic('<path d="M14.5 5.5L8 12l6.5 6.5"/>'),
  chev: _ic('<path d="M9.5 5.5L16 12l-6.5 6.5"/>'),
  more: _ic('<circle cx="6" cy="12" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="18" cy="12" r="1" fill="currentColor"/>'),
  down: _ic('<path d="M6 9.5l6 6 6-6"/>'),
  heart: _ic('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'),
  compose: _ic('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>'),
  bug: _ic('<rect x="8" y="8" width="8" height="11" rx="4"/><path d="M9 8a3 3 0 0 1 6 0M4 12h4M16 12h4M5 18l3-2M19 18l-3-2M5 6l3 2M19 6l-3 2"/>'),
  sliders: _ic('<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>'),
  gear: _ic('<circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8"/>'),
  grid: _ic('<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>'),
  wallet: _ic('<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3"/><rect x="4" y="8" width="16" height="11" rx="2.5"/><circle cx="16" cy="13.5" r="1" fill="currentColor"/>'),
  shield: _ic('<path d="M12 3l7 3v6c0 4.2-2.8 7.4-7 9-4.2-1.6-7-4.8-7-9V6z"/><circle cx="12" cy="10" r="1.6"/><path d="M12 12.2V15"/>'),
  hand: _ic('<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11M11 11V5a1.5 1.5 0 0 1 3 0v6M14 11V6.5a1.5 1.5 0 0 1 3 0V14c0 4-2.5 7-6 7-2.5 0-4-1.5-5-3.5L4 14a1.5 1.5 0 0 1 2.6-1.5L8 14"/>'),
  chat: _ic('<path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.6L3 21l1.9-5.6A8.5 8.5 0 1 1 21 11.5z"/>'),
  device: _ic('<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>'),
  lock: _ic('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  avatar: _ic('<rect x="7" y="3" width="10" height="18" rx="2.5"/><circle cx="12" cy="10" r="2"/><path d="M9 16a3.2 3.2 0 0 1 6 0"/>'),
  help: _ic('<circle cx="12" cy="12" r="8.5"/><path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.9c0 1.5-2.2 1.8-2.2 3.2M12 16.6v.1"/>'),
  legal: _ic('<path d="M12 3l7 3v6c0 4.2-2.8 7.4-7 9-4.2-1.6-7-4.8-7-9V6z"/><path d="M9 12l2.2 2.2L15.5 10"/>'),
  puzzle: _ic('<path d="M10 4h4v3a1.6 1.6 0 1 0 3 0V4h3v5h-3a1.6 1.6 0 1 0 0 3h3v8H4v-5h3a1.6 1.6 0 1 0 0-3H4V4z"/>')
};

const MUSE_SIM_INSTRUCT = {
  "ch1-first-run": [
    "Tap the chip to say hello back.",
    "Pick a name for your agent. Any of the three works.",
    "Tap Connect Gmail on the card.",
    "Tap the button at the top left to open the sidebar and see your side chats."
  ],
  "ch2-website-job": [
    "Tap the chip to send Muse onto the theater site.",
    "Tap one of the open seats, B3 or B4, on the website card.",
    "Review the booking card, then tap Allow.",
    "Tap the avatar at the top to open Activity and see the job log."
  ],
  "ch3-scope-build": [
    "Tap the chip to pitch Pantry Planner.",
    "Pick a specific audience: your family.",
    "Pick the one job it must do well.",
    "Pick the fastest way to open it: a link.",
    "Review the plan card and tap Approve the plan.",
    "Tap Open Pantry Planner to see your app."
  ],
  "ch3-share-ship": [
    "Tap Get the share link on the app card.",
    "Tap the chip to text the link to your sister.",
    "Tap the chip to add the one feature she asked for.",
    "Tap the avatar to see the whole story in Activity."
  ],
  "ch4-business-day": [
    "Tap Review the draft on the email card.",
    "Read it in the sheet, then tap Approve and send.",
    "Tap See the numbers on the card.",
    "Accept the muffin happy hour idea."
  ],
  "ch1-data-controls": [
    "Open the menu with the last button on the bottom bar.",
    "Tap Settings at the bottom of the menu.",
    "Tap Data controls.",
    "Turn off Help improve our AI models."
  ],
  "ch1-first-five-minutes": [
    "Say hello: tap the chip in the chat composer.",
    "Tap the Feed tab at the bottom of the app.",
    "Now tap the Ideas tab.",
    "Now tap the Goals tab.",
    "Now tap the Library tab.",
    "Tap Chat to return to the conversation."
  ],
  "ch1-set-your-goal": [
    "Tap the Goals tab at the bottom.",
    "Tap Create a goal.",
    "Choose the course goal from the chips in the chat.",
    "Tap the Goals tab to see your goal being tracked."
  ],
  "ch1-ideas-and-feed": [
    "Tap the Ideas tab.",
    "Accept the Friday email idea.",
    "Dismiss the birthday idea.",
    "Tap the Feed tab.",
    "Tap the Library tab to find the draft."
  ],
  "ch2-connect-email": [
    "Tap Open Connectors on the card in the chat.",
    "Tap View on Gmail.",
    "Read the permission card, then Allow the connection."
  ],
  "ch2-daily-watch": [
    "Tap Open Connectors on the card in the chat.",
    "Tap View on Gmail.",
    "Read the permission card, then Allow the connection.",
    "Pick what the daily watch should look for.",
    "Tap Next morning to see the first report."
  ],
  "ch2-draft-approve-send": [
    "Tap Review draft on the email card.",
    "Tap Make it shorter to revise the draft.",
    "Tap Approve and send.",
    "Tap the avatar at the top of the app to open Activity."
  ],
  "ch2-browser-shopping": [
    "Tap the chip to send Muse shopping, then watch its browser.",
    "Read the checkout card. If every row matches, tap Allow.",
    "Tap the avatar at the top to open Activity."
  ],
  "ch2-shopping-approval": [
    "Read the checkout card carefully. Something is off, so tap Deny.",
    "Tap the chip to tell Muse what was wrong.",
    "Read the new card. If every row matches, tap Allow."
  ]
};

const MUSE_SIM_DATA_NOTES = {
  learn: {
    title: "Your privacy",
    body: "In the real app, Learn more opens Meta's explanation of how Muse handles your information. On this practice phone, the switch on this screen is the control that matters."
  },
  import: {
    title: "Import memory to Muse",
    body: "Import memory brings notes in from somewhere else. Nothing is imported on this practice phone."
  },
  download: {
    title: "Export your information",
    body: "In the real app, this exports a copy of your information. This practice phone has nothing to export."
  },
  reset: {
    title: "Reset",
    body: "In the real app, Reset permanently deletes your Muse data, including chat history, files, and active tasks. This practice phone does not delete anything."
  }
};

/* ---------------- The component ---------------- */

/**
 * Gives an inline Space page `window.muse`: get(key), set(key, value), remove(key), all().
 * Each returns a promise. What a page saves stays in the phone and survives a redraw.
 * @param {string} html
 */
function withBridge(html) {
  const script = '<script>(function(){var n=0,p={};window.addEventListener("message",function(e){var m=e.data;if(m&&m.muse==="reply"&&p[m.id]){var f=p[m.id];delete p[m.id];m.error?f[1](new Error(m.error)):f[0](m.value)}});function c(o,k,v){return new Promise(function(a,b){var i=++n;p[i]=[a,b];parent.postMessage({muse:"space",id:i,op:o,key:k,value:v},"*")})}window.muse={get:function(k){return c("get",k)},set:function(k,v){return c("set",k,v)},remove:function(k){return c("remove",k)},all:function(){return c("all")}}})()<\/script>';
  const head = html.match(/<head[^>]*>/i);
  if (head) return html.slice(0, head.index + head[0].length) + script + html.slice(head.index + head[0].length);
  const doctype = html.match(/^\s*<!doctype[^>]*>/i);
  if (doctype) return doctype[0] + script + html.slice(doctype[0].length);
  return script + html;
}

const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));


/* ================= RiveScript brain + loader (Free Explore chat) =================
   The brain below is real RiveScript. The component loads the official
   RiveScript library from a CDN and runs it; if the CDN is unreachable it
   falls back to a small built-in interpreter that understands the subset
   of RiveScript this brain uses (+ triggers, - replies, * wildcards,
   <star>, and (a|b) random choices). */
const MUSE_SIM_BRAIN = `
! version = 2.0

+ hello
- Hello! Great to see you. Ask me to check email, set a goal, or plan something small and watch how I work.
- Hey there. I am ready when you are. Ask me for something small, like checking email or setting a goal, and watch how I work.

+ hi
- Hi! What should we take on first?

+ hey
- Hey! Good to see you.

+ hello there
- Hello there. What can I take off your plate today?

+ what is your name
- I am Sam, the demo agent inside this simulator. In the real app I would be your own Muse, set up your way.

+ who are you
- I am Sam, a stand-in agent for this lesson demo. Everything here is practice data.

+ what can you do
- Quite a lot, in the real app: watch your email on a schedule, draft messages for your approval, shop within limits you set, run jobs on websites, and keep your goals moving. In here, I mostly chat.
- (Try me on everyday things:|Ask me about goals, email, or shopping and I will show you the shape of it.)

+ help
- Just talk to me like a person. Try: set a goal, check my email, or buy more coffee. I will show you how I would handle it, approvals and all.

+ how are you
- Running smoothly and slightly caffeinated on imaginary coffee. How are you?

+ my name is *
- Nice to meet you, <star>. I will remember it for this chat. What should we do first?

+ i want to *
- Love it. If you want to <star>, the way I work is: I make a plan, show it to you, and only act once you approve. Want to try that here?

+ * goal *
- Goals are where I keep the thread between chats. You set the outcome, I track the steps, and I check in from the Goals tab. Try creating one from the tab bar below.

+ * email *
- Email is my favorite chore to take over. Connect Gmail from the Connectors screen, set a daily watch, and I will surface only what needs you, labeled and signed as your agent when I send.

+ * inbox *
- Inbox zero is a team sport. I sort, I draft, you approve. The daily watch in Chapter 2 is exactly that pattern.

+ * grocery *
- Give me the list and the store and I will build the cart. You approve the total before anything is ordered.

+ * shop *
- Shopping runs on rails you set: the item, the size, a price limit. I prepare the cart and stop for your Allow on anything real. Wrong size or over budget, you Deny and I adjust.

+ * buy *
- Same rule as shopping: I can fill a cart, but the money only moves after your approval. That pause is the whole safety system.

+ * remind *
- Reminders are easy wins. Tell me what and when, and I will nudge you right on time. In the real app I can also use your phone alarms.

+ * build *
- Building is Chapter 3 territory: we scope something small, I write it, you try it, we ship it. Small and finished beats big and someday.

+ * app *
- An app is just a goal with buttons. We would scope it, build a first version, and share a link. Chapter 3 walks the whole loop.

+ * business *
- Running a small business with an agent is Chapter 4: inbox in the morning, follow ups drafted, numbers watched, nothing sent without your eyes on it.

+ * course *
- This simulator lives inside the Hire Your First Agent course. Finish Chapter 1 and this free play will start to feel like your own setup.

+ * muse *
- Muse is the app I am pretending to be. Chat is home base, and Feed, Ideas, Goals, and Library are the other rooms. The menu at the top left opens the sidebar.

+ thank you
- Any time. That is literally what I am here for.
- You are welcome. What is next?

+ thanks
- You got it.

+ bye
- Bye for now. Your goals will be right here when you get back.

+ goodbye
- See you soon. I will keep the watches running.

+ yes
- Perfect. Consider it noted, and in the real app I would already be moving on it.

+ no
- No problem. We adjust and keep going.

+ ok
- Ok. Say the word when you want the next step.

+ cool
- Right? Small automations add up fast.

+ * weather *
- I cannot see real weather from inside a simulator, but in the real app I would check the forecast for your exact spot before answering.

+ *
- I am a demo brain, so that one is beyond my script. In the real app I would reason it through, search if needed, and show my work before acting.
- Good question. My scripted answers cover goals, email, shopping, and getting started. Try one of those and I will show you the pattern.
- Noted. If this were your real Muse, I would turn that into a plan and check with you before doing anything irreversible.
`;

let _rsMode = null, _rsBot = null, _rsQueue = [], _rsRulesCache = null;
const RS_URLS = [
  "https://cdn.jsdelivr.net/npm/rivescript@2.2.1/dist/rivescript.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/rivescript/2.2.1/rivescript.min.js"
];
function _rsBuiltinParse() {
  const rules = []; let cur = null;
  for (const raw of MUSE_SIM_BRAIN.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("+ ")) { cur = { trig: line.slice(2).trim().toLowerCase(), replies: [] }; rules.push(cur); }
    else if (line.startsWith("- ") && cur) cur.replies.push(line.slice(2).trim());
  }
  return rules.map(r => {
    const pat = r.trig.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, "(.*)");
    return { re: new RegExp("^" + pat + "$", "i"), replies: r.replies };
  });
}
function _rsRules() { if (!_rsRulesCache) _rsRulesCache = _rsBuiltinParse(); return _rsRulesCache; }
function _rsBuiltinReply(text) {
  const norm = String(text).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  for (const r of _rsRules()) {
    const m = norm.match(r.re);
    if (m) {
      let out = r.replies[Math.floor(Math.random() * r.replies.length)];
      out = out.replace(/<star1?>/g, (m[1] || "").trim());
      out = out.replace(/\(([^()]*\|[^()]*)\)/g, (_, g) => { const o = g.split("|"); return o[Math.floor(Math.random() * o.length)]; });
      return out;
    }
  }
  return "I am a demo brain, so that one is beyond my script. Try goals, email, or shopping.";
}
function museSimEnsureBot(cb) {
  if (_rsMode) { cb(); return; }
  _rsQueue.push(cb);
  if (_rsQueue.length > 1) return;
  const finish = mode => { _rsMode = mode; const q = _rsQueue; _rsQueue = []; q.forEach(f => { try { f(); } catch (e) {} }); };
  const timer = setTimeout(() => finish("builtin"), 6000);
  const attempt = i => {
    if (i >= RS_URLS.length) { clearTimeout(timer); finish("builtin"); return; }
    const el = document.createElement("script");
    el.src = RS_URLS[i]; el.async = true;
    el.onload = () => { clearTimeout(timer); try { _rsBot = new window.RiveScript(); _rsBot.stream(MUSE_SIM_BRAIN); _rsBot.sortReplies(); finish("rive"); } catch (e) { finish("builtin"); } };
    el.onerror = () => attempt(i + 1);
    document.head.appendChild(el);
  };
  attempt(0);
}
function museSimBotReply(text, cb) {
  if (_rsMode === "rive" && _rsBot) {
    try {
      const r = _rsBot.reply("simuser", text);
      if (r && typeof r.then === "function") { r.then(v => cb(String(v))).catch(() => cb(_rsBuiltinReply(text))); return; }
      cb(String(r)); return;
    } catch (e) {}
  }
  cb(_rsBuiltinReply(text));
}

const MUSE_SIM_EXPLORE_CHATS = [
  { id: "main", icon: "\uD83E\uDD89", title: "Muse", sub: "Your main chat" },
  { id: "lake", icon: "\uD83C\uDFD6\uFE0F", title: "Lake house weekend", sub: "Planning for 6 people" },
  { id: "groceries", icon: "\uD83D\uDED2", title: "Grocery run", sub: "Walmart list, 12 items" },
  { id: "inbox", icon: "\uD83D\uDCEC", title: "Inbox watch", sub: "3 need you this morning" }
];
const MUSE_SIM_CHAT_SEEDS = {
  lake: [
    { from: "user", text: "Plan a lake house weekend for 6 people" },
    { from: "agent", text: "I found three houses near Bear Lake that sleep 6 and allow dogs. The middle one has the best dock, $412 for two nights. Want the links, or should I narrow by budget first?" }
  ],
  groceries: [
    { from: "user", text: "Add oat milk and eggs to the grocery list" },
    { from: "agent", text: "Done. Your Walmart list now has 12 items and sits at about $86. I will not check out until you approve the cart." }
  ],
  inbox: [
    { from: "agent", text: "Morning summary: 3 emails need you, 14 filed, 2 drafts waiting for approval. The landlord's lease renewal is the only urgent one." },
    { from: "user", text: "Draft a reply to the landlord" },
    { from: "agent", text: "Draft is ready in your approval queue. It accepts the renewal and asks to keep the same rent for 12 months. Nothing sends until you tap Approve." }
  ]
};

class MuseSimulator extends HTMLElement {
  static get observedAttributes() { return ["setup", "theme", "mode"]; }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._run = 0;
    this._mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    this._onMq = () => this._applyTheme();
    if (this._mq && this._mq.addEventListener) this._mq.addEventListener("change", this._onMq);
    this.shadowRoot.addEventListener("click", e => {
      if (e.isTrusted && this._onUserChange) this._onUserChange();
      this._onClick(e);
    });
    this.shadowRoot.addEventListener("input", e => {
      if (e.target && e.target.id === "composer-input") this._growComposer(e.target);
      if (e.isTrusted && this._onUserChange) this._onUserChange();
    });
    this.shadowRoot.addEventListener("keydown", e => {
      // Escape closes whatever is on top: a sheet, then the menu or a settings view, then the drawer.
      if (e.key === "Escape" && this._s) {
        const s = this._s;
        const action = s.sheet ? "close-sheet" : (s.menu || s.view === "space" || this._isSheetView(s.view)) ? "close-view" : s.drawer ? "close-drawer" : null;
        if (action) {
          e.preventDefault();
          const stand = document.createElement("button");
          stand.setAttribute("data-action", action);
          this._onClick({ target: stand });
          return;
        }
      }
      if ((e.key === "Enter" || e.key === " ") && e.target && e.target.getAttribute && e.target.getAttribute("data-action") === "open-space") {
        e.preventDefault();
        this._onClick({ target: e.target });
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target && e.target.id === "composer-input") {
        e.preventDefault();
        this._sendTyped();
      }
    });
  }

  connectedCallback() {
    this._onSpaceMsg = this._onSpaceMsg || (e => this._spaceMessage(e));
    window.addEventListener("message", this._onSpaceMsg);
    if (!this._booted) {
      this._booted = true;
      this._load(this.getAttribute("setup") || "ch1-first-five-minutes");
    }
  }

  disconnectedCallback() {
    if (this._onSpaceMsg) window.removeEventListener("message", this._onSpaceMsg);
  }

  attributeChangedCallback(name, oldV, newV) {
    if (oldV === newV || !this._booted) return;
    if (name === "setup" && newV) this._load(newV);
    if (name === "theme") this._applyTheme();
    if (name === "mode") this._load(this.getAttribute("setup") || "ch1-first-five-minutes");
  }

  reset() { this._load(this._setupId); }

  /**
   * Waits out a scripted pause. Instant mode still yields so the page can paint.
   * @param {number} ms
   */
  _pace(ms) {
    if (this._instant) return sleep(0);
    return sleep(ms);
  }

  /**
   * How long the agent types a reply, and how long it stays on screen before the next one.
   * Longer text takes longer. A card gets an extra beat, because that is the thing to read.
   * @param {{ text?: string, card?: object }} message
   */
  _replyTiming(message) {
    const text = String((message && message.text) || "");
    const card = message && message.card;
    const weight = text.length + (card ? 90 : 0);
    return {
      typing: Math.min(3200, 1400 + weight * 14),
      read: card ? 1800 : Math.min(1600, 900 + text.length * 6),
    };
  }

  /* ---------- state ---------- */

  _load(id) {
    this._run++;
    this._botToken = (this._botToken || 0) + 1;
    this._setupId = id;
    const sc = MUSE_SIM_SETUPS[id];
    // The phone is never a locked walkthrough. A script still runs underneath,
    // so a matching line or tap gets the lesson's reply, and anything else just works.
    this._explore = true;
    this._customScript = false;
    this._beats = sc ? sc.steps : [];
    this._s = {
      sc, stepIdx: -1, view: "chat", messages: [], checks: new Set(),
      activity: [], resolved: {}, ideaState: {}, guide: null,
      sheet: null, shortened: false, typing: false, done: false, busy: false, nudge: null, goalsOpen: false,
      drawer: false, menu: false, space: null, prefill: "", stubTitle: "", exploreChat: "main", chatStore: null, agentName: null,
      improveModels: true, dataNote: "",
      world: sc ? JSON.parse(JSON.stringify(sc.world || {})) : {}
    };
    if (!this._s.world.feed) this._s.world.feed = [];
    if (!this._s.world.ideas) this._s.world.ideas = [];
    if (!this._s.world.goals) this._s.world.goals = [];
    if (!this._s.world.library) this._s.world.library = [];
    if (!this._s.world.connectors) this._s.world.connectors = [];
    this._lastBase = null;
    this._applyTheme();
    this._render();
    if (sc) this._begin();
  }

  _applyTheme() {
    const el = this.shadowRoot.querySelector(".sim");
    if (!el) return;
    const t = (this.getAttribute("theme") || "auto").toLowerCase();
    const dark = t === "dark" || (t === "auto" && this._mq && this._mq.matches);
    el.classList.toggle("dark", !!dark);
  }

  async _begin() {
    const run = this._run, s = this._s;
    await this._postAll(s.sc.intro, run);
    if (run !== this._run) return;
    s.chatStore = { main: s.messages,
      lake: JSON.parse(JSON.stringify(MUSE_SIM_CHAT_SEEDS.lake)),
      groceries: JSON.parse(JSON.stringify(MUSE_SIM_CHAT_SEEDS.groceries)),
      inbox: JSON.parse(JSON.stringify(MUSE_SIM_CHAT_SEEDS.inbox)) };
    s.exploreChat = "main";
    this._startStep(0, run);
  }

  _cur() {
    const s = this._s;
    if (!s.sc || s.done) return null;
    const beats = this._beats || s.sc.steps || [];
    return beats[s.stepIdx] || null;
  }

  async _startStep(i, run) {
    const s = this._s;
    const beats = this._beats || s.sc.steps || [];
    s.stepIdx = i;
    if (i >= beats.length) { this._finish(run); return; }
    const step = beats[i];
    this._render();
    if (step.prompt && step.prompt.length) await this._postAll(step.prompt, run);
    if (run !== this._run) return;
    this._render();
  }

  /**
   * True while a tutor lesson is timing the phone to its voice line (see tutor.js budgetOf).
   */
  _tutored() {
    return Boolean(this._budget) && isFinite(this._budget());
  }

  /**
   * How much to squeeze or stretch a reply's pauses so it ends with the tutor's
   * voice line: between a tenth and two and a half times normal speed. A reply
   * that can't fit at a tenth runs past the line, and the next line waits for it.
   * @param {Array<object>} items
   * @returns {number} 1 when there is no voice to fit.
   */
  _fitScale(items) {
    const left = this._budget ? this._budget() : Infinity;
    if (!isFinite(left)) return 1;
    let natural = 0;
    if (items.some(m => m.from === "agent")) natural += 650;
    items.forEach((m, i) => {
      if (m.from === "agent") {
        const t = this._replyTiming(m);
        natural += t.typing + (i === items.length - 1 ? 0 : t.read);
      } else if (i < items.length - 1) natural += 400;
      const f = m.card && m.card.type === "browser" && m.card.frames;
      if (f) for (let j = 1; j < f.length; j++) natural += typeof f[j].ms === "number" ? f[j].ms : 1500;
    });
    if (!natural) return 1;
    return Math.min(2.5, Math.max(0.1, (left - 250) / natural));
  }

  async _postAll(list, run) {
    const s = this._s;
    const items = list || [];
    const tutored = this._tutored();
    const fit = this._fitScale(items);
    const pace = (ms) => this._pace(ms * fit);
    if (items.some(m => m.from === "agent")) {
      await pace(650);
      if (run !== this._run) return;
    }
    for (const m of items) {
      if (run !== this._run) return;
      let read = 400;
      if (m.from === "agent") {
        const timing = this._replyTiming(m);
        read = timing.read;
        s.typing = true;
        this._render();
        await pace(timing.typing);
        if (run !== this._run) return;
        s.typing = false;
      }
      const posted = JSON.parse(JSON.stringify(m));
      s.messages.push(posted);
      this._render();
      // In a tutor lesson the next voice line is the reader's time to read the last
      // message, so the phone doesn't hold the lesson for it.
      if (!(tutored && m === items[items.length - 1])) await pace(read);
      // A browser card with frames plays like a screen recording: Muse works
      // through the pages while the reader watches.
      const frames = posted.card && posted.card.type === "browser" && posted.card.frames;
      if (frames && frames.length > 1) {
        for (let i = 1; i < frames.length; i++) {
          if (run !== this._run) return;
          posted.card.frame = i;
          this._render();
          await pace(typeof frames[i].ms === "number" ? frames[i].ms : 1500);
        }
      }
    }
  }

  async _finish(run) {
    const s = this._s;
    s.done = true;
    if (!this._customScript) await this._postAll(s.sc.outro, run);
    if (run !== this._run) return;
    this._render();
    this.dispatchEvent(new CustomEvent("muse-simulator-complete", {
      bubbles: true, composed: true,
      detail: { setup: this._setupId, title: s.sc.title, chapter: s.sc.chapter, checks: [...s.checks].length, total: s.sc.checklist.length }
    }));
  }

  /* ---------- step engine ---------- */

  _matches(expect, act) {
    if (!expect || !act) return false;
    if (expect.kind !== act.kind) return false;
    switch (expect.kind) {
      case "tab": return expect.id === act.id;
      case "chip": return Array.isArray(expect.values) ? expect.values.includes(act.value) : expect.value === act.value;
      case "button": return expect.id === act.id;
      case "decision": return expect.card === act.card && expect.want === act.want;
      case "idea": return expect.id === act.id && expect.want === act.want;
      case "drawer": return true;
      case "menu": return true;
      case "nav": return expect.id === act.id;
      case "setrow": return expect.id === act.id;
      case "toggle": return expect.id === act.id && expect.want === act.want;
      case "space": case "share": case "publish": case "delete": return !expect.id || expect.id === act.id;
    }
    return false;
  }

  async _try(act) {
    const s = this._s;
    if (s.done) return false;
    const t0 = Date.now();
    while ((s.busy || !this._cur()) && Date.now() - t0 < 20000) await this._pace(120);
    if (s.busy) return false;
    const step = this._cur();
    if (!step || !step.expect) return false;
    if (this._matches(step.expect, act)) { await this._complete(step, act); return true; }
    if (step.expect.kind === "decision" && act.kind === "decision" && step.expect.card === act.card && step.onWrong) {
      s.busy = true;
      await this._postAll(step.onWrong, this._run);
      s.busy = false;
      this._render();
      return false;
    }
    return false;
  }

  async _complete(step, act) {
    const s = this._s, run = this._run;
    s.busy = true;
    if (act.kind === "chip" || act.kind === "say") {
      const chip = (step.chips || []).find(c => c.value === act.value);
      const label = step.userText || (chip && chip.label);
      if (label) s.messages.push({ from: "user", text: label });
    }
    if (act.kind === "decision") s.resolved[act.card] = act.want;
    if (act.kind === "idea") s.ideaState[act.id] = act.want;
    if (step.check != null) s.checks.add(step.check);
    if (step.log) s.activity.unshift({ when: "Just now", text: step.log });
    if (step.apply) {
      const a = step.apply;
      if (a.setName && act.kind === "chip") { const nm = a.setName[act.value]; if (nm) s.agentName = nm; }
      if (a.addGoal) { s.world.goals.push(a.addGoal); s.activity.unshift({ when: "Just now", text: "Created goal: " + a.addGoal.title }); }
      if (a.addLibrary) this._addLibrary(a.addLibrary);
      if (a.updateSpace) this._updateSpace(a.updateSpace);
      if (a.deleteSpace) this._deleteSpace(String(a.deleteSpace));
      if (a.connect) {
        const c = s.world.connectors.find(x => x.id === a.connect);
        if (c) { c.state = "connected"; s.activity.unshift({ when: "Just now", text: "Connected " + c.name }); }
      }
    }
    s.guide = step.guide || null;
    s.nudge = null;
    this._render();
    if (step.say && step.say.length) await this._postAll(step.say, run);
    if (run !== this._run) { s.busy = false; return; }
    if (step.goto) { s.view = step.goto; this._render(); }
    if (!this._tutored()) await this._pace(200);
    s.busy = false;
    if (run !== this._run) return;
    this._startStep(s.stepIdx + 1, run);
  }

  _nudge(step) {
    const s = this._s;
    const now = Date.now();
    if (this._lastNudge && now - this._lastNudge < 1600) return;
    this._lastNudge = now;
    s.nudge = step.nudge || "Not quite. Try the next move in this setup.";
    s.messages.push({ from: "sys", text: s.nudge });
    this._render();
  }

  /* ---------- interactions ---------- */

  _onClick(e) {
    const t = e.target.closest("[data-action]");
    if (!t) return;
    const action = t.getAttribute("data-action");
    const s = this._s;
    if (action === "reset") { this.reset(); return; }
    if (action === "dismiss-done") { s.doneSeen = true; s.view = "chat"; this._render(); return; }
    if (action === "close-sheet") { s.sheet = null; s.dataNote = ""; this._render(); return; }
    if (action === "toggle-goals") { s.goalsOpen = !s.goalsOpen; this._render(); return; }
    if (action === "open-drawer" || action === "open-menu") {
      if (action === "open-drawer") s.drawer = true; else { s.menu = true; s.drawer = false; }
      this._render();
      const stp = this._cur();
      const kind = action === "open-menu" ? "menu" : "drawer";
      if (stp && stp.expect && stp.expect.kind === kind) this._try({ kind });
      return;
    }
    if (action === "close-drawer") { s.drawer = false; this._render(); return; }
    if (action === "close-view") {
      s.menu = false; s.sheet = null; s.dataNote = "";
      if (s.view === "space") { s.view = "library"; s.space = null; }
      else if (this._isSheetView(s.view)) s.view = "chat";
      this._render();
      return;
    }
    if (action === "drawer-main") { if (this._explore) this._switchChat("main"); return; }
    if (action === "drawer-search") {
      if (!this._explore) return;
      s.stubTitle = "Search"; s.view = "stub"; s.drawer = false; s.menu = false; this._render(); return;
    }
    if (action === "drawer-new") {
      if (!this._explore) return;
      const fresh = [{ from: "agent", text: "New chat. What should we take on?" }];
      if (s.chatStore) s.chatStore.main = fresh;
      s.messages = fresh; s.exploreChat = "main"; s.view = "chat"; s.drawer = false; s.menu = false; s.sheet = null; s.typing = false; this._botToken++;
      this._render(); return;
    }
    if (action === "drawer-chat") { if (this._explore) this._switchChat(t.getAttribute("data-id")); return; }
    if (action === "drawer-nav") {
      if (!this._explore) return;
      const id = t.getAttribute("data-id");
      s.view = id; s.drawer = false; s.menu = false; s.sheet = null; this._render();
      this._try({ kind: "nav", id }).then(ok => {
        if (!ok && ["chat", "feed", "ideas", "goals", "library"].includes(id)) this._try({ kind: "tab", id });
      });
      return;
    }
    if (action === "setrow") {
      const id = t.getAttribute("data-id");
      if (id === "appearance") {
        const cur = (this.getAttribute("theme") || "auto").toLowerCase();
        this.setAttribute("theme", cur === "dark" ? "light" : "dark");
        this._render();
        this._try({ kind: "setrow", id });
        return;
      }
      if (id === "space-create") { this._startSpaceChat(); this._try({ kind: "setrow", id }); return; }
      if (id === "connectors") s.view = "connectors";
      else if (id === "general") s.view = "general";
      else if (id === "data") s.view = "data";
      else { s.stubTitle = t.getAttribute("data-title") || "This screen"; s.view = "stub"; }
      s.sheet = null; s.menu = false;
      this._render();
      this._try({ kind: "setrow", id });
      return;
    }
    if (action === "screen-back") {
      s.view = t.getAttribute("data-id") || "settings";
      s.sheet = null;
      this._render();
      return;
    }
    if (action === "data-note") {
      s.dataNote = t.getAttribute("data-id") || "";
      s.sheet = "data-note";
      this._render();
      return;
    }
    if (action === "toggle") {
      const id = t.getAttribute("data-id");
      const step = this._cur();
      const exp = step && step.expect;
      if (exp && exp.kind === "toggle" && exp.id === id) {
        const want = exp.want || "off";
        if (id === "improve-models") s.improveModels = want === "on";
        this._render();
        this._try({ kind: "toggle", id, want });
        return;
      }
      if (id === "improve-models") s.improveModels = !s.improveModels;
      this._render();
      return;
    }
    if (action === "new-space") { this._startSpaceChat(); return; }
    if (action === "pin-space") {
      if (s.space) { s.space.pinned = !s.space.pinned; this._render(); }
      return;
    }
    if (action === "share-space") {
      if (!s.space) return;
      s.sheet = "share"; this._render();
      this._try({ kind: "share", id: s.space.id });
      return;
    }
    if (action === "share-connection") {
      if (s.space) {
        s.space.sharedWithConnection = true;
        s.activity.unshift({ when: "Just now", text: "Shared " + s.space.title + " with a connection" });
        this._render();
      }
      return;
    }
    if (action === "publish-space") {
      const li = s.space;
      if (!li || li.kind === "stores" || li.id !== t.getAttribute("data-id")) return;
      li.published = { version: li.version || 1, url: "https://muse.example/p/" + li.id };
      s.activity.unshift({ when: "Just now", text: "Published " + li.title + " (version " + li.published.version + ")" });
      this._render();
      this._try({ kind: "publish", id: li.id });
      return;
    }
    if (action === "delete-space-ask") {
      if (s.space) { s.sheet = "delete"; this._render(); }
      return;
    }
    if (action === "delete-space") {
      const id = t.getAttribute("data-id");
      const li = this._spaceById(id);
      if (!li) return;
      s.activity.unshift({ when: "Just now", text: "Deleted " + li.title });
      this._deleteSpace(id);
      this._render();
      this._try({ kind: "delete", id });
      return;
    }
    if (action === "open-space") {
      const id = t.getAttribute("data-id");
      const li = this._spaceById(id);
      if (!li) return;
      s.space = li; s.view = "space"; s.sheet = null; s.menu = false; s.drawer = false;
      this._render();
      this._try({ kind: "space", id });
      return;
    }
    if (action === "stub-back") { s.view = "chat"; this._render(); return; }
    if (action === "toast") { this._toast(t.getAttribute("data-text") || "Not part of this practice phone."); return; }
    if (action === "conn-tab") { s.connTab = t.getAttribute("data-id") === "connected" ? "connected" : "available"; this._render(); return; }
    if (action === "tab") {
      const id = t.getAttribute("data-id");
      s.view = id; s.sheet = null; s.menu = false;
      this._render();
      this._try({ kind: "tab", id });
      return;
    }
    if (action === "chip") {
      const value = t.getAttribute("data-value"), label = t.getAttribute("data-label");
      const step = this._cur();
      if (step && step.expect && step.expect.kind === "chip" && step.expect.value === value) { this._try({ kind: "chip", value }); return; }
      s.messages.push({ from: "user", text: label });
      this._render();
      this._try({ kind: "chip", value });
      return;
    }
    if (action === "decision") {
      const card = t.getAttribute("data-card"), want = t.getAttribute("data-want");
      const step = this._cur();
      const exp = step && step.expect;
      if (exp && exp.kind === "decision" && exp.card === card && (exp.want === want || step.onWrong)) {
        this._try({ kind: "decision", card, want }).then(ok => { if (ok) this._render(); });
        return;
      }
      // Choosing the other way on the card the lesson is waiting on would leave it
      // with no buttons and no way forward, so say what the lesson needs instead.
      if (exp && exp.kind === "decision" && exp.card === card) {
        this._nudge({ nudge: "For this lesson, tap " + (exp.want === "allow" ? "Allow" : "Deny") + " on this card." });
        return;
      }
      s.resolved[card] = want;
      this._render();
      return;
    }
    if (action === "idea") {
      const id = t.getAttribute("data-id"), want = t.getAttribute("data-want");
      const step = this._cur();
      const exp = step && step.expect;
      if (exp && exp.kind === "idea" && exp.id === id && exp.want === want) {
        this._try({ kind: "idea", id, want });
        return;
      }
      if (exp && exp.kind === "idea" && exp.id === id) {
        this._nudge({ nudge: "For this lesson, " + (exp.want === "accept" ? "accept" : "dismiss") + " this one." });
        return;
      }
      s.ideaState[id] = want;
      this._render();
      return;
    }
    if (action === "button") {
      const id = t.getAttribute("data-id");
      if (id === "open-connectors") { s.view = "connectors"; this._render(); this._try({ kind: "button", id }); return; }
      if (id === "review-draft") { s.sheet = "email"; this._render(); this._try({ kind: "button", id }); return; }
      if (id === "open-activity") { s.sheet = "activity"; this._render(); this._try({ kind: "button", id }); return; }
      if (id === "shorten-draft") { s.shortened = true; this._render(); this._try({ kind: "button", id }); return; }
      if (id === "approve-send") { s.sheet = null; this._render(); this._try({ kind: "button", id }); return; }
      this._try({ kind: "button", id });
      return;
    }
    if (action === "send") { this._sendTyped(); return; }
  }

  /**
   * The scripted line a typed message completes, when the current beat is waiting for one.
   * @param {object} step
   * @param {string} text
   */
  _chipMatch(step, text) {
    const want = String(text || "").trim().toLowerCase();
    if (!want || !step || !step.expect) return null;
    if (step.expect.kind !== "chip" && step.expect.kind !== "say") return null;
    const squash = t => String(t || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
    if (step.userText && squash(step.userText) === squash(want)) {
      return { value: step.expect.value || (Array.isArray(step.expect.values) ? step.expect.values[0] : want) };
    }
    // A typed line counts as a chip only when it is that chip's own words. A
    // looser match posts text the reader never wrote.
    const norm = t => String(t || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
    return (step.chips || []).find(c => norm(c.label) === norm(want)) || null;
  }

  /** Sizes the composer to its text; the CSS max-height (4 lines) makes it scroll past that. */
  _growComposer(input) {
    input.style.height = "auto";
    const box = input.offsetHeight - input.clientHeight;
    input.style.height = input.scrollHeight + box + "px";
  }

  _sendTyped() {
    const input = this.shadowRoot.querySelector("#composer-input");
    if (!input) return;
    const text = (input.value || "").trim();
    if (!text) return;
    input.value = "";
    this._growComposer(input);
    const step = this._cur();
    const hit = this._chipMatch(step, text);
    // Only the line the step is waiting for moves the lesson. Another line, even one
    // of the other chips, is an ordinary message, and the step's hint says what it wants.
    if (hit && this._matches(step.expect, { kind: "chip", value: hit.value })) { this._try({ kind: "chip", value: hit.value }); return; }
    if (hit && step && step.expect && step.expect.kind === "chip") {
      // Show the line, then the hint. Muse does not also chat back, which would read as approval.
      this._s.messages.push({ from: "user", text });
      this._s.view = "chat";
      this._nudge(step);
      return;
    }
    this._exploreUserSend(text);
  }

  _switchChat(id) {
    const s = this._s;
    if (!s.chatStore || !s.chatStore[id]) return;
    s.messages = s.chatStore[id];
    s.exploreChat = id; s.view = "chat"; s.drawer = false; s.menu = false; s.sheet = null; s.typing = false;
    this._botToken++;
    this._render();
  }

  _exploreUserSend(text) {
    const s = this._s;
    s.messages.push({ from: "user", text });
    s.view = "chat";
    this._render();
    this._botChain(text);
  }

  _botChain(userText) {
    const s = this._s;
    const token = ++this._botToken;
    const chatId = s.exploreChat;
    const mine = s.messages[s.messages.length - 1];
    const alive = () => this._s === s && this._botToken === token && s.exploreChat === chatId;
    const t = String(userText || "").toLowerCase();
    let emoji = "\uD83D\uDC40";
    if (/thank|great|awesome|nice|perfect/.test(t)) emoji = "\uD83D\uDE0A";
    else if (/\?$/.test(t.trim()) || /^(what|how|why|when|can|do|is)\b/.test(t)) emoji = "\uD83E\uDD14";
    else if (/\b(hello|hi|hey)\b/.test(t)) emoji = "\uD83D\uDC4B";
    else if (/money|price|cost|buy|shop/.test(t)) emoji = "\uD83E\uDD11";
    else if (/mail|inbox/.test(t)) emoji = "\uD83D\uDCEC";
    else if (/goal/.test(t)) emoji = "\uD83C\uDFAF";
    else if (/grocer|food/.test(t)) emoji = "\uD83D\uDED2";
    const shorts = ["On it.", "Good call.", "You got it.", "Sure thing.", "Let me take that on."];
    const short = shorts[Math.floor(Math.random() * shorts.length)];
    setTimeout(() => { if (!alive()) return; mine.react = emoji; this._render(); }, 900);
    museSimEnsureBot(() => {
      setTimeout(() => { if (!alive()) return; s.typing = true; this._render(); }, 1200);
      setTimeout(() => { if (!alive()) return; s.typing = false; s.messages.push({ from: "agent", text: short }); this._render(); }, 3000);
      museSimBotReply(userText, long => {
        setTimeout(() => { if (!alive()) return; s.typing = true; this._render(); }, 4600);
        setTimeout(() => { if (!alive()) return; s.typing = false; s.messages.push({ from: "agent", text: long }); this._render(); }, 7200);
      });
    });
  }

  /* ---------- rendering ---------- */

  _instruction(step) {
    const s = this._s;
    if (s.done || this._explore) return null;
    if (!step) return "Watch the chat. Your first move comes up in a moment.";
    const list = MUSE_SIM_INSTRUCT[this._setupId] || [];
    return list[s.stepIdx] || step.nudge || "Follow the pulsing highlight in the app.";
  }

  /**
   * How to show a library item as a space, or null when it is only a listing.
   * `html` is inline markup. `src` is a hosted http(s) page. Both run sandboxed:
   * no access to the host page, and a hosted page keeps its own storage only
   * when it lives on a different origin than this one.
   * @param {{ html?: string, src?: string }} li
   */
  _spaceFrame(li) {
    if (!li) return null;
    if (typeof li.html === "string" && li.html) {
      return { sandbox: "allow-scripts allow-forms", attr: `srcdoc="${esc(li.html)}"` };
    }
    if (typeof li.src === "string" && li.src) {
      let u;
      try { u = new URL(li.src, document.baseURI); } catch (e) { return null; }
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      const sandbox = "allow-scripts allow-forms allow-popups" + (u.origin !== window.location.origin ? " allow-same-origin" : "");
      return { sandbox, attr: `src="${esc(u.href)}"` };
    }
    return null;
  }

  /** Creating a space starts in Chat, with the start of the request typed for the reader to finish. */
  _startSpaceChat() {
    const s = this._s;
    s.view = "chat"; s.menu = false; s.sheet = null; s.drawer = false; s.space = null;
    s.prefill = "I want to create a space about ";
    this._render();
  }

  /* ---------- spaces ---------- */

  /** A library item that carries a page is a Space. */
  _isSpace(li) { return !!this._spaceFrame(li); }

  /** The Spaces in this phone's library, pinned first. */
  _spaces() {
    const list = this._s.world.library.filter(li => this._isSpace(li));
    return [...list.filter(x => x.pinned), ...list.filter(x => !x.pinned)];
  }

  _spaceById(id) { return this._s.world.library.find(x => x.id === id && this._isSpace(x)) || null; }

  /** Adds a library item. A Space starts as a page at version 1, in the sidebar. */
  _addLibrary(item) {
    const li = JSON.parse(JSON.stringify(item));
    if (li.html || li.src) {
      if (li.kind !== "stores") li.kind = "page";
      if (li.sidebar == null) li.sidebar = true;
      if (!li.version) li.version = 1;
    }
    this._s.world.library.push(li);
  }

  /**
   * Edits a Space in place, the way a chat request does: same Space, new version.
   * `{ id, html?, src?, title?, icon?, kind?, sidebar?, meta? }`
   */
  _updateSpace(spec) {
    const li = this._spaceById(String(spec && spec.id));
    if (!li) return;
    const changed = spec.html != null || spec.src != null;
    for (const k of ["html", "src", "title", "icon", "kind", "sidebar", "meta"]) if (spec[k] != null) li[k] = spec[k];
    if (li.kind !== "stores") li.kind = "page";
    if (changed) { li.version = (li.version || 1) + 1; if (spec.meta == null) delete li.meta; }
    if (this._s.space === li) this._s.space = li;
  }

  /** Deleting is permanent: the Space, what it stored, its hosting, and any public share. */
  _deleteSpace(id) {
    const s = this._s;
    const i = s.world.library.findIndex(x => x.id === id && this._isSpace(x));
    if (i < 0) return;
    s.world.library.splice(i, 1);
    if (s.space && s.space.id === id) { s.space = null; if (s.view === "space") s.view = "library"; }
    if (s.sheet === "share" || s.sheet === "delete") s.sheet = null;
  }

  /** Spaces that sit in the sidebar. A Space moved to Library-only is left out. */
  _sidebarSpaces() { return this._spaces().filter(x => x.sidebar !== false); }

  _spaceKindLabel(li) { return li.kind === "stores" ? "Stores information" : "Page"; }

  _spaceMetaText(li) {
    const bits = [li.meta || ("Version " + (li.version || 1))];
    if (li.published) bits.push(li.published.version === (li.version || 1) ? "Published" : "Published, changes not shared");
    return bits.join(" · ");
  }

  /** The chat card Muse shows when it finishes building: open it from here. */
  _spaceCardHtml(card) {
    const li = this._spaceById(card.id);
    if (!li) return `<div class="card"><h4>🧩 ${esc(card.title || "Space")}</h4><div class="sub">This Space is gone.</div></div>`;
    return `<div class="card spacechat" data-target="card-${esc(card.id)}"><h4>${esc(li.icon)} ${esc(card.title || li.title)}</h4>
      <div class="sub">${esc(card.body || this._spaceKindLabel(li))}</div>
      <div class="btnrow"><button class="btn primary" data-action="open-space" data-id="${esc(li.id)}" data-target="space-${esc(li.id)}">Open</button></div></div>`;
  }

  /**
   * How to show a library item as a space, or null when it is only a listing.
   * `html` is inline markup. `src` is a hosted http(s) page. Both run sandboxed:
   * no access to the host page, and a hosted page keeps its own storage only
   * when it lives on a different origin than this one. A Space that stores
   * information gets `window.muse` (get, set, remove, all) in inline html.
   * @param {{ html?: string, src?: string, kind?: string }} li
   */
  _spaceFrame(li) {
    if (!li) return null;
    if (typeof li.html === "string" && li.html) {
      const doc = li.kind === "stores" ? withBridge(li.html) : li.html;
      return { sandbox: "allow-scripts allow-forms", attr: `srcdoc="${esc(doc)}"` };
    }
    if (typeof li.src === "string" && li.src) {
      let u;
      try { u = new URL(li.src, document.baseURI); } catch (e) { return null; }
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      const sandbox = "allow-scripts allow-forms allow-popups" + (u.origin !== window.location.origin ? " allow-same-origin" : "");
      return { sandbox, attr: `src="${esc(u.href)}"` };
    }
    return null;
  }

  /**
   * A message from the open Space's page. Only a Space that stores information is
   * answered, only from its own frame, and what it saves stays in this phone.
   */
  _spaceMessage(e) {
    const s = this._s;
    const m = e && e.data;
    if (!s || !m || m.muse !== "space" || s.view !== "space" || !s.space) return;
    const frame = this.shadowRoot && this.shadowRoot.querySelector("iframe.spaceframe");
    if (!frame || e.source !== frame.contentWindow) return;
    const reply = (extra) => { try { e.source.postMessage(Object.assign({ muse: "reply", id: m.id }, extra), "*"); } catch (err) {} };
    const li = s.space;
    if (li.kind !== "stores") return reply({ error: "This Space is a page. It does not store information." });
    if (!li.data || typeof li.data !== "object") li.data = {};
    const key = String(m.key == null ? "" : m.key);
    if (["__proto__", "constructor", "prototype"].includes(key)) return reply({ error: "That name cannot be used." });
    if (m.op === "all") return reply({ value: JSON.parse(JSON.stringify(li.data)) });
    if (m.op === "get") return reply({ value: Object.prototype.hasOwnProperty.call(li.data, key) ? li.data[key] : null });
    if (m.op === "remove") { delete li.data[key]; return reply({ value: true }); }
    if (m.op === "set") {
      let text;
      try { text = JSON.stringify(m.value); } catch (err) { return reply({ error: "That value cannot be saved." }); }
      if (text == null || text.length > 100000) return reply({ error: "That value is too big to save." });
      li.data[key] = JSON.parse(text);
      return reply({ value: true });
    }
    reply({ error: "Unknown request." });
  }

  /** A space opened full screen over the Library, with its page in a sandboxed iframe. */
  _spaceViewHtml() {
    const s = this._s;
    const sp = s.space || {};
    const fr = this._spaceFrame(sp);
    return `<div class="spaceview" role="dialog" aria-label="${esc(sp.title || "Space")}"><div class="subhead"><button class="back" data-action="close-view" aria-label="Back to Library">${MUSE_SIM_ICONS.back}</button><h2>${esc(sp.title || "Space")}</h2>
        <span class="kindbadge">${esc(this._spaceKindLabel(sp))}</span>
        <span class="spaceacts"><button class="pillbtn${sp.pinned ? " blue" : ""}" data-action="pin-space" data-id="${esc(sp.id)}" aria-pressed="${sp.pinned ? "true" : "false"}">${sp.pinned ? "Pinned" : "Pin"}</button>
        <button class="pillbtn" data-action="share-space" data-id="${esc(sp.id)}" data-target="share-${esc(sp.id)}">Share</button>
        <button class="pillbtn" data-action="delete-space-ask" data-id="${esc(sp.id)}" data-target="delete-${esc(sp.id)}">Delete</button></span></div>
      <div class="spacestatus">${esc(this._spaceMetaText(sp))}</div>
      ${fr ? `<iframe class="spaceframe" title="${esc(sp.title || "Space")}" sandbox="${fr.sandbox}" ${fr.attr}></iframe>` : ""}</div>`;
  }

  /** The Share sheet: a public link for a page, connection sharing for either kind. */
  _shareSheetHtml() {
    const li = this._s.space;
    if (!li) return `<div class="sheet"></div>`;
    const stores = li.kind === "stores";
    const cur = li.version || 1;
    const pub = li.published;
    let body;
    if (stores) {
      body = `<div class="meta"><b>A Space that stores information cannot get a public link.</b> Its data stays private in your Muse, on purpose. To show it to people, share it with a connection, or show it yourself in person or with screenshots.</div>`;
    } else if (pub) {
      const stale = pub.version !== cur;
      body = `<div class="meta">Published: <b>${esc(pub.url)}</b><br>${stale ? `This link shows version ${pub.version}. The Space is now version ${cur}, so the link is out of date. Publishing again needs a fresh approval.` : "This link shows the Space as it is now. After a fix, publish again."}</div>
        <div class="meta">Check what is about to be shared for private information first.</div>
        <button class="btn primary" data-action="publish-space" data-id="${esc(li.id)}" data-target="btn-publish-space">${stale ? "Approve and publish the update" : "Approve and publish again"}</button>`;
    } else {
      body = `<div class="meta">Anyone with the link can open this page. A published page is a snapshot of how it looks now. It does not update itself, so after a fix you publish again. Every publish needs your approval.</div>
        <div class="meta">Check what is about to be shared for private information first.</div>
        <button class="btn primary" data-action="publish-space" data-id="${esc(li.id)}" data-target="btn-publish-space">Approve and publish</button>`;
    }
    const conn = li.sharedWithConnection
      ? `<div class="meta">✓ Shared with a connection. It opens this Space under that connection's rules. Nothing is published.</div>`
      : `<button class="btn" data-action="share-connection" data-id="${esc(li.id)}">Share with a connection</button>`;
    return `<div class="sheet open over"><div class="panel" role="dialog" aria-label="Share ${esc(li.title)}">
      <h3>Share ${esc(li.title)}</h3>${body}${conn}
      <button class="btn" data-action="close-sheet">Close</button></div></div>`;
  }

  _deleteSheetHtml() {
    const li = this._s.space;
    if (!li) return `<div class="sheet"></div>`;
    return `<div class="sheet open over"><div class="panel" role="dialog" aria-label="Delete ${esc(li.title)}">
      <h3>Delete ${esc(li.title)}?</h3>
      <div class="meta">This is permanent. It removes the Space, everything stored in it, its hosting, and any public share. There is no trash to recover it from.</div>
      <button class="btn danger" data-action="delete-space" data-id="${esc(li.id)}" data-target="btn-delete-space">Delete for good</button>
      <button class="btn" data-action="close-sheet">Keep it</button></div></div>`;
  }

  /** Views that open as a bottom sheet over the chat instead of replacing it. */
  _isSheetView(v) { return v === "settings" || v === "general" || v === "data" || v === "connectors" || v === "stub"; }

  /** The open drawer and sheet panels, keyed by what they show, with their scroll positions. */
  _overlaysBefore(root) {
    const out = {};
    const keys = this._overlayKeys || {};
    const drawer = root.querySelector(".drawer");
    if (drawer && keys.drawer) out[keys.drawer] = drawer.scrollTop;
    const panels = [...root.querySelectorAll(".phone > .sheet.open > .panel")];
    const order = [keys.top, keys.sheet].filter(Boolean);
    panels.forEach((p, i) => { if (order[i]) out[order[i]] = p.scrollTop; });
    return out;
  }

  _overlaysAfter(root, keys, before) {
    this._overlayKeys = keys;
    const still = (el, key) => {
      if (!el || !key || !(key in before)) return;
      el.classList.add("still");
      el.scrollTop = before[key];
    };
    still(root.querySelector(".drawer"), keys.drawer);
    const panels = [...root.querySelectorAll(".phone > .sheet.open > .panel")];
    [keys.top, keys.sheet].filter(Boolean).forEach((k, i) => still(panels[i], k));
  }

  _render() {
    const s = this._s, root = this.shadowRoot;
    if (!s.sc) {
      root.innerHTML = `<style>${MUSE_SIM_CSS}</style><div class="sim"><div class="unk">This setup is planned but not built yet.<br>Available setups load from the setup attribute, for example setup="ch1-first-five-minutes".</div></div>`;
      this._applyTheme();
      return;
    }
    const step = this._cur();
    // The whole phone is redrawn on every change. Keep what the reader is typing.
    const oldMain = root.querySelector("main.screen");
    const oldTop = oldMain ? oldMain.scrollTop : 0;
    const typed = root.querySelector("#composer-input");
    const keepText = typed ? typed.value : "";
    const keepFocus = !!typed && root.activeElement === typed;
    // The redraw replaces every element, so note which control had focus to put it back.
    const focusKey = root.activeElement && !keepFocus ? this._focusKey(root.activeElement) : null;
    const overlaysWere = this._overlayKeys || {};
    const sheetView = this._isSheetView(s.view);
    const base = sheetView ? "chat" : (s.view === "space" ? "library" : s.view);
    const overSheet = s.menu || sheetView;
    // An overlay that was already open must not replay its open animation (the flashing)
    // or lose its scroll position when the phone is redrawn.
    const keep = this._overlaysBefore(root);
    const overlayKeys = { drawer: s.drawer ? "drawer" : "", top: s.menu ? "menu" : (sheetView ? "view:" + s.view : ""), sheet: s.sheet ? "sheet:" + s.sheet : "" };
    root.innerHTML = `<style>${MUSE_SIM_CSS}</style>
    <div class="sim">
      <div class="phone">
        ${base === "chat" ? `<header class="app">
          <button class="rbtn" data-action="open-drawer" data-target="menu" title="Chats" aria-label="Chats">${MUSE_SIM_ICONS.burger}<span class="dot"></span></button>
          <button class="who" data-action="button" data-id="open-activity" data-target="avatar" title="Activity, Approvals, Upcoming" aria-label="Activity">
            <span class="avatar">🦉</span><span class="aname">${esc(s.agentName || "Muse")}</span>
          </button>
          <span class="rcol">
            <button class="rbtn" data-action="toast" data-text="Calls are not part of this practice phone." title="Call" aria-label="Call">${MUSE_SIM_ICONS.phone}</button>
            <button class="rbtn" data-action="toast" data-text="Invites are not part of this practice phone." title="Invite" aria-label="Invite">${MUSE_SIM_ICONS.gift}</button>
          </span>
        </header>` : ""}
        <main class="screen${base === "chat" ? " is-chat" : ""}">${this._screenHtml(step, base)}</main>
        ${base === "chat" ? this._composerHtml(step) : ""}
        <nav class="tabbar">${["chat", "feed", "ideas", "goals", "library"].map(tab =>
          `<button data-action="tab" data-id="${tab}" data-target="tab-${tab}" class="${base === tab && !overSheet ? "on" : ""}" title="${tab[0].toUpperCase() + tab.slice(1)}" aria-label="${tab[0].toUpperCase() + tab.slice(1)}"${base === tab && !overSheet ? ' aria-current="page"' : ""}>${MUSE_SIM_TAB_ICONS[tab]}</button>`).join("")}
          <button data-action="open-menu" data-target="menu-tab" class="${overSheet ? "on" : ""}" title="Menu" aria-label="Menu">${MUSE_SIM_TAB_ICONS.menu}</button>
        </nav>
        ${s.menu ? this._menuSheetHtml() : (sheetView ? this._viewSheetHtml() : (s.view === "space" ? this._spaceViewHtml() : ""))}
        ${this._sheetHtml()}
        ${s.menu || sheetView ? `<div class="sheetavatar"><span class="avatar">🦉</span><span class="aname">${esc(s.agentName || "Muse")}</span></div><button class="sheetclose show" data-action="close-view" title="Close" aria-label="Close">${MUSE_SIM_ICONS.close}</button>` : ""}
        ${this._drawerHtml()}
        ${s.toast ? `<div class="toast" role="status">${esc(s.toast)}</div>` : ""}
      </div>
    </div>`;
    this._overlaysAfter(root, overlayKeys, keep);
    this._applyTheme();
    const input = root.querySelector("#composer-input");
    if (input && keepText) {
      input.value = keepText;
      this._growComposer(input);
      if (keepFocus) { input.focus(); try { input.setSelectionRange(keepText.length, keepText.length); } catch (e) {} }
    } else if (input && keepFocus) input.focus();
    if (input && s.prefill) {
      input.value = s.prefill;
      this._growComposer(input);
      input.focus();
      try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) {}
      s.prefill = "";
    }
    this._restoreFocus(root, focusKey, overlaysWere, overlayKeys);
    this._announceNewMessages();
    const main = root.querySelector("main.screen");
    // Chat follows the newest message. A tab keeps its place across redraws and starts at the top when opened.
    if (main) main.scrollTop = base === "chat" ? main.scrollHeight : (this._lastBase === base ? oldTop : 0);
    this._lastBase = base;
    const sig = [this._setupId, s.stepIdx, [...s.checks].join(","), s.done, this._explore].join("|");
    if (sig !== this._lastSig) {
      this._lastSig = sig;
      this.dispatchEvent(new CustomEvent("muse-simulator-step", {
        bubbles: true, composed: true,
        detail: {
          setup: this._setupId, title: s.sc.title, chapter: s.sc.chapter, step: s.stepIdx,
          instruction: this._instruction(step),
          checks: s.sc.checklist.map((label, i) => ({ label, done: s.checks.has(i) })),
          done: s.done
        }
      }));
    }
  }

  /** A selector that finds the same control again after a redraw, or null. */
  _focusKey(el) {
    if (!el || !el.getAttribute) return null;
    if (el.id) return "#" + CSS.escape(el.id);
    const parts = ["data-action", "data-id", "data-target"]
      .filter(name => el.hasAttribute(name))
      .map(name => `[${name}="${CSS.escape(el.getAttribute(name))}"]`);
    return parts.length ? el.tagName.toLowerCase() + parts.join("") : null;
  }

  /**
   * Keyboard focus after a redraw: into an overlay that just opened, else back on the same
   * control, else (when that control is gone) the composer or the first button on the phone.
   */
  _restoreFocus(root, focusKey, before, after) {
    const opened = ["sheet", "top", "drawer"].find(k => after[k] && after[k] !== before[k]);
    const first = (scope) => scope && scope.querySelector("button, textarea, input, select, a[href]");
    if (opened && focusKey) {
      const scope = opened === "drawer" ? root.querySelector(".drawer")
        : opened === "sheet" ? root.querySelector(".phone > .sheet.open:last-of-type .panel")
        : root.querySelector(".phone > .sheet.open .panel");
      const target = first(scope);
      if (target) { target.focus({ preventScroll: true }); return; }
    }
    if (!focusKey) return;
    const again = root.querySelector(focusKey);
    if (again) { again.focus({ preventScroll: true }); return; }
    const fallback = root.querySelector("#composer-input") || first(root.querySelector(".phone"));
    if (fallback) fallback.focus({ preventScroll: true });
  }

  /** Reads new messages from Muse aloud to screen readers (the chat itself is redrawn whole). */
  _announceNewMessages() {
    const list = (this._s && this._s.messages) || [];
    const seen = this._announcedCount == null ? list.length : this._announcedCount;
    this._announcedCount = list.length;
    if (list.length <= seen) return;
    const said = list.slice(seen)
      .filter(m => m && m.from !== "user" && typeof m.text === "string" && m.text.trim())
      .map(m => (m.from === "agent" ? (this._s.agentName || "Muse") + ": " : "") + m.text);
    if (said.length) this._say(said.join(" "));
  }

  _say(text) {
    if (typeof window.announce === "function") { window.announce(text); return; }
    let region = document.getElementById("muse-sim-live");
    if (!region) {
      region = document.createElement("div");
      region.id = "muse-sim-live";
      region.setAttribute("role", "status");
      region.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;";
      document.body.appendChild(region);
    }
    region.textContent = "";
    setTimeout(() => { region.textContent = text; }, 50);
  }

  /**
   * A short message at the bottom of the phone for controls this practice phone does not build.
   * @param {string} text
   */
  _toast(text) {
    const s = this._s;
    s.toast = text;
    this._render();
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { if (this._s === s) { s.toast = ""; this._render(); } }, 6000);
  }

  /** The side chats drawer from the button at the top left of the chat. */
  _drawerHtml() {
    const s = this._s;
    if (!s.drawer) return "";
    const side = MUSE_SIM_EXPLORE_CHATS.filter(c => c.id !== "main");
    return `<div class="scrim" data-action="close-drawer"></div>
    <aside class="drawer" aria-label="Chats">
      <div class="d-top">
        <button class="d-search" data-action="drawer-search">${MUSE_SIM_ICONS.search}<span>Search</span></button>
        <button class="rbtn" data-action="toast" data-text="Chat options are not part of this practice phone." aria-label="More options">${MUSE_SIM_ICONS.more}</button>
      </div>
      <button class="d-row ${s.view === "chat" && s.exploreChat === "main" ? "on" : ""}" data-action="drawer-main"><span class="t">Main chat</span></button>
      <div class="d-label"><span>Side chats ${MUSE_SIM_ICONS.down.replace('class="i"', 'class="i" style="width:16px;height:16px;vertical-align:-3px"')}</span><button data-action="drawer-new" title="New chat" aria-label="New chat">${MUSE_SIM_ICONS.plus}</button></div>
      ${side.map(c => `<button class="d-row ${s.exploreChat === c.id && s.view === "chat" ? "on" : ""}" data-action="drawer-chat" data-id="${c.id}"><span class="t">${esc(c.title)}</span>${c.id === "inbox" ? '<span class="d-dot"></span>' : ""}</button>`).join("")}
      ${this._sidebarSpaces().length ? `<div class="d-label"><span>Spaces</span></div>` + this._sidebarSpaces().map(sp => `<button class="d-row" data-action="open-space" data-id="${esc(sp.id)}"><span class="t">${esc(sp.icon)} ${esc(sp.title)}</span></button>`).join("") : ""}
    </aside>`;
  }

  /** The Menu tab: a bottom sheet with the tabs, spaces, and Settings. */
  _menuSheetHtml() {
    const s = this._s;
    const tabs = [["chat", "Chat"], ["feed", "Feed"], ["ideas", "Ideas"], ["goals", "Goals"], ["library", "Library"]];
    return `<div class="sheet open"><div class="sheetscrim" data-action="close-view"></div><div class="panel menusheet" role="dialog" aria-label="Menu">
      <div class="slabel">Tabs</div>
      ${tabs.map(tn => {
        const on = s.view === tn[0];
        return `<button class="mrow ${on ? "on" : ""}" data-action="drawer-nav" data-id="${tn[0]}"><span class="sp">${MUSE_SIM_TAB_ICONS[tn[0]].replace("<svg ", '<svg class="i" ')}</span><span class="lab">${tn[1]}</span>${tn[0] === "chat" ? "" : `<span class="end">${MUSE_SIM_ICONS.more}</span>`}</button>`;
      }).join("")}
      <div class="slabel">Spaces</div>
      ${this._sidebarSpaces().length ? this._sidebarSpaces().map(sp => `<button class="mrow" data-action="open-space" data-id="${esc(sp.id)}" data-target="space-${esc(sp.id)}"><span class="sp">${esc(sp.icon)}</span><span class="lab">${esc(sp.title)}</span>${sp.pinned ? `<span class="end">📌</span>` : ""}</button>`).join("")
        : (this._spaces().length ? "" : `<button class="mrow" data-action="setrow" data-id="space-open" data-title="Family trip"><span class="sp">🧩</span><span class="lab">Family trip</span><span class="end">${MUSE_SIM_ICONS.more}</span></button>`)}
      <button class="mrow hl" data-action="setrow" data-id="space-create" data-title="Create a space"><span class="sp">${MUSE_SIM_ICONS.compose}</span><span class="lab">Create a space</span></button>
      <div class="mdiv"></div>
      <button class="mrow" data-action="setrow" data-id="report" data-title="Report an issue"><span class="sp">${MUSE_SIM_ICONS.bug}</span><span class="lab">Report an issue</span></button>
      <button class="mrow" data-action="drawer-nav" data-id="settings" data-target="settings"><span class="sp">${MUSE_SIM_ICONS.sliders}</span><span class="lab">Settings</span></button>
    </div></div>`;
  }

  /** Settings, Data controls, Connectors, and placeholder screens, all shown as a tall sheet. */
  _viewSheetHtml() {
    const s = this._s, v = s.view;
    let body = "";
    if (v === "settings") {
      const rows = [
        ["general", "sliders", "General", "General"],
        ["connectors", "grid", "Connectors", ""],
        ["wallet", "wallet", "Wallet", "Wallet"],
        ["credentials", "shield", "Secure credentials store", "Secure credentials store"],
        ["permissions", "hand", "Permissions", "Permissions"],
        ["channels", "chat", "Messaging channels", "Messaging channels"],
        ["devices", "device", "Devices", "Devices"],
        ["data", "lock", "Data controls", "Data controls"],
        ["voice", "avatar", "Voice and avatar", "Voice and avatar"],
        ["help", "help", "Help & support", "Help & support"],
        ["legal", "legal", "Legal info", "Legal info"]
      ];
      body = `<h3>Settings</h3>` + rows.map(r =>
        `<button class="mrow" data-action="setrow" data-id="${r[0]}" data-target="${r[0]}" data-title="${esc(r[3])}"><span class="sp">${MUSE_SIM_ICONS[r[1]]}</span><span class="lab">${esc(r[2])}</span><span class="end">${MUSE_SIM_ICONS.chev}</span></button>`).join("");
    } else if (v === "general") {
      const dark = this.shadowRoot.querySelector(".sim") && this.shadowRoot.querySelector(".sim").classList.contains("dark");
      body = `<div class="subhead"><button class="back" data-action="screen-back" data-id="settings" aria-label="Back">${MUSE_SIM_ICONS.back}</button><h2>General</h2></div>
        <div class="dcard"><button class="togglerow" data-action="setrow" data-id="appearance" role="switch" aria-checked="${dark ? "true" : "false"}">
          <span>Dark mode</span><span class="switch${dark ? " on" : ""}" aria-hidden="true"><i></i></span></button></div>`;
    } else if (v === "data") {
      body = this._dataHtml();
    } else if (v === "connectors") {
      body = this._connectorsHtml();
    } else {
      body = `<div class="subhead"><button class="back" data-action="stub-back" aria-label="Back">${MUSE_SIM_ICONS.back}</button><h2>${esc(s.stubTitle || "Screen")}</h2></div>
        <div class="stubbox"><div class="big">🧩</div><h4>${esc(s.stubTitle || "This screen")}</h4>
        <p>This screen is not built in the practice phone. In the real app it is fully there. The lessons use Chat, Feed, Ideas, Goals, Library, Connectors, Data controls, and Activity.</p>
        <button class="bigbtn" data-action="stub-back" style="align-self:center">Back to chat</button></div>`;
    }
    return `<div class="sheet open tall"><div class="sheetscrim" data-action="close-view"></div><div class="panel" role="dialog" aria-label="${esc(v === "stub" ? s.stubTitle : v)}">${body}</div></div>`;
  }

  _connectorsHtml() {
    const s = this._s;
    const list = s.world.connectors;
    const tab = s.connTab === "connected" ? "connected" : "available";
    const shown = list.filter(c => (c.state === "connected") === (tab === "connected"));
    const head = `<div class="subhead"><button class="back" data-action="screen-back" data-id="settings" aria-label="Back">${MUSE_SIM_ICONS.back}</button><h2>Connectors</h2></div>
      <div class="search">${MUSE_SIM_ICONS.search}<span>Search</span></div>
      <div class="seg" role="tablist"><span class="${tab === "available" ? "on" : ""}" data-action="conn-tab" data-id="available" role="tab">Available</span><span class="${tab === "connected" ? "on" : ""}" data-action="conn-tab" data-id="connected" role="tab">Connected</span></div>`;
    if (!list.length) return head + this._emptyHtml("🔌", "No connectors in this setup", "In the real app, this is where you connect Gmail, your calendar, and the other services your agent can use.");
    const featured = tab === "available" ? `<div class="slabel">Featured</div><div class="featured">
        <div class="fcard"><span class="fic">💳</span><b>Finances</b><span>Securely connect to institutions to access balances.</span></div>
        <div class="fcard"><span class="fic">💬</span><b>Messenger</b><span>Remember past conversations, keep track of plans.</span></div>
        <div class="fcard"><span class="fic">❤️</span><b>Health</b><span>Track weight, blood pressure, and sleep.</span></div></div>` : "";
    const rows = shown.length ? `<div class="slabel"><span>Productivity</span></div><div>${shown.map(c =>
      `<div class="conn"><span class="ic">${esc(c.icon)}</span><h4>${esc(c.name)}</h4>
        ${c.state === "connected" ? `<span class="state">Connected</span>`
          : `<button class="link" data-action="button" data-id="connect-${c.id}" data-target="connect-${c.id}">View</button>`}</div>`).join("")}</div>`
      : `<div class="emptystate"><h4>Nothing connected yet</h4><p>Connectors you link will show up here.</p></div>`;
    return head + featured + rows;
  }

  /**
   * The Data controls screen, including the switch that shares chats for model improvement.
   */
  _dataHtml() {
    const s = this._s;
    const on = !!s.improveModels;
    const name = s.agentName || "Muse";
    const row = (id, label) =>
      `<button class="grouprow" data-action="data-note" data-id="${id}"><span>${label}</span><span class="end">${MUSE_SIM_ICONS.chev}</span></button>`;
    return `<div class="subhead"><button class="back" data-action="screen-back" data-id="settings" title="Back" aria-label="Back">${MUSE_SIM_ICONS.back}</button><h2>Data controls</h2></div>
      <div class="dcard"><div class="prow"><span class="pic">${MUSE_SIM_ICONS.shield}</span><div>
        <div class="privacy-title">Your privacy is important to us</div>
        <p class="privacy-body">Learn about the steps we take to keep your information private and secure. <button class="textlink" data-action="data-note" data-id="learn">Learn more</button></p>
      </div></div></div>
      <div class="dcard"><button class="togglerow" data-action="toggle" data-id="improve-models" data-target="improve-models" role="switch" aria-checked="${on ? "true" : "false"}">
        <span>Help improve our AI models</span><span class="switch${on ? " on" : ""}" aria-hidden="true"><i></i></span>
      </button></div>
      <p class="fine">Allow us to use your interactions with Muse to develop and improve AI at Meta.</p>
      <div class="dcard group">
        ${row("import", "Import memory")}
        ${row("download", "Export your information")}
      </div>
      <div class="dcard"><button class="resetrow" data-action="data-note" data-id="reset">Reset ${esc(name)}</button></div>
      <p class="fine">Permanently deletes your Muse data, including chat history, files and active tasks.</p>`;
  }

  _emptyHtml(icon, title, body) {
    return `<div class="emptystate"><span class="es-ic">${icon}</span><h4>${esc(title)}</h4><p>${esc(body)}</p></div>`;
  }

  /**
   * The main area for a tab.
   * @param {object | null} step
   * @param {string} v - chat, feed, ideas, goals, or library
   */
  _screenHtml(step, v) {
    const s = this._s;
    const more = (text) => `<button class="more" data-action="toast" data-text="${esc(text)}" aria-label="More options">${MUSE_SIM_ICONS.more}</button>`;
    if (v === "chat") {
      if (!s.messages.length && !s.typing) return this._emptyHtml("🦉", "This chat is empty", "Nothing has happened in this chat yet, on purpose. When a conversation starts, the messages appear right here.");
      return s.messages.map(m => this._msgHtml(m)).join("") +
        (s.typing ? `<div class="typing"><i></i><i></i><i></i></div>` : "");
    }
    if (v === "feed") {
      const prompt = `<div class="promptcard"><span class="kick">Your feed prompt</span>
        <p>Make me a feed about my interests. Keep the tone clear and direct.</p>
        <div class="btnrow"><button class="pillbtn" data-action="toast" data-text="Editing the feed prompt is not part of this practice phone.">Edit</button><button class="pillbtn blue" data-action="toast" data-text="Generating a feed is not part of this practice phone.">Generate</button></div></div>`;
      return `<div class="screenhead">Feed</div>` + prompt +
        (s.world.feed.length ? s.world.feed.map(p =>
          `<div class="post"><div class="ph"><span class="ic">${esc(p.icon || "📰")}</span><h4>${esc(p.title)}</h4><span class="ago">${esc(p.when || "now")}</span>${more("Post options are not part of this practice phone.")}</div>
            <p>${esc(p.body)}</p>
            <div class="acts"><span>${MUSE_SIM_ICONS.heart.replace('class="i"', 'class="i" style="width:18px;height:18px;vertical-align:-4px"')}</span><span>${esc(p.kicker || "")}</span></div></div>`).join("")
          : this._emptyHtml("📰", "Nothing on your Feed yet", "In the real app, short posts your agent writes for you, like morning briefings and finished work, land here."));
    }
    if (v === "ideas") {
      return `<div class="screenhead">Ideas</div>` +
        (s.world.ideas.length ? s.world.ideas.map(it => {
          const st = s.ideaState[it.id];
          return `<div class="idea ${st ? "gone" : ""}"><div class="top"><span class="ic">${esc(it.icon)}</span><div class="body"><h4>${esc(it.title)}</h4><p>${esc(it.body)}</p></div>${more("Idea options are not part of this practice phone.")}</div>
          ${st ? `<div class="resolved ${st === "accept" ? "ok" : "no"}">${st === "accept" ? "✓ Accepted" : "Dismissed"}</div>`
               : `<div class="btnrow"><button class="btn small" data-action="idea" data-id="${it.id}" data-want="dismiss">Dismiss</button><button class="btn small primary" data-action="idea" data-id="${it.id}" data-want="accept" data-target="idea-${it.id}-accept">Accept</button></div>`}
          </div>`;
        }).join("") : this._emptyHtml("💡", "No ideas right now", "In the real app, your agent adds offers here when it spots something it can take on for you."));
    }
    if (v === "goals") {
      return `<div class="headrow"><div class="screenhead">Goals</div><span class="acts"><button class="roundbtn" data-action="toast" data-text="Goal options are not part of this practice phone." aria-label="More options">${MUSE_SIM_ICONS.more}</button></span></div>` +
        (s.world.goals.length ? `<div class="grouphead"><i></i>Tracking</div>` + s.world.goals.map(g =>
          `<div class="goal ${g.done ? "done" : ""}"><span class="box">${g.done ? "✓" : ""}</span><div class="body"><h4>${esc(g.title)}</h4><p>${esc(g.sub || "")}</p></div>${more("Goal options are not part of this practice phone.")}</div>`).join("")
          : this._emptyHtml("🎯", "No goals yet", "This screen starts blank, the way a brand new account does. Create your first goal below.")) +
        `<button class="bigbtn" data-action="button" data-id="create-goal" data-target="create-goal">+ Create a goal</button>`;
    }
    if (v === "library") {
      return `<div class="headrow"><div class="screenhead">Spaces ${MUSE_SIM_ICONS.down.replace('class="i"', 'class="i" style="width:18px;height:18px;vertical-align:2px;color:var(--muted)"')}</div><span class="acts">
          <button class="roundbtn" data-action="toast" data-text="Space options are not part of this practice phone." aria-label="More options">${MUSE_SIM_ICONS.more}</button>
          <button class="roundbtn blue" data-action="new-space" data-target="space-new" aria-label="Create a space">${MUSE_SIM_ICONS.plus}</button></span></div>` +
        `<div class="recent">Recent</div>` +
        (s.world.library.length ? s.world.library.map(li =>
          `<div class="spacecard${this._spaceFrame(li) ? " open" : ""}"${this._spaceFrame(li) ? ` role="button" tabindex="0" data-action="open-space" data-id="${esc(li.id)}" data-target="space-${esc(li.id)}"` : ""}><div class="prev">${esc(li.icon)}</div><div class="meta"><span class="th">${esc(li.icon)}</span><div><h4>${esc(li.title)}${this._isSpace(li) ? ` <span class="kindbadge">${esc(this._spaceKindLabel(li))}</span>` : ""}</h4><p>${esc(this._isSpace(li) ? this._spaceMetaText(li) : (li.meta || ""))}</p></div></div></div>`).join("")
          : this._emptyHtml("📚", "Your Library is empty", "In the real app, documents, pages, and files your agent makes collect here."));
    }
    return this._emptyHtml("🧩", "Nothing on this screen", "The practice phone leaves this view blank on purpose.");
  }

  _msgHtml(m) {
    if (m.from === "user") return `<div class="msg user${m.react ? " hasreact" : ""}">${esc(m.text)}${m.react ? `<span class="react">${m.react}</span>` : ""}</div>`;
    if (m.from === "sys") return `<div class="msg sys">${esc(m.text)}</div>`;
    let html = "";
    if (m.text) html += `<div class="msg agent">${esc(m.text)}</div>`;
    if (m.card) html += this._cardHtml(m.card);
    return html;
  }

  _cardHtml(card) {
    const s = this._s;
    if (card.type === "space") return this._spaceCardHtml(card);
    if (card.type === "approval") {
      const res = s.resolved[card.id];
      return `<div class="card" data-target="card-${card.id}"><h4>${esc(card.title)}</h4>
        <div class="rows">${(card.rows || []).map(r => `<div class="row"><span class="k">${esc(r.k)}</span><span class="v">${esc(r.v)}</span></div>`).join("")}</div>
        ${card.note ? `<div class="note">${esc(card.note)}</div>` : ""}
        ${res ? `<div class="resolved ${res === "allow" ? "ok" : "no"}">${res === "allow" ? "✓ Allowed" : "Denied"}</div>`
              : `<div class="btnrow"><button class="btn" data-action="decision" data-card="${card.id}" data-want="deny">Deny</button><button class="btn primary" data-action="decision" data-card="${card.id}" data-want="allow">Allow</button></div>`}
      </div>`;
    }
    if (card.type === "action") {
      return `<div class="card"><h4>${esc(card.title)}</h4><div class="sub">${esc(card.body || "")}</div>
        <div class="btnrow"><button class="btn primary" data-action="button" data-id="${card.id}" data-target="btn-${card.id}">${esc(card.button)}</button></div></div>`;
    }
    if (card.type === "email") {
      return `<div class="card"><h4>Draft email</h4>
        <div class="sub">To: ${esc(card.to)}<br>Subject: ${esc(card.subject)}</div>
        <div class="emailbody">${esc(card.body)}</div>
        <div class="sub">Signed: ${esc(card.signoff)}</div>
        <div class="btnrow"><button class="btn primary" data-action="button" data-id="${card.button}" data-target="btn-${card.button}">${esc(card.buttonLabel)}</button></div></div>`;
    }
    if (card.type === "browser" && Array.isArray(card.frames) && card.frames.length) {
      const i = Math.min(Math.max(card.frame || 0, 0), card.frames.length - 1);
      const f = card.frames[i];
      const pg = f.page || {};
      const live = i < card.frames.length - 1;
      return `<div class="card browser" data-target="card-${card.id}"><h4>\uD83C\uDF10 ${esc(card.title)}</h4>
        <div class="bwin">
          <div class="urlbar">\uD83D\uDD12 ${esc(f.url || card.url || "")}</div>
          <div class="bpage">
            ${pg.site ? `<div class="bsite">${esc(pg.site)}</div>` : ""}
            ${pg.heading ? `<div class="bhead">${esc(pg.heading)}</div>` : ""}
            ${pg.search != null ? `<div class="bsearch">\uD83D\uDD0D ${esc(pg.search)}</div>` : ""}
            ${pg.tiles ? `<div class="btiles">${pg.tiles.map(t => `<div class="btile${t.picked ? " picked" : ""}${t.dim ? " dim" : ""}"><div class="bimg">${esc(t.icon || "\uD83D\uDECD\uFE0F")}</div><div class="bname">${esc(t.name)}</div><div class="bprice">${esc(t.price || "")}</div>${t.tag ? `<div class="btag">${esc(t.tag)}</div>` : ""}</div>`).join("")}</div>` : ""}
            ${pg.rows ? `<div class="rows">${pg.rows.map(r => `<div class="row"><span class="k">${esc(r.k)}</span><span class="v">${esc(r.v)}</span></div>`).join("")}</div>` : ""}
            ${pg.button ? `<div class="bbtn${pg.pressed ? " pressed" : ""}">${esc(pg.button)}</div>` : ""}
            ${pg.note ? `<div class="note">${esc(pg.note)}</div>` : ""}
          </div>
        </div>
        <div class="bcap">${live ? `<span class="bdot"></span>` : "\u2713 "}${esc(f.caption || "")}</div>
      </div>`;
    }
    if (card.type === "browser") {
      return `<div class="card" data-target="card-${card.id}"><h4>\uD83C\uDF10 ${esc(card.title)}</h4>
        <div class="urlbar">\uD83D\uDD12 ${esc(card.url)}</div>
        <div class="sub">${esc(card.body || "")}</div>
        ${card.seats ? `<div class="seatgrid">${card.seats.map(se => se.taken
          ? `<span class="seat taken">${esc(se.label)}</span>`
          : `<button class="seat" data-action="button" data-id="seat-pick">${esc(se.label)}</button>`).join("")}</div>
        <div class="sub">Gray seats are taken. Tap an open one.</div>` : ""}
      </div>`;
    }
    if (card.type === "sent") {
      return `<div class="card"><h4>✓ ${esc(card.title)}</h4><div class="sub">${esc(card.body)}</div>
        <div><span class="labelchip">Label: ${esc(card.label)}</span></div></div>`;
    }
    if (card.type === "upcoming") {
      return `<div class="card"><h4>🗓️ ${esc(card.title)}</h4><div class="sub">${esc(card.body)}</div></div>`;
    }
    if (card.type === "watchresult") {
      return `<div class="card"><h4>🔔 ${esc(card.title)}</h4><div class="sub">${esc(card.body)}</div></div>`;
    }
    return "";
  }

  _composerHtml(step) {
    return `<div class="composer">
      <div class="inputrow">
        <button class="plus" data-action="toast" data-text="Attachments are not part of this practice phone." title="Add" aria-label="Add">${MUSE_SIM_ICONS.plus}</button>
        <textarea id="composer-input" rows="1" placeholder="Message" autocomplete="off" aria-label="Message"></textarea>
        <button class="send" data-action="send" title="Send" aria-label="Send">${this._s.typing ? "\u25A0" : "\u2191"}</button>
      </div>
    </div>`;
  }

  _sheetHtml() {
    const s = this._s;
    if (!s.sheet) return `<div class="sheet"></div>`;
    if (s.sheet === "email") {
      const card = this._findCard("draft1");
      const body = s.shortened && card.bodyShort ? card.bodyShort : card.body;
      return `<div class="sheet open"><div class="panel" role="dialog" aria-label="Review draft">
        <h3>Review draft</h3>
        <div class="meta">To: ${esc(card.to)}<br>Subject: ${esc(card.subject)}</div>
        <div class="emailbody">${esc(body)}</div>
        <div class="meta">Signed: ${esc(card.signoff)}<br>It will be labeled <b>SamsAgent</b> when sent.</div>
        <div class="btnrow" style="display:flex;gap:8px;">
          <button class="btn" data-action="button" data-id="shorten-draft" data-target="btn-shorten-draft">Make it shorter</button>
          <button class="btn primary" data-action="button" data-id="approve-send" data-target="btn-approve-send">Approve and send</button>
        </div>
        <button class="btn" data-action="close-sheet">Close</button>
      </div></div>`;
    }
    if (s.sheet === "share") return this._shareSheetHtml();
    if (s.sheet === "delete") return this._deleteSheetHtml();
    if (s.sheet === "data-note") {
      const note = MUSE_SIM_DATA_NOTES[s.dataNote] || { title: "Data controls", body: "This is a practice phone. Nothing here is your account." };
      return `<div class="sheet open"><div class="panel" role="dialog" aria-label="${esc(note.title)}">
        <h3>${esc(note.title)}</h3>
        <div class="meta">${esc(note.body)}</div>
        <button class="btn" data-action="close-sheet">Close</button>
      </div></div>`;
    }
    if (s.sheet === "activity") {
      return `<div class="sheet open"><div class="panel">
        <h3>Activity</h3>
        ${s.activity.length ? s.activity.map(a => `<div class="act"><span class="when">${esc(a.when)}</span><span>${esc(a.text)}</span></div>`).join("") : `<div class="meta">Nothing yet. Actions your agent takes in this setup are logged here.</div>`}
        <button class="btn" data-action="close-sheet">Close</button>
      </div></div>`;
    }
    return `<div class="sheet"></div>`;
  }

  _findCard(id) {
    const all = [...(this._s.sc.intro || []), ...this._s.sc.steps.flatMap(st => st.say || [])];
    for (const m of all) if (m.card && m.card.id === id) return m.card;
    return {};
  }
}

/**
 * Registers the element when this file is loaded in a browser.
 */
export function defineMuseSimulator() {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("muse-simulator")) customElements.define("muse-simulator", MuseSimulator);
}

export { MuseSimulator, MUSE_SIM_SETUPS, MUSE_SIM_INDEX, MUSE_SIM_INSTRUCT };

defineMuseSimulator();
