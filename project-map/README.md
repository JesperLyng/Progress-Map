# Progress Map

A mind map of your projects. A project's progress comes from the issues in its GitHub repo. You can add a project without a repo and attach one later.

## Start

    node server.mjs

Then open http://localhost:4780. It needs Node 20 or newer and has nothing to install.

## What goes where

- **On GitHub:** issues. Creating one here creates it there, ticking closes it, unticking reopens it.
- **In your private `ProgressMapData` repo:** the projects on the map, as one open issue each. The name is fixed in `cards.mjs`, and the repo must belong to the account your token is for.
- **In `data/`:** your token. On Windows it's encrypted for your user account. Don't share this folder.

The map reads GitHub when the page loads and when you press Refresh.

## Project issues

You can edit these on GitHub, then press Refresh:

- **Title:** the project's name. The repo's own name is separate.
- **Labels:** `group: House` sets the group. `status: moving`, `status: waiting` or `status: resting` sets the status.
- **`Description` line:** the description, when the map keeps it. Otherwise it's the repo's own description on GitHub.
- **`Repo`, `Parts` and `Next step` lines:** the repo, what the project involves (main part first), and the chosen issue, such as `you/recipe-box#12`. Other text is left alone. `Repo: not attached yet` means the project has no repo so far.
- **Closing the issue** takes the project off the map. Reopening it brings it back.

## Map settings

Settings are kept in an issue called "Map settings" in the same repo. `Descriptions: repo` saves descriptions to each GitHub repo, and is the default. `Descriptions: map` keeps them in the project issues instead. The app offers to switch when the token isn't allowed to change a repo's description.

Drag a group on the map to move it with its projects. It snaps to the grid, unless you hold Shift. Lines such as `Position of House: 200, -120` in the same issue say how far right of and below the middle each group is. Until the first move there are none, and the app places the groups itself.

## Parts

A project's first part counts every issue without another part's label. The other parts count issues labelled `code`, `electronics` or `build`. Creating an issue adds the label for you.

## Token permissions

- **Issues, read and write:** needed for everything.
- **Administration, read and write:** only needed to save descriptions to the repos, because they're a repo setting. It also allows changing other settings and deleting the repos the token covers.

## Tests

    node --test

The tests use `fake-github.mjs`, never real repos.
