`inf:integrations:sign-in-return` takes an address of up to 16,384 characters, where it took 4,096, and a pasted `https` loopback address.
`inf:app:sign-in-page` and `inf:app:open-page` may carry a page's address of up to 8,192 characters, where they carried 4,096.
An older home takes a pasted loopback address only over `http`, so a newer view sends every `https` one as `http`.
An older home refuses a longer returned address, so a newer view sends it none and names that computer to update.
An older view drops a push whose page is longer, so nothing opens there until it is updated.
