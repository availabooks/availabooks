## Cross-chapter references

```markdown
[Building a Persona from the Ground Up](building-the-persona){.book-link}
```

The link text is whatever you want displayed; the href is a bare chapter **id**
(matching `config.json`'s `versions.<name>.chapters[].id`), not a URL, tagged with
`.book-link`. At build time this gets rewritten to that chapter's real filename plus
an anchor, prefixed with "Chapter N. Title" — and if the link text already equals the
target's title, the redundant repeat is dropped automatically. A `.book-link` whose
href doesn't match any declared chapter id is left untouched (silently broken), so
double-check the id against `config.json` after adding one by hand.
