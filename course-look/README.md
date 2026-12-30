# Availabooks look for course mode

What a certified course provider needs to make its course-mode client look like the free reader. It works with
[PacPort](https://github.com/availabooks/pac)'s client, which has the reader's layout: a title bar, a contents menu, the
chapter as part of the page, and round previous and next buttons.

| File | What it is |
| --- | --- |
| `theme.css` | Replaces the client's `theme.css` |
| `logo.svg` | Served at `/logo.svg`; also the tab icon |
| `fonts/` | Alegreya and Alegreya Sans, served at `/fonts/`. They ship in the client's signed release; nothing loads from a font service |

Colours follow `runtime/system/css.css`. When the reader's look changes there, change it here.

## License

- `theme.css` is under Apache-2.0 (`LICENSE`).
- The fonts are under the SIL Open Font License 1.1 (`fonts/OFL-*.txt`).
- The Availabooks name and `logo.svg` are not covered by either. Using them needs Availabooks' written permission, which
  is offered on the same terms to every certified provider that licenses its books. The provider must name itself as
  the course service on the first screen, in the menu and in Settings
  ([PAC, Publisher's look](https://github.com/technology-learning-company/ed-tech-design/blob/master/pac-spec.md)).
