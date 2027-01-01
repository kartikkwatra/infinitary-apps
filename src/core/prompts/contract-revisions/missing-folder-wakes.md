# A missing folder is not told as a provider outage

Outside issue #3590: a task whose folder is missing stays open and waits for the folder, but its wakes said it was failing at its provider and could simply be waited for, though someone has to put the folder back.

The honest retry's three wakes, `outage-failed`, `outage-still-down` and `outage-recovered`, now name the missing folder and where it belongs in place of the provider when the lane's last failure was the folder's (`folderMissing` on the recorded failure).
Each wake is its rule's one home.
The words are served only with the wake, so the fixed context does not grow, and a failure at a provider reads as before.
