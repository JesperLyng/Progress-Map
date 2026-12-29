# Progress Map

A mind map of your projects. A project's progress comes from the issues in its GitHub repo. A project without its own repo keeps its issues in the repo where your map is, and you can attach a repo later.

## Start

    node server.mjs

Then open http://localhost:4780. It needs Node 22 or newer and has nothing to install.

Connect by signing in with GitHub, once that's set up (see below), or with a token. Then choose the private repo to keep your map in.

## What goes where

- **On GitHub:** issues. Creating one here creates it there, ticking closes it, unticking reopens it, and you can rename it. A project's issues are in its own repo, or otherwise in the private repo below.
- **In a private repo you choose:** the map itself, in one file called `map.json`. You can choose another repo in Settings, and copy the map there. Issues aren't copied.
- **In `data/`:** your token, sign-ins, and which repo the map is in. On Windows the token is encrypted for your user account; on other systems only the file's permissions protect it. Sign-ins are always encrypted. Don't share this folder.

The map reads GitHub when the page loads and when you press Refresh.

## The map file

Every save is a commit, so the history of `map.json` shows what changed, and you can go back. You can edit the file on GitHub, then press Refresh. The app keeps anything in it that it doesn't know. If the file was changed elsewhere, the app makes its change to the newest version.

- **`settings.snap`:** `false` turns off snapping to the grid.
- **`groups`:** `position` says how far right of and below the middle of the map a group is. The middle is only a point to measure from and isn't shown. Until you first drag something there are none, and the app places the groups itself. `superGroup` is the name of the super group it's in, if any.
- **`superGroups`:** the colors you've chosen, such as `"#8fd3ff"`. The others get one from the app.
- **`projects`:** `position` says how far right of and below the middle of its group a project is. It's only there in groups you've arranged, by dragging the group or one of its projects; otherwise the projects are stacked beside the group. `parts` lists what the project involves, main part first. `repo` is `null` until you attach one. `nextIssue` is the number of the chosen issue. `issueOrder` is there once you've changed the order of the issues; open issues that aren't in it come last. `description` is what you wrote in the app. Without it, the app shows the repo's own description, which it never changes.

Drag a group on the map to move it with its projects, or drag a single project. They snap to the grid, unless you hold Shift.

The Settings button is where you turn snapping off, let the app place everything again, change the token or disconnect. Snapping is saved in the map file, so it follows you to other computers.

If there is no `map.json`, the map starts empty, and adding a project creates the file.

## Groups

To move a project or idea to another group, change its Group under Edit. A new name makes a new group. If it has a saved place, it stays there and only its line changes; otherwise it moves to a free spot beside the new group. Nothing else moves. A group exists as long as it has projects or ideas.

## Super groups

A super group is an oval around related groups, such as Personal around Boat, House and Garden. Click a group and type a name under Super group to make one. You can also drag a group onto a super group to add it, unless it's already in one. Click the super group's name on the map to rename it, choose its color and groups, or remove it, and drag the name to move all its groups together. A super group exists as long as it has groups.

## Deleting

Select a project or idea and press Delete, or use the button under Edit. Ideas and projects without a repo are deleted. A project with a repo is only removed from the map; the repo and its issues stay on GitHub. Either way, the history of `map.json` still has it.

## Ideas

An idea is a title and a note, without issues or progress. Double-click an empty spot on the map to write one down there: Enter or clicking away saves it, Esc cancels. It joins the group right beside it, if there is one. You can also use Add, then Idea. Without a group it goes in one called Ideas. When it gets serious, use Turn into project: it keeps its note, group and place, and you can attach a repo. In `map.json` it's an entry in `projects` with `idea: true`.

## Projects without their own repo

Their issues are in the repo where the map is, with a label such as `project-12: Tree house`. The app only looks at the number, which is the project's `id` in `map.json`. An issue you create on GitHub with that label shows up on the map too. Numbers of removed projects aren't used again; `lastId` remembers the highest one.

When you attach a repo, new issues go there. The old ones stay where they are and no longer show on the map.

## Issues

The pencil renames an issue, here and on GitHub: Enter or clicking away saves it, Esc cancels. Drag the dots to change the order of the open issues in a part, or use the arrow keys on them. The order is saved in the map, because GitHub has none for issues. Unless you've chosen a next step yourself, it's the first open issue.

## Parts

A project's first part counts every issue without another part's label. The other parts count issues labelled `code`, `electronics` or `build`. Creating an issue adds the label for you.

To remove or add a part, use Edit on the project. Its issues and their labels are left alone on GitHub, and count under the first part instead. If you add a labelled part back, its issues return to it. A project always has at least one part.

## Set up signing in with GitHub

This is done once, by whoever runs the app. It uses a GitHub App, which only gets the permissions below, in the repos each person picks.

1. On GitHub, open Settings, Developer settings, GitHub Apps, New GitHub App.
2. Give it a name and any homepage URL. As Callback URL, add `http://localhost:4780/auth/callback`. For a server, also add its own, such as `https://map.example.com/auth/callback`.
3. Leave "Expire user authorization tokens" on. Turn the webhook's "Active" off.
4. Under Repository permissions, set Issues and Contents to Read and write.
5. Choose "Any account" if other people will use it, otherwise "Only on this account". Create the app.
6. Copy the Client ID, and generate a client secret.
7. Make a file called `.env` next to `server.mjs`. Git ignores it. The slug is the last part of the app's address, `github.com/apps/<slug>`.

        GITHUB_CLIENT_ID=...
        GITHUB_CLIENT_SECRET=...
        GITHUB_APP_SLUG=...

8. Restart the app and sign in. Then use "Choose which repos the app can use" to install it on your project repos and the private repo for the map.

On your own computer a saved token is the backup: it's used when nobody is signed in.

## Run it on a server

Set the three values above in the server's own settings for secrets, and these:

- **`PUBLIC_URL`:** the address people use, such as `https://map.example.com`. It must be https, which most hosts provide. Setting it turns on server mode.
- **`ALLOWED_USERS`:** the GitHub usernames that may use the map, separated by commas. Everyone else is turned away.
- **`PORT`:** the port to listen on, if the host doesn't set it.
- **`HOST`:** optional. Use `127.0.0.1` if a web server on the same machine passes requests on.
- **`MAP_DATA`:** optional, a folder for sign-ins and choices. It should survive restarts, or everyone has to sign in and choose their repo again.

In server mode everyone connects as themselves and has their own map. Pasting a token works too, but only for that browser, and `GITHUB_TOKEN` is ignored. A sign-in lasts 30 days. A new client secret signs everyone out. Run one copy of the app at a time, because sign-ins are kept in memory and in that folder.

## Token permissions

- **Issues, read and write:** for the issues in your projects, also in the private repo for the map.
- **Contents, read and write:** for `map.json`. A token has the same permissions in every repo it covers, so it can also change the code there. The same goes for signing in.

## Tests

    node --test

The tests use `fake-github.mjs`, never real repos.
