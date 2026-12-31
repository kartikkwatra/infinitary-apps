# A shared item and its shared copy

`inf:settings:listings:copies` answers the captain's own panels and runbooks, each linked to its listing with which copy changed since the last share and what changed, and the captain's listings no item is linked to.
Asked `fresh`, it reads each shared copy on GitHub first, through the captain's own sign-in there.
`inf:settings:listings:link` keeps a change of the captain's own out of later versions, or says which item a listing belongs to.
`inf:settings:listings:mine` names each item's listing in `listing`, which may carry another id than the item; a desktop view that does not list this change gets the item without it, and a phone always gets it.
A view sets `linksCopies` only when its first mate lists this change; against an older one Settings reads `inf:settings:listings:mine` and shows no copy's changes.
