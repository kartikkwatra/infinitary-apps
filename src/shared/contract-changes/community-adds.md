# How often a shared item was added

`inf:settings:listings:find` takes an `order`: `newest`, `added` or `updated`.
Its answer's `orders` names the ones this home can answer now, with `added` left out until the add totals were read.
A row's `adds` is how often the item was added, as the public registry rounds it, with 0 for fewer than ten, and its `holds` counts a runbook's skills, card parts and panels.
A shared item of the person's own in `inf:settings:listings:mine` has the same `adds`.
An older home sends none of these, and the window then draws no order menu, no counts and no contents, and asks for no order.
An older window ignores them and goes on asking for the newest.
