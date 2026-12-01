# This fork: the mobile PDF reader

A fork of [nkwib/paseo-doc-viewer](https://github.com/nkwib/paseo-doc-viewer) with three changes for
reading documents on a phone. The upstream plugin is the base; nothing here changes the daemon side.

## What it adds

- **A PDF reads as one continuously scrolling column.** Every page keeps its place in the column, and
  only the pages around the one in view ask the daemon for their image, so a long document opens on
  page 1 without fetching or laying out the rest. Pages loading above the page being read do not move
  it. The toolbar's column button switches back to one page at a time, which keeps pinch zoom and
  fills the panel with a single page. The choice rides along with the reading position, and the
  default for a file never read here comes from the new PDF layout setting.
- **A phone spends one row on the reader.** The reader's page field, layout, settings and More share
  a single row; More opens the screen's tools (Previous and Next document, Find, the review status,
  Pages, Add note, Mark reviewed, Download original) together with the zoom and page-text buttons. A
  wider window is unchanged.
- **Settings inside the reader.** The reader's toolbar has a settings button that opens the viewer's
  settings over the document: PDF layout, whether reading positions are remembered, turn cards, file
  icon colours and where documents open. They are saved to the same host settings as Settings,
  Document viewer.

Upstream v0.8.0 is kept intact, including its PowerPoint slide notes.

## Branches

| Branch | What it is |
| --- | --- |
| `main` | A mirror of upstream `main`, plus the sync workflow. Never carries local changes. |
| `local/mobile-waterfall` | This fork's changes, on top of upstream. |

## How the sync works

`.github/workflows/sync-upstream.yml` runs every day at 04:17 UTC, and on demand from the Actions tab.

1. It merges upstream `main` into this fork's `main` and pushes it. This always succeeds.
2. It rebases `local/mobile-waterfall` onto upstream `main` and pushes the result. This succeeds when
   upstream did not touch the same lines; when it did, the job fails, the branch is left alone, and
   GitHub sends a mail. That failure is the signal to resolve the conflict by hand.

The upstream files this fork edits are `client/page-viewer.tsx` and `client/document-screen.tsx`, which
are also the ones upstream changes most. Expect to resolve a conflict there on most syncs.

## Working on it

The plugin runs from a directory checkout, so an edit is live after a reload:

```sh
cd F:/Useful_tool/paseo-plugins/paseo-doc-viewer
git pull --rebase origin local/mobile-waterfall   # after the nightly job rebased the branch
npm run typecheck
npm test
paseo plugin reload paseo-doc-viewer
```

The branch is rebased by the nightly job, so pull with `--rebase` before pushing, and expect the
local copy to be rewritten under you once the job has run.

## Notes for this machine

- The browser checks need a build directory that the esbuild service may write to. The system temp
  directory is blocked here, so point it somewhere else:
  ```sh
  VIEWER_BROWSER_DIR=F:/Useful_tool/paseo-plugins/_dv-browser npm run test:browser
  ```
- The unit checks report a number of failures on Windows that are not related to this fork: POSIX
  file modes, symbolic links, file names with newlines in them, and a few time-sensitive budget
  tests. Compare against a clean checkout of upstream before treating a failure as new.
