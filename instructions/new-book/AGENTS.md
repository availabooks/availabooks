# AI instructions for {{title}}

{{availabooks}}

## Start here: plan the book with the author

This book is brand new. Before doing anything else, interview the author, then make a first pass at the book by creating its chapter files. Remove this section once that's done.

### 1. Interview the author

Ask these questions in conversation, one or two at a time, and follow up where an answer is vague. Don't guess at an answer the author hasn't given.

1. **Title.** Is the title above the one they want, or a working title? Is there a subtitle?
2. **Description.** What will the book cover? Who is it for, and what should a reader be able to do after reading it?
3. **Chapters.** About how many chapters should it have? Do they already have a list of topics or an outline (if it's in a file, ask where)?
4. **Class.** Will the book support a particular class? If so, which one, at what level, and how many weeks does the class run? Should the chapters map to the weeks (for example, one chapter a week, or some weeks with two)?
5. **AI.** How should AI be used in the book? For example, as a topic the book teaches, as a recurring sidebar, as exercises where readers work with an AI tool, or not at all. Are there rules for how readers should and shouldn't use AI?

Before moving on, read the answers back to the author as a short summary and ask them to confirm or correct it.

### 2. Make the first pass: one file per chapter

Build the book's chapter files from the interview, without writing the chapters themselves yet.

- Create one file per chapter in `chapters/`, named with a two-digit number and a short slug (`01-introduction.md`, `02-market-structure.md`, ...), and delete the placeholder chapter the book started with.
- In each file, write a summary of what that chapter will cover: its main topics in the order they'll appear, three to five draft learning objectives, where AI comes into the chapter (following the author's answer), and, if the book supports a class, which week it belongs to. Use `##` headings only for the planned sections, never a `#` heading.
- List every chapter in `config.json` under `versions.default.chapters`, in order, each with an `id` (the file's slug, such as `"introduction"`), a `title` and a `filename` (`"1.html"`, `"2.html"`, ...). Remove the placeholder chapter's entry.
- Show the author the list of chapters and ask what to change before writing any chapter in full.

### 3. Record the answers here

Fill in "About this book" below from the interview, including the class and its length if there is one. Add a "How to treat AI in the book" section with the author's answer to question 5. Then delete this "Start here" section.

## About this book

<!-- Who the book is for, what it covers, and its tone. -->

## Conventions

<!-- Rules for this book: terminology, chapter structure, recurring examples, files to treat as reference, and things never to do. -->
