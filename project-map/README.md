# Progress Map

A mind map of your projects. A project's progress comes from the issues in its GitHub repo. You can add a project without a repo and attach one later.

## Start

    node server.mjs

Then open http://localhost:4780. It needs Node 20 or newer and has nothing to install.

## What goes where

- **On GitHub:** issues. Creating one here creates it there, ticking closes it, unticking reopens it.
- **In your private `ProgressMapData` repo:** the map itself, in one file called `map.json`. The names are fixed in `map.mjs`, and the repo must belong to the account your token is for.
- **In `data/`:** your token. On Windows it's encrypted for your user account. Don't share this folder.

The map reads GitHub when the page loads and when you press Refresh.

## The map file

Every save is a commit, so the history of `map.json` shows what changed, and you can go back. You can edit the file on GitHub, then press Refresh. The app keeps anything in it that it doesn't know. If the file was changed elsewhere, the app makes its change to the newest version.

- **`settings.descriptions`:** `repo` saves descriptions to each GitHub repo, and is the default. `map` keeps them in this file instead. The app offers to switch when the token isn't allowed to change a repo's description.
- **`groups`:** `position` says how far right of and below the middle a group is. Until you first drag a group there are none, and the app places the groups itself.
- **`projects`:** `parts` lists what the project involves, main part first. `repo` is `null` until you attach one. `nextIssue` is the number of the chosen issue. `description` is only there when the map keeps it.

Drag a group on the map to move it with its projects. It snaps to the grid, unless you hold Shift.

If there is no `map.json`, the app creates it from the project issues that earlier versions used (`from-issues.mjs`). It doesn't change those issues.

## Parts

A project's first part counts every issue without another part's label. The other parts count issues labelled `code`, `electronics` or `build`. Creating an issue adds the label for you.

## Token permissions

- **Issues, read and write:** for the issues in your projects.
- **Contents, read and write:** for `map.json`. GitHub gives a token the same permissions in every repo it covers, so it can also change the code there.
- **Administration, read and write:** only needed to save descriptions to the repos, because they're a repo setting. It also allows changing other settings and deleting the repos the token covers.

## Tests

    node --test

The tests use `fake-github.mjs`, never real repos.
