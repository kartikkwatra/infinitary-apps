# The sites the kept browser profile showed

`web-sign-ins/shown-<id>.txt` names every site that computer's kept browser profile loaded, for Remove (`WebSignIns.shown`; `docs/task-browser.md`, "Where the list lives").
Each line is `page <site>` for a site shown on a page of its own or `frame <site>` for one shown only inside another's, and a later `page` line stands over an earlier `frame` one.
The file is 0600, holds no address, cookie or storage, and is only ever added to until Remove all deletes it with the profile's data.

A first mate's move brings the file along with the signed-in sites.
Its name is its own, so it lands beside a file the other computer already has, and every one there is read.

A profile from before has no such file, so Remove then knows only the pages of the sites on the list and of those a cookie's partition names;
what a removed site kept inside any other page from that time stays in an installed Chrome or Edge until Remove all.
Where that page's site is shown again before the Remove, it is named by then.
The built-in browser clears a site inside every page without the file,
and needs it only for the other names under the removed site.
An older build reads only the `.json` files there and leaves this one alone, and adds no names while it runs.
It kept the names a task opened under a signed-in site in that site's own entry (`opened`), which this build reads and carries but never adds to,
so an older build started after this one misses the names opened since in its Remove.

Where the file cannot be read, Remove clears what the entries and the running app still name, then says that some may be left and that Remove all clears it.
